import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { diffPreparedSnapshots } from './analyze.js';
import type { FlagshipReviewReport } from './flagship-review.js';
import { loadGitSnapshot } from './git.js';
import type { DiffReport } from './types.js';

export interface RevisionTransition {
  commitId: string;
  refName: string;
  status: 'analyzed' | 'skipped' | 'inconclusive';
  completeness: string;
  firstAppearedEdges: string[];
  firstAppearedCycles: string[];
  firstAppearedFindings: string[];
  notes: string[];
}

export interface RevisionTimelineReport {
  schemaVersion: 'repolab.timeline.v1';
  repositoryName: string;
  revisions: RevisionTransition[];
  stableNodeOrder: string[];
}

export function buildRevisionTimeline(options: {
  repoPath: string;
  refs: string[];
  rulesPath?: string;
}): RevisionTimelineReport {
  const seenEdges = new Set<string>();
  const seenCycles = new Set<string>();
  const seenFindings = new Set<string>();
  const allNodes = new Set<string>();
  const transitions: RevisionTransition[] = [];
  let repositoryName = 'repo';

  for (let i = 0; i < options.refs.length; i++) {
    const ref = options.refs[i];
    try {
      const snap = loadGitSnapshot(options.repoPath, ref);
      repositoryName = snap.repositoryName;
      const baseSnap = i > 0 ? loadGitSnapshot(options.repoPath, options.refs[i - 1]) : snap;
      const diff = diffPreparedSnapshots(options.repoPath, baseSnap, snap, baseSnap, {
        rulesPath: options.rulesPath,
        enforce: false,
      });

      for (const m of diff.head.modules) allNodes.add(m.id);

      const firstEdges: string[] = [];
      for (const e of diff.head.edges) {
        const key = `${e.from}->${e.to}`;
        if (!seenEdges.has(key)) {
          seenEdges.add(key);
          if (i > 0 || options.refs.length === 1) firstEdges.push(key);
        }
      }

      const firstCycles: string[] = [];
      for (const c of diff.head.cycles) {
        const key = c.witnessPath.join('->');
        if (!seenCycles.has(key)) {
          seenCycles.add(key);
          if (i > 0 || options.refs.length === 1) firstCycles.push(key);
        }
      }

      const firstFindings: string[] = [];
      for (const f of diff.findings) {
        if (f.status === 'resolved') continue;
        if (!seenFindings.has(f.fingerprint)) {
          seenFindings.add(f.fingerprint);
          firstFindings.push(`${f.ruleId}: ${f.shortWhy}`);
        }
      }

      const isInconclusive = diff.completeness !== 'complete';
      transitions.push({
        commitId: snap.commitId,
        refName: ref,
        status: isInconclusive ? 'inconclusive' : 'analyzed',
        completeness: diff.completeness,
        firstAppearedEdges: firstEdges.sort(),
        firstAppearedCycles: firstCycles.sort(),
        firstAppearedFindings: firstFindings.sort(),
        notes: diff.completenessNotes,
      });
    } catch (err) {
      transitions.push({
        commitId: 'unknown',
        refName: ref,
        status: 'skipped',
        completeness: 'incomplete',
        firstAppearedEdges: [],
        firstAppearedCycles: [],
        firstAppearedFindings: [],
        notes: [(err as Error).message],
      });
    }
  }

  return {
    schemaVersion: 'repolab.timeline.v1',
    repositoryName,
    revisions: transitions,
    stableNodeOrder: Array.from(allNodes).sort(),
  };
}

export const AGENT_MAP_START = '<!-- REPOLAB:AGENT-CONTEXT:START -->';
export const AGENT_MAP_END = '<!-- REPOLAB:AGENT-CONTEXT:END -->';

