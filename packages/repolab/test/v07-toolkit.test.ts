import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  analyzeOpen,
  createIntakeService,
  GraphGenerator,
  MaintainerTraceRecorder,
  RepoLabToolkit,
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

function createToolkitFixtureRepo(): string {
  const dir = makeTempDir('repolab-v07-repo-');
  git(dir, ['init']);
  git(dir, ['config', 'user.email', 'test@repolab.dev']);
  git(dir, ['config', 'user.name', 'RepoLab Test']);

  mkdirSync(path.join(dir, 'src'), { recursive: true });
  mkdirSync(path.join(dir, 'tests'), { recursive: true });

  writeFileSync(
    path.join(dir, 'src/entry.ts'),
    [
      "import { helper } from './service';",
      "import { brokenImport } from './missing_mod';",
      'export function startApp() {',
      '  return helper();',
      '}',
      '',
    ].join('\n'),
    'utf8',
  );
  writeFileSync(
    path.join(dir, 'src/service.ts'),
    [
      "import { readDb } from './db';",
      "export { missingOrIndirect } from './db';",
      'export function helper() {',
      '  return readDb();',
      '}',
      'export function unusedHelper() {',
      '  return 42;',
      '}',
      '',
    ].join('\n'),
    'utf8',
  );
  writeFileSync(
    path.join(dir, 'src/db.ts'),
    [
      "import { cycB } from './cyc';",
      'export function readDb() {',
      "  return eval('1 + 1') + cycB();",
      '}',
      '',
    ].join('\n'),
    'utf8',
  );
  writeFileSync(
    path.join(dir, 'src/cyc.ts'),
    [
      "import { readDb } from './db';",
      'export function cycB() {',
      '  return 1;',
      '}',
      'export const refDb = readDb;',
      '',
    ].join('\n'),
    'utf8',
  );
  writeFileSync(path.join(dir, 'src/orphan.py'), 'def standalone():\n    return 1\n', 'utf8');
  writeFileSync(
    path.join(dir, 'tests/service.test.ts'),
    "import { helper } from '../src/service';\nexport const tested = helper();\n",
    'utf8',
  );

  git(dir, ['add', '.']);
  git(dir, ['commit', '-m', 'init toolkit fixture']);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    rmSync(d, { recursive: true, force: true });
  }
});

