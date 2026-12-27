import { createRequire } from 'node:module';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FileExtraction } from './types.js';

export interface NativeBinding {
  evaluateBlackoutJson(snapshotJson: string, requestJson: string): string;
  evaluateWorkRadarJson(snapshotJson: string, requestJson: string): string;
  evaluateChangeLabJson(snapshotJson: string, requestJson: string): string;
  engineVersion(): string;
  extractImports(files: Array<{ path: string; content: string }>): FileExtraction[];
  buildSnapshotGraphJson(
    metaJson: string,
    extractions: FileExtraction[],
    resolutionsJson: string,
    excludedJson: string,
  ): string;
  diffSnapshotsJson(
    baseGraphJson: string,
    headGraphJson: string,
    rulesJson: string,
    renamesJson: string,
    ambiguousRenamesJson: string,
    sourcesJson: string,
  ): string;
  diffSnapshotsWithPolicyJson(
    baseGraphJson: string,
    headGraphJson: string,
    rulesJson: string,
    renamesJson: string,
    ambiguousRenamesJson: string,
    sourcesJson: string,
    policyOptionsJson: string,
  ): string;
  generateBaselineJson(
    snapshotGraphJson: string,
    rulesJson: string,
    policyFingerprint: string,
    generatedAt: string,
  ): string;
  suggestCandidateRulesJson(
    snapshotGraphJson: string,
    existingRulesJson: string,
  ): string;
}

let cachedBinding: NativeBinding | null = null;

export function loadNativeBinding(): NativeBinding {
  if (cachedBinding) {
    return cachedBinding;
  }

  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(here, '..', 'native', 'index.cjs'),
    path.resolve(here, '..', 'native', 'index.js'),
    path.resolve(here, '..', '..', 'native', 'index.cjs'),
  ];

  const require = createRequire(import.meta.url);
  const errors: string[] = [];

  for (const candidate of candidates) {
    if (!existsSync(candidate)) {
      continue;
    }
    try {
      const mod = require(candidate) as NativeBinding;
      if (typeof mod.extractImports !== 'function') {
        errors.push(`${candidate}: missing expected native exports`);
        continue;
      }
      cachedBinding = mod;
      return mod;
    } catch (err) {
      errors.push(`${candidate}: ${(err as Error).message}`);
    }
  }

  throw new Error(
    [
      `RepoLab native Rust addon (repolab-node) could not be loaded for ${process.platform}/${process.arch} (Node ${process.version}).`,
      errors.length > 0 ? `Load errors:\n  - ${errors.join('\n  - ')}` : `No native addon found in: ${candidates.join(', ')}`,
      `To build from source, install the Rust toolchain and run: npm run build:native`,
    ].join('\n'),
  );
}
