import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  analyzeOpen,
  buildVideoStoryboard,
  createIntakeService,
  renderExplainerVideos,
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

function createStoredZipBuffer(entries: Array<{ name: string; content: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const data = entry.content;
    const localHeader = Buffer.alloc(30 + nameBuf.length);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt32LE(0, 14);
    localHeader.writeUInt32LE(data.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    nameBuf.copy(localHeader, 30);
    localParts.push(localHeader, data);

    const centralHeader = Buffer.alloc(46 + nameBuf.length);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt32LE(data.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt32LE(offset, 42);
    nameBuf.copy(centralHeader, 46);
    centralParts.push(centralHeader);

    offset += localHeader.length + data.length;
  }

  const centralSize = centralParts.reduce((s, b) => s + b.length, 0);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralSize, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, ...centralParts, eocd]);
}

function createSampleGitRepo(): string {
  const dir = makeTempDir('repolab-v08-repo-');
  git(dir, ['init']);
  git(dir, ['config', 'user.email', 'test@repolab.dev']);
  git(dir, ['config', 'user.name', 'RepoLab Test']);
  mkdirSync(path.join(dir, 'src'), { recursive: true });
  writeFileSync(path.join(dir, 'src/app.ts'), "import { svc } from './svc';\nexport const x = svc();\n", 'utf8');
  writeFileSync(path.join(dir, 'src/svc.ts'), 'export function svc() { return 1; }\n', 'utf8');
  git(dir, ['add', '.']);
  git(dir, ['commit', '-m', 'init']);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    rmSync(d, { recursive: true, force: true });
  }
});

