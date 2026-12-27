import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import yauzl from 'yauzl';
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
import type { GitSnapshotData, SnapshotSourceFile } from './git.js';
import { extractNotebookCodeCells } from './notebook.js';
import type { ExcludedFile, IntakeProvenance } from './types.js';

export const MAX_ZIP_ARCHIVE_BYTES = 50 * 1024 * 1024; // 50 MiB
export const MAX_ZIP_UNCOMPRESSED_BYTES = 80 * 1024 * 1024; // 80 MiB
export const MAX_ZIP_ENTRIES = 20_000;

export interface RawIntakeEntry {
  path: string;
  isSymlink: boolean;
  content?: Buffer;
}

export interface SnapshotIntakeResult extends GitSnapshotData {
  provenance: IntakeProvenance;
}

export function computeContentIdentity(
  sourceFiles: SnapshotSourceFile[],
  configFiles: Map<string, string>,
): string {
  const hash = createHash('sha256');
  const combined: Array<[string, string]> = [
    ...sourceFiles.map((f) => [f.path, f.content] as [string, string]),
    ...Array.from(configFiles.entries()),
  ].sort(([a], [b]) => a.localeCompare(b));

  for (const [p, content] of combined) {
    hash.update(p);
    hash.update('\0');
    hash.update(createHash('sha256').update(content, 'utf8').digest('hex'));
    hash.update('\0');
  }
  return hash.digest('hex');
}

