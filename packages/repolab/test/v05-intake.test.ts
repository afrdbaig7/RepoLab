import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  analyzeLocalDirectory,
  analyzeOpen,
  analyzeZipArchive,
  createIntakeService,
} from '../src/index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const target = path.join(
    os.tmpdir(),
    `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  );
  mkdirSync(target, { recursive: true });
  tempDirs.push(target);
  return target;
}

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i];
    for (let j = 0; j < 8; j++) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createStoredZipBuffer(entries: Array<{ name: string; content: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const crc = crc32(e.content);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8
    localHeader.writeUInt16LE(0, 8); // store
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(e.content.length, 18);
    localHeader.writeUInt32LE(e.content.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, e.content);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(e.content.length, 20);
    centralHeader.writeUInt32LE(e.content.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + e.content.length;
  }

  const centralBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralBuf, eocd]);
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

afterAll(() => {
  for (const d of tempDirs) {
    try {
      rmSync(d, { recursive: true, force: true });
    } catch {
      // ignore cleanup timing
    }
  }
});

describe('RepoLab v0.5 intake parity, Python/notebook/framework adapters, and Fastify service', () => {
  it('yields equivalent graphs across Git, local directory, and ZIP intake including Python & notebooks', async () => {
    const projectFiles: Record<string, string> = {
      'tsconfig.json': JSON.stringify({
        compilerOptions: { moduleResolution: 'Bundler', jsx: 'react-jsx' },
      }),
      'src/app/checkout/page.tsx': [
        "'use client';",
        "import React from 'react';",
        "import { submitOrder } from '../../server/orders';",
        'export default function CheckoutPage() { return submitOrder(); }',
        '',
      ].join('\n'),
      'src/server/orders.ts': [
        "import express from 'express';",
        'const router = express.Router();',
        "router.post('/api/orders', () => {});",
        'export function submitOrder() { return "ok"; }',
        '',
      ].join('\n'),
      'pyapp/__init__.py': '',
      'pyapp/helpers.py': 'def clean(v):\n    return v.strip()\n',
      'pyapp/worker.py': 'from .helpers import clean\n\ndef run(x):\n    return clean(x)\n',
      'notebooks/explore.ipynb': JSON.stringify({
        cells: [
          { cell_type: 'markdown', source: ['# Exploration'] },
          { cell_type: 'code', source: ['%matplotlib inline\n', 'from pyapp.worker import run\n', 'run("hi")\n'] },
        ],
        metadata: { kernelspec: { language: 'python', name: 'python3' } },
      }),
    };

    // 1. Local non-Git directory
    const dirPath = makeTempDir('repolab-v05-dir');
    for (const [rel, content] of Object.entries(projectFiles)) {
      const abs = path.join(dirPath, rel);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, content, 'utf8');
    }
    const dirReport = analyzeLocalDirectory({ dirPath });

    // 2. Git repo
    const gitDir = makeTempDir('repolab-v05-git');
    git(gitDir, ['init', '-b', 'main']);
    for (const [rel, content] of Object.entries(projectFiles)) {
      const abs = path.join(gitDir, rel);
      mkdirSync(path.dirname(abs), { recursive: true });
      writeFileSync(abs, content, 'utf8');
    }
    git(gitDir, ['add', '.']);
    git(gitDir, ['commit', '-m', 'init']);
    const gitReport = analyzeOpen({ repoPath: gitDir });

    // 3. ZIP archive (wrapped in a GitHub-style top-level folder)
    const zipBuf = createStoredZipBuffer(
      Object.entries(projectFiles).map(([rel, content]) => ({
        name: `repo-main/${rel}`,
        content: Buffer.from(content, 'utf8'),
      })),
    );
    const zipReport = await analyzeZipArchive({
      zipBuffer: zipBuf,
      archiveName: 'repo.zip',
    });

    // Equivalence checks across all 3 intake paths
    const normalizeEdges = (r: typeof dirReport) => r.snapshot.edges.map((e) => e.id).sort();
    const normalizeMods = (r: typeof dirReport) => r.snapshot.modules.map((m) => m.id).sort();

    expect(normalizeMods(dirReport)).toEqual(normalizeMods(gitReport));
    expect(normalizeMods(zipReport)).toEqual(normalizeMods(gitReport));
    expect(normalizeEdges(dirReport)).toEqual(normalizeEdges(gitReport));
    expect(normalizeEdges(zipReport)).toEqual(normalizeEdges(gitReport));

    expect(dirReport.snapshot.meta.provenance?.contentIdentity).toBe(
      gitReport.snapshot.meta.provenance?.contentIdentity,
    );
    expect(zipReport.snapshot.meta.provenance?.contentIdentity).toBe(
      gitReport.snapshot.meta.provenance?.contentIdentity,
    );
    expect(gitReport.snapshot.meta.provenance?.verifiedCommit).toMatch(/^[a-f0-9]{40}$/);
    expect(dirReport.snapshot.meta.provenance?.verifiedCommit).toBeNull();
    expect(zipReport.snapshot.meta.provenance?.verifiedCommit).toBeNull();

    // Verify Python + Notebook + Next.js + React + Express extraction & resolution
    expect(normalizeEdges(gitReport)).toContain('pyapp/worker.py->pyapp/helpers.py');
    expect(normalizeEdges(gitReport)).toContain('notebooks/explore.ipynb->pyapp/worker.py');
    expect(normalizeEdges(gitReport)).toContain('src/app/checkout/page.tsx->src/server/orders.ts');
    expect(gitReport.snapshot.meta.frameworksDetected).toEqual(
      expect.arrayContaining(['express', 'nextjs', 'react']),
    );

    // Reject zip-slip traversal
    const badZip = createStoredZipBuffer([
      { name: '../evil.ts', content: Buffer.from('export const x = 1;', 'utf8') },
    ]);
    await expect(analyzeZipArchive({ zipBuffer: badZip, archiveName: 'bad.zip' })).rejects.toThrow(
      /Unsafe ZIP entry path|invalid relative path/i,
    );
  });

  it('serves public GitHub direct links and isolates private repositories & credentials in Fastify service', async () => {
    const publicSha = '1111111111111111111111111111111111111111';
    const privateSha = '2222222222222222222222222222222222222222';
    const validToken = 'ghp_valid_read_token_12345';

    const publicZip = createStoredZipBuffer([
      { name: 'acme-webapp-111/src/index.ts', content: Buffer.from("import './api';\n", 'utf8') },
      { name: 'acme-webapp-111/src/api.ts', content: Buffer.from('export const ok = true;\n', 'utf8') },
    ]);
    const privateZip = createStoredZipBuffer([
      { name: 'acme-secret-222/src/vault.ts', content: Buffer.from('export const SECRET_KEY = "private";\n', 'utf8') },
    ]);

    const mockGh = createServer((req, res) => {
      const u = req.url ?? '';
      const auth = req.headers.authorization;
      if (u === '/repos/acme/webapp') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ default_branch: 'main', private: false }));
      } else if (u === '/repos/acme/webapp/commits/main') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ sha: publicSha }));
      } else if (u === `/repos/acme/webapp/zipball/${publicSha}`) {
        res.writeHead(200, { 'Content-Type': 'application/zip' });
        res.end(publicZip);
      } else if (u.startsWith('/repos/acme/secret')) {
        if (auth !== `Bearer ${validToken}`) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ message: 'Bad credentials' }));
          return;
        }
        if (u === '/repos/acme/secret') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ default_branch: 'main', private: true }));
        } else if (u === '/repos/acme/secret/commits/main') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ sha: privateSha }));
        } else if (u === `/repos/acme/secret/zipball/${privateSha}`) {
          res.writeHead(200, { 'Content-Type': 'application/zip' });
          res.end(privateZip);
        } else {
          res.writeHead(404).end();
        }
      } else {
        res.writeHead(404).end();
      }
    });

    await new Promise<void>((resolve) => mockGh.listen(0, '127.0.0.1', resolve));
    const ghPort = (mockGh.address() as { port: number }).port;

    const svc = await createIntakeService({
      githubApiBaseUrl: `http://127.0.0.1:${ghPort}`,
    });
    const baseUrl = await svc.start();

    try {
      // 1. Short direct public URL /:owner/:repo works anonymously (GD1)
      const pubDirect = await fetch(`${baseUrl}/acme/webapp?ref=main`);
      expect(pubDirect.status).toBe(200);
      const pubHtml = await pubDirect.text();
      expect(pubHtml).toContain('acme/webapp');
      expect(pubHtml).toContain('"page":"workspace"');
      const image = await fetch(`${baseUrl}/acme/webapp/diagram.png`);
      expect(image.headers.get('content-type')).toContain('image/png');
      expect(Buffer.from(await image.arrayBuffer()).subarray(1, 4).toString()).toBe('PNG');
      const hidden = await fetch(`${baseUrl}/api/analyze/github`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urlOrSlug: 'acme/webapp', visibility: 'private' }),
      });
      const hiddenJson = await hidden.json() as { visibility: string; viewUrl: string };
      expect(hiddenJson.visibility).toBe('private');
      expect((await fetch(baseUrl + hiddenJson.viewUrl)).status).toBe(403);
      expect((await fetch(`${baseUrl}/acme/secret/diagram.png`)).status).toBe(404);
      expect(pubHtml).toContain('src/index.ts');

      // 2. Private repo with bad token returns 401 and echoes no token
      const badAuthRes = await fetch(`${baseUrl}/api/analyze/github`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urlOrSlug: 'acme/secret', token: 'wrong-token' }),
      });
      expect(badAuthRes.status).toBe(401);
      const badText = await badAuthRes.text();
      expect(badText).not.toContain('wrong-token');

      // 3. Private repo with valid token succeeds & issues session isolation token (GD2)
      const privRes = await fetch(`${baseUrl}/api/analyze/github`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urlOrSlug: 'https://github.com/acme/secret', token: validToken }),
      });
      expect(privRes.status).toBe(200);
      const privJson = (await privRes.json()) as {
        id: string;
        visibility: string;
        sessionToken: string;
        credentialRetained: boolean;
      };
      expect(privJson.visibility).toBe('private');
      expect(privJson.credentialRetained).toBe(false);
      expect(privJson.sessionToken).toBeTruthy();

      // Authorized session can read private snapshot, and token was NOT persisted in report JSON
      const authedSnap = await fetch(`${baseUrl}/api/snapshots/${privJson.id}`, {
        headers: { 'x-repolab-session': privJson.sessionToken },
      });
      expect(authedSnap.status).toBe(200);
      const snapText = await authedSnap.text();
      expect(snapText).toContain('src/vault.ts');
      expect(snapText).not.toContain(validToken);

      // 4. Unauthorized browser session receives NEITHER data NOR private metadata
      const unauthSnap = await fetch(`${baseUrl}/api/snapshots/${privJson.id}`);
      expect(unauthSnap.status).toBe(403);
      const unauthText = await unauthSnap.text();
      expect(unauthText).not.toContain('vault.ts');
      expect(unauthText).not.toContain('acme/secret');

      const unauthList = await fetch(`${baseUrl}/api/snapshots`);
      const listJson = (await unauthList.json()) as { snapshots: Array<{ id: string; repo: string }> };
      expect(listJson.snapshots.some((s) => s.id === privJson.id || s.repo === 'secret')).toBe(false);

      // 5. Credential & private session removal revokes access
      const clearRes = await fetch(`${baseUrl}/api/credentials/clear`, {
        method: 'POST',
        headers: { 'x-repolab-session': privJson.sessionToken },
      });
      expect(clearRes.status).toBe(200);
      const clearJson = (await clearRes.json()) as { cleared: boolean; deletedPrivateCount: number };
      expect(clearJson.cleared).toBe(true);
      expect(clearJson.deletedPrivateCount).toBe(1);

      const afterClear = await fetch(`${baseUrl}/api/snapshots/${privJson.id}`, {
        headers: { 'x-repolab-session': privJson.sessionToken },
      });
      expect(afterClear.status).toBe(404);
    } finally {
      await svc.close();
      mockGh.close();
    }
  }, 30_000);
});
