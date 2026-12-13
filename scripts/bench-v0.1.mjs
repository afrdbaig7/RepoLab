import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeDiff } from '../packages/repolab/dist/index.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cliBin = path.join(root, 'packages', 'repolab', 'dist', 'cli.js');
const benchBase = path.join(os.tmpdir(), `repolab-bench-${Date.now()}`);

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'RepoLab Bench',
      GIT_AUTHOR_EMAIL: 'bench@repolab.dev',
      GIT_COMMITTER_NAME: 'RepoLab Bench',
      GIT_COMMITTER_EMAIL: 'bench@repolab.dev',
    },
    windowsHide: true,
  }).trim();
}

function createRepo(name, moduleCount) {
  const dir = path.join(benchBase, name);
  mkdirSync(dir, { recursive: true });
  git(dir, ['init', '-b', 'main']);

  writeFileSync(
    path.join(dir, 'tsconfig.json'),
    JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        module: 'ESNext',
        moduleResolution: 'Bundler',
        jsx: 'react-jsx',
        baseUrl: '.',
        paths: { '@mod/*': ['src/*'] },
      },
    }),
    'utf8',
  );

  for (let i = 0; i < moduleCount; i++) {
    const group = `g${Math.floor(i / 25)}`;
    const fileDir = path.join(dir, 'src', group);
    mkdirSync(fileDir, { recursive: true });
    const imports = [];
    if (i > 0) imports.push(`import { val_${i - 1} } from '../g${Math.floor((i - 1) / 25)}/m${i - 1}';`);
    if (i > 2) imports.push(`import { val_${i - 3} } from '../g${Math.floor((i - 3) / 25)}/m${i - 3}';`);
    const body = `${imports.join('\n')}\nexport const val_${i} = ${i};\n`;
    writeFileSync(path.join(fileDir, `m${i}.ts`), body, 'utf8');
  }

  git(dir, ['add', '.']);
  git(dir, ['commit', '-m', 'base']);
  const baseSha = git(dir, ['rev-parse', 'HEAD']);

  // Head adds one cross-module edge
  const last = moduleCount - 1;
  const lastGroup = `g${Math.floor(last / 25)}`;
  writeFileSync(
    path.join(dir, 'src', lastGroup, `m${last}.ts`),
    `import { val_0 } from '../g0/m0';\nexport const val_${last} = val_0 + ${last};\n`,
    'utf8',
  );
  git(dir, ['add', '.']);
  git(dir, ['commit', '-m', 'head']);
  const headSha = git(dir, ['rev-parse', 'HEAD']);

  return { dir, baseSha, headSha };
}

try {
  const cpus = os.cpus();
  console.log(`Host: ${os.platform()} ${os.arch()} | CPU: ${cpus[0]?.model ?? 'unknown'} (${cpus.length} threads) | RAM: ${(os.totalmem() / (1024 ** 3)).toFixed(1)} GB | Node: ${process.version}`);

  for (const [label, count] of [['small', 20], ['medium', 250], ['large', 1000]]) {
    const { dir, baseSha, headSha } = createRepo(label, count);
    const outDir = path.join(benchBase, `${label}-out`);

    // Cold subprocess CLI run (first usable diff including report.json, index.html, diff.mmd, diff.png)
    const t0 = performance.now();
    execFileSync(
      process.execPath,
      [cliBin, 'diff', baseSha, headSha, '--repo', dir, '--out', outDir],
      { stdio: 'ignore', windowsHide: true },
    );
    const coldMs = performance.now() - t0;

    // Warm in-process diff analysis
    const t1 = performance.now();
    const report = analyzeDiff({ repoPath: dir, baseRef: baseSha, headRef: headSha });
    const warmMs = performance.now() - t1;
    const rssMb = (process.memoryUsage().rss / (1024 * 1024)).toFixed(1);

    console.log(
      `${label.padEnd(6)} | modules=${report.head.stats.moduleCount} edges=${report.head.stats.edgeCount} | cold_cli_ms=${coldMs.toFixed(1)} | warm_analyze_ms=${warmMs.toFixed(1)} | rss_mb=${rssMb}`,
    );
  }
} finally {
  rmSync(benchBase, { recursive: true, force: true });
}
