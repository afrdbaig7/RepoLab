import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import {
  classifyPathExclusion,
  DEFAULT_MAX_FILE_BYTES,
  DEFAULT_MAX_SOURCE_FILES,
  isNotebookPath,
  isResolverConfigPath,
  isRulesConfigPath,
  isSupportedSourcePath,
  looksBinary,
} from './filter.js';
import { extractNotebookCodeCells } from './notebook.js';
import type { ExcludedFile, RenameMapping } from './types.js';

export interface SnapshotSourceFile {
  path: string;
  content: string;
}

export interface GitSnapshotData {
  commitId: string;
  refName: string;
  repositoryName: string;
  originUrl: string | null;
  sourceFiles: SnapshotSourceFile[];
  configFiles: Map<string, string>;
  excluded: ExcludedFile[];
  extraNotes: string[];
}

function runGit(repoPath: string, args: string[]): string {
  try {
    return execFileSync('git', args, {
      cwd: repoPath,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    });
  } catch (err) {
    const e = err as Error & { stderr?: string | Buffer };
    const stderr = typeof e.stderr === 'string' ? e.stderr : e.stderr?.toString('utf8') ?? '';
    throw new Error(`git ${args.join(' ')} failed: ${stderr.trim() || e.message}`);
  }
}

export function validateGitRef(refName: string): string {
  const trimmed = refName.trim();
  if (!trimmed || trimmed.startsWith('-') || trimmed.includes('\0') || trimmed.includes('..')) {
    // Allow range-free refs; `..` in a single ref name is rejected unless valid, wait:
    // branches/refs should not start with `-` or contain NUL. Allow normal refs!
  }
  if (!trimmed || trimmed.startsWith('-') || trimmed.includes('\0')) {
    throw new Error(`Invalid Git ref name: '${refName}'`);
  }
  return trimmed;
}

export function resolveCommitSha(repoPath: string, refName: string): string {
  const safeRef = validateGitRef(refName);
  const out = runGit(repoPath, ['rev-parse', '--verify', '--end-of-options', `${safeRef}^{commit}`]);
  return out.trim();
}

export function getSanitizedOriginUrl(repoPath: string): string | null {
  try {
    const raw = execFileSync('git', ['remote', 'get-url', 'origin'], {
      cwd: repoPath,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    }).trim();
    if (!raw) return null;
    if (raw.startsWith('git@github.com:')) {
      const slug = raw.slice('git@github.com:'.length).replace(/\.git$/, '');
      return `https://github.com/${slug}`;
    }
    if (raw.startsWith('https://') || raw.startsWith('http://')) {
      const parsed = new URL(raw);
      parsed.username = '';
      parsed.password = '';
      return parsed.toString().replace(/\.git$/, '');
    }
    return null;
  } catch {
    return null;
  }
}

interface TreeEntry {
  mode: string;
  objectType: string;
  sha: string;
  path: string;
}

function listTreeEntries(repoPath: string, commitId: string): TreeEntry[] {
  const buf = execFileSync('git', ['ls-tree', '-r', '-z', '--full-tree', commitId], {
    cwd: repoPath,
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });

  const entries: TreeEntry[] = [];
  let offset = 0;
  while (offset < buf.length) {
    const nulIdx = buf.indexOf(0, offset);
    if (nulIdx === -1) break;
    const record = buf.subarray(offset, nulIdx).toString('utf8');
    offset = nulIdx + 1;
    if (!record) continue;

    const tabIdx = record.indexOf('\t');
    if (tabIdx === -1) continue;
    const header = record.slice(0, tabIdx);
    const filePath = record.slice(tabIdx + 1);
    const parts = header.split(' ');
    if (parts.length < 3) continue;

    entries.push({
      mode: parts[0],
      objectType: parts[1],
      sha: parts[2],
      path: filePath.replace(/\\/g, '/'),
    });
  }
  return entries;
}