export function buildSnapshotFromEntries(
  entries: RawIntakeEntry[],
  options: {
    intakeKind: IntakeProvenance['intakeKind'];
    repositoryName: string;
    refName: string;
    verifiedCommit: string | null;
    originUrl: string | null;
    maxFileBytes?: number;
    maxSourceFiles?: number;
  },
): SnapshotIntakeResult {
  const maxBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
  const maxFiles = options.maxSourceFiles ?? DEFAULT_MAX_SOURCE_FILES;

  const sorted = [...entries].sort((a, b) => a.path.localeCompare(b.path));
  const excluded: ExcludedFile[] = [];
  const extraNotes: string[] = [];
  const sourceFiles: SnapshotSourceFile[] = [];
  const configFiles = new Map<string, string>();

  for (const entry of sorted) {
    const cleanPath = entry.path.replace(/\\/g, '/').replace(/^\/+/, '').replace(/^\.\//, '');
    if (entry.isSymlink) {
      excluded.push({
        path: cleanPath,
        reason: 'symlink',
        detail: 'Symlinks are not dereferenced for safety.',
      });
      continue;
    }

    const check = classifyPathExclusion(cleanPath);
    if (check.excluded) {
      excluded.push({
        path: cleanPath,
        reason: check.reason,
        detail: check.detail,
      });
      continue;
    }

    const buf = entry.content;
    if (!buf) continue;

    if (isResolverConfigPath(cleanPath) || isRulesConfigPath(cleanPath)) {
      if (buf.length <= maxBytes && !looksBinary(buf)) {
        configFiles.set(cleanPath, buf.toString('utf8'));
      }
      continue;
    }

    if (!isSupportedSourcePath(cleanPath)) {
      excluded.push({
        path: cleanPath,
        reason: 'unsupported_extension',
        detail: 'File extension is outside supported JS/TS/Python/notebook inputs.',
      });
      continue;
    }

    if (sourceFiles.length >= maxFiles) {
      excluded.push({
        path: cleanPath,
        reason: 'file_limit',
        detail: `Exceeded max source file limit (${maxFiles}).`,
      });
      continue;
    }

    if (buf.length > maxBytes) {
      excluded.push({
        path: cleanPath,
        reason: 'size_limit',
        detail: `File size ${buf.length} bytes exceeds limit (${maxBytes} bytes).`,
      });
      continue;
    }

    if (looksBinary(buf)) {
      excluded.push({
        path: cleanPath,
        reason: 'binary',
        detail: 'File contains NUL bytes.',
      });
      continue;
    }

    if (isNotebookPath(cleanPath)) {
      try {
        const nb = extractNotebookCodeCells(buf.toString('utf8'));
        if (nb.truncated) {
          extraNotes.push(`Notebook '${cleanPath}' truncated at max cell bound.`);
        }
        sourceFiles.push({
          path: cleanPath,
          content: nb.codeText,
        });
      } catch (err) {
        excluded.push({
          path: cleanPath,
          reason: 'malformed_notebook',
          detail: (err as Error).message,
        });
      }
      continue;
    }

    sourceFiles.push({
      path: cleanPath,
      content: buf.toString('utf8'),
    });
  }

  const contentIdentity = computeContentIdentity(sourceFiles, configFiles);
  const commitId = options.verifiedCommit ?? `content:${contentIdentity.slice(0, 12)}`;

  if (!options.verifiedCommit) {
    extraNotes.push(
      `Provenance: ${options.intakeKind} snapshot without verified Git commit; content identity sha256:${contentIdentity.slice(0, 16)}.`,
    );
  }

  return {
    commitId,
    refName: options.refName,
    repositoryName: options.repositoryName,
    originUrl: options.originUrl,
    sourceFiles,
    configFiles,
    excluded,
    extraNotes,
    provenance: {
      intakeKind: options.intakeKind,
      contentIdentity,
      verifiedCommit: options.verifiedCommit,
      repositoryUrl: options.originUrl,
    },
  };
}

export function loadLocalDirectorySnapshot(
  dirPath: string,
  options: { maxFileBytes?: number; maxSourceFiles?: number; allowedPaths?: ReadonlySet<string> } = {},
): SnapshotIntakeResult {
  const absDir = path.resolve(dirPath);
  const entries: RawIntakeEntry[] = [];
  const included = options.allowedPaths && new Set(options.allowedPaths);
  if (included && options.allowedPaths) {
    for (const file of options.allowedPaths) {
      for (let i = file.indexOf('/'); i >= 0; i = file.indexOf('/', i + 1)) included.add(file.slice(0, i));
    }
  }

  const walk = (curAbs: string, curRel: string) => {
    const names = readdirSync(curAbs).sort();
    for (const name of names) {
      const childAbs = path.join(curAbs, name);
      const childRel = curRel ? `${curRel}/${name}` : name;
      if (included && !included.has(childRel)) continue;
      const st = lstatSync(childAbs);

      if (st.isSymbolicLink()) {
        entries.push({ path: childRel, isSymlink: true });
        continue;
      }

      if (st.isDirectory()) {
        const check = classifyPathExclusion(childRel);
        if (check.excluded) {
          entries.push({ path: `${childRel}/`, isSymlink: false });
          continue;
        }
        walk(childAbs, childRel);
        continue;
      }

      if (st.isFile()) {
        const check = classifyPathExclusion(childRel);
        if (check.excluded) {
          entries.push({ path: childRel, isSymlink: false });
          continue;
        }
        const maxBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
        if (st.size > maxBytes * 2) {
          entries.push({
            path: childRel,
            isSymlink: false,
            content: Buffer.alloc(maxBytes + 1),
          });
          continue;
        }
        entries.push({
          path: childRel,
          isSymlink: false,
          content: readFileSync(childAbs),
        });
      }
    }
  };

  walk(absDir, '');

  return buildSnapshotFromEntries(entries, {
    intakeKind: 'local_dir',
    repositoryName: path.basename(absDir),
    refName: 'local-directory',
    verifiedCommit: null,
    originUrl: null,
    maxFileBytes: options.maxFileBytes,
    maxSourceFiles: options.maxSourceFiles,
  });
}

export async function loadZipBufferSnapshot(
  zipBuffer: Buffer,
  options: {
    archiveName: string;
    intakeKind?: 'zip' | 'github';
    refName?: string;
    verifiedCommit?: string | null;
    originUrl?: string | null;
    maxFileBytes?: number;
    maxSourceFiles?: number;
  },
): Promise<SnapshotIntakeResult> {
  if (zipBuffer.length > MAX_ZIP_ARCHIVE_BYTES) {
    throw new Error(`ZIP archive exceeds max limit (${MAX_ZIP_ARCHIVE_BYTES} bytes).`);
  }

  const rawFiles: Array<{ path: string; isSymlink: boolean; content?: Buffer }> = [];

  await new Promise<void>((resolve, reject) => {
    yauzl.fromBuffer(zipBuffer, { lazyEntries: true }, (err, zipfile) => {
      if (err || !zipfile) {
        reject(err ?? new Error('Failed to open ZIP archive.'));
        return;
      }

      let entryCount = 0;
      let totalUncompressed = 0;
      let aborted = false;

      const fail = (reason: Error) => {
        if (aborted) return;
        aborted = true;
        try {
          zipfile.close();
        } catch {
          // ignore
        }
        reject(reason);
      };

      zipfile.readEntry();

      zipfile.on('entry', (entry: yauzl.Entry) => {
        if (aborted) return;
        entryCount++;
        if (entryCount > MAX_ZIP_ENTRIES) {
          fail(new Error(`ZIP archive exceeds max entry count (${MAX_ZIP_ENTRIES}).`));
          return;
        }

        const normPath = entry.fileName.replace(/\\/g, '/');
        if (
          normPath.startsWith('/') ||
          normPath.includes('\0') ||
          normPath.split('/').some((seg) => seg === '..')
        ) {
          fail(new Error(`Unsafe ZIP entry path rejected: '${entry.fileName}'.`));
          return;
        }

        // Directory entry
        if (normPath.endsWith('/')) {
          zipfile.readEntry();
          return;
        }

        // Check POSIX symlink mode in externalFileAttributes (S_IFLNK = 0o120000)
        const unixMode = (entry.externalFileAttributes >>> 16) & 0o170000;
        if (unixMode === 0o120000) {
          rawFiles.push({ path: normPath, isSymlink: true });
          zipfile.readEntry();
          return;
        }

        totalUncompressed += entry.uncompressedSize;
        if (totalUncompressed > MAX_ZIP_UNCOMPRESSED_BYTES) {
          fail(
            new Error(
              `ZIP uncompressed size exceeds max limit (${MAX_ZIP_UNCOMPRESSED_BYTES} bytes).`,
            ),
          );
          return;
        }

        zipfile.openReadStream(entry, (streamErr, stream) => {
          if (streamErr || !stream) {
            fail(streamErr ?? new Error(`Failed reading ZIP entry '${entry.fileName}'.`));
            return;
          }
          const chunks: Buffer[] = [];
          let byteCount = 0;
          stream.on('data', (chunk: Buffer) => {
            byteCount += chunk.length;
            if (byteCount > MAX_ZIP_UNCOMPRESSED_BYTES) {
              stream.destroy();
              fail(new Error('ZIP entry stream exceeded max uncompressed limit.'));
              return;
            }
            chunks.push(chunk);
          });
          stream.on('error', (e) => fail(e));
          stream.on('end', () => {
            rawFiles.push({
              path: normPath,
              isSymlink: false,
              content: Buffer.concat(chunks),
            });
            zipfile.readEntry();
          });
        });
      });

      zipfile.on('error', (e) => fail(e));
      zipfile.on('end', () => {
        if (!aborted) resolve();
      });
    });
  });

  // Strip single top-level wrapper directory (e.g. GitHub zipball `owner-repo-sha/`) when all entries share it
  const topSegments = new Set<string>();
  let hasRootLevelFile = false;
  for (const f of rawFiles) {
    const parts = f.path.split('/').filter(Boolean);
    if (parts.length <= 1) {
      hasRootLevelFile = true;
    } else {
      topSegments.add(parts[0]);
    }
  }

  const normalizedEntries: RawIntakeEntry[] =
    !hasRootLevelFile && topSegments.size === 1
      ? rawFiles.map((f) => ({
          ...f,
          path: f.path.split('/').slice(1).join('/'),
        }))
      : rawFiles;

  return buildSnapshotFromEntries(normalizedEntries, {
    intakeKind: options.intakeKind ?? 'zip',
    repositoryName: options.archiveName.replace(/\.zip$/i, ''),
    refName: options.refName ?? 'zip-archive',
    verifiedCommit: options.verifiedCommit ?? null,
    originUrl: options.originUrl ?? null,
    maxFileBytes: options.maxFileBytes,
    maxSourceFiles: options.maxSourceFiles,
  });
}

export interface ParsedGitHubTarget {
  owner: string;
  repo: string;
  ref?: string;
}

const VALID_GH_SEGMENT = /^[a-zA-Z0-9._-]+$/;

export function parseGitHubTarget(input: string): ParsedGitHubTarget {
  const trimmed = input.trim();
  if (!trimmed) {
    throw new Error('GitHub repository URL or owner/repo slug cannot be empty.');
  }

  let owner = '';
  let repo = '';
  let ref: string | undefined;

  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    let parsed: URL;
    try {
      parsed = new URL(trimmed);
    } catch {
      throw new Error(`Invalid repository URL: '${input}'.`);
    }
    if (parsed.hostname !== 'github.com' && parsed.hostname !== 'www.github.com') {
      throw new Error(`Unsupported GitHub host '${parsed.hostname}'. Only github.com is accepted.`);
    }
    const segs = parsed.pathname.split('/').filter(Boolean);
    if (segs.length < 2) {
      throw new Error(`URL must include owner and repository: '${input}'.`);
    }
    owner = segs[0];
    repo = segs[1].replace(/\.git$/i, '');
    if (segs[2] === 'tree' && segs[3]) {
      ref = segs.slice(3).join('/');
    }
  } else {
    const segs = trimmed.replace(/^\/+|\/+$/g, '').split('/');
    if (segs.length !== 2) {
      throw new Error(`Expected '<owner>/<repo>' or full GitHub URL, got '${input}'.`);
    }
    owner = segs[0];
    repo = segs[1].replace(/\.git$/i, '');
  }

  if (
    !VALID_GH_SEGMENT.test(owner) ||
    !VALID_GH_SEGMENT.test(repo) ||
    owner === '.' ||
    owner === '..' ||
    repo === '.' ||
    repo === '..'
  ) {
    throw new Error(`Invalid GitHub owner/repository identifier: '${owner}/${repo}'.`);
  }

  return { owner, repo, ref };
}

