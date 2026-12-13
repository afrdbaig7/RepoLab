import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { renderDiffMermaid, renderDiffPng, renderStandaloneHtml } from './export.js';
import type { CiTestEvidenceArtifact, FlagshipReviewReport } from './flagship-review.js';
import { resolveViewerDistDir } from './server.js';
import type { DiffReport } from './types.js';
import { readFileSync } from 'node:fs';

export interface BundleArtifactEntry {
  filename: string;
  sha256: string;
  bytes: number;
  kind: string;
  origin: 'static_analyzer' | 'imported_ci_evidence' | 'viewer' | 'manifest';
}

export interface EvidenceBundleManifest {
  schemaVersion: 'repolab.evidence-bundle.v1';
  createdAt: string;
  analyzerVersion: string;
  baseCommitId: string;
  headCommitId: string;
  policyRevision: string | null;
  policyFingerprint: string;
  completeness: string;
  sourceMinimized: boolean;
  reproduceCommand: string;
  ciEvidenceReimportNote: string;
  secretScanPassed: boolean;
  secretScanWarnings: string[];
  artifacts: BundleArtifactEntry[];
  provenanceNote: string;
}

const SECRET_LEAK_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'GitHub PAT', regex: /\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{12,}\b/ },
  { label: 'OpenAI/Anthropic Key', regex: /\b(?:sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,})\b/ },
  { label: 'Private PEM block', regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
];

export function scanPublicBundleForLeaks(texts: Array<{ name: string; content: string }>): {
  clean: boolean;
  warnings: string[];
} {
  const warnings: string[] = [];
  for (const item of texts) {
    for (const pat of SECRET_LEAK_PATTERNS) {
      if (pat.regex.test(item.content)) {
        warnings.push(`Potential ${pat.label} pattern matched inside '${item.name}'.`);
      }
    }
  }
  return { clean: warnings.length === 0, warnings };
}

function sha256(buf: Buffer | string): string {
  return createHash('sha256').update(buf).digest('hex');
}