describe('RepoLab v0.8 public Markdown routes, read-only MCP (HTTP + stdio), and video gallery/render', () => {
  it('enforces visibility boundaries across /:owner/:repo.md, remote HTTP POST /mcp, and video gallery', async () => {
    const pubSha = 'aaaa111111111111111111111111111111111111';
    const privSha = 'bbbb222222222222222222222222222222222222';
    const pubZip = createStoredZipBuffer([
      { name: 'acme-pub-111/src/index.ts', content: Buffer.from("import './api';\n", 'utf8') },
      { name: 'acme-pub-111/src/api.ts', content: Buffer.from('export const api = 1;\n', 'utf8') },
    ]);
    const privZip = createStoredZipBuffer([
      { name: 'acme-priv-222/src/secret.ts', content: Buffer.from('export const secret = 1;\n', 'utf8') },
    ]);

    const mockGh = createServer((req, res) => {
      const u = req.url ?? '/';
      if (u === '/repos/acme/pub') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ default_branch: 'main', private: false }));
      } else if (u === '/repos/acme/pub/commits/main') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ sha: pubSha }));
      } else if (u === `/repos/acme/pub/zipball/${pubSha}`) {
        res.writeHead(200, { 'Content-Type': 'application/zip' });
        res.end(pubZip);
      } else if (req.headers.authorization === 'Bearer ghp_tok') {
        if (u === '/repos/acme/priv') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ default_branch: 'main', private: true }));
        } else if (u === '/repos/acme/priv/commits/main') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ sha: privSha }));
        } else if (u === `/repos/acme/priv/zipball/${privSha}`) {
          res.writeHead(200, { 'Content-Type': 'application/zip' });
          res.end(privZip);
        } else {
          res.writeHead(404).end();
        }
      } else {
        res.writeHead(401).end();
      }
    });
    await new Promise<void>((resolve) => mockGh.listen(0, '127.0.0.1', resolve));
    const ghPort = (mockGh.address() as { port: number }).port;

    // Create a simulated cross-platform executable FFmpeg stub (.cmd on Windows / .sh elsewhere)
    // to verify exact ffmpeg argv framing + MP4 artifact registration end-to-end when paired with video tests.
    const binDir = makeTempDir('repolab-ffmpeg-stub-');
    const argsLog = path.join(binDir, 'ffmpeg-invocations.txt');
    let stubFfmpeg: string;
    if (process.platform === 'win32') {
      stubFfmpeg = path.join(binDir, 'ffmpeg.cmd');
      const helperJs = path.join(binDir, 'ffmpeg-stub.mjs').replace(/\\/g, '/');
      const argsLogFwd = argsLog.replace(/\\/g, '/');
      writeFileSync(
        helperJs,
        `import fs from 'node:fs';\nconst a = process.argv.slice(2);\nif (a[0] === '-version') process.exit(0);\nfs.appendFileSync(${JSON.stringify(argsLogFwd)}, a.join(' ') + '\\n');\nfs.writeFileSync(a[a.length - 1], 'MP4_STUB');\n`,
        'utf8',
      );
      writeFileSync(stubFfmpeg, `@echo off\r\n"${process.execPath}" "${helperJs}" %*\r\n`, 'utf8');
    } else {
      stubFfmpeg = path.join(binDir, 'ffmpeg');
      writeFileSync(
        stubFfmpeg,
        `#!/usr/bin/env sh\nif [ "$1" = "-version" ]; then echo "ffmpeg 7.0-stub"; exit 0; fi\necho "$@" >> "${argsLog}"\nfor last; do true; done\necho "MP4_STUB" > "$last"\n`,
        { mode: 0o755 },
      );
    }

    const videoOut = makeTempDir('repolab-vid-store-');
    const svc = await createIntakeService({
      githubApiBaseUrl: `http://127.0.0.1:${ghPort}`,
      videoOutDir: videoOut,
      ffmpegPath: stubFfmpeg,
    });
    const baseUrl = await svc.start();

    try {
      // Unpublished map Markdown route returns 404
      const unpubMd = await fetch(`${baseUrl}/acme/pub.md`);
      expect(unpubMd.status).toBe(404);

      // Publish public snapshot and ingest private snapshot
      const pubIngest = await (
        await fetch(`${baseUrl}/api/analyze/github`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ urlOrSlug: 'acme/pub', visibility: 'public' }),
        })
      ).json() as { id: string };

      const privRes = await fetch(`${baseUrl}/api/analyze/github`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ urlOrSlug: 'acme/priv', token: 'ghp_tok', visibility: 'private' }),
      });
      const privCookie = privRes.headers.get('set-cookie')!;
      const privIngest = (await privRes.json()) as { id: string };

      // Render public + private explainer videos (with allowSilentAudioFallback in offline test)
      const pubVid = await (
        await fetch(`${baseUrl}/api/snapshots/${pubIngest.id}/videos`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ targetDurationSec: 60, allowSilentAudioFallback: true }),
        })
      ).json() as { videoId: string; status: string; landscapeUrl: string; verticalUrl: string };
      expect(pubVid.status).toBe('rendered');
      expect(pubVid.landscapeUrl).toBeTruthy();
      expect(pubVid.verticalUrl).toBeTruthy();

      const recordedArgs = readFileSync(argsLog, 'utf8');
      expect(recordedArgs).toContain('scale=1280:720');
      expect(recordedArgs).toContain('scale=720:1280');
      expect(recordedArgs).toContain('captions.srt');
      expect(recordedArgs).toContain('-t 60');

      const privVid = await (
        await fetch(`${baseUrl}/api/snapshots/${privIngest.id}/videos`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: privCookie },
          body: JSON.stringify({ allowSilentAudioFallback: true }),
        })
      ).json() as { videoId: string };

      // Private video download forbidden to anonymous callers
      const unauthDl = await fetch(`${baseUrl}/api/videos/${privVid.videoId}/download/landscape`);
      expect(unauthDl.status).toBe(403);
      const authDl = await fetch(`${baseUrl}/api/videos/${privVid.videoId}/download/landscape`, {
        headers: { Cookie: privCookie },
      });
      expect(authDl.status).toBe(200);

      // Public Markdown URL returns architecture + Mermaid + public video metadata, NEVER private repo!
      const pubMd = await fetch(`${baseUrl}/acme/pub.md`);
      expect(pubMd.status).toBe(200);
      expect(pubMd.headers.get('content-type')).toContain('text/markdown');
      const mdBody = await pubMd.text();
      expect(mdBody).toContain('```mermaid');
      expect(mdBody).toContain(pubVid.videoId);

      const privMd = await fetch(`${baseUrl}/acme/priv.md`);
      expect(privMd.status).toBe(404);

      // Gallery HTML & repo /video route exclude private videos
      const galleryHtml = await (await fetch(`${baseUrl}/videos`)).text();
      expect(galleryHtml).toContain('acme/pub');
      expect(galleryHtml).not.toContain('acme/priv');
      const repoVideoHtml = await (await fetch(`${baseUrl}/acme/pub/video`)).text();
      expect(repoVideoHtml).toContain('captions_vtt');

      // Remote unauthenticated HTTP MCP queries
      const listRes = await (
        await fetch(`${baseUrl}/mcp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_published_maps', arguments: {} } }),
        })
      ).json() as { result: { content: Array<{ text: string }> } };
      const mapsJson = JSON.parse(listRes.result.content[0].text) as { maps: Array<{ repo: string }> };
      expect(mapsJson.maps.map((m) => m.repo)).toEqual(['pub']);

      const getPub = await (
        await fetch(`${baseUrl}/mcp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 2,
            method: 'tools/call',
            params: { name: 'get_architecture_map', arguments: { owner: 'acme', repo: 'pub' } },
          }),
        })
      ).json() as { result: { content: Array<{ text: string }> } };
      const mapPayload = JSON.parse(getPub.result.content[0].text) as { mermaid: string; videos: unknown[] };
      expect(mapPayload.mermaid).toContain('flowchart');
      expect(mapPayload.videos.length).toBe(1);

      const getPrivAttempt = await (
        await fetch(`${baseUrl}/mcp`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 3,
            method: 'tools/call',
            params: { name: 'get_architecture_map', arguments: { snapshotId: privIngest.id } },
          }),
        })
      ).json() as { error?: { code: number } };
      expect(getPrivAttempt.error?.code).toBe(-32004);
    } finally {
      await svc.close();
      await new Promise<void>((resolve) => mockGh.close(() => resolve()));
    }
  });

  it('communicates with a real local stdio MCP client subprocess and prepares storyboard, captions, and explicit missing-prereq status', async () => {
    const repo = createSampleGitRepo();
    const cliPath = path.resolve(__dirname, '../dist/cli.js');

    // Actual stdio MCP client exchange via child process
    const responses = await new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
      const proc = spawn(process.execPath, [cliPath, 'mcp', '--repo', repo], {
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let stdout = '';
      let stderr = '';
      proc.stdout.on('data', (d: Buffer) => (stdout += d.toString('utf8')));
      proc.stderr.on('data', (d: Buffer) => (stderr += d.toString('utf8')));
      proc.on('error', reject);
      proc.on('close', (code) => {
        if (code !== 0) {
          reject(new Error(`MCP stdio exited ${code}: ${stderr}`));
          return;
        }
        const parsed = stdout
          .trim()
          .split(/\r?\n/)
          .filter(Boolean)
          .map((ln) => JSON.parse(ln) as Record<string, unknown>);
        resolve(parsed);
      });

      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) + '\n');
      proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
      proc.stdin.write(
        JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: { name: 'get_dependency_paths', arguments: { fromFile: 'src/app.ts', toFile: 'src/svc.ts' } },
        }) + '\n',
      );
      proc.stdin.end();
    });

    expect(responses.length).toBe(3);
    expect((responses[0].result as { serverInfo: { name: string } }).serverInfo.name).toBe('repolab-read-only-mcp');
    const pathText = ((responses[2].result as { content: Array<{ text: string }> }).content[0]).text;
    expect(JSON.parse(pathText).paths[0].nodes).toEqual(['src/app.ts', 'src/svc.ts']);

    // Deterministic storyboard + captions + 16:9 / 9:16 PNG frames + explicit prerequisite reporting
    const report = analyzeOpen({ repoPath: repo, refName: 'HEAD' });
    const sb = buildVideoStoryboard(report, 60);
    expect(sb.totalDurationSec).toBe(60);
    expect(sb.srtCaptions).toContain('00:00:00,000 --> 00:00:12,000');
    expect(sb.vttCaptions).toContain('WEBVTT');

    const vidDir = makeTempDir('repolab-vid-nopre-');
    const prevOai = process.env.OPENAI_API_KEY;
    const prevEl = process.env.ELEVENLABS_API_KEY;
    delete process.env.OPENAI_API_KEY;
    delete process.env.ELEVENLABS_API_KEY;
    const missingRes = await renderExplainerVideos({
      report,
      outDir: vidDir,
      ffmpegPath: path.join(vidDir, 'nonexistent-ffmpeg'),
    });
    if (prevOai) process.env.OPENAI_API_KEY = prevOai;
    if (prevEl) process.env.ELEVENLABS_API_KEY = prevEl;

    expect(missingRes.status).toBe('prerequisite_missing');
    expect(missingRes.missingPrerequisites.length).toBe(2);
    expect(existsSync(path.join(vidDir, 'frames-16x9', 'scene-01.png'))).toBe(true);
    expect(existsSync(path.join(vidDir, 'frames-9x16', 'scene-01.png'))).toBe(true);
    expect(existsSync(missingRes.srtPath)).toBe(true);
    expect(existsSync(missingRes.vttPath)).toBe(true);
  });
});
