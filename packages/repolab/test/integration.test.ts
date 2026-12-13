import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  analyzeDiff,
  analyzeOpen,
  loadNativeBinding,
  renderDiffMermaid,
  renderDiffPng,
  renderDiffSvg,
  renderFullMapMermaid,
  startReportServer,
} from '../src/index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const target = path.join(os.tmpdir(), `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  mkdirSync(target, { recursive: true });
  tempDirs.push(target);
  return target;
}

function runNpm(cwd: string, args: string[]): string {
  if (process.platform === 'win32') {
    return execFileSync('cmd.exe', ['/d', '/s', '/c', 'npm', ...args], {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
    });
  }
  return execFileSync('npm', args, {
    cwd,
    encoding: 'utf8',
  });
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

function initGitRepo(files: Record<string, string>): { repoDir: string; firstSha: string } {
  const repoDir = makeTempDir('repolab-repo');
  git(repoDir, ['init', '-b', 'main']);
  writeFiles(repoDir, files);
  git(repoDir, ['add', '.']);
  git(repoDir, ['commit', '-m', 'initial']);
  const firstSha = git(repoDir, ['rev-parse', 'HEAD']);
  return { repoDir, firstSha };
}

afterAll(() => {
  for (const d of tempDirs) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore Windows handle cleanup timing
    }
  }
});

