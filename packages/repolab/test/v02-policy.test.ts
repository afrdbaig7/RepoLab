import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  analyzeDiff,
  generateBaseline,
  renderJobSummaryMarkdown,
  suggestRules,
} from '../src/index.js';

const tempDirs: string[] = [];
const cliBin = path.resolve(import.meta.dirname, '..', 'dist', 'cli.js');

function makeTempDir(prefix: string): string {
  const target = path.join(
    os.tmpdir(),
    `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  );
  mkdirSync(target, { recursive: true });
  tempDirs.push(target);
  return target;
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'RepoLab Test',
      GIT_AUTHOR_EMAIL: 'test@repolab.dev',
      GIT_COMMITTER_NAME: 'RepoLab Test',
      GIT_COMMITTER_EMAIL: 'test@repolab.dev',
    },
    windowsHide: true,
  }).trim();
}

function writeFiles(repoDir: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(repoDir, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
}

function runCli(args: string[], cwd: string): { status: number; stdout: string; stderr: string } {
  const res = spawnSync(process.execPath, [cliBin, ...args], {
    cwd,
    encoding: 'utf8',
    windowsHide: true,
  });
  return {
    status: res.status ?? -1,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
  };
}

afterAll(() => {
  for (const d of tempDirs) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore cleanup timing
    }
  }
});

describe('RepoLab v0.2 policy, baseline, ignore, and suggest-rules release gate', () => {
  it('separates legacy baselined debt from a new blocking violation, preserves failed report, and reproduces CI vs local CLI', () => {
    const repoDir = makeTempDir('repolab-v02-legacy');
    git(repoDir, ['init', '-b', 'main']);

    // Commit 1: repository with legacy UI -> DB violation + legacy cycle + rules
    writeFiles(repoDir, {
      'tsconfig.json': JSON.stringify({
        compilerOptions: { moduleResolution: 'Bundler', jsx: 'react-jsx' },
      }),
      '.repolab/rules.json': JSON.stringify({
        version: '1',
        rules: [
          {
            id: 'no-ui-to-db',
            type: 'forbid_import',
            from: ['src/ui/**'],
            to: ['src/db/**'],
            severity: 'blocking',
            reason: 'UI must not import DB directly.',
          },
          {
            id: 'no-new-cycles',
            type: 'no_new_cycles',
            severity: 'blocking',
          },
        ],
      }),
      'src/db/orders.ts': 'export const queryOrders = () => [];\n',
      'src/api/ordersApi.ts': "import { queryOrders } from '../db/orders';\nexport const listOrders = () => queryOrders();\n",
      'src/ui/LegacyDashboard.tsx': "import { queryOrders } from '../db/orders';\nexport const Legacy = () => queryOrders();\n",
      'src/ui/Checkout.tsx': "import { listOrders } from '../api/ordersApi';\nexport const Checkout = () => listOrders();\n",
      'src/legacy/a.ts': "import './b';\n",
      'src/legacy/b.ts': "import './a';\n",
    });

    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'c1: legacy violations']);
    const c1Sha = git(repoDir, ['rev-parse', 'HEAD']);

    // Generate baseline at c1 and commit it as trusted base
    const baseRes = generateBaseline({ repoPath: repoDir, refName: c1Sha });
    expect(baseRes.baseline.entries).toHaveLength(2);
    writeFiles(repoDir, {
      '.repolab/baseline.json': JSON.stringify(baseRes.baseline, null, 2),
      '.repolab/ignore.yml': [
        'version: "1"',
        'ignores:',
        '  - id: temp-unused-rule-exception',
        '    ruleId: no-ui-to-db',
        '    from: "src/ui/NonExistent.tsx"',
        '    reason: "Placeholder unmatched ignore"',
        '    expires: "2026-12-31"',
      ].join('\n'),
    });
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'base: commit baseline & ignore']);
    const baseSha = git(repoDir, ['rev-parse', 'HEAD']);

    // Clean PR touching Checkout without adding violations -> passes with exit 0
    writeFiles(repoDir, {
      'src/ui/Checkout.tsx': "import { listOrders } from '../api/ordersApi';\nexport const Checkout = () => ({ items: listOrders() });\n",
    });
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'pr: clean change']);
    const cleanHeadSha = git(repoDir, ['rev-parse', 'HEAD']);

    const cleanOut = makeTempDir('repolab-v02-clean-out');
    const cleanRun = runCli(
      ['diff', baseSha, cleanHeadSha, '--repo', repoDir, '--policy-ref', baseSha, '--enforce', '--eval-date', '2026-06-01', '--out', cleanOut],
      repoDir,
    );
    expect(cleanRun.status).toBe(0);

    // Violating PR adds ONE new confirmed blocking violation in Checkout.tsx
    writeFiles(repoDir, {
      'src/ui/Checkout.tsx': [
        "import { listOrders } from '../api/ordersApi';",
        "import { queryOrders } from '../db/orders';",
        'export const Checkout = () => ({ items: listOrders(), raw: queryOrders() });',
        '',
      ].join('\n'),
    });
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'pr: add new UI -> DB import']);
    const badHeadSha = git(repoDir, ['rev-parse', 'HEAD']);

    const failOut = makeTempDir('repolab-v02-fail-out');
    const summaryPath = path.join(failOut, 'summary.md');
    const ciRun = runCli(
      [
        'diff',
        baseSha,
        badHeadSha,
        '--repo',
        repoDir,
        '--policy-ref',
        baseSha,
        '--enforce',
        '--eval-date',
        '2026-06-01',
        '--summary',
        summaryPath,
        '--out',
        failOut,
      ],
      repoDir,
    );

    // Exits 2 (policy failure), preserves artifacts and summary!
    expect(ciRun.status).toBe(2);
    expect(existsSync(path.join(failOut, 'report.json'))).toBe(true);
    expect(existsSync(path.join(failOut, 'index.html'))).toBe(true);
    expect(existsSync(path.join(failOut, 'diff.mmd'))).toBe(true);
    expect(existsSync(path.join(failOut, 'diff.png'))).toBe(true);
    expect(existsSync(summaryPath)).toBe(true);

    const ciReport = JSON.parse(readFileSync(path.join(failOut, 'report.json'), 'utf8'));
    expect(ciReport.stats.blockingNewFindings).toBe(1);
    expect(ciReport.stats.baselinedFindings).toBe(1);
    expect(ciReport.policy.policyPassed).toBe(false);
    expect(ciReport.policy.exitCode).toBe(2);
    expect(ciReport.policy.ignoreEvaluations[0].status).toBe('unmatched');

    const summaryMd = readFileSync(summaryPath, 'utf8');
    expect(summaryMd).toContain('FAILED (Blocking Policy Violation)');
    expect(summaryMd).toContain('New confirmed blocking violations (unsuppressed) | 1');
    expect(summaryMd).toContain('Baselined legacy debt | 1');
    expect(summaryMd).toContain('src/ui/Checkout.tsx:2');

    // Local vs CI reproduction on exact same snapshots
    const localReport = analyzeDiff({
      repoPath: repoDir,
      baseRef: baseSha,
      headRef: badHeadSha,
      policyRef: baseSha,
      enforce: true,
      evalDate: '2026-06-01',
    });
    expect(localReport.findings).toEqual(ciReport.findings);
    expect(renderJobSummaryMarkdown(localReport)).toBe(summaryMd);
  }, 30_000);

  it('prevents head policy edits from weakening the trusted base gate and detects expanded cycles', () => {
    const repoDir = makeTempDir('repolab-v02-trusted-base');
    git(repoDir, ['init', '-b', 'main']);

    writeFiles(repoDir, {
      '.repolab/rules.json': JSON.stringify({
        version: '1',
        rules: [
          {
            id: 'no-ui-to-db',
            type: 'forbid_import',
            from: ['src/ui/**'],
            to: ['src/db/**'],
            severity: 'blocking',
          },
          {
            id: 'no-new-cycles',
            type: 'no_new_cycles',
            severity: 'blocking',
          },
        ],
      }),
      'src/db/repo.ts': 'export const r = 1;\n',
      'src/ui/Home.tsx': 'export const h = 1;\n',
      'src/c1.ts': "import './c2';\n",
      'src/c2.ts': "import './c1';\n",
      'src/c3.ts': 'export const c3 = 1;\n',
    });
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'base']);
    const baseSha = git(repoDir, ['rev-parse', 'HEAD']);

    // Baseline {c1, c2}
    const bl = generateBaseline({ repoPath: repoDir, refName: baseSha });
    writeFiles(repoDir, {
      '.repolab/baseline.json': JSON.stringify(bl.baseline, null, 2),
    });
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'base with baseline']);
    const trustedBaseSha = git(repoDir, ['rev-parse', 'HEAD']);

    // PR on head attempts to weaken rules.json to advisory AND adds UI->DB + expands {c1, c2} -> {c1, c2, c3}
    writeFiles(repoDir, {
      '.repolab/rules.json': JSON.stringify({
        version: '1',
        rules: [
          {
            id: 'no-ui-to-db',
            type: 'forbid_import',
            from: ['src/ui/**'],
            to: ['src/db/**'],
            severity: 'advisory',
          },
        ],
      }),
      'src/ui/Home.tsx': "import '../db/repo';\nexport const h = 1;\n",
      'src/c2.ts': "import './c3';\n",
      'src/c3.ts': "import './c1';\n",
    });
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'head weakens policy and expands cycle']);
    const headSha = git(repoDir, ['rev-parse', 'HEAD']);

    const rep = analyzeDiff({
      repoPath: repoDir,
      baseRef: trustedBaseSha,
      headRef: headSha,
      policyRef: trustedBaseSha,
      enforce: true,
    });

    expect(rep.policy?.policyRevision).toBe(trustedBaseSha);
    expect(rep.policy?.proposedPolicyChanges.some((c) => c.file === '.repolab/rules.json')).toBe(true);
    expect(rep.policy?.policyPassed).toBe(false);
    expect(rep.policy?.exitCode).toBe(2);
    // Expanded cycle {c1, c2, c3} is NOT hidden by legacy {c1, c2} baseline!
    expect(rep.stats.newCycles).toBe(1);
    expect(rep.stats.blockingNewFindings).toBe(2);
  });

  it('handles narrow/expired ignores, advisory-only rules, incompatible baselines, and suggest-rules', () => {
    const repoDir = makeTempDir('repolab-v02-ignores');
    git(repoDir, ['init', '-b', 'main']);

    writeFiles(repoDir, {
      '.repolab/rules.json': JSON.stringify({
        version: '1',
        rules: [
          {
            id: 'no-ui-to-db',
            type: 'forbid_import',
            from: ['src/ui/**'],
            to: ['src/db/**'],
            severity: 'blocking',
          },
          {
            id: 'advisory-ui-to-api',
            type: 'forbid_import',
            from: ['src/ui/**'],
            to: ['src/api/**'],
            severity: 'advisory',
            reason: 'Consider calling hooks instead of api directly.',
          },
        ],
      }),
      '.repolab/ignore.yml': [
        'version: "1"',
        'ignores:',
        '  - id: bridge-1',
        '    ruleId: no-ui-to-db',
        '    from: "src/ui/Page.tsx"',
        '    to: "src/db/store.ts"',
        '    reason: "Temporary bridge"',
        '    expires: "2026-07-01"',
      ].join('\n'),
      'src/db/store.ts': 'export const s = 1;\n',
      'src/api/client.ts': "import '../db/store';\nexport const c = 1;\n",
      'src/ui/Page.tsx': 'export const p = 1;\n',
    });
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'base']);
    const baseSha = git(repoDir, ['rev-parse', 'HEAD']);

    writeFiles(repoDir, {
      'src/ui/Page.tsx': "import '../db/store';\nimport '../api/client';\nexport const p = 1;\n",
    });
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'head']);
    const headSha = git(repoDir, ['rev-parse', 'HEAD']);

    // Unexpired ignore suppresses blocking finding; advisory finding alone does NOT fail!
    const passRep = analyzeDiff({
      repoPath: repoDir,
      baseRef: baseSha,
      headRef: headSha,
      policyRef: baseSha,
      enforce: true,
      evalDate: '2026-06-15',
    });
    expect(passRep.policy?.policyPassed).toBe(true);
    expect(passRep.policy?.exitCode).toBe(0);
    expect(passRep.stats.ignoredFindings).toBe(1);
    expect(passRep.stats.advisoryFindings).toBe(1);
    // Underlying graph still contains the edge even though ignored
    expect(passRep.head.edges.some((e) => e.id === 'src/ui/Page.tsx->src/db/store.ts')).toBe(true);

    // Expired ignore fails check
    const expiredRep = analyzeDiff({
      repoPath: repoDir,
      baseRef: baseSha,
      headRef: headSha,
      policyRef: baseSha,
      enforce: true,
      evalDate: '2026-07-02',
    });
    expect(expiredRep.policy?.policyPassed).toBe(false);
    expect(expiredRep.policy?.exitCode).toBe(2);
    expect(expiredRep.stats.expiredIgnoredFindings).toBe(1);

    // Incompatible baseline fails operationally with exit 1
    const badBaselinePath = path.join(makeTempDir('repolab-bad-bl'), 'baseline.json');
    writeFileSync(
      badBaselinePath,
      JSON.stringify({
        version: '99',
        analyzerVersion: '9.0.0',
        policyFingerprint: 'x',
        baselineRevision: baseSha,
        generatedAt: '2026-01-01',
        entries: [],
      }),
      'utf8',
    );
    const badBlOut = makeTempDir('repolab-bad-bl-out');
    const badBlRun = runCli(
      ['diff', baseSha, headSha, '--repo', repoDir, '--baseline', badBaselinePath, '--enforce', '--out', badBlOut],
      repoDir,
    );
    expect(badBlRun.status).toBe(1);

    // suggest-rules proposes candidate boundaries with explicit scope/assumptions
    const sug = suggestRules({ repoPath: repoDir, refName: baseSha });
    expect(sug.suggestions.length).toBeGreaterThan(0);
    expect(sug.suggestions[0].origin).toBe('candidate_rule');
    expect(sug.suggestions[0].severity).toBe('advisory');
    expect(sug.suggestions[0].scopeNote).toContain('JS/TS');

    const sugCli = runCli(['suggest-rules', repoDir, '--ref', baseSha, '--json'], repoDir);
    expect(sugCli.status).toBe(0);
    expect(JSON.parse(sugCli.stdout).suggestions.length).toBeGreaterThan(0);

    // baseline generate CLI command writes valid baseline
    const genOut = path.join(makeTempDir('repolab-gen-bl'), 'baseline.json');
    const blCli = runCli(['baseline', 'generate', repoDir, '--ref', headSha, '--out', genOut], repoDir);
    expect(blCli.status).toBe(0);
    const writtenBl = JSON.parse(readFileSync(genOut, 'utf8'));
    expect(writtenBl.entries.length).toBe(2);
  }, 30_000);
});
