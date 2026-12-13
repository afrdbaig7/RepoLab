import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  analyzeOpen,
  buildContextPack,
  buildDeterministicDiagram,
  chatWithRepository,
  checkDocsStaleness,
  createIntakeService,
  generateAiDiagram,
  generateRepoDocs,
  resolveProviderConfigFromEnv,
  verifyProviderDiagnostics,
  type OpenReport,
  type ProviderKind,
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

function createSampleGitRepo(): string {
  const dir = makeTempDir('repolab-v06-repo-');
  git(dir, ['init']);
  git(dir, ['config', 'user.email', 'test@repolab.dev']);
  git(dir, ['config', 'user.name', 'RepoLab Test']);

  mkdirSync(path.join(dir, 'src/routes'), { recursive: true });
  mkdirSync(path.join(dir, 'src/services'), { recursive: true });
  mkdirSync(path.join(dir, 'src/db'), { recursive: true });

  writeFileSync(
    path.join(dir, 'src/routes/checkout.ts'),
    [
      "import { processCheckout } from '../services/checkoutService';",
      '',
      'export function handleCheckoutRoute(orderId: string) {',
      '  return processCheckout(orderId);',
      '}',
      '',
    ].join('\n'),
    'utf8',
  );
  writeFileSync(
    path.join(dir, 'src/services/checkoutService.ts'),
    [
      "import { saveOrder } from '../db/orders';",
      '',
      'export function processCheckout(orderId: string) {',
      '  return saveOrder(orderId);',
      '}',
      '',
    ].join('\n'),
    'utf8',
  );
  writeFileSync(
    path.join(dir, 'src/db/orders.ts'),
    [
      'export function saveOrder(orderId: string) {',
      '  return { id: orderId, saved: true };',
      '}',
      '',
    ].join('\n'),
    'utf8',
  );
  // Ignored secret file inside src/services for exclusion preview
  writeFileSync(path.join(dir, 'src/services/secret.key'), 'PRIVATE', 'utf8');

  git(dir, ['add', '.']);
  git(dir, ['commit', '-m', 'initial']);
  return dir;
}

interface CapturedCall {
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: Record<string, unknown>;
}

async function startMockLlmServer(
  handler: (reqPath: string, call: CapturedCall, res: ServerResponse, req: IncomingMessage) => void | Promise<void>,
): Promise<{ baseUrl: string; calls: CapturedCall[]; close: () => Promise<void> }> {
  const calls: CapturedCall[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      let body: Record<string, unknown> = {};
      try {
        body = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
      } catch {
        body = {};
      }
      const call: CapturedCall = {
        path: req.url ?? '/',
        headers: req.headers,
        body,
      };
      calls.push(call);
      void Promise.resolve(handler(req.url ?? '/', call, res, req));
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address() as { port: number };
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    calls,
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    rmSync(d, { recursive: true, force: true });
  }
});

