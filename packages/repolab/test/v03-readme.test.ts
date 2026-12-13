import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  analyzeOpen,
  checkReadmeOrAssetDrift,
  writeLivingReadmeOrAsset,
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

describe('RepoLab v0.3 living README diagram & drift check', () => {
  it('generates marked README block preserving prose, stays stable on doc-only edits, fails on source drift, and passes after regeneration', () => {
    const repoDir = makeTempDir('repolab-v03-readme');
    git(repoDir, ['init', '-b', 'main']);

    const proseTop = '# Demo Service\n\nIntro prose before diagram.\n\n';
    const proseBottom = '\n\n## License\n\nMIT\n';
    writeFiles(repoDir, {
      'README.md': `${proseTop}<!-- REPOLAB:ARCH_DIAGRAM:START -->\nplaceholder\n<!-- REPOLAB:ARCH_DIAGRAM:END -->${proseBottom}`,
      'src/api/handler.ts': "import { getUser } from '../db/users';\nexport const handle = () => getUser();\n",
      'src/db/users.ts': 'export const getUser = () => "alice";\n',
    });
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'initial']);

    // Initial check fails because placeholder != static graph
    const initialFail = runCli(['readme', 'check', repoDir, '--target', 'README.md'], repoDir);
    expect(initialFail.status).toBe(2);
    expect(initialFail.stderr).toContain('DRIFT DETECTED');
    expect(initialFail.stderr).toContain('repolab readme generate');

    // Generate marked block in README.md while preserving surrounding prose
    const gen = runCli(['readme', 'generate', repoDir, '--target', 'README.md', '--write'], repoDir);
    expect(gen.status).toBe(0);
    const updatedReadme = readFileSync(path.join(repoDir, 'README.md'), 'utf8');
    expect(updatedReadme.startsWith(proseTop)).toBe(true);
    expect(updatedReadme.endsWith(proseBottom)).toBe(true);
    expect(updatedReadme).toContain('flowchart LR');
    expect(updatedReadme).toContain('handler.ts');
    expect(updatedReadme).toContain('users.ts');

    // Drift check passes immediately
    const pass1 = runCli(['readme', 'check', repoDir, '--target', 'README.md'], repoDir);
    expect(pass1.status).toBe(0);

    // Editing surrounding prose + committing (new commit SHA, unchanged source/config) stays in sync!
    writeFiles(repoDir, {
      'README.md': updatedReadme.replace('Intro prose before diagram.', 'Updated intro prose with extra details.'),
    });
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'docs only edit']);
    const passAfterDocEdit = runCli(['readme', 'check', repoDir, '--target', 'README.md'], repoDir);
    expect(passAfterDocEdit.status).toBe(0);

    // Running generate again is a no-op (byte-for-byte stable)
    const genAgain = runCli(['readme', 'generate', repoDir, '--target', 'README.md', '--write'], repoDir);
    expect(genAgain.stdout).toContain('already up to date');

    // Source change adds a new module & dependency -> drift check fails and prints regeneration command
    writeFiles(repoDir, {
      'src/ui/App.tsx': "import { handle } from '../api/handler';\nexport const App = () => handle();\n",
    });
    git(repoDir, ['add', '.']);
    git(repoDir, ['commit', '-m', 'add ui module']);

    const driftFail = runCli(['readme', 'check', repoDir, '--target', 'README.md'], repoDir);
    expect(driftFail.status).toBe(2);
    expect(driftFail.stderr).toContain('DRIFT DETECTED');
    expect(driftFail.stderr).toContain('repolab readme generate');

    // Regenerate -> drift check passes again
    const regen = runCli(['readme', 'generate', repoDir, '--target', 'README.md', '--write'], repoDir);
    expect(regen.status).toBe(0);
    const pass2 = runCli(['readme', 'check', repoDir, '--target', 'README.md'], repoDir);
    expect(pass2.status).toBe(0);

    // Also verify separate tracked asset mode (.mmd file)
    const assetFile = path.join(repoDir, 'docs', 'architecture.mmd');
    const snap = analyzeOpen({ repoPath: repoDir }).snapshot;
    writeLivingReadmeOrAsset({ snapshot: snap, targetFile: assetFile, isAssetFile: true, write: true });
    const assetDrift = checkReadmeOrAssetDrift({
      snapshot: snap,
      targetFile: assetFile,
      isAssetFile: true,
      repoArg: repoDir,
    });
    expect(assetDrift.inSync).toBe(true);
  }, 30_000);
});
