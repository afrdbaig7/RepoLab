import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import multipart from '@fastify/multipart';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { analyzeGitHubRepo, analyzeLocalDirectory, analyzeOpen, analyzeZipArchive } from './analyze.js';
import {
  chatWithRepository,
  checkDocsStaleness,
  generateAiDiagram,
  generateRepoDocs,
  type ChatTurn,
  type RepoDocKind,
  type RepoDocsSnapshotIdentity,
} from './ai-features.js';
import { buildContextPack, type ContextPackSelection } from './context-pack.js';
import { renderStandaloneHtml } from './export.js';
import { MAX_ZIP_ARCHIVE_BYTES, parseGitHubTarget } from './intake.js';
import {
  createSqliteMcpProvider,
  handleMcpJsonRpc,
  renderArchitectureMarkdown,
  type JsonRpcRequest,
} from './mcp.js';
import { renderExplainerVideos } from './media.js';
import { MaintainerTraceRecorder } from './observability.js';
import { runSourcePatchOverlay } from './overlay.js';
import {
  buildPinnedZodDemoArtifacts,
  evaluateUpgradeCheck,
  runUpgradeOverlayFix,
} from './upgrade-check.js';
import {
  resolveProviderConfigFromEnv,
  verifyProviderDiagnostics,
  type ProviderConfig,
  type ProviderKind,
} from './providers.js';
import { resolveViewerDistDir } from './server.js';
import type { OpenReport } from './types.js';

export interface GitHubOAuthConfig {
  clientId?: string;
  clientSecret?: string;
  authorizeUrl?: string;
  tokenUrl?: string;
  redirectUri?: string;
  scope?: string;
}

export interface ServiceOptions {
  port?: number;
  host?: string;
  dbPath?: string;
  githubApiBaseUrl?: string;
  allowLocalIntake?: boolean;
  maxConcurrentJobs?: number;
  maxQueuedJobs?: number;
  trustedProviders?: Partial<Record<ProviderKind, Partial<ProviderConfig>>>;
  githubOAuth?: GitHubOAuthConfig;
  traceRecorder?: MaintainerTraceRecorder;
  videoOutDir?: string;
  ffmpegPath?: string;
}

interface StoredSnapshotRow {
  id: string;
  visibility: 'public' | 'private';
  owner: string | null;
  repo: string | null;
  ref_name: string;
  commit_id: string;
  content_identity: string;
  session_hash: string | null;
  report_json: string;
  created_at: string;
}

function sha256(val: string): string {
  return createHash('sha256').update(val, 'utf8').digest('hex');
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    const k = part.slice(0, eq).trim();
    const v = part.slice(eq + 1).trim();
    if (k) out[k] = decodeURIComponent(v);
  }
  return out;
}

function extractCallerSessionToken(req: FastifyRequest): string | null {
  const headerToken = req.headers['x-repolab-session'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies.repolab_session ?? null;
}

class BoundedJobQueue {
  private active = 0;
  private queued = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(
    private readonly maxConcurrent: number,
    private readonly maxQueued: number,
  ) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.maxConcurrent) {
      if (this.queued >= this.maxQueued) {
        const err = new Error('Analysis queue is full; try again shortly.');
        (err as Error & { statusCode?: number }).statusCode = 429;
        throw err;
      }
      this.queued++;
      await new Promise<void>((resolve) => this.waiters.push(resolve));
      this.queued--;
    }

    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      const next = this.waiters.shift();
      if (next) next();
    }
  }
}