export function renderAgentContextMarkdown(options: {
  diffReport: DiffReport;
  flagshipReview?: FlagshipReviewReport;
  targetFormat?: 'AGENTS.md' | 'CLAUDE.md';
}): string {
  const { diffReport, flagshipReview } = options;
  const activeConfirmed = diffReport.findings.filter(
    (f) => f.status !== 'resolved' && f.origin === 'approved_rule' && f.disposition === 'none',
  );
  const exceptions = diffReport.findings.filter(
    (f) => f.disposition === 'ignored' || f.disposition === 'baselined',
  );

  const lines: string[] = [
    `## RepoLab Scoped Architecture Context (${diffReport.head.meta.commitId.slice(0, 7)})`,
    '',
    `> Source: pinned diff \`${diffReport.base.meta.commitId.slice(0, 7)}..${diffReport.head.meta.commitId.slice(0, 7)}\` (hypothetical overlay edits excluded).`,
    '',
    '### Confirmed Violations',
    ...(activeConfirmed.length > 0
      ? activeConfirmed.map(
          (f) => `- **${f.ruleId}** (${f.severity}): ${f.shortWhy} — at \`${f.sourceRefs[0]?.file ?? ''}:${f.sourceRefs[0]?.span?.startLine ?? 1}\``,
        )
      : ['- None in approved policy rules.']),
    '',
    '### Approved Exceptions & Baselines',
    ...(exceptions.length > 0
      ? exceptions.map((f) => `- [${f.disposition}] **${f.ruleId}**: ${f.shortWhy}`)
      : ['- None.']),
  ];

  if (flagshipReview) {
    lines.push('', '### Entry-Point Witnesses & Test Evidence Gaps');
    if (flagshipReview.entryPointImpacts.length === 0) {
      lines.push('- No impacted entry-point paths detected.');
    } else {
      for (const imp of flagshipReview.entryPointImpacts) {
        lines.push(
          `- \`${imp.entryPoint}\` -> \`${imp.changedModule}\` (${imp.changeKind}) | path: \`${imp.witnessPath.join(' -> ')}\` | test evidence: \`${imp.evidenceState}\``,
        );
      }
    }
  }

  return `${AGENT_MAP_START}\n${lines.join('\n')}\n${AGENT_MAP_END}`;
}

export function updateAgentContextFile(options: {
  targetFile: string;
  diffReport: DiffReport;
  flagshipReview?: FlagshipReviewReport;
  write?: boolean;
}): { content: string; changed: boolean } {
  const block = renderAgentContextMarkdown({
    diffReport: options.diffReport,
    flagshipReview: options.flagshipReview,
  });

  const existing = existsSync(options.targetFile)
    ? readFileSync(options.targetFile, 'utf8')
    : '# Agent Repository Guide\n\n';

  const startIdx = existing.indexOf(AGENT_MAP_START);
  const endIdx = existing.indexOf(AGENT_MAP_END);
  let nextContent: string;

  if (startIdx >= 0 && endIdx > startIdx) {
    nextContent =
      existing.slice(0, startIdx) + block + existing.slice(endIdx + AGENT_MAP_END.length);
  } else {
    const sep = existing.endsWith('\n') ? '\n' : '\n\n';
    nextContent = `${existing}${sep}${block}\n`;
  }

  const changed = nextContent !== existing;
  if (options.write && changed) {
    writeFileSync(options.targetFile, nextContent, 'utf8');
  }
  return { content: nextContent, changed };
}

export function checkAgentContextDrift(options: {
  targetFile: string;
  diffReport: DiffReport;
  flagshipReview?: FlagshipReviewReport;
}): { inSync: boolean; reason: string } {
  if (!existsSync(options.targetFile)) {
    return { inSync: false, reason: `Target file '${options.targetFile}' does not exist.` };
  }
  const existing = readFileSync(options.targetFile, 'utf8');
  const startIdx = existing.indexOf(AGENT_MAP_START);
  const endIdx = existing.indexOf(AGENT_MAP_END);
  if (startIdx === -1 || endIdx <= startIdx) {
    return { inSync: false, reason: 'Missing RepoLab agent context markers in target file.' };
  }
  const expected = renderAgentContextMarkdown({
    diffReport: options.diffReport,
    flagshipReview: options.flagshipReview,
  });
  const actual = existing.slice(startIdx, endIdx + AGENT_MAP_END.length);
  if (actual === expected) {
    return { inSync: true, reason: 'Agent context block matches pinned snapshot cleanly.' };
  }
  return {
    inSync: false,
    reason: 'Agent context block drifted from the current pinned revision.',
  };
}
