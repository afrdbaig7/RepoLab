import { getReportSnapshot } from './context-pack.js';
import { loadNativeBinding } from './native.js';
import type { RepoLabReport, SourceSpan } from './types.js';

export interface ChangePlan {
  name: string;
  rationale?: string;
  removeEdgeIds?: string[];
  addEdges?: Array<{ from: string; to: string }>;
}
export interface LabRequest {
  focusFile: string;
  boundaryFile?: string | null;
  includeTypeOnly?: boolean;
  plans?: ChangePlan[];
}
export interface LabPath {
  file: string;
  reason: string;
  files: string[];
  truncated: boolean;
  steps: Array<{
    from: string;
    to: string;
    origin: 'snapshot' | 'proposed';
    kinds: string[];
    span: SourceSpan | null;
    snippet: string | null;
  }>;
}
export interface LabOutcome {
  edgeCount: number;
  affectedCount: number;
  affectedFiles: string[];
  witnesses: LabPath[];
  entryPointCount: number;
  entryPoints: LabPath[];
  pathsTruncated: boolean;
  cycleGroups: string[][];
  isolation: null | {
    status: 'reachable' | 'no_path_in_analyzed_graph' | 'unknown';
    path: LabPath | null;
  };
}
export interface LabReport {
  schemaVersion: 'repolab.change-lab.v1';
  origin: 'graph_simulation';
  commitId: string;
  contentIdentity: string | null;
  configFingerprint: string;
  analyzerVersion: string;
  completeness: string;
  request: LabRequest;
  baseline: LabOutcome;
  plans: Array<{
    plan: ChangePlan;
    outcome: LabOutcome;
    newlyAffectedFiles: string[];
    noLongerAffectedFiles: string[];
    introducedCycleGroups: string[][];
    resolvedCycleGroups: string[][];
    touchedFiles: string[];
  }>;
  notes: string[];
}
export interface PlanDocument {
  schemaVersion: 'repolab.change-plan.v1';
  snapshot: {
    commitId: string;
    contentIdentity: string | null;
    configFingerprint: string;
    analyzerVersion: string;
  };
  request: LabRequest;
}

export function evaluateChangeLab(report: RepoLabReport, request: LabRequest): LabReport {
  const binding = loadNativeBinding();
  if (typeof binding.evaluateChangeLabJson !== 'function') {
    throw new Error('Build the updated analyzer with npm run build:native to use Change Lab.');
  }
  return JSON.parse(
    binding.evaluateChangeLabJson(JSON.stringify(getReportSnapshot(report)), JSON.stringify(request)),
  );
}

export function planDocument(report: LabReport): PlanDocument {
  return {
    schemaVersion: 'repolab.change-plan.v1',
    snapshot: {
      commitId: report.commitId,
      contentIdentity: report.contentIdentity,
      configFingerprint: report.configFingerprint,
      analyzerVersion: report.analyzerVersion,
    },
    request: report.request,
  };
}

export function importChangePlan(report: RepoLabReport, data: unknown): LabReport {
  if (!data || typeof data !== 'object') throw new Error('Expected a Change Lab plan document.');
  const document = data as PlanDocument;
  const snapshot = getReportSnapshot(report);
  if (document.schemaVersion !== 'repolab.change-plan.v1' || !document.snapshot || !document.request) {
    throw new Error('Unsupported or incomplete plan document.');
  }
  const expected = {
    commitId: snapshot.meta.commitId,
    contentIdentity: snapshot.meta.provenance?.contentIdentity ?? null,
    configFingerprint: snapshot.meta.configFingerprint,
    analyzerVersion: snapshot.meta.analyzerVersion,
  };
  for (const key of Object.keys(expected) as Array<keyof typeof expected>) {
    if (document.snapshot[key] !== expected[key])
      throw new Error(
        'This plan belongs to a different snapshot or analyzer configuration. Rebuild it against the current snapshot.',
      );
  }
  return evaluateChangeLab(report, document.request);
}