export async function createIntakeService(options: ServiceOptions = {}): Promise<{
  app: FastifyInstance;
  start: () => Promise<string>;
  close: () => Promise<void>;
  db: DatabaseSync;
}> {
  const dbPath = options.dbPath ?? ':memory:';
  if (dbPath !== ':memory:') {
    mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS snapshots (
      id TEXT PRIMARY KEY,
      visibility TEXT NOT NULL,
      owner TEXT,
      repo TEXT,
      ref_name TEXT NOT NULL,
      commit_id TEXT NOT NULL,
      content_identity TEXT NOT NULL,
      session_hash TEXT,
      report_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_snapshots_owner_repo ON snapshots(owner, repo, visibility);
    CREATE TABLE IF NOT EXISTS videos (
      id TEXT PRIMARY KEY,
      snapshot_id TEXT NOT NULL,
      visibility TEXT NOT NULL,
      owner TEXT,
      repo TEXT,
      commit_id TEXT NOT NULL,
      session_hash TEXT,
      status TEXT NOT NULL,
      duration_sec INTEGER NOT NULL,
      out_dir TEXT NOT NULL,
      landscape_path TEXT,
      vertical_path TEXT,
      srt_path TEXT NOT NULL,
      vtt_path TEXT NOT NULL,
      storyboard_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  const videoBaseDir =
    options.videoOutDir ?? path.join(os.tmpdir(), 'repolab-videos');
  const mcpProvider = createSqliteMcpProvider(db);

  const app = Fastify({
    logger: false,
    bodyLimit: 2 * 1024 * 1024,
    requestTimeout: 30_000,
  });

  await app.register(multipart, {
    limits: {
      fileSize: MAX_ZIP_ARCHIVE_BYTES,
      files: 1,
    },
  });

  const queue = new BoundedJobQueue(
    options.maxConcurrentJobs ?? 2,
    options.maxQueuedJobs ?? 8,
  );
  const viewerDir = resolveViewerDistDir();
  const viewerHtmlTemplate = readFileSync(path.join(viewerDir, 'index.html'), 'utf8');

  app.addHook('onSend', async (_req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
  });

  const insertStmt = db.prepare(`
    INSERT INTO snapshots (id, visibility, owner, repo, ref_name, commit_id, content_identity, session_hash, report_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const saveSnapshot = (
    report: OpenReport,
    visibility: 'public' | 'private',
    owner: string | null,
    repo: string | null,
    sessionHash: string | null,
  ): string => {
    const id = randomUUID();
    const contentIdentity = report.snapshot.meta.provenance?.contentIdentity ?? report.snapshot.meta.commitId;
    insertStmt.run(
      id,
      visibility,
      owner,
      repo,
      report.snapshot.meta.refName,
      report.snapshot.meta.commitId,
      contentIdentity,
      sessionHash,
      JSON.stringify(report),
      new Date().toISOString(),
    );
    return id;
  };

  const getAuthorizedSnapshot = (
    id: string,
    callerSessionToken: string | null,
  ): { row: StoredSnapshotRow | null; forbidden: boolean } => {
    const row = db
      .prepare('SELECT * FROM snapshots WHERE id = ?')
      .get(id) as StoredSnapshotRow | undefined;
    if (!row) return { row: null, forbidden: false };
    if (row.visibility === 'public') return { row, forbidden: false };
    if (!callerSessionToken || !row.session_hash) return { row: null, forbidden: true };
    if (sha256(callerSessionToken) !== row.session_hash) return { row: null, forbidden: true };
    return { row, forbidden: false };
  };

  const ensureSession = (req: FastifyRequest, reply: FastifyReply): { token: string; hash: string } => {
    const existing = extractCallerSessionToken(req);
    const token = existing ?? randomBytes(24).toString('hex');
    if (!existing) {
      reply.header(
        'Set-Cookie',
        `repolab_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax`,
      );
    }
    return { token, hash: sha256(token) };
  };

  app.get('/api/health', async () => ({
    status: 'ok',
    service: 'repolab-intake',
  }));

  app.get('/api/snapshots', async (req) => {
    const callerToken = extractCallerSessionToken(req);
    const callerHash = callerToken ? sha256(callerToken) : null;
    const rows = db
      .prepare(
        `SELECT id, visibility, owner, repo, ref_name, commit_id, content_identity, created_at
         FROM snapshots
         WHERE visibility = 'public' OR (visibility = 'private' AND session_hash = ?)
         ORDER BY created_at DESC
         LIMIT 50`,
      )
      .all(callerHash ?? '__never_match__') as Array<Omit<StoredSnapshotRow, 'report_json' | 'session_hash'>>;

    return { snapshots: rows };
  });

  app.get('/api/snapshots/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { row, forbidden } = getAuthorizedSnapshot(id, extractCallerSessionToken(req));
    if (forbidden) {
      return reply.code(403).send({ error: 'Unauthorized access to private snapshot.' });
    }
    if (!row) {
      return reply.code(404).send({ error: 'Snapshot not found.' });
    }
    return reply.type('application/json; charset=utf-8').send(row.report_json);
  });

  app.get('/api/snapshots/:id/view', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { row, forbidden } = getAuthorizedSnapshot(id, extractCallerSessionToken(req));
    if (forbidden) {
      return reply.code(403).send({ error: 'Unauthorized access to private snapshot.' });
    }
    if (!row) {
      return reply.code(404).send({ error: 'Snapshot not found.' });
    }
    const html = renderStandaloneHtml(JSON.parse(row.report_json) as OpenReport, viewerHtmlTemplate);
    return reply.type('text/html; charset=utf-8').send(html);
  });

  app.post('/api/analyze/github', async (req, reply) => {
    const body = (req.body ?? {}) as {
      urlOrSlug?: string;
      ref?: string;
      token?: string;
    };
    if (!body.urlOrSlug || typeof body.urlOrSlug !== 'string') {
      return reply.code(400).send({ error: 'Missing urlOrSlug field.' });
    }

    let parsedTarget;
    try {
      parsedTarget = parseGitHubTarget(body.urlOrSlug);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }

    const suppliedToken = typeof body.token === 'string' && body.token.trim() ? body.token.trim() : undefined;

    try {
      const result = await queue.run(() =>
        analyzeGitHubRepo({
          urlOrSlug: body.urlOrSlug!,
          ref: body.ref,
          token: suppliedToken,
          apiBaseUrl: options.githubApiBaseUrl,
        }),
      );

      // Private repos or token-backed fetches are strictly isolated as private visibility
      const visibility: 'public' | 'private' =
        result.isPrivate || Boolean(suppliedToken) ? 'private' : 'public';

      let sessionHash: string | null = null;
      let sessionTokenForClient: string | undefined;
      if (visibility === 'private') {
        const sess = ensureSession(req, reply);
        sessionHash = sess.hash;
        sessionTokenForClient = sess.token;
      }

      const id = saveSnapshot(
        result.report,
        visibility,
        parsedTarget.owner,
        parsedTarget.repo,
        sessionHash,
      );

      return {
        id,
        visibility,
        owner: parsedTarget.owner,
        repo: parsedTarget.repo,
        ref: result.report.snapshot.meta.refName,
        commitId: result.report.snapshot.meta.commitId,
        contentIdentity: result.report.snapshot.meta.provenance?.contentIdentity,
        shareUrl: visibility === 'public' ? `/${parsedTarget.owner}/${parsedTarget.repo}?snapshot=${id}` : null,
        viewUrl: `/api/snapshots/${id}/view`,
        sessionToken: sessionTokenForClient,
        credentialRetained: false,
      };
    } catch (err) {
      const msg = (err as Error).message;
      const status = msg.includes('authentication failed') ? 401 : (err as Error & { statusCode?: number }).statusCode ?? 400;
      return reply.code(status).send({ error: msg });
    }
  });

  app.post('/api/analyze/zip', async (req, reply) => {
    try {
      const file = await req.file();
      if (!file) {
        return reply.code(400).send({ error: 'Missing ZIP file upload.' });
      }
      const fields = file.fields as Record<string, { value?: string } | undefined>;
      const visibility: 'public' | 'private' =
        fields.visibility?.value === 'public' ? 'public' : 'private';
      const zipBuf = await file.toBuffer();

      const report = await queue.run(() =>
        analyzeZipArchive({
          zipBuffer: zipBuf,
          archiveName: file.filename || 'archive.zip',
        }),
      );

      let sessionHash: string | null = null;
      let sessionTokenForClient: string | undefined;
      if (visibility === 'private') {
        const sess = ensureSession(req, reply);
        sessionHash = sess.hash;
        sessionTokenForClient = sess.token;
      }

      const id = saveSnapshot(report, visibility, null, null, sessionHash);
      return {
        id,
        visibility,
        commitId: report.snapshot.meta.commitId,
        contentIdentity: report.snapshot.meta.provenance?.contentIdentity,
        viewUrl: `/api/snapshots/${id}/view`,
        sessionToken: sessionTokenForClient,
      };
    } catch (err) {
      const status = (err as Error & { statusCode?: number }).statusCode ?? 400;
      return reply.code(status).send({ error: (err as Error).message });
    }
  });

  app.post('/api/analyze/local', async (req, reply) => {
    if (!options.allowLocalIntake) {
      return reply.code(403).send({ error: 'Local directory intake is disabled on this server instance.' });
    }
    const body = (req.body ?? {}) as { dirPath?: string; ref?: string; visibility?: 'public' | 'private' };
    if (!body.dirPath) {
      return reply.code(400).send({ error: 'Missing dirPath.' });
    }
    const visibility = body.visibility === 'public' ? 'public' : 'private';
    const report = await queue.run(async () =>
      body.ref
        ? analyzeOpen({ repoPath: body.dirPath!, refName: body.ref })
        : analyzeLocalDirectory({ dirPath: body.dirPath! }),
    );
    let sessionHash: string | null = null;
    if (visibility === 'private') {
      sessionHash = ensureSession(req, reply).hash;
    }
    const id = saveSnapshot(report, visibility, null, null, sessionHash);
    return {
      id,
      visibility,
      commitId: report.snapshot.meta.commitId,
      contentIdentity: report.snapshot.meta.provenance?.contentIdentity,
      viewUrl: `/api/snapshots/${id}/view`,
    };
  });

  const tracer = options.traceRecorder ?? new MaintainerTraceRecorder();
  const pendingOAuthStates = new Map<string, number>();
  // Ephemeral in-memory token store keyed by caller session hash; cleared immediately by /api/credentials/clear.
  const oauthSessionTokens = new Map<string, string>();
  const oauthCfg = {
    clientId: options.githubOAuth?.clientId ?? process.env.GITHUB_CLIENT_ID ?? '',
    clientSecret: options.githubOAuth?.clientSecret ?? process.env.GITHUB_CLIENT_SECRET ?? '',
    authorizeUrl: options.githubOAuth?.authorizeUrl ?? 'https://github.com/login/oauth/authorize',
    tokenUrl: options.githubOAuth?.tokenUrl ?? 'https://github.com/login/oauth/access_token',
    redirectUri: options.githubOAuth?.redirectUri ?? '',
    scope: options.githubOAuth?.scope ?? 'repo read:user',
  };

  app.post('/api/credentials/clear', async (req, reply) => {
    const token = extractCallerSessionToken(req);
    let deletedPrivateCount = 0;
    if (token) {
      const h = sha256(token);
      oauthSessionTokens.delete(h);
      const res = db
        .prepare("DELETE FROM snapshots WHERE visibility = 'private' AND session_hash = ?")
        .run(h);
      deletedPrivateCount = Number(res.changes ?? 0);
    }
    reply.header('Set-Cookie', 'repolab_session=; Path=/; HttpOnly; Max-Age=0; SameSite=Lax');
    return {
      cleared: true,
      deletedPrivateCount,
    };
  });

  app.get('/api/auth/github/status', async (req) => {
    const caller = extractCallerSessionToken(req);
    const authenticated = caller ? oauthSessionTokens.has(sha256(caller)) : false;
    return {
      configured: Boolean(oauthCfg.clientId && oauthCfg.clientSecret),
      authenticated,
      scope: oauthCfg.scope,
    };
  });

  app.get('/api/auth/github/login', async (_req, reply) => {
    if (!oauthCfg.clientId || !oauthCfg.clientSecret) {
      return reply.code(501).send({
        error: 'GitHub OAuth / App login is not configured on this server (missing GITHUB_CLIENT_ID/GITHUB_CLIENT_SECRET).',
      });
    }
    const state = randomBytes(16).toString('hex');
    pendingOAuthStates.set(state, Date.now() + 10 * 60_000);
    const target = new URL(oauthCfg.authorizeUrl);
    target.searchParams.set('client_id', oauthCfg.clientId);
    target.searchParams.set('scope', oauthCfg.scope);
    target.searchParams.set('state', state);
    if (oauthCfg.redirectUri) {
      target.searchParams.set('redirect_uri', oauthCfg.redirectUri);
    }
    return reply.redirect(target.toString());
  });

  app.get('/api/auth/github/callback', async (req, reply) => {
    if (!oauthCfg.clientId || !oauthCfg.clientSecret) {
      return reply.code(501).send({ error: 'GitHub OAuth is not configured on this server.' });
    }
    const query = req.query as { code?: string; state?: string };
    if (!query.code || !query.state) {
      return reply.code(400).send({ error: 'Missing OAuth code or state parameter.' });
    }
    const expiry = pendingOAuthStates.get(query.state);
    pendingOAuthStates.delete(query.state);
    if (!expiry || Date.now() > expiry) {
      return reply.code(400).send({ error: 'Invalid or expired OAuth CSRF state.' });
    }

    const tokenRes = await fetch(oauthCfg.tokenUrl, {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        client_id: oauthCfg.clientId,
        client_secret: oauthCfg.clientSecret,
        code: query.code,
        state: query.state,
      }),
    });
    if (!tokenRes.ok) {
      return reply.code(502).send({ error: `OAuth token exchange failed (HTTP ${tokenRes.status}).` });
    }
    const tokenJson = (await tokenRes.json()) as { access_token?: string; error?: string };
    if (!tokenJson.access_token) {
      return reply.code(401).send({ error: tokenJson.error ?? 'OAuth access_token missing.' });
    }
    const sess = ensureSession(req, reply);
    oauthSessionTokens.set(sess.hash, tokenJson.access_token);
    return { authenticated: true, sessionToken: sess.token };
  });

  app.get('/api/observability/traces', async () => {
    return tracer.recordSpan('observability.read', { endpoint: '/api/observability/traces' }, () => ({
      enabled: tracer.enabled,
      captureSource: tracer.captureSource,
      spans: tracer.getSpans(),
    }));
  });

  function resolveTrustedProvider(
    provider: ProviderKind | undefined,
    modelOverride?: string,
  ): ProviderConfig | undefined {
    if (!provider) return undefined;
    const trustedOverride = options.trustedProviders?.[provider] ?? {};
    return resolveProviderConfigFromEnv(provider, {
      ...trustedOverride,
      ...(modelOverride ? { model: modelOverride } : {}),
    });
  }

  app.get('/api/providers/status', async () => {
    return {
      providers: verifyProviderDiagnostics().map((diag) => {
        const trusted = options.trustedProviders?.[diag.provider];
        return {
          ...diag,
          configured:
            diag.configured ||
            Boolean(trusted?.apiKey) ||
            (diag.provider === 'local' && Boolean(trusted?.baseUrl)),
          baseUrl: trusted?.baseUrl ?? diag.baseUrl,
          model: trusted?.model ?? diag.model,
        };
      }),
    };
  });

  app.post('/api/snapshots/:id/context-pack', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { row, forbidden } = getAuthorizedSnapshot(id, extractCallerSessionToken(req));
    if (forbidden) return reply.code(403).send({ error: 'Unauthorized access to private snapshot.' });
    if (!row) return reply.code(404).send({ error: 'Snapshot not found.' });
    const report = JSON.parse(row.report_json) as OpenReport;
    const body = (req.body ?? {}) as ContextPackSelection;
    return buildContextPack(report, body);
  });

  app.post('/api/snapshots/:id/ai-diagram', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { row, forbidden } = getAuthorizedSnapshot(id, extractCallerSessionToken(req));
    if (forbidden) return reply.code(403).send({ error: 'Unauthorized access to private snapshot.' });
    if (!row) return reply.code(404).send({ error: 'Snapshot not found.' });
    const report = JSON.parse(row.report_json) as OpenReport;
    const body = (req.body ?? {}) as {
      provider?: ProviderKind;
      model?: string;
      stream?: boolean;
      tokenBudget?: number;
    };
    const abortCtrl = new AbortController();
    reply.raw.on('close', () => {
      if (!reply.raw.writableEnded) abortCtrl.abort();
    });
    const cfg = resolveTrustedProvider(body.provider, body.model);

    if (body.stream) {
      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });
      const result = await generateAiDiagram({
        report,
        providerConfig: cfg,
        tokenBudget: body.tokenBudget,
        signal: abortCtrl.signal,
        onChunk: (chunk) => {
          if (!abortCtrl.signal.aborted) {
            reply.raw.write(`event: delta\ndata: ${JSON.stringify({ chunk })}\n\n`);
          }
        },
      });
      reply.raw.write(`event: done\ndata: ${JSON.stringify(result)}\n\n`);
      reply.raw.end();
      return reply;
    }

    return generateAiDiagram({
      report,
      providerConfig: cfg,
      tokenBudget: body.tokenBudget,
      signal: abortCtrl.signal,
    });
  });

  app.post('/api/snapshots/:id/chat', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { row, forbidden } = getAuthorizedSnapshot(id, extractCallerSessionToken(req));
    if (forbidden) return reply.code(403).send({ error: 'Unauthorized access to private snapshot.' });
    if (!row) return reply.code(404).send({ error: 'Snapshot not found.' });
    const report = JSON.parse(row.report_json) as OpenReport;
    const body = (req.body ?? {}) as {
      provider?: ProviderKind;
      model?: string;
      question?: string;
      history?: ChatTurn[];
      tokenBudget?: number;
    };
    if (!body.question?.trim()) {
      return reply.code(400).send({ error: 'Missing question.' });
    }
    const provider = body.provider ?? 'openai';
    const cfg = resolveTrustedProvider(provider, body.model)!;
    const abortCtrl = new AbortController();
    reply.raw.on('close', () => {
      if (!reply.raw.writableEnded) abortCtrl.abort();
    });

    const result = await chatWithRepository({
      report,
      question: body.question,
      history: body.history ?? [],
      providerConfig: cfg,
      tokenBudget: body.tokenBudget,
      signal: abortCtrl.signal,
    });
    return result;
  });

  app.post('/api/snapshots/:id/docs', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { row, forbidden } = getAuthorizedSnapshot(id, extractCallerSessionToken(req));
    if (forbidden) return reply.code(403).send({ error: 'Unauthorized access to private snapshot.' });
    if (!row) return reply.code(404).send({ error: 'Snapshot not found.' });
    const report = JSON.parse(row.report_json) as OpenReport;
    const body = (req.body ?? {}) as {
      scope?: 'repo' | 'module';
      targetModule?: string;
      kinds?: RepoDocKind[];
      provider?: ProviderKind;
      model?: string;
    };
    const cfg = resolveTrustedProvider(body.provider, body.model);
    return generateRepoDocs({
      report,
      scope: body.scope,
      targetModule: body.targetModule,
      kinds: body.kinds,
      providerConfig: cfg,
    });
  });

  app.post('/api/snapshots/:id/docs/staleness', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { row, forbidden } = getAuthorizedSnapshot(id, extractCallerSessionToken(req));
    if (forbidden) return reply.code(403).send({ error: 'Unauthorized access to private snapshot.' });
    if (!row) return reply.code(404).send({ error: 'Snapshot not found.' });
    const report = JSON.parse(row.report_json) as OpenReport;
    const body = (req.body ?? {}) as { snapshotIdentity?: RepoDocsSnapshotIdentity };
    if (!body.snapshotIdentity?.commitId) {
      return reply.code(400).send({ error: 'Missing snapshotIdentity.commitId.' });
    }
    return checkDocsStaleness(body.snapshotIdentity, report);
  });

  // Read-only remote MCP HTTP endpoint (GD5): only explicitly published public maps/videos
  app.post('/mcp', async (req, reply) => {
    const rpc = (req.body ?? {}) as JsonRpcRequest;
    const res = handleMcpJsonRpc(rpc, mcpProvider);
    if (!res) {
      return reply.code(202).send();
    }
    return res;
  });

  // Video render & gallery endpoints (GD6)
  app.post('/api/snapshots/:id/videos', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { row, forbidden } = getAuthorizedSnapshot(id, extractCallerSessionToken(req));
    if (forbidden) return reply.code(403).send({ error: 'Unauthorized access to private snapshot.' });
    if (!row) return reply.code(404).send({ error: 'Snapshot not found.' });
    const report = JSON.parse(row.report_json) as OpenReport;
    const body = (req.body ?? {}) as { targetDurationSec?: number; allowSilentAudioFallback?: boolean };

    const videoId = randomUUID();
    const outDir = path.join(videoBaseDir, videoId);
    const render = await queue.run(() =>
      renderExplainerVideos({
        report,
        outDir,
        targetDurationSec: body.targetDurationSec ?? 60,
        ffmpegPath: options.ffmpegPath,
        allowSilentAudioFallback: body.allowSilentAudioFallback,
      }),
    );

    db.prepare(
      `INSERT INTO videos (id, snapshot_id, visibility, owner, repo, commit_id, session_hash, status, duration_sec, out_dir, landscape_path, vertical_path, srt_path, vtt_path, storyboard_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      videoId,
      row.id,
      row.visibility,
      row.owner,
      row.repo,
      row.commit_id,
      row.session_hash,
      render.status,
      render.storyboard.totalDurationSec,
      outDir,
      render.landscape?.filePath ?? null,
      render.vertical?.filePath ?? null,
      render.srtPath,
      render.vttPath,
      JSON.stringify(render.storyboard),
      new Date().toISOString(),
    );

    return {
      videoId,
      snapshotId: row.id,
      visibility: row.visibility,
      status: render.status,
      missingPrerequisites: render.missingPrerequisites,
      durationSec: render.storyboard.totalDurationSec,
      captionsUrl: `/api/videos/${videoId}/download/captions_vtt`,
      landscapeUrl: render.landscape ? `/api/videos/${videoId}/download/landscape` : null,
      verticalUrl: render.vertical ? `/api/videos/${videoId}/download/vertical` : null,
      errorMessage: render.errorMessage,
    };
  });

  app.get('/api/videos', async (req) => {
    const token = extractCallerSessionToken(req);
    const sessionHash = token ? sha256(token) : null;
    const rows = db
      .prepare('SELECT id, snapshot_id, visibility, owner, repo, commit_id, session_hash, status, duration_sec, landscape_path, vertical_path, created_at FROM videos ORDER BY created_at DESC')
      .all() as Array<{
      id: string;
      snapshot_id: string;
      visibility: string;
      owner: string | null;
      repo: string | null;
      commit_id: string;
      session_hash: string | null;
      status: string;
      duration_sec: number;
      landscape_path: string | null;
      vertical_path: string | null;
      created_at: string;
    }>;
    return {
      videos: rows
        .filter((r) => r.visibility === 'public' || (sessionHash && r.session_hash === sessionHash))
        .map((r) => ({
          id: r.id,
          snapshotId: r.snapshot_id,
          visibility: r.visibility,
          owner: r.owner,
          repo: r.repo,
          commitId: r.commit_id,
          status: r.status,
          durationSec: r.duration_sec,
          captionsUrl: `/api/videos/${r.id}/download/captions_vtt`,
          landscapeUrl: r.landscape_path ? `/api/videos/${r.id}/download/landscape` : null,
          verticalUrl: r.vertical_path ? `/api/videos/${r.id}/download/vertical` : null,
          createdAt: r.created_at,
        })),
    };
  });

  app.get('/api/videos/:videoId/download/:variant', async (req, reply) => {
    const { videoId, variant } = req.params as { videoId: string; variant: string };
    const row = db.prepare('SELECT * FROM videos WHERE id = ?').get(videoId) as
      | {
          visibility: string;
          session_hash: string | null;
          landscape_path: string | null;
          vertical_path: string | null;
          srt_path: string;
          vtt_path: string;
        }
      | undefined;
    if (!row) return reply.code(404).send({ error: 'Video not found.' });
    if (row.visibility === 'private') {
      const token = extractCallerSessionToken(req);
      if (!token || sha256(token) !== row.session_hash) {
        return reply.code(403).send({ error: 'Unauthorized access to private video.' });
      }
    }

    let filePath: string | null = null;
    let contentType = 'application/octet-stream';
    if (variant === 'landscape') {
      filePath = row.landscape_path;
      contentType = 'video/mp4';
    } else if (variant === 'vertical') {
      filePath = row.vertical_path;
      contentType = 'video/mp4';
    } else if (variant === 'captions_vtt') {
      filePath = row.vtt_path;
      contentType = 'text/vtt; charset=utf-8';
    } else if (variant === 'captions_srt') {
      filePath = row.srt_path;
      contentType = 'text/plain; charset=utf-8';
    }
    if (!filePath || !existsSync(filePath)) {
      return reply.code(404).send({ error: `Video variant '${variant}' not available.` });
    }
    return reply.type(contentType).send(readFileSync(filePath));
  });

  app.get('/videos', async (_req, reply) => {
    const publicVideos = mcpProvider.listPublishedVideos();
    const cards = publicVideos
      .map(
        (v) =>
          `<div style="border:1px solid #334155;padding:12px;border-radius:8px;margin-bottom:12px">` +
          `<h3>${v.owner ?? 'local'}/${v.repo ?? 'snapshot'} (${v.commitId.slice(0, 7)})</h3>` +
          `<p>Duration: ${v.durationSec}s | <a href="${v.captionsUrl}" style="color:#38bdf8">Captions (.vtt)</a>` +
          `${v.landscapeUrl ? ` | <a href="${v.landscapeUrl}" style="color:#38bdf8">Landscape 16:9 MP4</a>` : ''}` +
          `${v.verticalUrl ? ` | <a href="${v.verticalUrl}" style="color:#38bdf8">Vertical 9:16 MP4</a>` : ''}</p>` +
          `${v.landscapeUrl ? `<video controls width="480" src="${v.landscapeUrl}"><track kind="captions" src="${v.captionsUrl}" default/></video>` : ''}` +
          `</div>`,
      )
      .join('\n');
    const html = `<!doctype html><html><head><meta charset="utf-8"/><title>RepoLab Explainer Gallery</title></head><body style="font-family:system-ui;background:#0b1120;color:#e2e8f0;padding:24px"><h1>RepoLab Explainer Video Gallery</h1>${cards || '<p>No published public videos yet.</p>'}</body></html>`;
    return reply.type('text/html; charset=utf-8').send(html);
  });

  app.get('/:owner/:repo/video', async (req, reply) => {
    const { owner, repo } = req.params as { owner: string; repo: string };
    const videos = mcpProvider.listPublishedVideos(owner, repo);
    if (videos.length === 0) {
      return reply.code(404).send({ error: 'No published public video found for this repository.' });
    }
    const v = videos[0];
    const html = `<!doctype html><html><head><meta charset="utf-8"/><title>${owner}/${repo} Video</title></head><body style="font-family:system-ui;background:#0b1120;color:#e2e8f0;padding:24px"><h1>${owner}/${repo} Explainer Video</h1><p><a href="${v.captionsUrl}" style="color:#38bdf8">Download WebVTT Captions</a></p>${v.landscapeUrl ? `<video controls width="640" src="${v.landscapeUrl}"><track kind="captions" src="${v.captionsUrl}" default/></video>` : ''}</body></html>`;
    return reply.type('text/html; charset=utf-8').send(html);
  });

  // Upgrade Check public landing page & interactive worked demo (v1.0)
  app.get('/upgrade', async (req, reply) => {
    const q = req.query as { package?: string; from?: string; to?: string };
    const pkg = q.package || 'zod';
    const fromVer = q.from || '3.24.2';
    const toVer = q.to || '4.0.0';
    const demo = buildPinnedZodDemoArtifacts();
    const demoReport = evaluateUpgradeCheck({
      consumerSources: demo.consumerSources,
      consumerConfigs: demo.consumerConfigs,
      oldPackage: { ...demo.oldPackage, version: fromVer },
      newPackage: { ...demo.newPackage, version: toVer },
    });

    const cliCmd = `npx repolab upgrade . --package ${pkg.replace(/[^a-zA-Z0-9@_./-]/g, '')} --from ${fromVer.replace(/[^a-zA-Z0-9.-]/g, '')} --to ${toVer.replace(/[^a-zA-Z0-9.-]/g, '')}`;
    const diagItems = demoReport.diagnostics
      .filter((d) => d.classification === 'new_package_api')
      .map(
        (d) =>
          `<li><strong>${d.file}:${d.line}</strong> (TS${d.code}): ${d.message} — reaches entry point <code>${d.impactedEntryPoints.map((e) => e.entryPoint).join(', ')}</code></li>`,
      )
      .join('');

    const schemaSrc = demo.consumerSources.find((s) => s.path === 'src/schemas/signupSchema.ts')?.content ?? '';
    const html = `<!doctype html>
<html lang="en"><head><meta charset="UTF-8"/><title>RepoLab Upgrade Check: ${pkg} ${fromVer} → ${toVer}</title></head>
<body style="font-family:system-ui,sans-serif;background:#0b1120;color:#e2e8f0;padding:28px;max-width:860px;margin:0 auto">
  <h1 style="color:#38bdf8">Upgrade Check: ${pkg} ${fromVer} → ${toVer}</h1>
  <p>Will this release break your app? Explore the worked Zod v3 → v4 example anonymously without signing in, or run locally on private code:</p>
  <pre style="background:#0f172a;padding:12px;border:1px solid #334155;border-radius:6px">${cliCmd}</pre>
  <h2>Worked Example Outcome</h2>
  <p>Completeness: <strong>${demoReport.completeness}</strong> | New package API diagnostics: <strong>${demoReport.newlyIntroducedCount}</strong> | Unaffected routes: <code>${demoReport.unaffectedModules.join(', ')}</code></p>
  <ul>${diagItems}</ul>
  <h3>Try Migration Fix in Ephemeral Overlay</h3>
  <textarea id="schema-editor" rows="6" style="width:100%;font-family:monospace;background:#0f172a;color:#e2e8f0;border:1px solid #334155;border-radius:6px;padding:8px">${schemaSrc.replace(/</g, '&lt;')}</textarea>
  <p><button id="run-overlay-btn" type="button" style="background:#0284c7;color:#fff;border:none;border-radius:6px;padding:8px 14px;cursor:pointer">Re-check Upgrade Overlay</button></p>
  <pre id="overlay-output" style="background:#0f172a;padding:10px;border:1px solid #334155;border-radius:6px"></pre>
  <p style="color:#94a3b8;font-size:12px">${demoReport.surfaceDisclaimer}</p>
  <script>
    document.getElementById('run-overlay-btn').addEventListener('click', async () => {
      const content = document.getElementById('schema-editor').value;
      const res = await fetch('/api/upgrade/overlay', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ edits: [{ path: 'src/schemas/signupSchema.ts', content }] })
      });
      const json = await res.json();
      document.getElementById('overlay-output').textContent =
        'Before new diagnostics: ' + json.beforeNewCount +
        ' | After overlay new diagnostics: ' + json.afterNewCount +
        ' | Cleared: ' + json.clearedDiagnostics.length;
    });
  </script>
</body></html>`;
    return reply.type('text/html; charset=utf-8').send(html);
  });

  app.post('/api/flagship/overlay', async (req, reply) => {
    if (!options.allowLocalIntake) {
      return reply.code(403).send({ error: 'Local flagship overlay requires --allow-local.' });
    }
    const body = (req.body ?? {}) as {
      repoPath?: string;
      baseRef?: string;
      headRef?: string;
      unifiedDiff?: string;
      inlineEdits?: Array<{ path: string; content: string }>;
    };
    if (!body.repoPath || !body.baseRef || !body.headRef) {
      return reply.code(400).send({ error: 'Missing repoPath, baseRef, or headRef.' });
    }
    return runSourcePatchOverlay({
      repoPath: body.repoPath,
      baseRef: body.baseRef,
      headRef: body.headRef,
      unifiedDiff: body.unifiedDiff,
      inlineEdits: body.inlineEdits,
      enforce: true,
    });
  });

  app.post('/api/upgrade/overlay', async (req) => {
    const body = (req.body ?? {}) as { edits?: Array<{ path: string; content: string }> };
    const demo = buildPinnedZodDemoArtifacts();
    const beforeReport = evaluateUpgradeCheck({
      consumerSources: demo.consumerSources,
      consumerConfigs: demo.consumerConfigs,
      oldPackage: demo.oldPackage,
      newPackage: demo.newPackage,
    });
    return runUpgradeOverlayFix({
      beforeReport,
      consumerSources: demo.consumerSources,
      consumerConfigs: demo.consumerConfigs,
      edits: body.edits ?? [],
      oldPackage: demo.oldPackage,
      newPackage: demo.newPackage,
    });
  });

  // Short direct link (GD1) and Markdown route (GD5): GET /:owner/:repo[.md]?ref=<ref>&snapshot=<id>
  app.get('/:owner/:repo', async (req, reply) => {
    const { owner, repo } = req.params as { owner: string; repo: string };
    const query = req.query as { ref?: string; snapshot?: string };

    if (repo.endsWith('.md')) {
      const bareRepo = repo.slice(0, -3);
      try {
        parseGitHubTarget(`${owner}/${bareRepo}`);
      } catch (err) {
        return reply.code(400).send({ error: (err as Error).message });
      }
      // GD5 boundary: Markdown route ONLY serves explicitly published public maps.
      const pubRow = query.snapshot
        ? (db
            .prepare(
              "SELECT * FROM snapshots WHERE id = ? AND visibility = 'public' AND owner = ? AND repo = ?",
            )
            .get(query.snapshot, owner, bareRepo) as StoredSnapshotRow | undefined)
        : (db
            .prepare(
              "SELECT * FROM snapshots WHERE visibility = 'public' AND owner = ? AND repo = ? ORDER BY created_at DESC LIMIT 1",
            )
            .get(owner, bareRepo) as StoredSnapshotRow | undefined);
      if (!pubRow) {
        return reply
          .code(404)
          .send({ error: 'No explicitly published public map found for this repository.' });
      }
      const videos = mcpProvider.listPublishedVideos(owner, bareRepo, pubRow.id);
      const md = renderArchitectureMarkdown(JSON.parse(pubRow.report_json) as OpenReport, videos);
      return reply.type('text/markdown; charset=utf-8').send(md);
    }

    try {
      parseGitHubTarget(`${owner}/${repo}`);
    } catch (err) {
      return reply.code(400).send({ error: (err as Error).message });
    }

    if (query.snapshot) {
      const { row, forbidden } = getAuthorizedSnapshot(
        query.snapshot,
        extractCallerSessionToken(req),
      );
      if (forbidden) {
        return reply.code(403).send({ error: 'Unauthorized access to private snapshot.' });
      }
      if (!row) {
        return reply.code(404).send({ error: 'Snapshot not found.' });
      }
      const html = renderStandaloneHtml(JSON.parse(row.report_json) as OpenReport, viewerHtmlTemplate);
      return reply.type('text/html; charset=utf-8').send(html);
    }

    // Look up latest public snapshot for owner/repo (optionally filtered by ref),
    // or fetch public repository on demand.
    const existing = query.ref
      ? (db
          .prepare(
            "SELECT * FROM snapshots WHERE visibility = 'public' AND owner = ? AND repo = ? AND ref_name = ? ORDER BY created_at DESC LIMIT 1",
          )
          .get(owner, repo, query.ref) as StoredSnapshotRow | undefined)
      : (db
          .prepare(
            "SELECT * FROM snapshots WHERE visibility = 'public' AND owner = ? AND repo = ? ORDER BY created_at DESC LIMIT 1",
          )
          .get(owner, repo) as StoredSnapshotRow | undefined);

    if (existing) {
      const html = renderStandaloneHtml(JSON.parse(existing.report_json) as OpenReport, viewerHtmlTemplate);
      return reply.type('text/html; charset=utf-8').send(html);
    }

    try {
      const fetched = await queue.run(() =>
        analyzeGitHubRepo({
          urlOrSlug: `${owner}/${repo}`,
          ref: query.ref,
          apiBaseUrl: options.githubApiBaseUrl,
        }),
      );
      if (fetched.isPrivate) {
        return reply.code(403).send({ error: 'Private repositories require authenticated POST /api/analyze/github.' });
      }
      saveSnapshot(fetched.report, 'public', owner, repo, null);
      const html = renderStandaloneHtml(fetched.report, viewerHtmlTemplate);
      return reply.type('text/html; charset=utf-8').send(html);
    } catch (err) {
      const msg = (err as Error).message;
      const status = msg.includes('not found') ? 404 : 400;
      return reply.code(status).send({ error: msg });
    }
  });

  app.get('/', async (_req, reply) => {
    const portalHtml = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1"/>
  <title>RepoLab Studio — Repository Architecture & Review</title>
  <style>
    :root { color-scheme: dark; font-family: 'Segoe UI', system-ui, sans-serif; background: #070b14; color: #e2e8f0; }
    * { box-sizing: border-box; }
    body { margin: 0; padding: 0; background: radial-gradient(circle at top right, #0f1b33 0%, #070b14 55%); min-height: 100vh; }
    header { display: flex; justify-content: space-between; align-items: center; padding: 16px 28px; border-bottom: 1px solid #1e293b; background: rgba(11, 17, 32, 0.85); backdrop-filter: blur(8px); }
    .brand { font-size: 20px; font-weight: 800; color: #38bdf8; letter-spacing: -0.02em; }
    .nav-links { display: flex; gap: 14px; align-items: center; flex-wrap: wrap; }
    .nav-links a { color: #cbd5e1; text-decoration: none; font-size: 13px; padding: 6px 12px; border-radius: 6px; border: 1px solid #1e293b; background: #0f172a; }
    .nav-links a:hover { border-color: #38bdf8; color: #fff; }
    main { max-width: 1040px; margin: 32px auto; padding: 0 20px; display: grid; gap: 22px; }
    .hero h1 { margin: 0 0 8px; font-size: 28px; font-weight: 700; color: #f8fafc; }
    .hero p { margin: 0; color: #94a3b8; font-size: 14px; line-height: 1.5; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 16px; }
    .card { background: #0f172a; border: 1px solid #1e293b; border-radius: 12px; padding: 18px; display: flex; flex-direction: column; gap: 10px; }
    .card h2 { margin: 0; font-size: 15px; color: #f8fafc; }
    label { font-size: 12px; color: #94a3b8; display: flex; flex-direction: column; gap: 5px; }
    input, select { background: #070b14; border: 1px solid #334155; color: #f8fafc; border-radius: 7px; padding: 8px 10px; font-size: 13px; }
    input:focus, select:focus { outline: 1px solid #38bdf8; border-color: #38bdf8; }
    button { background: #0284c7; color: #fff; border: none; border-radius: 7px; padding: 9px 14px; font-size: 13px; font-weight: 600; cursor: pointer; }
    button:hover { background: #0369a1; }
    button.sec { background: #1e293b; color: #e2e8f0; border: 1px solid #334155; }
    button.sec:hover { background: #334155; }
    .status { font-size: 12px; padding: 8px 10px; border-radius: 6px; display: none; }
    .status.err { display: block; background: #450a0a; border: 1px solid #dc2626; color: #fecaca; }
    .status.ok { display: block; background: #052e16; border: 1px solid #16a34a; color: #bbf7d0; }
    .snap-row { display: flex; justify-content: space-between; align-items: center; gap: 10px; padding: 10px 12px; border: 1px solid #1e293b; border-radius: 8px; background: #070b14; flex-wrap: wrap; }
    .mono { font-family: 'Cascadia Code', Consolas, monospace; font-size: 12px; }
    .pill { font-size: 11px; padding: 2px 7px; border-radius: 999px; background: #1e293b; color: #38bdf8; }
  </style>
</head>
<body>
  <header>
    <div class="brand">RepoLab Studio</div>
    <nav class="nav-links">
      <a href="/upgrade?package=zod&from=3.24.2&to=4.0.0">Upgrade Check Demo</a>
      <a href="/videos">Explainer Gallery</a>
      <a href="/api/providers/status">Providers</a>
      <button id="clear-creds-btn" class="sec" type="button">Clear Private Session</button>
    </nav>
  </header>
  <main>
    <section class="hero">
      <h1>Deterministic Architecture Explorer & Review</h1>
      <p>Analyze any public/private GitHub repository, ZIP archive, or local Git workspace. Inspect dependency layers, test evidence gaps, rule violations, LLM context packs, and breaking npm upgrades.</p>
    </section>

    <div id="studio-status" class="status"></div>

    <section class="grid">
      <form id="gh-form" class="card">
        <h2>GitHub Repository</h2>
        <label>Repository URL or owner/repo <input name="urlOrSlug" placeholder="e.g. facebook/react" required/></label>
        <label>Branch, Tag, or Commit (optional) <input name="ref" placeholder="main"/></label>
        <label>Read Token / PAT (only for private repos) <input name="token" type="password" placeholder="ghp_..."/></label>
        <label>Visibility
          <select name="visibility"><option value="public">Public (shareable)</option><option value="private">Private (session-isolated)</option></select>
        </label>
        <button type="submit">Analyze GitHub Repo</button>
      </form>

      <form id="zip-form" class="card">
        <h2>Upload ZIP Archive</h2>
        <label>Source .zip file <input id="zip-file" type="file" accept=".zip" required/></label>
        <label>Visibility
          <select id="zip-vis"><option value="private">Private (session-only)</option><option value="public">Public</option></select>
        </label>
        <button type="submit">Analyze ZIP Snapshot</button>
      </form>

      <form id="local-form" class="card">
        <h2>Local Git Repository / Folder</h2>
        <label>Absolute Directory Path <input name="dirPath" value="${process.cwd().replace(/\\/g, '/').replace(/"/g, '&quot;')}" required/></label>
        <label>Git Ref (optional) <input name="ref" value="HEAD"/></label>
        <label>Visibility
          <select name="visibility"><option value="private">Private (session-only)</option><option value="public">Public</option></select>
        </label>
        <button type="submit">Analyze Local Workspace</button>
      </form>
    </section>

    <section class="card">
      <div style="display:flex;justify-content:space-between;align-items:center">
        <h2>Accessible Snapshots</h2>
        <button id="refresh-snaps" type="button" class="sec">Refresh</button>
      </div>
      <div id="snap-list" style="display:grid;gap:8px"></div>
    </section>
  </main>

  <script>
    const statusEl = document.getElementById('studio-status');
    function showStatus(msg, ok) {
      statusEl.className = 'status ' + (ok ? 'ok' : 'err');
      statusEl.textContent = msg;
    }

    async function loadSnapshots() {
      const res = await fetch('/api/snapshots');
      const data = await res.json();
      const box = document.getElementById('snap-list');
      if (!data.snapshots || data.snapshots.length === 0) {
        box.innerHTML = '<div style="color:#64748b;font-size:13px">No analyzed snapshots yet. Analyze a repository above to launch the interactive explorer.</div>';
        return;
      }
      box.innerHTML = data.snapshots.map((s) =>
        '<div class="snap-row">' +
          '<div><strong>' + (s.owner ? s.owner + '/' + s.repo : 'local/archive') + '</strong> <span class="pill">' + s.visibility + '</span> <span class="mono">' + s.refName + ' @ ' + s.commitId.slice(0, 8) + '</span></div>' +
          '<div style="display:flex;gap:8px">' +
            '<a href="/api/snapshots/' + s.id + '/view?snapshot=' + encodeURIComponent(s.id) + '" style="color:#38bdf8;font-size:13px;font-weight:600;text-decoration:none">Open Explorer →</a>' +
            (s.visibility === 'public' && s.owner ? '<a href="/' + s.owner + '/' + s.repo + '.md?snapshot=' + encodeURIComponent(s.id) + '" style="color:#cbd5e1;font-size:13px;text-decoration:none">Markdown</a>' : '') +
          '</div>' +
        '</div>'
      ).join('');
    }

    document.getElementById('gh-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      showStatus('Analyzing GitHub snapshot...', true);
      const res = await fetch('/api/analyze/github', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.fromEntries(fd.entries())),
      });
      const out = await res.json();
      if (!res.ok) return showStatus(out.error || 'GitHub intake failed', false);
      window.location.href = out.viewUrl + '?snapshot=' + encodeURIComponent(out.id);
    });

    document.getElementById('zip-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fileInput = document.getElementById('zip-file');
      if (!fileInput.files[0]) return;
      const fd = new FormData();
      fd.append('visibility', document.getElementById('zip-vis').value);
      fd.append('file', fileInput.files[0]);
      showStatus('Analyzing ZIP archive...', true);
      const res = await fetch('/api/analyze/zip', { method: 'POST', body: fd });
      const out = await res.json();
      if (!res.ok) return showStatus(out.error || 'ZIP analysis failed', false);
      window.location.href = out.viewUrl + '?snapshot=' + encodeURIComponent(out.id);
    });

    document.getElementById('local-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      showStatus('Analyzing local workspace...', true);
      const res = await fetch('/api/analyze/local', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.fromEntries(fd.entries())),
      });
      const out = await res.json();
      if (!res.ok) return showStatus(out.error || 'Local analysis failed (requires --allow-local)', false);
      window.location.href = out.viewUrl + '?snapshot=' + encodeURIComponent(out.id);
    });

    document.getElementById('clear-creds-btn').addEventListener('click', async () => {
      const res = await fetch('/api/credentials/clear', { method: 'POST' });
      const out = await res.json();
      showStatus('Session cleared (' + out.deletedPrivateCount + ' private snapshot(s) removed).', true);
      loadSnapshots();
    });
    document.getElementById('refresh-snaps').addEventListener('click', loadSnapshots);
    loadSnapshots();
  </script>
</body>
</html>`;
    return reply.type('text/html; charset=utf-8').send(portalHtml);
  });

  const host = options.host ?? '127.0.0.1';
  const port = options.port ?? 0;

  return {
    app,
    db,
    start: async () => {
      const url = await app.listen({ port, host });
      return url;
    },
    close: async () => {
      await app.close();
      db.close();
    },
  };
}