export function createEvidenceBundle(options: {
  report: DiffReport;
  flagshipReview?: FlagshipReviewReport;
  ciEvidence?: CiTestEvidenceArtifact[];
  outDir: string;
  minimizeSource?: boolean;
  repoArg?: string;
}): EvidenceBundleManifest {
  mkdirSync(options.outDir, { recursive: true });
  const minimizeSource = Boolean(options.minimizeSource);

  const sanitizedReport: DiffReport = minimizeSource
    ? {
        ...options.report,
        sources: {}, // Source-minimized public export omits raw source bodies while preserving paths, spans, & hashes
      }
    : options.report;

  const baseShort = options.report.base.meta.commitId.slice(0, 7);
  const headShort = options.report.head.meta.commitId.slice(0, 7);
  const repoRef = options.repoArg ?? '.';
  const reproduceCommand = `repolab diff ${options.report.base.meta.commitId} ${options.report.head.meta.commitId} --repo ${repoRef} --enforce`;

  const reportJsonText = JSON.stringify(sanitizedReport, null, 2);
  const flagshipText = options.flagshipReview
    ? JSON.stringify(options.flagshipReview, null, 2)
    : null;
  const mermaidText = renderDiffMermaid(sanitizedReport);
  const pngBuf = renderDiffPng(sanitizedReport);

  const viewerDir = resolveViewerDistDir();
  const viewerTpl = readFileSync(path.join(viewerDir, 'index.html'), 'utf8');
  const htmlText = renderStandaloneHtml(sanitizedReport, viewerTpl);

  const ciSanitized = (options.ciEvidence ?? []).map((ev) => ({
    schemaVersion: ev.schemaVersion,
    commitId: ev.commitId,
    fileHashes: ev.fileHashes,
    producer: ev.producer,
    runId: ev.runId,
    collectionScope: ev.collectionScope,
    tests: ev.tests,
  }));
  const ciText = ciSanitized.length > 0 ? JSON.stringify(ciSanitized, null, 2) : null;

  const reproduceMd = [
    '# Reproduce This RepoLab Evidence Bundle',
    '',
    `- **Base Commit**: \`${options.report.base.meta.commitId}\` (\`${baseShort}\`)`,
    `- **Head Commit**: \`${options.report.head.meta.commitId}\` (\`${headShort}\`)`,
    `- **Analyzer Version**: \`${options.report.analyzerVersion}\``,
    `- **Config Fingerprint**: \`${options.report.head.meta.configFingerprint}\``,
    `- **Source Minimized**: ${minimizeSource ? 'Yes (source bodies omitted; verified spans & hashes retained)' : 'No'}`,
    '',
    '## Recreate Static Analysis',
    '',
    '```bash',
    reproduceCommand,
    '```',
    '',
    '## Re-import Sanitized CI Evidence',
    '',
    '```bash',
    ciText
      ? 'repolab review ' + options.report.base.meta.commitId + ' ' + options.report.head.meta.commitId + ' --evidence ./ci-evidence.json'
      : '# No CI test evidence artifact was bundled with this export.',
    '```',
    '',
    '## Access Boundaries',
    '',
    'Opening private source snippets or raw CI build logs requires access to the originating repository or CI system.',
  ].join('\n') + '\n';

  const filesToWrite: Array<{
    filename: string;
    content: Buffer | string;
    kind: string;
    origin: BundleArtifactEntry['origin'];
  }> = [
    { filename: 'report.json', content: reportJsonText, kind: 'diff_report', origin: 'static_analyzer' },
    { filename: 'diff.mmd', content: mermaidText, kind: 'mermaid', origin: 'static_analyzer' },
    { filename: 'diff.png', content: pngBuf, kind: 'png', origin: 'static_analyzer' },
    { filename: 'index.html', content: htmlText, kind: 'offline_viewer', origin: 'viewer' },
    { filename: 'reproduce.md', content: reproduceMd, kind: 'instructions', origin: 'static_analyzer' },
  ];

  if (flagshipText) {
    filesToWrite.push({
      filename: 'flagship-review.json',
      content: flagshipText,
      kind: 'flagship_review',
      origin: 'static_analyzer',
    });
  }
  if (ciText) {
    filesToWrite.push({
      filename: 'ci-evidence.json',
      content: ciText,
      kind: 'ci_evidence',
      origin: 'imported_ci_evidence',
    });
  }

  const leakScan = scanPublicBundleForLeaks(
    filesToWrite
      .filter((f) => typeof f.content === 'string')
      .map((f) => ({ name: f.filename, content: f.content as string })),
  );

  const artifacts: BundleArtifactEntry[] = [];
  for (const item of filesToWrite) {
    const outPath = path.join(options.outDir, item.filename);
    writeFileSync(outPath, item.content);
    const buf = typeof item.content === 'string' ? Buffer.from(item.content, 'utf8') : item.content;
    artifacts.push({
      filename: item.filename,
      sha256: sha256(buf),
      bytes: buf.length,
      kind: item.kind,
      origin: item.origin,
    });
  }

  const manifest: EvidenceBundleManifest = {
    schemaVersion: 'repolab.evidence-bundle.v1',
    createdAt: new Date().toISOString(),
    analyzerVersion: options.report.analyzerVersion,
    baseCommitId: options.report.base.meta.commitId,
    headCommitId: options.report.head.meta.commitId,
    policyRevision: options.report.policy?.policyRevision ?? null,
    policyFingerprint: options.report.policy?.policyFingerprint ?? options.report.head.meta.configFingerprint,
    completeness: options.report.completeness,
    sourceMinimized: minimizeSource,
    reproduceCommand,
    ciEvidenceReimportNote:
      'Artifact SHA-256 hashes verify file integrity; importers must verify provenance before trusting imported CI results.',
    secretScanPassed: leakScan.clean,
    secretScanWarnings: leakScan.warnings,
    artifacts,
    provenanceNote: 'Policy outcomes, static graph findings, and imported CI test evidence are labeled by origin.',
  };

  writeFileSync(path.join(options.outDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  return manifest;
}
