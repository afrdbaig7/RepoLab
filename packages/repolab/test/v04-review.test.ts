import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { analyzeDiff, renderPrCommentMarkdown } from '../src/index.js';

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

afterAll(() => {
  for (const d of tempDirs) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore cleanup timing
    }
  }
});

describe('RepoLab v0.4 ownership, blast radius, and copyable PR comment', () => {
  it('evaluates CODEOWNERS precedence/case/base-branch, ranks branching blast radius with cycle, and renders mention-safe PR comment', () => {
    const repoDir = makeTempDir('repolab-v04-review');
    git(repoDir, ['init', '-b', 'main']);
    git(repoDir, ['remote', 'add', 'origin', 'https://github.com/repolab-dev/fixture-v04.git']);

    writeFiles(repoDir, {
      'CODEOWNERS': '* @fallback-root-should-lose\n',
      '.github/CODEOWNERS': [
        '# Precedence: .github/CODEOWNERS wins over root CODEOWNERS',
        '/src/ @core-team',
        '/src/routes/ @web-team @alice',
        '/src/routes/entry_b.ts @checkout-team @web-team',
        '/src/ROUTES/Upper.ts @uppercase-team',
        '!src/ignored.ts @unsupported-negation',
      ].join('\n'),
      '.repolab/rules.json': JSON.stringify({
        version: '1',
        rules: [
          {
            id: 'no-ui-to-db',
            type: 'forbid_import',
            from: ['src/routes/**'],
            to: ['src/db/**'],
            severity: 'blocking',
            reason: 'Route imports DB directly.',
          },
        ],
      }),
      'src/db/orders.ts': 'export const getOrders = () => [];\n',
      'src/mid.ts': "import { getOrders } from './db/orders';\nimport './cyc';\nexport const mid = () => getOrders();\n",
      'src/cyc.ts': "import { mid } from './mid';\nexport const ping = () => typeof mid;\n",
      'src/routes/entry_a.ts': "import { mid } from '../mid';\nexport const routeA = () => mid();\n",
      'src/routes/entry_b.ts': "import { getOrders } from '../db/orders';\nexport const routeB = () => getOrders();\n",
      'lib/unmatched.ts': "import './missing-dep';\nexport const u = 1;\n",
    });

    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'base']);
    const baseSha = git(repoDir, ['rev-parse', 'HEAD']);

    // Head: modifies leaf src/db/orders.ts, removes entry_b -> orders, adds entry_a -> orders, and tries to alter CODEOWNERS on head
    writeFiles(repoDir, {
      '.github/CODEOWNERS': '* @head-spoofed-owner\n',
      'src/db/orders.ts': 'export const getOrders = () => [{ id: 1 }];\n',
      'src/routes/entry_b.ts': 'export const routeB = () => [];\n',
      'src/routes/entry_a.ts': [
        "import { mid } from '../mid';",
        "import { getOrders } from '../db/orders';",
        'export const routeA = () => [mid(), getOrders()];',
        '',
      ].join('\n'),
    });
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'head']);
    const headSha = git(repoDir, ['rev-parse', 'HEAD']);

    const report = analyzeDiff({
      repoPath: repoDir,
      baseRef: baseSha,
      headRef: headSha,
      policyRef: baseSha,
    });

    // 1. CODEOWNERS loaded from base (.github/CODEOWNERS), NOT spoofed head
    expect(report.ownership?.sourceFile).toBe('.github/CODEOWNERS');
    expect(report.ownership?.policyRevision).toBe(baseSha);
    expect(report.ownership?.uniqueOwners).not.toContain('@head-spoofed-owner');
    expect(report.ownership?.uniqueOwners).not.toContain('@fallback-root-should-lose');
    expect(report.ownership?.modules['src/routes/entry_b.ts'].declaredOwners).toEqual([
      '@checkout-team',
      '@web-team',
    ]);
    expect(report.ownership?.modules['src/routes/entry_b.ts'].sourceLine).toBe(4);
    expect(report.ownership?.modules['src/routes/entry_a.ts'].declaredOwners).toEqual([
      '@web-team',
      '@alice',
    ]);
    expect(report.ownership?.modules['lib/unmatched.ts'].status).toBe('unmatched');
    expect(report.ownership?.coverageNotes.some((n) => n.includes('Unsupported negation'))).toBe(true);
    expect(report.ownership?.coverageNotes.some((n) => n.includes('do not represent live GitHub reviewer assignment'))).toBe(true);

    // 2. Blast radius on src/db/orders.ts ranks shortest head path + preserves base-only impact from removed edge!
    expect(report.blastRadius?.completeness).toBe('partial');
    expect(report.blastRadius?.unresolvedCount).toBe(1);
    const dbImpact = report.blastRadius?.impacts.find((i) => i.changedModule === 'src/db/orders.ts');
    expect(dbImpact).toBeDefined();
    const hits = dbImpact!.impactedEntryPoints;
    // entry_a in head (dist 1) AND entry_b in base (dist 1, removed dependency!)
    expect(hits.some((h) => h.snapshot === 'head' && h.entryPoint === 'src/routes/entry_a.ts' && h.distance === 1)).toBe(true);
    expect(hits.some((h) => h.snapshot === 'base' && h.entryPoint === 'src/routes/entry_b.ts' && h.distance === 1)).toBe(true);

    // 3. Copyable PR comment escapes @mentions and includes GitHub commit permalinks + artifact link
    const comment = renderPrCommentMarkdown(report, {
      artifactUrl: 'https://github.com/repolab-dev/fixture-v04/actions/runs/123',
    });
    expect(comment).toContain(baseSha.slice(0, 7));
    expect(comment).toContain(headSha.slice(0, 7));
    expect(comment).toContain('https://github.com/repolab-dev/fixture-v04/blob/');
    expect(comment).toContain('https://github.com/repolab-dev/fixture-v04/actions/runs/123');
    expect(comment).toContain('`@web-team`');
    expect(comment).toContain('Potential Static Blast Radius');
    // Ensure no bare unescaped @team outside backticks
    const outsideBackticks = comment.replace(/`[^`]+`/g, '');
    expect(outsideBackticks).not.toMatch(/@[a-zA-Z]/);

    // CLI writes pr-comment.md inside --out
    const outDir = makeTempDir('repolab-v04-out');
    const cliRun = spawnSync(
      process.execPath,
      [
        cliBin,
        'diff',
        baseSha,
        headSha,
        '--repo',
        repoDir,
        '--policy-ref',
        baseSha,
        '--out',
        outDir,
        '--artifact-url',
        'https://github.com/repolab-dev/fixture-v04/actions/runs/123',
      ],
      { cwd: repoDir, encoding: 'utf8', windowsHide: true },
    );
    expect(cliRun.status).toBe(0);
    expect(existsSync(path.join(outDir, 'pr-comment.md'))).toBe(true);
    const fileComment = readFileSync(path.join(outDir, 'pr-comment.md'), 'utf8');
    expect(fileComment).toContain('RepoLab Architecture Review');
  }, 30_000);
});
