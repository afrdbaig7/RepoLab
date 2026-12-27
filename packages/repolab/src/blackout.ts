import { getReportSnapshot } from './context-pack.js';
import { loadNativeBinding } from './native.js';
import type { RepoLabReport, SourceSpan } from './types.js';

export type BlackoutRequest =
  | { mode: 'simulate'; origin?: string; shield?: string }
  | { mode: 'solve'; affected: string[]; clear?: string[]; inspect?: string }
  | { mode: 'drill'; seed: number; probes?: string[]; guess?: string; reveal?: boolean };

export interface WaveNode {
  file: string;
  hop: number;
  entry: boolean;
  via: string | null;
  span: SourceSpan | null;
  kind: string | null;
}
export interface Simulation {
  origin: string;
  shield: string | null;
  saved: string[];
  wave: WaveNode[];
}
export interface Diagnosis {
  affected: string[];
  clear: string[];
  candidates: string[];
  nextProbe: { file: string; ifAffected: number; ifClear: number } | null;
}
export interface BlackoutReport {
  schemaVersion: 'repolab.blackout.v1';
  commitId: string;
  contentIdentity: string | null;
  analyzerVersion: string;
  configFingerprint: string;
  incomplete: boolean;
  simulation: Simulation | null;
  fallbacks: Array<{ file: string; savedEntries: number; savedFiles: number; span: SourceSpan | null }>;
  diagnosis: Diagnosis | null;
  verdict: 'open' | 'miss' | 'equivalent' | 'solved' | 'revealed' | null;
}

export function evaluateBlackout(report: RepoLabReport, request: BlackoutRequest): BlackoutReport {
  const native = loadNativeBinding();
  if (!native.evaluateBlackoutJson) throw new Error('Rebuild the Rust analyzer to use Blackout.');
  return JSON.parse(
    native.evaluateBlackoutJson(JSON.stringify(getReportSnapshot(report)), JSON.stringify(request)),
  );
}

function literal(value: string) {
  return '`' + value.replace(/[\r\n`]/g, ' ') + '`';
}
export function renderBlackoutBrief(report: BlackoutReport): string {
  const { diagnosis, simulation, verdict } = report;
  const lines = [
    '# RepoLab Blackout',
    '',
    'A single-file simulation over static imports. No code or tests ran. A file is affected if it reaches the origin through non-type imports.',
    report.incomplete
      ? '**Incomplete graph. Missing paths make exclusions uncertain.**'
      : 'Results cover the analyzed graph only.',
    '',
    '- Revision · ' + literal(report.commitId),
    '- Content · ' + literal(report.contentIdentity ?? 'unavailable'),
    '- Analyzer · ' + literal(report.analyzerVersion),
    '- Configuration · ' + literal(report.configFingerprint),
  ];
  if (verdict) lines.push('- Mystery · ' + verdict);
  if (report.fallbacks.length) {
    lines.push(
      '',
      '## Single fallback options',
      'Each option is modeled independently against the original failure.',
      ...report.fallbacks.map(
        (option) =>
          '- ' +
          literal(option.file + (option.span ? ':' + option.span.startLine : '')) +
          ' · entry candidates protected · ' +
          option.savedEntries +
          ' · files protected · ' +
          option.savedFiles,
      ),
    );
  }
  if (diagnosis) {
    const probe = diagnosis.nextProbe;
    lines.push(
      '',
      '## Observations',
      '- Affected · ' + diagnosis.affected.map(literal).join(', '),
      '- Clear · ' + (diagnosis.clear.map(literal).join(', ') || 'none'),
      '- Matching origins · ' + (diagnosis.candidates.map(literal).join(', ') || 'none'),
    );
    if (probe && (!verdict || ['open', 'miss'].includes(verdict))) {
      lines.push(
        '- Check ' +
          literal(probe.file) +
          ' next. ' +
          probe.ifAffected +
          ' candidates if affected, ' +
          probe.ifClear +
          ' if clear.',
      );
    }
  }
  if (simulation) {
    lines.push('', '## Simulated origin · ' + literal(simulation.origin));
    if (simulation.shield) {
      lines.push(
        '- Fallback at ' + literal(simulation.shield),
        '- Outside the new wave · ' + simulation.saved.map(literal).join(', '),
      );
    }
    lines.push(
      '',
      'Each step points to an import on one shortest path to the origin.',
      '',
      ...simulation.wave.map(
        (node) =>
          '- Hop ' +
          node.hop +
          ' · ' +
          literal(node.file + (node.span ? ':' + node.span.startLine : '')) +
          (node.via
            ? ' → ' + literal(node.via) + ' (' + (node.kind ?? 'span unavailable') + ')'
            : ' · origin') +
          (node.entry ? ' · entry point candidate' : ''),
      ),
    );
  }
  return lines.join('\n') + '\n';
}
