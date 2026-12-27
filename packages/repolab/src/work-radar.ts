import { buildContextPack, getReportSnapshot, type ContextPackManifest } from './context-pack.js';
import { loadNativeBinding } from './native.js';
import type { RepoLabReport, SourceSpan } from './types.js';

export interface WorkTask {
  id: string;
  name: string;
  objective?: string;
  files: string[];
}
export interface RadarRequest {
  tasks: WorkTask[];
  includeTypeOnly?: boolean;
}
export interface RadarPath {
  taskId: string;
  files: string[];
  truncated: boolean;
  steps: Array<{
    from: string;
    to: string;
    kinds: string[];
    span: SourceSpan | null;
    snippet: string | null;
  }>;
}
export type PairKind =
  | 'shared_file'
  | 'dependency_handoff'
  | 'shared_entry_point'
  | 'shared_consumer'
  | 'no_modeled_overlap'
  | 'unknown';
export interface TaskPair {
  leftId: string;
  rightId: string;
  kind: PairKind;
  explanation: string;
  sharedFiles: string[];
  commonConsumerCount: number;
  paths: RadarPath[];
}
export interface TaskImpact {
  task: WorkTask;
  consumerCount: number;
  consumerFiles: string[];
  entryPointCount: number;
  entryPaths: RadarPath[];
  pathsTruncated: boolean;
}
export interface RadarReport {
  schemaVersion: 'repolab.work-radar.v1';
  commitId: string;
  contentIdentity: string | null;
  analyzerVersion: string;
  configFingerprint: string;
  completeness: string;
  request: RadarRequest;
  tasks: TaskImpact[];
  pairs: TaskPair[];
  batches: string[][];
  notes: string[];
}
export interface RadarBoard {
  schemaVersion: 'repolab.task-board.v1';
  snapshot: {
    commitId: string;
    contentIdentity: string | null;
    analyzerVersion: string;
    configFingerprint: string;
  };
  request: RadarRequest;
}
export interface RadarResponse extends RadarReport {
  board: RadarBoard;
  summary: string;
  handoffs: Array<{ taskId: string; markdown: string; manifest: ContextPackManifest }>;
}
function identity(report: RadarReport): RadarBoard['snapshot'] {
  return {
    commitId: report.commitId,
    contentIdentity: report.contentIdentity,
    analyzerVersion: report.analyzerVersion,
    configFingerprint: report.configFingerprint,
  };
}
export function radarBoard(report: RadarReport): RadarBoard {
  return { schemaVersion: 'repolab.task-board.v1', snapshot: identity(report), request: report.request };
}
const line = (value: string) => value.replace(/[\r\n]/g, ' ').replace(/`/g, "'");
function pathMarkdown(path: RadarPath): string[] {
  return [
    '- ' +
      path.files.map((file) => '`' + line(file) + '`').join(' → ') +
      (path.truncated ? ' [truncated]' : ''),
    ...path.steps.map(
      (step) =>
        '  - ' +
        line(step.from) +
        ':' +
        (step.span?.startLine ?? '?') +
        ' → ' +
        line(step.to) +
        ' · ' +
        step.kinds.join(', '),
    ),
  ];
}
export function renderCoordinationBrief(report: RadarReport): string {
  const name = (id: string) => line(report.request.tasks.find((t) => t.id === id)?.name ?? id);
  return [
    '# RepoLab parallel work plan',
    '',
    '- Snapshot · ' + line(report.commitId),
    '- Content identity · ' + (report.contentIdentity ?? 'unavailable'),
    '- Analyzer · ' + report.analyzerVersion,
    '- Configuration · ' + report.configFingerprint,
    '- Completeness · ' + report.completeness,
    '- Type-only dependencies · ' + report.request.includeTypeOnly,
    '',
    '## Declared tasks',
    ...report.tasks.flatMap(({ task, consumerCount, entryPointCount }) => [
      '',
      '### ' + line(task.name),
      task.objective ?? '',
      '- Edit scope · ' + task.files.map(line).join(', '),
      '- Consumers · ' + consumerCount + ' · entry point candidates · ' + entryPointCount,
    ]),
    '',
    '## Coordination pairs',
    ...report.pairs.flatMap((pair) => [
      '',
      '### ' + name(pair.leftId) + ' × ' + name(pair.rightId),
      '- Relationship · ' + pair.kind,
      pair.explanation,
      ...(pair.sharedFiles.length ? ['- Shared edit files · ' + pair.sharedFiles.map(line).join(', ')] : []),
      ...pair.paths.flatMap(pathMarkdown),
    ]),
    '',
    '## Suggested batches',
    ...report.batches.map((ids, i) => '- Batch ' + (i + 1) + ' · ' + ids.map(name).join(', ')),
    '',
    'Batch order does not prescribe execution or merge order.',
    '',
    '## Model limits',
    ...report.notes.map((note) => '- ' + note),
    '',
  ].join('\n');
}
export function evaluateWorkRadar(report: RepoLabReport, request: RadarRequest): RadarResponse {
  const snapshot = getReportSnapshot(report);
  const native = loadNativeBinding();
  if (!native.evaluateWorkRadarJson) throw new Error('Build the updated Rust analyzer to use Work Radar.');
  const result: RadarReport = JSON.parse(
    native.evaluateWorkRadarJson(JSON.stringify(snapshot), JSON.stringify(request)),
  );
  const name = (id: string) => line(result.request.tasks.find((t) => t.id === id)?.name ?? id);
  const handoffs = result.tasks.map(({ task, entryPaths, pathsTruncated }) => {
    const context = buildContextPack(report, {
      files: task.files,
      focusFile: task.files[0],
      neighborhoodDepth: 1,
      tokenBudget: 3000,
    });
    const pairs = result.pairs.filter(
      (pair) => (pair.leftId === task.id || pair.rightId === task.id) && pair.kind !== 'no_modeled_overlap',
    );
    return {
      taskId: task.id,
      manifest: context.manifest,
      markdown: [
        '# Task brief · ' + line(task.name),
        '',
        task.objective ?? '',
        '',
        '- Snapshot · ' + snapshot.meta.commitId,
        '- Source identity · ' + (snapshot.meta.provenance?.contentIdentity ?? 'unavailable'),
        '- Declared edit scope · ' + task.files.map(line).join(', '),
        '- Dependency context below includes related files outside the declared edit scope.',
        '',
        '## Coordinate with',
        ...(pairs.length
          ? pairs.flatMap((pair) => [
              '- ' + name(pair.leftId === task.id ? pair.rightId : pair.leftId) + ' · ' + pair.explanation,
              ...pair.paths.flatMap(pathMarkdown),
              ...pair.sharedFiles.map((file) => '- Shared edit · ' + line(file)),
            ])
          : ['- No modeled coordination pair was found for the declared tasks.']),
        '',
        '## Entry point evidence',
        ...entryPaths.flatMap(pathMarkdown),
        ...(pathsTruncated ? ['- Entry path display is truncated.'] : []),
        '',
        '## Review before integration',
        '- Check compatibility with the tasks listed above.',
        '- Review changes at the affected entry points and run the repository test suite.',
        '- No tests or agents were run to produce this brief.',
        '',
        '## Source context',
        context.markdown,
      ].join('\n'),
    };
  });
  return { ...result, board: radarBoard(result), summary: renderCoordinationBrief(result), handoffs };
}
export function importRadarBoard(report: RepoLabReport, input: unknown): RadarResponse {
  const board = input as RadarBoard | null;
  if (!board || board.schemaVersion !== 'repolab.task-board.v1' || !board.snapshot || !board.request) {
    throw new Error('Expected a RepoLab task board document.');
  }
  const snapshot = getReportSnapshot(report);
  const expected = {
    commitId: snapshot.meta.commitId,
    contentIdentity: snapshot.meta.provenance?.contentIdentity ?? null,
    analyzerVersion: snapshot.meta.analyzerVersion,
    configFingerprint: snapshot.meta.configFingerprint,
  };
  for (const key of Object.keys(expected) as Array<keyof typeof expected>) {
    if (board.snapshot[key] !== expected[key])
      throw new Error('This task board belongs to a different snapshot or analyzer configuration.');
  }
  return evaluateWorkRadar(report, board.request);
}