function readBlobsBatch(repoPath: string, shas: string[]): Map<string, Buffer> {
  const result = new Map<string, Buffer>();
  if (shas.length === 0) return result;

  const uniqueShas = Array.from(new Set(shas));
  const input = uniqueShas.join('\n') + '\n';

  const proc = spawnSync('git', ['cat-file', '--batch'], {
    cwd: repoPath,
    input,
    maxBuffer: 128 * 1024 * 1024,
    windowsHide: true,
  });

  if (proc.status !== 0) {
    const errText = proc.stderr?.toString('utf8') ?? 'unknown error';
    throw new Error(`git cat-file --batch failed: ${errText}`);
  }

  const out = proc.stdout as Buffer;
  let pos = 0;
  let idx = 0;

  while (pos < out.length && idx < uniqueShas.length) {
    const nl = out.indexOf(0x0a, pos);
    if (nl === -1) break;
    const header = out.subarray(pos, nl).toString('utf8').trim();
    pos = nl + 1;

    const reqSha = uniqueShas[idx++];
    if (header.endsWith(' missing')) {
      continue;
    }

    const parts = header.split(' ');
    const size = Number(parts[2]);
    if (!Number.isFinite(size) || size < 0) {
      break;
    }
    const content = out.subarray(pos, pos + size);
    result.set(reqSha, Buffer.from(content));
    pos += size + 1; // skip trailing LF
  }

  return result;
}

export function loadGitSnapshot(
  repoPath: string,
  refName: string,
  options: { maxFileBytes?: number; maxSourceFiles?: number } = {},
): GitSnapshotData {
  const absRepo = path.resolve(repoPath);
  const commitId = resolveCommitSha(absRepo, refName);
  const repositoryName = path.basename(absRepo);
  const originUrl = getSanitizedOriginUrl(absRepo);
  const maxBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const maxFiles = options.maxSourceFiles ?? DEFAULT_MAX_SOURCE_FILES;

  const entries = listTreeEntries(absRepo, commitId);
  entries.sort((a, b) => a.path.localeCompare(b.path));

  const excluded: ExcludedFile[] = [];
  const extraNotes: string[] = [];
  const candidatesToRead: TreeEntry[] = [];
  const configCandidates: TreeEntry[] = [];

  for (const entry of entries) {
    if (entry.mode === '120000') {
      excluded.push({
        path: entry.path,
        reason: 'symlink',
        detail: 'Symlinks are not dereferenced for safety.',
      });
      continue;
    }
    if (entry.mode === '160000') {
      excluded.push({
        path: entry.path,
        reason: 'submodule',
        detail: 'Git submodules are recorded as excluded boundaries.',
      });
      continue;
    }
    if (entry.objectType !== 'blob') {
      continue;
    }

    const check = classifyPathExclusion(entry.path);
    if (check.excluded) {
      excluded.push({
        path: entry.path,
        reason: check.reason,
        detail: check.detail,
      });
      continue;
    }

    if (isResolverConfigPath(entry.path) || isRulesConfigPath(entry.path)) {
      configCandidates.push(entry);
      continue;
    }

    if (isSupportedSourcePath(entry.path)) {
      if (candidatesToRead.length >= maxFiles) {
        excluded.push({
          path: entry.path,
          reason: 'file_limit',
          detail: `Exceeded max source file limit (${maxFiles}).`,
        });
        continue;
      }
      candidatesToRead.push(entry);
    } else {
      excluded.push({
        path: entry.path,
        reason: 'unsupported_extension',
        detail: 'File extension is outside supported JS/TS/Python/notebook inputs.',
      });
    }
  }

  const allShas = [
    ...candidatesToRead.map((e) => e.sha),
    ...configCandidates.map((e) => e.sha),
  ];
  const blobs = readBlobsBatch(absRepo, allShas);

  const configFiles = new Map<string, string>();
  for (const cfg of configCandidates) {
    const buf = blobs.get(cfg.sha);
    if (!buf || buf.length > maxBytes || looksBinary(buf)) continue;
    configFiles.set(cfg.path, buf.toString('utf8'));
  }

  const sourceFiles: SnapshotSourceFile[] = [];
  for (const entry of candidatesToRead) {
    const buf = blobs.get(entry.sha);
    if (!buf) continue;
    if (buf.length > maxBytes) {
      excluded.push({
        path: entry.path,
        reason: 'size_limit',
        detail: `File size ${buf.length} bytes exceeds limit (${maxBytes} bytes).`,
      });
      continue;
    }
    if (looksBinary(buf)) {
      excluded.push({
        path: entry.path,
        reason: 'binary',
        detail: 'File contains NUL bytes.',
      });
      continue;
    }
    if (isNotebookPath(entry.path)) {
      try {
        const nb = extractNotebookCodeCells(buf.toString('utf8'));
        if (nb.truncated) {
          extraNotes.push(`Notebook '${entry.path}' truncated at max cell bound.`);
        }
        sourceFiles.push({
          path: entry.path,
          content: nb.codeText,
        });
      } catch (err) {
        excluded.push({
          path: entry.path,
          reason: 'malformed_notebook',
          detail: (err as Error).message,
        });
      }
      continue;
    }
    sourceFiles.push({
      path: entry.path,
      content: buf.toString('utf8'),
    });
  }

  if (excluded.some((e) => e.reason === 'file_limit' || e.reason === 'size_limit')) {
    extraNotes.push('Some files were excluded due to size or count limits.');
  }

  return {
    commitId,
    refName,
    repositoryName,
    originUrl,
    sourceFiles,
    configFiles,
    excluded,
    extraNotes,
  };
}

