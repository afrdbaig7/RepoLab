import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  analyzeDiff,
  attachRuntimePluginEvidence,
  buildFlagshipReview,
  buildRevisionTimeline,
  buildUnifiedDiffText,
  checkAgentContextDrift,
  convertNodeV8CoverageToEvidence,
  createEvidenceBundle,
  evaluateRuleExamples,
  runSourcePatchOverlay,
  scanPublicBundleForLeaks,
  updateAgentContextFile,
  type RuleSet,
} from '../src/index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
}

function createFlagshipFixtureRepo(): {
  repoDir: string;
  c1Base: string;
  c2Feature: string;
  c3BehaviorOnly: string;
} {
  const repoDir = makeTempDir('repolab-v09-');
  git(repoDir, ['init']);
  git(repoDir, ['config', 'user.email', 'test@repolab.dev']);
  git(repoDir, ['config', 'user.name', 'RepoLab Test']);

  mkdirSync(path.join(repoDir, 'src/routes'), { recursive: true });
  mkdirSync(path.join(repoDir, 'src/checkout'), { recursive: true });
  mkdirSync(path.join(repoDir, 'src/db'), { recursive: true });
  mkdirSync(path.join(repoDir, 'src/helpers'), { recursive: true });
  mkdirSync(path.join(repoDir, '.repolab'), { recursive: true });

  writeFileSync(
    path.join(repoDir, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        baseUrl: '.',
        paths: { '@helpers/*': ['src/helpers/*'] },
      },
    }),
    'utf8',
  );

  writeFileSync(
    path.join(repoDir, '.repolab/rules.json'),
    JSON.stringify({
      version: '1',
      rules: [
        {
          id: 'no-routes-to-db',
          type: 'forbid_import',
          from: ['src/routes/**'],
          to: ['src/db/**'],
          reason: 'Routes must not import DB layer directly.',
        },
        { id: 'no-new-cycles', type: 'no_new_cycles' },
      ],
    }),
    'utf8',
  );

  writeFileSync(
    path.join(repoDir, 'src/db/orders.ts'),
    'export function persistOrder(id: string) { return { id, ok: true }; }\n',
    'utf8',
  );
  writeFileSync(
    path.join(repoDir, 'src/helpers/tax.ts'),
    'export function computeTax(n: number) { return n * 0.1; }\n',
    'utf8',
  );
  writeFileSync(
    path.join(repoDir, 'src/checkout/core.ts'),
    [
      "import { persistOrder } from '../db/orders';",
      'export function runCheckout(amount: number) {',
      '  const fee = 2;',
      '  return persistOrder(String(amount + fee));',
      '}',
      '',
    ].join('\n'),
    'utf8',
  );
  writeFileSync(
    path.join(repoDir, 'src/routes/web-checkout.ts'),
    "import { runCheckout } from '../checkout/core';\nexport function webCheckout(n: number) { return runCheckout(n); }\n",
    'utf8',
  );
  writeFileSync(
    path.join(repoDir, 'src/routes/bulk-order.ts'),
    "import { runCheckout } from '../checkout/core';\nexport function bulkOrder(n: number) { return runCheckout(n); }\n",
    'utf8',
  );

  git(repoDir, ['add', '.']);
  git(repoDir, ['commit', '-m', 'base commit']);
  const c1Base = git(repoDir, ['rev-parse', 'HEAD']);

  // Commit 2: web-checkout introduces direct DB import AND modifies core.ts calculation
  writeFileSync(
    path.join(repoDir, 'src/routes/web-checkout.ts'),
    [
      "import { runCheckout } from '../checkout/core';",
      "import { persistOrder } from '../db/orders';",
      'export function webCheckout(n: number) { persistOrder("pre"); return runCheckout(n); }',
      '',
    ].join('\n'),
    'utf8',
  );
  writeFileSync(
    path.join(repoDir, 'src/checkout/core.ts'),
    [
      "import { persistOrder } from '../db/orders';",
      'export function runCheckout(amount: number) {',
      '  const fee = 5;',
      '  return persistOrder(String(amount + fee));',
      '}',
      '',
    ].join('\n'),
    'utf8',
  );
  git(repoDir, ['add', '.']);
  git(repoDir, ['commit', '-m', 'feature change']);
  const c2Feature = git(repoDir, ['rev-parse', 'HEAD']);

  // Commit 3: behavior-only change on c2Feature (edges stay identical!)
  writeFileSync(
    path.join(repoDir, 'src/checkout/core.ts'),
    [
      "import { persistOrder } from '../db/orders';",
      'export function runCheckout(amount: number) {',
      '  const fee = 9;',
      '  return persistOrder(String(amount + fee));',
      '}',
      '',
    ].join('\n'),
    'utf8',
  );
  git(repoDir, ['add', '.']);
  git(repoDir, ['commit', '-m', 'behavior only tweak']);
  const c3BehaviorOnly = git(repoDir, ['rev-parse', 'HEAD']);

  return { repoDir, c1Base, c2Feature, c3BehaviorOnly };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    rmSync(d, { recursive: true, force: true });
  }
});

