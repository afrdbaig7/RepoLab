import { createHash } from 'node:crypto';
import path from 'node:path';
import { diffPreparedSnapshots } from './analyze.js';
import { classifyPathExclusion, isResolverConfigPath, isSupportedSourcePath } from './filter.js';
import { buildFlagshipReview, type CiTestEvidenceArtifact, type FlagshipReviewReport } from './flagship-review.js';
import { loadGitSnapshot, type GitSnapshotData } from './git.js';
import type { DiffReport, RuleFinding } from './types.js';

export const MAX_OVERLAY_PATCH_BYTES = 1024 * 1024; // 1 MiB

const PROTECTED_POLICY_PATHS = new Set([
  '.repolab/rules.json',
  'repolab.rules.json',
  '.repolab/baseline.json',
  '.repolab/ignore.yml',
  '.repolab/ignore.yaml',
  '.github/CODEOWNERS',
  'CODEOWNERS',
  'docs/CODEOWNERS',
]);

export interface OverlayInlineEdit {
  path: string;
  content: string;
}

export interface OverlayRequest {
  repoPath: string;
  baseRef: string;
  headRef: string;
  rulesPath?: string;
  baselinePath?: string;
  ignorePath?: string;
  policyRef?: string;
  enforce?: boolean;
  inlineEdits?: OverlayInlineEdit[];
  unifiedDiff?: string;
  evidenceArtifacts?: CiTestEvidenceArtifact[];
}

export interface OverlayPreviewResult {
  origin: 'parsed_source_patch';
  status: 'ok' | 'rejected';
  rejectionReason?: string;
  overlayHash: string;
  baseCommitId: string;
  headCommitId: string;
  touchedFiles: string[];
  patchText: string;
  beforeReport: DiffReport;
  afterReport?: DiffReport;
  afterFlagshipReview?: FlagshipReviewReport;
  clearedFindings: RuleFinding[];
  introducedFindings: RuleFinding[];
  newCyclesIntroduced: string[][];
  staleEvidenceFiles: string[];
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

function normalizeEditPath(raw: string): string {
  const clean = raw.replace(/\\/g, '/').replace(/^[ab]\//, '').replace(/^\/+/, '');
  if (!clean || clean.includes('..') || path.isAbsolute(raw)) {
    throw new Error(`Patch path '${raw}' escapes repository boundary or is invalid.`);
  }
  if (PROTECTED_POLICY_PATHS.has(clean)) {
    throw new Error(
      `Overlay patch cannot modify protected policy/governance file '${clean}'.`,
    );
  }
  const ex = classifyPathExclusion(clean);
  if (ex.excluded) {
    throw new Error(`Overlay path '${clean}' is excluded (${ex.reason}): ${ex.detail}`);
  }
  if (!isSupportedSourcePath(clean) && !isResolverConfigPath(clean)) {
    throw new Error(`Overlay path '${clean}' is outside supported source/config inputs.`);
  }
  return clean;
}

export function applyUnifiedDiffStrict(
  diffText: string,
  originalFiles: Map<string, string>,
): Array<{ path: string; content: string }> {
  if (Buffer.byteLength(diffText, 'utf8') > MAX_OVERLAY_PATCH_BYTES) {
    throw new Error(`Unified diff exceeds max limit (${MAX_OVERLAY_PATCH_BYTES} bytes).`);
  }

  const lines = diffText.split(/\r?\n/);
  const edits: Array<{ path: string; content: string }> = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.startsWith('--- ')) {
      i++;
      continue;
    }
    const next = lines[i + 1];
    if (!next || !next.startsWith('+++ ')) {
      throw new Error(`Malformed unified diff header near line ${i + 1}.`);
    }
    const rawTarget = next.slice(4).trim().split('\t')[0];
    const cleanTarget = normalizeEditPath(rawTarget);
    const origContent = originalFiles.get(cleanTarget);
    if (origContent === undefined) {
      throw new Error(`Patch targets '${cleanTarget}' which does not exist in pinned head snapshot.`);
    }
    const origLines = origContent.split(/\r?\n/);
    const outLines: string[] = [];
    let origCursor = 0;
    i += 2;

    let hunkCount = 0;
    while (i < lines.length && lines[i].startsWith('@@ ')) {
      hunkCount++;
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(lines[i]);
      if (!m) {
        throw new Error(`Malformed hunk header '${lines[i]}'.`);
      }
      const oldStart = Math.max(1, Number(m[1]));
      while (origCursor < oldStart - 1) {
        if (origCursor >= origLines.length) {
          throw new Error(`Patch hunk line ${oldStart} out of bounds for '${cleanTarget}'.`);
        }
        outLines.push(origLines[origCursor++]);
      }
      i++;

      while (i < lines.length && !lines[i].startsWith('@@ ') && !lines[i].startsWith('--- ') && !lines[i].startsWith('diff ')) {
        const hLine = lines[i];
        if (hLine.startsWith('\\ No newline')) {
          i++;
          continue;
        }
        if (hLine === '' && i === lines.length - 1) {
          i++;
          break;
        }
        const prefix = hLine[0];
        const body = hLine.slice(1);
        if (prefix === ' ') {
          if (origLines[origCursor] !== body) {
            throw new Error(
              `Mismatched patch context in '${cleanTarget}' at line ${origCursor + 1}: expected '${origLines[origCursor] ?? '<EOF>'}', patch had '${body}'.`,
            );
          }
          outLines.push(origLines[origCursor++]);
        } else if (prefix === '-') {
          if (origLines[origCursor] !== body) {
            throw new Error(
              `Mismatched patch removal in '${cleanTarget}' at line ${origCursor + 1}: expected '${origLines[origCursor] ?? '<EOF>'}', patch had '${body}'.`,
            );
          }
          origCursor++;
        } else if (prefix === '+') {
          outLines.push(body);
        } else {
          throw new Error(`Unexpected diff hunk line '${hLine}' in '${cleanTarget}'.`);
        }
        i++;
      }
    }

    if (hunkCount === 0) {
      throw new Error(`No diff hunks found for '${cleanTarget}'.`);
    }
    while (origCursor < origLines.length) {
      outLines.push(origLines[origCursor++]);
    }
    edits.push({ path: cleanTarget, content: outLines.join('\n') });
  }