export async function loadGitHubSnapshot(options: {
  urlOrSlug: string;
  ref?: string;
  token?: string;
  apiBaseUrl?: string;
  maxFileBytes?: number;
  maxSourceFiles?: number;
}): Promise<{ snapshot: SnapshotIntakeResult; isPrivate: boolean; stars?: number; language?: string }> {
  const target = parseGitHubTarget(options.urlOrSlug);
  const apiBase = (options.apiBaseUrl ?? 'https://api.github.com').replace(/\/+$/, '');
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'RepoLab/0.5',
  };
  if (options.token && options.token.trim()) {
    headers.Authorization = `Bearer ${options.token.trim()}`;
  }

  const repoMetaRes = await fetch(`${apiBase}/repos/${target.owner}/${target.repo}`, {
    headers,
    signal: AbortSignal.timeout(15_000),
  });
  if (repoMetaRes.status === 401 || repoMetaRes.status === 403) {
    throw new Error(
      `GitHub authentication failed (${repoMetaRes.status}) for ${target.owner}/${target.repo}. Check your read token scopes.`,
    );
  }
  if (repoMetaRes.status === 404) {
    throw new Error(
      `GitHub repository '${target.owner}/${target.repo}' not found or requires a read token.`,
    );
  }
  if (!repoMetaRes.ok) {
    throw new Error(`GitHub API error (${repoMetaRes.status}) fetching repository metadata.`);
  }

  const repoMeta = (await repoMetaRes.json()) as {
    default_branch?: string;
    private?: boolean;
    stargazers_count?: number;
    language?: string;
  };
  const requestedRef = options.ref?.trim() || target.ref || repoMeta.default_branch || 'main';
  if (!/^[a-zA-Z0-9._\/-]+$/.test(requestedRef) || requestedRef.includes('..')) {
    throw new Error(`Invalid GitHub ref '${requestedRef}'.`);
  }

  const commitRes = await fetch(
    `${apiBase}/repos/${target.owner}/${target.repo}/commits/${encodeURIComponent(requestedRef)}`,
    {
      headers,
      signal: AbortSignal.timeout(15_000),
    },
  );
  if (commitRes.status === 401 || commitRes.status === 403) {
    throw new Error(`GitHub authentication failed (${commitRes.status}) resolving ref '${requestedRef}'.`);
  }
  if (!commitRes.ok) {
    throw new Error(`Failed to resolve ref '${requestedRef}' on ${target.owner}/${target.repo} (${commitRes.status}).`);
  }
  const commitJson = (await commitRes.json()) as { sha?: string };
  const commitSha = commitJson.sha;
  if (!commitSha || !/^[a-fA-F0-9]{7,64}$/.test(commitSha)) {
    throw new Error(`GitHub returned invalid commit SHA for '${requestedRef}'.`);
  }

  const zipRes = await fetch(
    `${apiBase}/repos/${target.owner}/${target.repo}/zipball/${commitSha}`,
    {
      headers,
      signal: AbortSignal.timeout(30_000),
    },
  );
  if (zipRes.status === 401 || zipRes.status === 403) {
    throw new Error(`GitHub authentication failed (${zipRes.status}) downloading archive.`);
  }
  if (!zipRes.ok) {
    throw new Error(`Failed to download repository archive (${zipRes.status}).`);
  }

  const zipBuf = Buffer.from(await zipRes.arrayBuffer());
  const snapshot = await loadZipBufferSnapshot(zipBuf, {
    archiveName: `${target.owner}/${target.repo}`,
    intakeKind: 'github',
    refName: requestedRef,
    verifiedCommit: commitSha,
    originUrl: `https://github.com/${target.owner}/${target.repo}`,
    maxFileBytes: options.maxFileBytes,
    maxSourceFiles: options.maxSourceFiles,
  });

  return {
    snapshot,
    isPrivate: Boolean(repoMeta.private),
    stars: repoMeta.stargazers_count,
    language: repoMeta.language,
  };
}