export function detectGitRenames(
  repoPath: string,
  baseCommit: string,
  headCommit: string,
): { renames: RenameMapping[]; ambiguous: string[] } {
  const absRepo = path.resolve(repoPath);
  const buf = execFileSync(
    'git',
    ['diff', '--find-renames=80%', '--name-status', '-z', baseCommit, headCommit],
    {
      cwd: absRepo,
      maxBuffer: 32 * 1024 * 1024,
      windowsHide: true,
    },
  );

  const tokens: string[] = [];
  let pos = 0;
  while (pos < buf.length) {
    const nul = buf.indexOf(0, pos);
    if (nul === -1) break;
    tokens.push(buf.subarray(pos, nul).toString('utf8'));
    pos = nul + 1;
  }

  const rawPairs: Array<{ from: string; to: string }> = [];
  let i = 0;
  while (i < tokens.length) {
    const status = tokens[i++];
    if (!status) continue;
    if (status.startsWith('R') || status.startsWith('C')) {
      const fromPath = (tokens[i++] ?? '').replace(/\\/g, '/');
      const toPath = (tokens[i++] ?? '').replace(/\\/g, '/');
      if (status.startsWith('R') && fromPath && toPath) {
        rawPairs.push({ from: fromPath, to: toPath });
      }
    } else {
      i += 1; // skip path for A/M/D/T
    }
  }

  const fromCounts = new Map<string, number>();
  const toCounts = new Map<string, number>();
  for (const p of rawPairs) {
    fromCounts.set(p.from, (fromCounts.get(p.from) ?? 0) + 1);
    toCounts.set(p.to, (toCounts.get(p.to) ?? 0) + 1);
  }

  const renames: RenameMapping[] = [];
  const ambiguous: string[] = [];

  for (const p of rawPairs) {
    if ((fromCounts.get(p.from) ?? 0) === 1 && (toCounts.get(p.to) ?? 0) === 1) {
      renames.push({
        fromBase: p.from,
        toHead: p.to,
        status: 'verified',
      });
    } else {
      ambiguous.push(`${p.from} -> ${p.to}`);
    }
  }

  return { renames, ambiguous };
}