describe('RepoLab v0.7 SDK, exports, 21-method graph toolkit, OAuth, and observability', () => {
  it('exercises all 21 GV9 toolkit query categories with explicit evidence labels and GV8 portable exports', async () => {
    const repo = createToolkitFixtureRepo();
    const gen = await GraphGenerator.fromSource(repo);
    const toolkit = gen.toolkit();

    // 1. fuzzy_search
    const fuzzy = toolkit.fuzzySearch('servce');
    expect(fuzzy[0].module.id).toBe('src/service.ts');

    // 2. filter_by_category
    const pyMods = toolkit.filterByCategory({ language: 'python' });
    expect(pyMods.map((m) => m.id)).toEqual(['src/orphan.py']);

    // 3. find_by_relationship
    expect(toolkit.findByRelationship({ kind: 'import' }).length).toBeGreaterThanOrEqual(4);

    // 4. get_neighbors
    const nbrs = toolkit.getNeighbors('src/service.ts', 'both');
    expect(nbrs.inbound).toContain('src/entry.ts');
    expect(nbrs.outbound).toContain('src/db.ts');

    // 5. find_paths
    const paths = toolkit.findPaths('src/entry.ts', 'src/db.ts');
    expect(paths[0].nodes).toEqual(['src/entry.ts', 'src/service.ts', 'src/db.ts']);

    // 6. get_connected_component
    const comp = toolkit.getConnectedComponent('src/entry.ts');
    expect(comp).toContain('src/cyc.ts');
    expect(comp).not.toContain('src/orphan.py');

    // 7. find_data_flow (marks incomplete when entry has unresolved/dynamic ref)
    const flow = toolkit.findDataFlow('src/entry.ts', 'src/db.ts');
    expect(flow.paths.length).toBeGreaterThanOrEqual(1);
    expect(flow.completeness).toBe('incomplete');

    // 8. get_dependency_layers
    const layers = toolkit.getDependencyLayers();
    expect(layers.some((l) => l.hasCycle && l.modules.includes('src/db.ts'))).toBe(true);

    // 9. get_high_connectivity_nodes
    expect(toolkit.getHighConnectivityNodes(3).length).toBe(3);

    // 10. find_anti_patterns
    const anti = toolkit.findAntiPatterns();
    expect(anti.some((a) => a.category === 'circular_dependency')).toBe(true);

    // 11. find_circular_dependencies
    expect(toolkit.findCircularDependencies().length).toBe(1);

    // 12. find_unused_code
    const unused = toolkit.findUnusedCode();
    expect(unused.some((u) => u.file === 'src/orphan.py' && u.category === 'possibly_unused_module')).toBe(true);
    expect(unused.some((u) => u.symbol === 'unusedHelper' && u.category === 'possibly_unused_export')).toBe(true);

    // 13. find_interface_violations
    const iv = toolkit.findInterfaceViolations();
    expect(iv.some((v) => v.category === 'unresolved_import_boundary' && v.file === 'src/entry.ts')).toBe(true);
    expect(iv.some((v) => v.category === 'symbol_mismatch_candidate' && v.symbol === 'missingOrIndirect')).toBe(true);

    // 14. find_similar_structures
    expect(Array.isArray(toolkit.findSimilarStructures(0.1))).toBe(true);

    // 15. find_security_hotspots
    const hotspots = toolkit.findSecurityHotspots();
    expect(hotspots.some((h) => h.category === 'security_hotspot:dynamic_code_eval' && h.file === 'src/db.ts')).toBe(true);
    expect(hotspots[0].evidenceKind).toBe('heuristic');

    // 16. find_test_coverage_gaps (distinguishes coverage_file vs heuristic)
    const heuristicGaps = toolkit.findTestCoverageGaps();
    expect(heuristicGaps.some((g) => g.evidenceKind === 'heuristic' && g.completeness === 'incomplete')).toBe(true);
    const covFileGaps = toolkit.findTestCoverageGaps({
      coveredFiles: { 'src/service.ts': [1, 2, 3], 'src/db.ts': [1, 2] },
      producer: 'node-v8',
    });
    expect(covFileGaps.some((g) => g.file === 'src/entry.ts' && g.evidenceKind === 'coverage_file')).toBe(true);
    expect(covFileGaps.some((g) => g.file === 'src/service.ts')).toBe(false);

    // 17. find_external_dependencies
    expect(Array.isArray(toolkit.findExternalDependencies())).toBe(true);

    // 18. find_entry_points
    expect(toolkit.findEntryPoints().some((e) => e.id === 'src/entry.ts')).toBe(true);

    // 19. combine_subgraphs
    const sub = toolkit.combineSubgraphs('core', [{ nodeIds: ['src/entry.ts'] }, { nodeIds: ['src/service.ts'] }]);
    expect(sub.modules.map((m) => m.id)).toEqual(['src/entry.ts', 'src/service.ts']);
    expect(sub.edges.length).toBe(1);

    // 20. build_llm_context
    const ctx = toolkit.buildLlmContext({ files: ['src/entry.ts'] });
    expect(ctx.manifest.selectedFiles).toEqual(['src/entry.ts']);

    // 21. get_statistics
    const stats = toolkit.getStatistics();
    expect(stats.moduleCount).toBe(6);
    expect(stats.languageCounts.ts).toBe(5);
    expect(stats.languageCounts.python).toBe(1);

    // GV8 Exports + CLI export
    const outDir = makeTempDir('repolab-v07-export-');
    gen.saveJson(path.join(outDir, 'out.json'));
    gen.saveGraphml(path.join(outDir, 'out.graphml'));
    const csvPaths = gen.saveCsv(path.join(outDir, 'out'));
    gen.saveHtml(path.join(outDir, 'out.html'));

    expect(readFileSync(path.join(outDir, 'out.graphml'), 'utf8')).toContain('<graphml');
    expect(readFileSync(csvPaths.nodesPath, 'utf8')).toContain('src/entry.ts');
    expect(readFileSync(csvPaths.edgesPath, 'utf8')).toContain('src/service.ts');
    expect(readFileSync(path.join(outDir, 'out.html'), 'utf8')).toContain('id="repolab-report"');

    const cliPath = path.resolve(__dirname, '../dist/cli.js');
    const cliGml = path.join(outDir, 'cli.graphml');
    execFileSync(process.execPath, [cliPath, 'export', repo, '--format', 'graphml', '--out', cliGml], {
      windowsHide: true,
    });
    expect(existsSync(cliGml)).toBe(true);
  }, 30_000);

  it('supports GV10 GitHub OAuth flow with state CSRF check and maintainer trace observability with source capture disabled by default', async () => {
    // Trace recorder defaults to captureSource: false and drops secrets/tokens/source
    const recorder = new MaintainerTraceRecorder({ enabled: true });
    expect(recorder.captureSource).toBe(false);
    recorder.recordSpan(
      'analyze.test',
      { repo: 'acme/app', token: 'ghp_secret', sourceSnippet: 'const x = 1;', count: 4 },
      () => 'ok',
    );
    const spans = recorder.getSpans();
    expect(spans.length).toBe(1);
    expect(spans[0].attributes).toEqual({ repo: 'acme/app', count: 4 });

    // Unconfigured OAuth returns 501 diagnostic
    const svcUnconf = await createIntakeService({ traceRecorder: recorder });
    const unconfUrl = await svcUnconf.start();
    try {
      const st = await fetch(`${unconfUrl}/api/auth/github/status`);
      expect((await st.json() as { configured: boolean }).configured).toBe(false);
      const loginRes = await fetch(`${unconfUrl}/api/auth/github/login`, { redirect: 'manual' });
      expect(loginRes.status).toBe(501);
      const traceRes = await fetch(`${unconfUrl}/api/observability/traces`);
      const traceBody = (await traceRes.json()) as { captureSource: boolean; spans: unknown[] };
      expect(traceBody.captureSource).toBe(false);
      expect(traceBody.spans.length).toBeGreaterThanOrEqual(1);
    } finally {
      await svcUnconf.close();
    }

    // Configured mock OAuth provider
    const mockOAuth = createServer((req, res) => {
      if (req.url === '/login/oauth/access_token') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ access_token: 'gho_mock_token_999' }));
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => mockOAuth.listen(0, '127.0.0.1', resolve));
    const oauthPort = (mockOAuth.address() as { port: number }).port;

    const svcOAuth = await createIntakeService({
      githubOAuth: {
        clientId: 'cid-123',
        clientSecret: 'csec-456',
        authorizeUrl: `http://127.0.0.1:${oauthPort}/login/oauth/authorize`,
        tokenUrl: `http://127.0.0.1:${oauthPort}/login/oauth/access_token`,
      },
    });
    const oauthUrl = await svcOAuth.start();
    try {
      const loginRedirect = await fetch(`${oauthUrl}/api/auth/github/login`, { redirect: 'manual' });
      expect(loginRedirect.status).toBe(302);
      const loc = new URL(loginRedirect.headers.get('location')!);
      const state = loc.searchParams.get('state')!;

      // Invalid CSRF state rejected
      const badCb = await fetch(`${oauthUrl}/api/auth/github/callback?code=abc&state=wrong`);
      expect(badCb.status).toBe(400);

      // Valid CSRF state succeeds and sets session
      const okCb = await fetch(`${oauthUrl}/api/auth/github/callback?code=abc&state=${state}`, {
        headers: { Cookie: loginRedirect.headers.get('set-cookie')! },
      });
      expect(okCb.status).toBe(200);
      const cookie = loginRedirect.headers.get('set-cookie')!;
      const stAfter = await (await fetch(`${oauthUrl}/api/auth/github/status`, { headers: { Cookie: cookie } })).json() as {
        authenticated: boolean;
      };
      expect(stAfter.authenticated).toBe(true);

      // Credential clear wipes OAuth session
      await fetch(`${oauthUrl}/api/credentials/clear`, { method: 'POST', headers: { Cookie: cookie } });
      const stCleared = await (await fetch(`${oauthUrl}/api/auth/github/status`, { headers: { Cookie: cookie } })).json() as {
        authenticated: boolean;
      };
      expect(stCleared.authenticated).toBe(false);
    } finally {
      await svcOAuth.close();
      await new Promise<void>((resolve) => mockOAuth.close(() => resolve()));
    }
  });
});