describe('RepoLab v0.1 end-to-end integration', () => {
  it('loads the native Rust binding and reports engine version', () => {
    const native = loadNativeBinding();
    expect(native.engineVersion()).toBe('0.1.0');
  });

  it('evaluates worked example 1: forbidden UI -> DB import with exact line & Mermaid/PNG exports', () => {
    const { repoDir, firstSha } = initGitRepo({
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          moduleResolution: 'Bundler',
          jsx: 'react-jsx',
          baseUrl: '.',
          paths: { '@api/*': ['src/api/*'], '@db/*': ['src/db/*'] },
        },
      }),
      '.repolab/rules.json': JSON.stringify({
        version: '1',
        rules: [
          {
            id: 'no-ui-to-db',
            type: 'forbid_import',
            from: ['src/ui/**'],
            to: ['src/db/**'],
            reason: 'Checkout UI imports the database layer directly.',
          },
        ],
      }),
      'src/db/orders.ts': 'export const saveOrder = () => "ok";\n',
      'src/api/checkout.ts': "import { saveOrder } from '@db/orders';\nexport const checkout = () => saveOrder();\n",
      'src/ui/Checkout.tsx': "import { checkout } from '@api/checkout';\nexport const Checkout = () => <div>{checkout()}</div>;\n",
    });

    writeFiles(repoDir, {
      'src/ui/Checkout.tsx': [
        "import { checkout } from '@api/checkout';",
        "import { saveOrder } from '@db/orders';",
        'export const Checkout = () => <div>{checkout()}{saveOrder()}</div>;',
        '',
      ].join('\n'),
    });
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'add direct db import']);
    const headSha = git(repoDir, ['rev-parse', 'HEAD']);

    const report = analyzeDiff({ repoPath: repoDir, baseRef: firstSha, headRef: headSha });
    expect(report.analyzerVersion).toBe('0.1.0');
    expect(report.completeness).toBe('complete');
    expect(report.addedEdges).toHaveLength(1);
    expect(report.addedEdges[0].id).toBe('src/ui/Checkout.tsx->src/db/orders.ts');
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].ruleId).toBe('no-ui-to-db');
    expect(report.findings[0].shortWhy).toBe('Checkout UI imports the database layer directly.');
    expect(report.findings[0].sourceRefs[0].file).toBe('src/ui/Checkout.tsx');
    expect(report.findings[0].sourceRefs[0].span?.startLine).toBe(2);

    const mmd = renderDiffMermaid(report);
    expect(mmd).toContain('flowchart LR');
    expect(mmd).toContain('WHY: Checkout UI imports the database layer directly.');
    expect(mmd).toContain('src/api/checkout.ts');

    const svg = renderDiffSvg(report);
    expect(svg).toContain('Checkout UI imports the database layer directly.');
    expect(svg).toContain('src/ui/Checkout.tsx:2');

    const png = renderDiffPng(report);
    expect(png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
    expect(png.length).toBeGreaterThan(5000);
  });

  it('evaluates worked example 2: new dependency cycle A -> B -> C -> A', () => {
    const { repoDir, firstSha } = initGitRepo({
      'src/c.ts': 'export const val = 42;\n',
      'src/b.ts': "import { val } from './c';\nexport const b = () => val;\n",
      'src/a.ts': "import { b } from './b';\nexport const TOKEN = 'x';\nexport const a = () => b();\n",
    });

    writeFiles(repoDir, {
      'src/c.ts': "import { TOKEN } from './a';\nexport const val = TOKEN;\n",
    });
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'close cycle']);
    const headSha = git(repoDir, ['rev-parse', 'HEAD']);

    const report = analyzeDiff({ repoPath: repoDir, baseRef: firstSha, headRef: headSha });
    expect(report.stats.newCycles).toBe(1);
    expect(report.findings).toHaveLength(1);
    expect(report.findings[0].ruleId).toBe('no-new-cycles');
    expect(report.findings[0].shortWhy).toContain('c.ts now imports a.ts');
    expect(report.findings[0].sourceRefs).toHaveLength(3);
  });

  it('handles clean behavior-only diff, existing cycle, unresolved/dynamic refs, and tsconfig isolation', () => {
    const { repoDir, firstSha } = initGitRepo({
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          baseUrl: '.',
          paths: { '@store/*': ['src/v1/*'] },
        },
      }),
      'src/v1/store.ts': 'export const ver = 1;\n',
      'src/v2/store.ts': 'export const ver = 2;\n',
      'src/app.ts': "import { ver } from '@store/store';\nexport const run = () => ver;\n",
      'src/cyc1.ts': "import './cyc2';\n",
      'src/cyc2.ts': "import './cyc1';\n",
      'src/broken.ts': "import './missing-module';\nexport const load = (x: string) => import(x);\n",
    });

    // Commit 2: behavior-only edit (no dependency change)
    writeFiles(repoDir, {
      'src/v1/store.ts': 'export const ver = 100;\n',
    });
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'behavior only change']);
    const behaviorSha = git(repoDir, ['rev-parse', 'HEAD']);

    const cleanDiff = analyzeDiff({ repoPath: repoDir, baseRef: firstSha, headRef: behaviorSha });
    expect(cleanDiff.addedEdges).toHaveLength(0);
    expect(cleanDiff.removedEdges).toHaveLength(0);
    expect(cleanDiff.stats.newCycles).toBe(0);
    expect(cleanDiff.stats.existingCycles).toBe(1);
    expect(cleanDiff.findings).toHaveLength(0);
    expect(cleanDiff.completeness).toBe('partial');
    expect(cleanDiff.head.stats.unresolvedCount).toBe(1);
    expect(cleanDiff.head.stats.dynamicCount).toBe(1);
    const storeModChange = cleanDiff.moduleChanges.find((m) => m.id === 'src/v1/store.ts');
    expect(storeModChange?.contentChanged).toBe(true);
    expect(storeModChange?.edgesChanged).toBe(false);

    // Commit 3: tsconfig-only change redirecting @store/* from v1 -> v2
    writeFiles(repoDir, {
      'tsconfig.json': JSON.stringify({
        compilerOptions: {
          baseUrl: '.',
          paths: { '@store/*': ['src/v2/*'] },
        },
      }),
    });
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'tsconfig path redirect']);
    const configSha = git(repoDir, ['rev-parse', 'HEAD']);

    const cfgDiff = analyzeDiff({ repoPath: repoDir, baseRef: behaviorSha, headRef: configSha });
    expect(cfgDiff.base.edges.some((e) => e.id === 'src/app.ts->src/v1/store.ts')).toBe(true);
    expect(cfgDiff.head.edges.some((e) => e.id === 'src/app.ts->src/v2/store.ts')).toBe(true);
    expect(cfgDiff.addedEdges.some((e) => e.id === 'src/app.ts->src/v2/store.ts')).toBe(true);
    expect(cfgDiff.removedEdges.some((e) => e.id === 'src/app.ts->src/v1/store.ts')).toBe(true);
  });

  it('exposes open snapshot, Mermaid map, and serves report over loopback HTTP', async () => {
    const { repoDir } = initGitRepo({
      'src/index.ts': "import { helper } from './helper';\nexport const main = () => helper();\n",
      'src/helper.ts': 'export const helper = () => 1;\n',
      'node_modules/ignored/bad.ts': 'export const x = 1;\n',
      '.env': 'SECRET=do-not-read\n',
    });

    const openReport = analyzeOpen({ repoPath: repoDir });
    expect(openReport.snapshot.modules.map((m) => m.id)).toEqual(['src/helper.ts', 'src/index.ts']);
    expect(openReport.snapshot.excluded.some((e) => e.path === '.env' && e.reason === 'secret_pattern')).toBe(true);
    expect(openReport.snapshot.excluded.some((e) => e.path.startsWith('node_modules/'))).toBe(true);

    const mmd = renderFullMapMermaid(openReport.snapshot);
    expect(mmd).toContain('flowchart LR');
    expect(mmd).toContain('src/index.ts');

    const srv = await startReportServer(openReport, { port: 0 });
    try {
      expect(srv.url.startsWith('http://127.0.0.1:')).toBe(true);
      const htmlRes = await fetch(srv.url);
      expect(htmlRes.status).toBe(200);
      const html = await htmlRes.text();
      expect(html).toContain('RepoLab');

      const jsonRes = await fetch(`${srv.url}api/report.json`);
      expect(jsonRes.status).toBe(200);
      const body = (await jsonRes.json()) as { mode: string };
      expect(body.mode).toBe('open');
    } finally {
      await srv.close();
    }
  });

  it('packs repolab tarball, installs into a clean directory, and runs open + diff CLI', () => {
    const pkgDir = path.resolve(import.meta.dirname, '..');
    const packOutDir = makeTempDir('repolab-pack');
    const installDir = makeTempDir('repolab-clean-install');
    const outReportDir = makeTempDir('repolab-cli-out');

    const tgzName = runNpm(pkgDir, ['pack', '--pack-destination', packOutDir])
      .trim()
      .split(/\r?\n/)
      .pop()!;
    const tgzPath = path.join(packOutDir, tgzName);
    expect(existsSync(tgzPath)).toBe(true);

    writeFileSync(path.join(installDir, 'package.json'), JSON.stringify({ name: 'clean-consumer', private: true }), 'utf8');
    runNpm(installDir, ['install', '--no-audit', '--no-fund', tgzPath]);

    const installedBin = path.join(installDir, 'node_modules', 'repolab', 'dist', 'cli.js');
    expect(existsSync(installedBin)).toBe(true);

    const verOut = execFileSync(process.execPath, [installedBin, '--version'], {
      cwd: installDir,
      encoding: 'utf8',
      windowsHide: true,
    });
    expect(verOut).toContain('repolab-core 0.1.0');

    const { repoDir, firstSha } = initGitRepo({
      'src/a.ts': "import './b';\n",
      'src/b.ts': 'export const b = 1;\n',
    });
    writeFiles(repoDir, { 'src/b.ts': "import './a';\n" });
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'add cycle']);
    const headSha = git(repoDir, ['rev-parse', 'HEAD']);

    execFileSync(
      process.execPath,
      [installedBin, 'diff', firstSha, headSha, '--repo', repoDir, '--out', outReportDir],
      { cwd: installDir, encoding: 'utf8', windowsHide: true },
    );

    expect(existsSync(path.join(outReportDir, 'report.json'))).toBe(true);
    expect(existsSync(path.join(outReportDir, 'index.html'))).toBe(true);
    expect(existsSync(path.join(outReportDir, 'diff.mmd'))).toBe(true);
    expect(existsSync(path.join(outReportDir, 'diff.png'))).toBe(true);

    const parsed = JSON.parse(readFileSync(path.join(outReportDir, 'report.json'), 'utf8'));
    expect(parsed.analyzerVersion).toBe('0.1.0');
    expect(parsed.stats.newCycles).toBe(1);

    const openOutDir = path.join(outReportDir, 'open-out');
    execFileSync(
      process.execPath,
      [installedBin, 'open', repoDir, '--out', openOutDir, '--no-serve', '--no-browser'],
      { cwd: installDir, encoding: 'utf8', windowsHide: true },
    );
    expect(existsSync(path.join(openOutDir, 'report.json'))).toBe(true);
    expect(existsSync(path.join(openOutDir, 'index.html'))).toBe(true);
    expect(existsSync(path.join(openOutDir, 'map.mmd'))).toBe(true);
  }, 60_000);
});