  if (edits.length === 0) {
    throw new Error('No file patches found in unified diff input.');
  }
  return edits;
}

export function buildUnifiedDiffText(
  edits: Array<{ path: string; before: string; after: string }>,
): string {
  const chunks: string[] = [];
  for (const e of edits) {
    const bLines = e.before.split(/\r?\n/);
    const aLines = e.after.split(/\r?\n/);
    chunks.push(`--- a/${e.path}`);
    chunks.push(`+++ b/${e.path}`);
    chunks.push(`@@ -1,${bLines.length} +1,${aLines.length} @@`);
    for (const ln of bLines) chunks.push(`-${ln}`);
    for (const ln of aLines) chunks.push(`+${ln}`);
  }
  return chunks.join('\n') + '\n';
}

export function runSourcePatchOverlay(req: OverlayRequest): OverlayPreviewResult {
  const absRepo = path.resolve(req.repoPath);
  const baseSnap = loadGitSnapshot(absRepo, req.baseRef);
  const headSnap = loadGitSnapshot(absRepo, req.headRef);
  const policySnap =
    req.policyRef && req.policyRef !== req.baseRef
      ? loadGitSnapshot(absRepo, req.policyRef)
      : baseSnap;

  const beforeReport = diffPreparedSnapshots(absRepo, baseSnap, headSnap, policySnap, {
    rulesPath: req.rulesPath,
    baselinePath: req.baselinePath,
    ignorePath: req.ignorePath,
    policyRef: req.policyRef,
    enforce: req.enforce,
  });

  const headFileMap = new Map<string, string>();
  for (const sf of headSnap.sourceFiles) headFileMap.set(sf.path, sf.content);
  for (const [k, v] of headSnap.configFiles.entries()) headFileMap.set(k, v);

  let resolvedEdits: OverlayInlineEdit[] = [];
  try {
    if (req.unifiedDiff) {
      resolvedEdits = applyUnifiedDiffStrict(req.unifiedDiff, headFileMap);
    } else if (req.inlineEdits && req.inlineEdits.length > 0) {
      for (const ed of req.inlineEdits) {
        if (Buffer.byteLength(ed.content, 'utf8') > MAX_OVERLAY_PATCH_BYTES) {
          throw new Error(`Inline edit for '${ed.path}' exceeds max size limit.`);
        }
        const clean = normalizeEditPath(ed.path);
        resolvedEdits.push({ path: clean, content: ed.content });
      }
    } else {
      throw new Error('Overlay requires either inlineEdits or unifiedDiff.');
    }
  } catch (err) {
    return {
      origin: 'parsed_source_patch',
      status: 'rejected',
      rejectionReason: (err as Error).message,
      overlayHash: sha256(req.unifiedDiff ?? JSON.stringify(req.inlineEdits ?? [])),
      baseCommitId: baseSnap.commitId,
      headCommitId: headSnap.commitId,
      touchedFiles: [],
      patchText: req.unifiedDiff ?? '',
      beforeReport,
      clearedFindings: [],
      introducedFindings: [],
      newCyclesIntroduced: [],
      staleEvidenceFiles: [],
    };
  }

  const touchedFiles = resolvedEdits.map((e) => e.path).sort();
  const patchDiffInputs = resolvedEdits.map((ed) => ({
    path: ed.path,
    before: headFileMap.get(ed.path) ?? '',
    after: ed.content,
  }));
  const patchText = req.unifiedDiff ?? buildUnifiedDiffText(patchDiffInputs);
  const overlayHash = sha256(patchText);

  // Clone headSnap ephemerally with patched contents (keep working tree untouched!)
  const editMap = new Map(resolvedEdits.map((e) => [e.path, e.content]));
  const nextSourceFiles = headSnap.sourceFiles.map((f) =>
    editMap.has(f.path) ? { path: f.path, content: editMap.get(f.path)! } : f,
  );
  for (const [p, c] of editMap.entries()) {
    if (!isResolverConfigPath(p) && !headSnap.sourceFiles.some((f) => f.path === p)) {
      nextSourceFiles.push({ path: p, content: c });
    }
  }
  const nextConfigFiles = new Map(headSnap.configFiles);
  for (const [p, c] of editMap.entries()) {
    if (isResolverConfigPath(p)) {
      nextConfigFiles.set(p, c);
    }
  }

  const overlaySnap: GitSnapshotData = {
    ...headSnap,
    commitId: `overlay:${overlayHash.slice(0, 12)}`,
    refName: `${headSnap.refName}+overlay`,
    sourceFiles: nextSourceFiles,
    configFiles: nextConfigFiles,
  };

  const afterReport = diffPreparedSnapshots(null, baseSnap, overlaySnap, policySnap, {
    rulesPath: req.rulesPath,
    baselinePath: req.baselinePath,
    ignorePath: req.ignorePath,
    policyRef: req.policyRef,
    enforce: req.enforce,
  });

  // Any prior CI test evidence referencing patched files becomes stale on overlay
  const staleEvidenceFiles = touchedFiles.filter((f) =>
    (req.evidenceArtifacts ?? []).some((art) => Boolean(art.fileHashes[f])),
  );
  const afterFlagshipReview = buildFlagshipReview(afterReport, []);

  const beforeActive = new Map(
    beforeReport.findings
      .filter((f) => f.status !== 'resolved')
      .map((f) => [f.fingerprint, f]),
  );
  const afterActive = new Map(
    afterReport.findings
      .filter((f) => f.status !== 'resolved')
      .map((f) => [f.fingerprint, f]),
  );

  const clearedFindings = Array.from(beforeActive.values()).filter(
    (f) => !afterActive.has(f.fingerprint),
  );
  const introducedFindings = Array.from(afterActive.values()).filter(
    (f) => !beforeActive.has(f.fingerprint),
  );
  const newCyclesIntroduced = afterReport.cycleDiffs
    .filter((c) => c.classification === 'new' || c.classification === 'expanded')
    .map((c) => c.witnessPath);

  return {
    origin: 'parsed_source_patch',
    status: 'ok',
    overlayHash,
    baseCommitId: baseSnap.commitId,
    headCommitId: headSnap.commitId,
    touchedFiles,
    patchText,
    beforeReport,
    afterReport,
    afterFlagshipReview,
    clearedFindings,
    introducedFindings,
    newCyclesIntroduced,
    staleEvidenceFiles,
  };
}