describe('RepoLab v0.6 AI diagrams, multi-provider chat, context pack, and repo docs', () => {
  it('supports GD3 deterministic map, streaming AI diagram, unsupported citation handling, cancellation, and retry', async () => {
    const repo = createSampleGitRepo();
    const report: OpenReport = analyzeOpen({ repoPath: repo, refName: 'HEAD' });

    // 1. No-key deterministic map works offline cleanly
    const det = buildDeterministicDiagram(report);
    expect(det.status).toBe('deterministic_fallback');
    expect(det.mode).toBe('deterministic');
    expect(det.mermaid).toContain('flowchart LR');
    expect(det.components.length).toBeGreaterThanOrEqual(3);
    expect(det.components.some((c) => c.files.includes('src/routes/checkout.ts'))).toBe(true);

    // 2. Missing key yields explicit error state + deterministic fallback intact
    const prevKey = process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    const missingRes = await generateAiDiagram({
      report,
      providerConfig: resolveProviderConfigFromEnv('openai'),
    });
    if (prevKey) process.env.OPENAI_API_KEY = prevKey;
    expect(missingRes.status).toBe('error');
    expect(missingRes.errorCode).toBe('missing_key');
    expect(missingRes.components.length).toBeGreaterThanOrEqual(3);

    // 3. Streaming SSE AI diagram with validated source links, plus hallucinated link detection & cancellation
    let mode: 'valid' | 'unsupported' | 'hang' | 'fail500' = 'valid';
    const mock = await startMockLlmServer(async (_reqPath, _call, res, req) => {
      if (mode === 'fail500') {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('upstream error');
        return;
      }
      if (mode === 'hang') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '{' } }] })}\n\n`);
        res.on('close', () => {
          if (!res.writableEnded) res.end();
        });
        return;
      }
      const payload =
        mode === 'valid'
          ? {
              explanation: 'Checkout route calls CheckoutService which writes Orders DB.',
              components: [
                {
                  id: 'routes',
                  label: 'Checkout Route',
                  layer: 'routes',
                  description: 'HTTP route entrypoint',
                  files: ['src/routes/checkout.ts'],
                },
                {
                  id: 'db',
                  label: 'Orders DB',
                  layer: 'db',
                  description: 'Order persistence',
                  files: ['src/db/orders.ts'],
                },
              ],
              connections: [{ from: 'routes', to: 'db', label: 'persists via service' }],
            }
          : {
              explanation: 'Includes hallucinated file reference.',
              components: [
                {
                  id: 'ghost',
                  label: 'Nonexistent Service',
                  layer: 'unknown',
                  files: ['src/does/not/exist.ts'],
                },
              ],
              connections: [],
            };

      const jsonText = JSON.stringify(payload);
      const mid = Math.floor(jsonText.length / 2);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: jsonText.slice(0, mid) } }] })}\n\n`);
      await new Promise((r) => setTimeout(r, 15));
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: jsonText.slice(mid) } }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });

    try {
      const streamedChunks: string[] = [];
      const aiRes = await generateAiDiagram({
        report,
        providerConfig: { provider: 'openai', apiKey: 'test-key', baseUrl: `${mock.baseUrl}/v1`, model: 'gpt-4o-mini' },
        onChunk: (c) => streamedChunks.push(c),
      });
      expect(aiRes.status).toBe('ready');
      expect(aiRes.mode).toBe('ai');
      expect(streamedChunks.length).toBeGreaterThanOrEqual(2);
      expect(aiRes.components[0].sourceLinks[0].file).toBe('src/routes/checkout.ts');
      expect(aiRes.mermaid).toContain('Checkout Route');

      // Unsupported evidence produces explicit state
      mode = 'unsupported';
      const unsupportedRes = await generateAiDiagram({
        report,
        providerConfig: { provider: 'openai', apiKey: 'test-key', baseUrl: `${mock.baseUrl}/v1` },
      });
      expect(unsupportedRes.status).toBe('unsupported_evidence');
      expect(unsupportedRes.unsupportedLinks.length).toBe(1);
      expect(unsupportedRes.unsupportedLinks[0].candidate.file).toBe('src/does/not/exist.ts');

      // Failed provider status 500
      mode = 'fail500';
      const failedRes = await generateAiDiagram({
        report,
        providerConfig: { provider: 'openai', apiKey: 'test-key', baseUrl: `${mock.baseUrl}/v1` },
      });
      expect(failedRes.status).toBe('error');
      expect(failedRes.errorCode).toBe('provider_error');

      // Cancellation via AbortController, followed by clean retry
      mode = 'hang';
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 30);
      const cancelRes = await generateAiDiagram({
        report,
        providerConfig: { provider: 'openai', apiKey: 'test-key', baseUrl: `${mock.baseUrl}/v1` },
        signal: ac.signal,
      });
      expect(cancelRes.status).toBe('cancelled');

      mode = 'valid';
      const retryRes = await generateAiDiagram({
        report,
        providerConfig: { provider: 'openai', apiKey: 'test-key', baseUrl: `${mock.baseUrl}/v1` },
      });
      expect(retryRes.status).toBe('ready');
    } finally {
      await mock.close();
    }
  });

  it('verifies GV5 multi-turn repo chat across OpenAI, Anthropic, Gemini, Groq, Local providers and rejects invalid citations', async () => {
    const repo = createSampleGitRepo();
    const report = analyzeOpen({ repoPath: repo, refName: 'HEAD' });

    const diag = verifyProviderDiagnostics();
    expect(diag.map((d) => d.provider)).toEqual(['openai', 'anthropic', 'gemini', 'groq', 'local']);

    let forceInvalidCitation = false;
    const mock = await startMockLlmServer((reqPath, call, res) => {
      const answerPayload = forceInvalidCitation
        ? {
            answer: 'It lives in src/hallucinated.ts.',
            citations: [{ file: 'src/hallucinated.ts', startLine: 1, endLine: 3 }],
          }
        : {
            answer: 'handleCheckoutRoute delegates to processCheckout.',
            citations: [
              {
                file: 'src/routes/checkout.ts',
                startLine: 3,
                endLine: 5,
                quote: 'handleCheckoutRoute',
              },
            ],
          };
      const text = JSON.stringify(answerPayload);

      if (reqPath.includes('/v1/messages')) {
        expect(call.headers['x-api-key']).toBe('anth-key');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ content: [{ type: 'text', text }] }));
        return;
      }
      if (reqPath.includes(':generateContent')) {
        expect(call.headers['x-goog-api-key']).toBe('gem-key');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: text } }] }));
    });

    try {
      const configs: Array<{ provider: ProviderKind; apiKey?: string; baseUrl: string }> = [
        { provider: 'openai', apiKey: 'oai-key', baseUrl: `${mock.baseUrl}/v1` },
        { provider: 'anthropic', apiKey: 'anth-key', baseUrl: mock.baseUrl },
        { provider: 'gemini', apiKey: 'gem-key', baseUrl: mock.baseUrl },
        { provider: 'groq', apiKey: 'groq-key', baseUrl: `${mock.baseUrl}/openai/v1` },
        { provider: 'local', baseUrl: `${mock.baseUrl}/v1` },
      ];

      for (const cfg of configs) {
        const res = await chatWithRepository({
          report,
          question: 'How does checkout route work?',
          history: [{ role: 'user', content: 'Inspect routes.' }, { role: 'assistant', content: 'Ready.' }],
          providerConfig: cfg,
        });
        expect(res.status).toBe('answered');
        expect(res.citations.length).toBe(1);
        expect(res.citations[0].file).toBe('src/routes/checkout.ts');
        expect(res.citations[0].excerpt).toContain('handleCheckoutRoute');
      }

      // Hallucinated file citation must be explicitly rejected
      forceInvalidCitation = true;
      const rejected = await chatWithRepository({
        report,
        question: 'Where is hallucinated file?',
        providerConfig: configs[0],
      });
      expect(rejected.status).toBe('citation_rejected');
      expect(rejected.answer).toBe('');
      expect(rejected.rejectedCitations[0].candidate.file).toBe('src/hallucinated.ts');
    } finally {
      await mock.close();
    }
  });

  it('builds deterministic GV6 context packs with selection, exclusions, budget truncation, and GV7 docs + stale check + service endpoints', async () => {
    const repo = createSampleGitRepo();
    const reportV1 = analyzeOpen({ repoPath: repo, refName: 'HEAD' });

    // GV6: symbol + neighborhood + folder exclusion preview + budget truncation
    const pack = buildContextPack(reportV1, {
      focusFile: 'src/services/checkoutService.ts',
      folders: ['src/services'],
      symbols: ['processCheckout'],
      neighborhoodDepth: 1,
      tokenBudget: 8000,
    });
    expect(pack.manifest.selectedFiles).toEqual([
      'src/services/checkoutService.ts',
      'src/db/orders.ts',
      'src/routes/checkout.ts',
    ]);
    expect(pack.manifest.excludedMatches.some((e) => e.path === 'src/services/secret.key')).toBe(true);
    expect(pack.markdown).toContain('processCheckout');

    const tinyPack = buildContextPack(reportV1, {
      files: ['src/routes/checkout.ts', 'src/services/checkoutService.ts', 'src/db/orders.ts'],
      tokenBudget: 80,
    });
    expect(tinyPack.manifest.truncated).toBe(true);
    expect(tinyPack.manifest.omittedFiles.length + tinyPack.entries.filter((e) => e.status === 'truncated').length).toBeGreaterThan(0);

    // GV7: repo docs + module scope + staleness after new commit
    const repoDocs = await generateRepoDocs({ report: reportV1, scope: 'repo' });
    expect(repoDocs.status).toBe('ready');
    expect(repoDocs.documents.map((d) => d.filename)).toEqual([
      'architecture.md',
      'entry-points.md',
      'modules.md',
      'onboarding.md',
    ]);
    expect(repoDocs.documents[0].markdown).toContain('src/routes/checkout.ts#L1');

    const modDocs = await generateRepoDocs({
      report: reportV1,
      scope: 'module',
      targetModule: 'src/services',
      kinds: ['modules'],
    });
    expect(modDocs.documents[0].citedFiles).toEqual(['src/services/checkoutService.ts']);

    expect(checkDocsStaleness(repoDocs.snapshotIdentity, reportV1).stale).toBe(false);

    writeFileSync(
      path.join(repo, 'src/db/orders.ts'),
      'export function saveOrder(orderId: string) { return { id: orderId, v: 2 }; }\n',
      'utf8',
    );
    git(repo, ['add', '.']);
    git(repo, ['commit', '-m', 'update orders']);
    const reportV2 = analyzeOpen({ repoPath: repo, refName: 'HEAD' });
    const staleCheck = checkDocsStaleness(repoDocs.snapshotIdentity, reportV2);
    expect(staleCheck.stale).toBe(true);
    expect(staleCheck.reasons.length).toBeGreaterThanOrEqual(1);

    // CLI context-pack & docs generate
    const cliPath = path.resolve(__dirname, '../dist/cli.js');
    const outPack = makeTempDir('repolab-pack-out-');
    const outDocs = makeTempDir('repolab-docs-out-');
    execFileSync(process.execPath, [cliPath, 'context-pack', repo, '--focus', 'src/routes/checkout.ts', '--out', outPack], {
      windowsHide: true,
    });
    expect(existsSync(path.join(outPack, 'context.md'))).toBe(true);
    expect(existsSync(path.join(outPack, 'context-manifest.json'))).toBe(true);

    execFileSync(process.execPath, [cliPath, 'docs', 'generate', repo, '--out', outDocs], {
      windowsHide: true,
    });
    expect(readFileSync(path.join(outDocs, 'architecture.md'), 'utf8')).toContain('Architecture Overview');

    // Service v0.6 endpoints + private isolation check
    const svc = await createIntakeService({ allowLocalIntake: true });
    const baseUrl = await svc.start();
    try {
      const ingest = await fetch(`${baseUrl}/api/analyze/local`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dirPath: repo, ref: 'HEAD', visibility: 'private' }),
      });
      const cookie = ingest.headers.get('set-cookie')!;
      const { id } = (await ingest.json()) as { id: string };

      // Unauthorized caller rejected
      const unauthPack = await fetch(`${baseUrl}/api/snapshots/${id}/context-pack`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      expect(unauthPack.status).toBe(403);

      // Authorized caller gets context pack & SSE ai-diagram deterministic fallback
      const authPack = await fetch(`${baseUrl}/api/snapshots/${id}/context-pack`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ focusFile: 'src/routes/checkout.ts' }),
      });
      expect(authPack.status).toBe(200);

      const sseRes = await fetch(`${baseUrl}/api/snapshots/${id}/ai-diagram`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ stream: true }),
      });
      const sseBody = await sseRes.text();
      expect(sseBody).toContain('event: delta');
      expect(sseBody).toContain('event: done');

      const statusRes = await fetch(`${baseUrl}/api/providers/status`);
      const statusJson = (await statusRes.json()) as { providers: unknown[] };
      expect(statusJson.providers.length).toBe(5);
    } finally {
      await svc.close();
    }
  }, 30_000);
});