export function renderChangeBrief(report: LabReport): string {
  const safe = (text: string) => text.replace(/[\r\n]/g, ' ').replace(/`/g, "'");
  const pathLines = (path: LabPath) => [
    '- ' +
      path.files.map((f) => '`' + safe(f) + '`').join(' → ') +
      (path.truncated ? ' [path truncated]' : ''),
    ...path.steps.map((s) =>
      s.origin === 'snapshot'
        ? '  - ' +
          safe(s.from) +
          ':' +
          (s.span?.startLine ?? '?') +
          ' → ' +
          safe(s.to) +
          ' · ' +
          s.kinds.join(', ')
        : '  - Proposed connection · ' + safe(s.from) + ' → ' + safe(s.to) + ' · no source line',
    ),
  ];
  const metrics = (outcome: LabOutcome) => [
    '- Dependent files · ' + outcome.affectedCount,
    '- Entry point candidates · ' + outcome.entryPointCount,
    '- Cycle groups · ' + outcome.cycleGroups.length,
    '- Isolation check · ' + (outcome.isolation?.status ?? 'not requested'),
  ];
  return [
    '# RepoLab change decision',
    '',
    '- Source revision · ' + safe(report.commitId),
    '- Content identity · ' + (report.contentIdentity ?? 'unavailable'),
    '- Configuration · ' + safe(report.configFingerprint),
    '- Analyzer · ' + safe(report.analyzerVersion),
    '- Focus · ' + safe(report.request.focusFile),
    '- Boundary · ' + safe(report.request.boundaryFile ?? 'none'),
    '- Include type-only dependencies · ' + Boolean(report.request.includeTypeOnly),
    '- Analysis completeness · ' + safe(report.completeness),
    '',
    '## Existing snapshot',
    ...metrics(report.baseline),
    ...report.baseline.entryPoints.flatMap(pathLines),
    ...(report.baseline.isolation?.path ? pathLines(report.baseline.isolation.path) : []),
    ...report.plans.flatMap(
      ({
        plan,
        outcome,
        newlyAffectedFiles,
        noLongerAffectedFiles,
        introducedCycleGroups,
        resolvedCycleGroups,
        touchedFiles,
      }) => [
        '',
        '## ' + safe(plan.name),
        '',
        plan.rationale ?? '',
        ...metrics(outcome),
        '- Files needing dependency edits · ' + touchedFiles.map(safe).join(', '),
        '- Newly dependent · ' + (newlyAffectedFiles.map(safe).join(', ') || 'none'),
        '- No longer dependent · ' + (noLongerAffectedFiles.map(safe).join(', ') || 'none'),
        '- New or changed cycle groups · ' +
          (introducedCycleGroups.map((group) => group.map(safe).join(' ↔ ')).join(' | ') || 'none'),
        '- Removed or changed cycle groups · ' +
          (resolvedCycleGroups.map((group) => group.map(safe).join(' ↔ ')).join(' | ') || 'none'),
        '### Planned dependency edits',
        ...(plan.removeEdgeIds ?? []).map((id) => '- Remove dependency ID `' + safe(id) + '`'),
        ...(plan.addEdges ?? []).map((edge) => '- Propose ' + safe(edge.from) + ' → ' + safe(edge.to)),
        '### Supporting paths',
        ...outcome.entryPoints.flatMap(pathLines),
        ...(outcome.isolation?.path ? pathLines(outcome.isolation.path) : []),
        ...(outcome.pathsTruncated
          ? ['- Witness display is bounded. Full affected-file IDs are in the JSON report.']
          : []),
      ],
    ),
    '',
    '## Model limits',
    ...report.notes.map((note) => '- ' + note),
    '',
    '## Before applying a plan',
    '- Review the proposed import changes and preserve required behavior.',
    '- Apply a source patch, re-analyze it, and run the repository test suite.',
    '',
  ].join('\n');
}