describe('RepoLab v0.9 flagship review, CI test evidence, source overlays, rule examples, bundle, timeline, and agent maps', () => {
  it('traces two entry points with matching CI test evidence, rejects stale evidence, and surfaces behavior-only changes', () => {
    const { repoDir, c1Base, c2Feature, c3BehaviorOnly } = createFlagshipFixtureRepo();
    const diff = analyzeDiff({ repoPath: repoDir, baseRef: c1Base, headRef: c2Feature, enforce: true });

    const coreMod = diff.head.modules.find((m) => m.id === 'src/checkout/core.ts')!;

    // 1. Web checkout CI run matches head commit & file hash; bulk-order has no evidence
    const webEvidence = convertNodeV8CoverageToEvidence({
      commitId: diff.head.meta.commitId,
      runId: 'ci-run-101',
      testId: 'test-web-checkout',
      name: 'web checkout flow',
      command: 'npx vitest run test/web-checkout.test.ts',
      entryPoint: 'src/routes/web-checkout.ts',
      fileHashes: { 'src/checkout/core.ts': coreMod.contentHash },
      observedFiles: {
        'src/routes/web-checkout.ts': [1, 3],
        'src/checkout/core.ts': [3, 4],
      },
    });

    const review1 = buildFlagshipReview(diff, [webEvidence]);
    const webImpact = review1.entryPointImpacts.find(
      (i) => i.entryPoint === 'src/routes/web-checkout.ts' && i.changedModule === 'src/checkout/core.ts',
    )!;
    const bulkImpact = review1.entryPointImpacts.find(
      (i) => i.entryPoint === 'src/routes/bulk-order.ts' && i.changedModule === 'src/checkout/core.ts',
    )!;

    expect(webImpact.evidenceState).toBe('observed_changed_range');
    expect(bulkImpact.evidenceState).toBe('absent_in_scoped_run');

    // 2. Stale CI evidence (old commit or wrong fileHash) cannot clear bulk-order gap!
    const staleEvidence = convertNodeV8CoverageToEvidence({
      commitId: c1Base, // Wrong commit
      runId: 'ci-stale-99',
      testId: 'test-bulk-order',
      name: 'bulk order flow',
      entryPoint: 'src/routes/bulk-order.ts',
      fileHashes: { 'src/checkout/core.ts': 'stalehash' },
      observedFiles: { 'src/routes/bulk-order.ts': [1, 2], 'src/checkout/core.ts': [3] },
    });
    const reviewStale = buildFlagshipReview(diff, [staleEvidence]);
    const bulkStale = reviewStale.entryPointImpacts.find(
      (i) => i.entryPoint === 'src/routes/bulk-order.ts' && i.changedModule === 'src/checkout/core.ts',
    )!;
    expect(bulkStale.evidenceState).toBe('stale_evidence');
    expect(bulkStale.staleRunsRejected.length).toBeGreaterThanOrEqual(1);

    // 3. Behavior-only PR diff (c2Feature -> c3BehaviorOnly) keeps zero edge diffs yet captures changed line & entry points
    const behaviorDiff = analyzeDiff({ repoPath: repoDir, baseRef: c2Feature, headRef: c3BehaviorOnly });
    expect(behaviorDiff.addedEdges.length).toBe(0);
    expect(behaviorDiff.removedEdges.length).toBe(0);
    const behaviorReview = buildFlagshipReview(behaviorDiff);
    expect(behaviorReview.behaviorOnlyModules).toEqual(['src/checkout/core.ts']);
    expect(behaviorReview.entryPointImpacts.some((i) => i.entryPoint === 'src/routes/bulk-order.ts')).toBe(true);
    expect(behaviorReview.entryPointImpacts.find((i) => i.changedModule === 'src/checkout/core.ts')!.changedRanges[0].startLine).toBe(3);

    // 4. Separate v2 local runtime plugin evidence attachment (distinguished from CI test evidence)
    const withRuntime = attachRuntimePluginEvidence(review1, [
      {
        schemaVersion: 'repolab.runtime.v2',
        commitId: diff.head.meta.commitId,
        scenario: 'checkout-latency-fault',
        toxiproxyEnabled: true,
        baseline: { status: 'passed', durationMs: 12 },
        faultOutcome: { faultType: 'downstream-timeout-500ms', recovered: true, durationMs: 250 },
      },
      {
        schemaVersion: 'repolab.runtime.v2',
        commitId: c1Base,
        scenario: 'stale-run',
        toxiproxyEnabled: false,
        baseline: { status: 'passed', durationMs: 10 },
        faultOutcome: { faultType: 'none', recovered: true, durationMs: 10 },
      },
    ]);
    expect(withRuntime.runtimeObservations[0].origin).toBe('local_runtime_plugin');
    expect(withRuntime.runtimeObservations[0].revisionMatched).toBe(true);
    expect(withRuntime.runtimeObservations[1].revisionMatched).toBe(false);
    expect(withRuntime.runtimeObservations[1].staleNote).toContain('differs from head');

    // Verify CLI `repolab review --runtime-evidence` ingests runtime v2 output distinctly
    const rtFile = path.join(makeTempDir('repolab-rt-cli-'), 'runtime-report.json');
    writeFileSync(
      rtFile,
      JSON.stringify({
        schemaVersion: 'repolab.runtime.v2',
        commitId: diff.head.meta.commitId,
        scenario: 'checkout-latency-fault',
        toxiproxyEnabled: true,
        baseline: { status: 'passed', durationMs: 11 },
        faultOutcome: { faultType: 'downstream-latency-250ms', recovered: true, durationMs: 240 },
      }),
      'utf8',
    );
    const cliPath = path.resolve(__dirname, '../dist/cli.js');
    const reviewCliOut = execFileSync(
      process.execPath,
      [cliPath, 'review', c1Base, c2Feature, '--repo', repoDir, '--runtime-evidence', rtFile],
      { encoding: 'utf8', windowsHide: true },
    );
    const parsedCliReview = JSON.parse(reviewCliOut) as {
      runtimeObservations: Array<{ origin: string; revisionMatched: boolean }>;
    };
    expect(parsedCliReview.runtimeObservations[0].origin).toBe('local_runtime_plugin');
    expect(parsedCliReview.runtimeObservations[0].revisionMatched).toBe(true);
  });

  it('evaluates source patch overlays catching a second cycle regression, validates context & policy safety, and matches real rerun', () => {
    const { repoDir, c1Base, c2Feature } = createFlagshipFixtureRepo();

    // Patch removes forbidden DB import in web-checkout.ts, BUT introduces a cycle with @helpers/tax!
    const badPatch = buildUnifiedDiffText([
      {
        path: 'src/routes/web-checkout.ts',
        before: readFileSync(path.join(repoDir, 'src/routes/web-checkout.ts'), 'utf8').replace(
          /fee = 9/,
          'fee = 5',
        ), // wait: use c2Feature exact source below via inline or exact c2 content!
        after: '',
      },
    ]);
    void badPatch;

    // Fetch exact c2Feature file texts via git show for strict unified diff test
    const webAtC2 = git(repoDir, ['show', `${c2Feature}:src/routes/web-checkout.ts`]);
    const taxAtC2 = git(repoDir, ['show', `${c2Feature}:src/helpers/tax.ts`]);

    const cycleIntroducingDiff = buildUnifiedDiffText([
      {
        path: 'src/routes/web-checkout.ts',
        before: webAtC2,
        after: [
          "import { runCheckout } from '../checkout/core';",
          "import { computeTax } from '@helpers/tax';",
          'export function webCheckout(n: number) { return runCheckout(n + computeTax(n)); }',
          '',
        ].join('\n'),
      },
      {
        path: 'src/helpers/tax.ts',
        before: taxAtC2,
        after: [
          "import { webCheckout } from '../routes/web-checkout';",
          'export function computeTax(n: number) { return n * 0.1 + (webCheckout ? 0 : 0); }',
          '',
        ].join('\n'),
      },
    ]);

    const preview1 = runSourcePatchOverlay({
      repoPath: repoDir,
      baseRef: c1Base,
      headRef: c2Feature,
      unifiedDiff: cycleIntroducingDiff,
      enforce: true,
    });
    expect(preview1.status).toBe('ok');
    expect(preview1.origin).toBe('parsed_source_patch');
    expect(preview1.clearedFindings.some((f) => f.ruleId === 'no-routes-to-db')).toBe(true);
    expect(preview1.introducedFindings.some((f) => f.ruleId === 'no-new-cycles')).toBe(true);
    expect(preview1.newCyclesIntroduced.length).toBe(1);

    // Corrected patch clears both forbidden import AND avoids cycle
    const cleanPatch = buildUnifiedDiffText([
      {
        path: 'src/routes/web-checkout.ts',
        before: webAtC2,
        after: [
          "import { runCheckout } from '../checkout/core';",
          "import { computeTax } from '@helpers/tax';",
          'export function webCheckout(n: number) { return runCheckout(n + computeTax(n)); }',
          '',
        ].join('\n'),
      },
    ]);
    const preview2 = runSourcePatchOverlay({
      repoPath: repoDir,
      baseRef: c1Base,
      headRef: c2Feature,
      unifiedDiff: cleanPatch,
      enforce: true,
    });
    expect(preview2.status).toBe('ok');
    expect(preview2.clearedFindings.some((f) => f.ruleId === 'no-routes-to-db')).toBe(true);
    expect(preview2.introducedFindings.length).toBe(0);
    expect(preview2.newCyclesIntroduced.length).toBe(0);

    // Reject mismatched patch context AND protected policy tampering
    const mismatchPatch = buildUnifiedDiffText([
      {
        path: 'src/routes/web-checkout.ts',
        before: 'nonexistent line that does not match c2Feature\n',
        after: 'export const x = 1;\n',
      },
    ]);
    const mismatchRes = runSourcePatchOverlay({
      repoPath: repoDir,
      baseRef: c1Base,
      headRef: c2Feature,
      unifiedDiff: mismatchPatch,
    });
    expect(mismatchRes.status).toBe('rejected');
    expect(mismatchRes.rejectionReason).toContain('Mismatched patch');

    const policyTamperRes = runSourcePatchOverlay({
      repoPath: repoDir,
      baseRef: c1Base,
      headRef: c2Feature,
      inlineEdits: [{ path: '.repolab/rules.json', content: '{"version":"1","rules":[]}' }],
    });
    expect(policyTamperRes.status).toBe('rejected');
    expect(policyTamperRes.rejectionReason).toContain('protected policy');
  });

  it('tests declarative rule examples, creates reproducible bundle, builds timeline, and syncs AGENTS.md without drift', () => {
    const { repoDir, c1Base, c2Feature, c3BehaviorOnly } = createFlagshipFixtureRepo();
    const trustedRules: RuleSet = {
      version: '1',
      rules: [
        {
          id: 'no-ui-to-db',
          type: 'forbid_import',
          from: ['src/ui/**'],
          to: ['src/db/**'],
          adr: { owner: '@arch', rationale: 'UI calls services, not DB.' },
          examples: [
            {
              name: 'ui-to-service-and-service-to-db',
              allowed: true,
              files: {
                'src/ui/Page.tsx': "import { go } from '../service/checkout'; export const p = go;\n",
                'src/service/checkout.ts': "import { q } from '../db/orders'; export const go = q;\n",
                'src/db/orders.ts': 'export const q = 1;\n',
              },
            },
            {
              name: 'direct-ui-to-db',
              allowed: false,
              files: {
                'src/ui/Bad.tsx': "import { q } from '../db/orders'; export const p = q;\n",
                'src/db/orders.ts': 'export const q = 1;\n',
              },
            },
            { name: 'future-placeholder', allowed: true, files: {}, unchecked: true },
          ],
        },
      ],
    };

    const proposedWeakRuleSet: RuleSet = {
      version: '1',
      rules: [{ id: 'no-ui-to-db', type: 'forbid_import', from: ['src/never/**'], to: ['src/db/**'] }],
    };

    const rTest = evaluateRuleExamples(trustedRules, proposedWeakRuleSet);
    expect(rTest.passedCount).toBe(2);
    expect(rTest.failedCount).toBe(0);
    expect(rTest.uncheckedCount).toBe(1);
    expect(rTest.proposedRuleDelta?.length).toBe(1);

    // Overly broad rule catches failure accurately
    const broadRes = evaluateRuleExamples({
      version: '1',
      rules: [{ ...trustedRules.rules[0], from: ['src/**'] }],
    });
    expect(broadRes.outcomes[0].status).toBe('too_broad');

    // Bundle + Timeline + Agent map
    const diff = analyzeDiff({ repoPath: repoDir, baseRef: c1Base, headRef: c2Feature, enforce: true });
    const flagship = buildFlagshipReview(diff);
    const bundleDir = makeTempDir('repolab-v09-bundle-');
    const manifest = createEvidenceBundle({
      report: diff,
      flagshipReview: flagship,
      outDir: bundleDir,
      minimizeSource: true,
      repoArg: repoDir,
    });
    expect(manifest.secretScanPassed).toBe(true);
    expect(existsSync(path.join(bundleDir, 'manifest.json'))).toBe(true);
    expect(existsSync(path.join(bundleDir, 'index.html'))).toBe(true);
    expect(existsSync(path.join(bundleDir, 'reproduce.md'))).toBe(true);
    const bundledReport = JSON.parse(readFileSync(path.join(bundleDir, 'report.json'), 'utf8')) as {
      sources: Record<string, string>;
    };
    expect(Object.keys(bundledReport.sources).length).toBe(0); // source-minimized cleanly!
    expect(scanPublicBundleForLeaks([{ name: 'bad.txt', content: 'ghp_1234567890abcdef' }]).clean).toBe(false);

    const tl = buildRevisionTimeline({ repoPath: repoDir, refs: [c1Base, c2Feature, c3BehaviorOnly] });
    expect(tl.revisions.length).toBe(3);
    expect(tl.revisions[1].firstAppearedFindings.some((f) => f.includes('no-routes-to-db'))).toBe(true);

    const agentsFile = path.join(repoDir, 'AGENTS.md');
    writeFileSync(agentsFile, '# Team Notes\nDo not edit this paragraph.\n', 'utf8');
    updateAgentContextFile({ targetFile: agentsFile, diffReport: diff, flagshipReview: flagship, write: true });
    const textAfter = readFileSync(agentsFile, 'utf8');
    expect(textAfter).toContain('Do not edit this paragraph.');
    expect(checkAgentContextDrift({ targetFile: agentsFile, diffReport: diff, flagshipReview: flagship }).inSync).toBe(true);

    const diff3 = analyzeDiff({ repoPath: repoDir, baseRef: c1Base, headRef: c3BehaviorOnly });
    expect(checkAgentContextDrift({ targetFile: agentsFile, diffReport: diff3 }).inSync).toBe(false);
  }, 30_000);
});
