import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createIntakeService } from '../src/service.js';
import { evaluateChangeLab, importChangePlan, planDocument } from '../src/change-lab.js';
import { analyzeLocalDirectory } from '../src/analyze.js';

describe('Change Lab integration', () => {
  it('compares source-backed alternatives, exports a pinned plan, and rejects stale or malformed plans', async () => {
    const service = await createIntakeService();
    try {
      const demo = (await service.app.inject({ method: 'POST', url: '/api/analyze/demo' })).json();
      const report = (await service.app.inject(demo.viewUrl.replace('/view', ''))).json();
      const target = report.snapshot.edges.find(
        (e: { from: string; to: string }) =>
          e.from === 'src/orders/service.ts' && e.to === 'src/data/store.ts',
      );
      const body = {
        focusFile: 'src/orders/service.ts',
        boundaryFile: 'src/data/store.ts',
        plans: [
          { name: 'Isolate data', removeEdgeIds: [target.id] },
          {
            name: 'Reverse dependency',
            addEdges: [{ from: 'src/data/store.ts', to: 'src/orders/service.ts' }],
          },
        ],
      };
      const url = demo.viewUrl.replace('/view', '/change-lab');
      const response = await service.app.inject({ method: 'POST', url, payload: body });
      expect(response.statusCode).toBe(200);
      const result = response.json();
      expect(result.plans[0].outcome.isolation.status).toBe('no_path_in_analyzed_graph');
      expect(result.plans[1].introducedCycleGroups[0]).toEqual([
        'src/data/store.ts',
        'src/orders/service.ts',
      ]);
      expect(result.brief).toContain('src/orders/service.ts:2');
      expect(result.brief).toContain('No source files are edited');
      expect(result.document.snapshot.contentIdentity).toBe(report.snapshot.meta.provenance.contentIdentity);
      const imported = await service.app.inject({
        method: 'POST',
        url,
        payload: { document: result.document },
      });
      expect(imported.json()).toEqual(result);
      const stale = structuredClone(result.document);
      stale.snapshot.contentIdentity = 'other';
      const rejected = await service.app.inject({ method: 'POST', url, payload: { document: stale } });
      expect(rejected.statusCode).toBe(400);
      expect(rejected.body).toContain('different snapshot');
      const unknown = await service.app.inject({
        method: 'POST',
        url,
        payload: { ...body, plans: [{ name: 'Broken', removeEdgeIds: ['missing'] }] },
      });
      expect(unknown.statusCode).toBe(400);
      expect(
        (await service.app.inject({ method: 'POST', url, payload: { ...body, focusFile: '../outside.ts' } }))
          .statusCode,
      ).toBe(400);
      expect(
        (
          await service.app.inject({
            method: 'POST',
            url,
            payload: { ...body, plans: Array.from({ length: 5 }, (_, i) => ({ name: 'Plan ' + i })) },
          })
        ).statusCode,
      ).toBe(400);
      const after = (await service.app.inject(demo.viewUrl.replace('/view', ''))).json();
      expect(after).toEqual(report);
    } finally {
      await service.close();
    }
  });

  it('enforces private snapshot access and keeps CLI and API analysis consistent without editing files', async () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'repolab-plan-'));
    writeFileSync(
      path.join(directory, 'entry.ts'),
      "import { run } from './shared'; export const value = run;",
    );
    writeFileSync(path.join(directory, 'shared.ts'), 'export const run = 1;');
    const original = readFileSync(path.join(directory, 'entry.ts'), 'utf8');
    const report = analyzeLocalDirectory({ dirPath: directory });
    const result = evaluateChangeLab(report, { focusFile: 'shared.ts' });
    expect(result.baseline.affectedFiles).toEqual(['entry.ts']);
    const document = planDocument(result);
    expect(importChangePlan(report, document)).toEqual(result);
    const cli = path.resolve(import.meta.dirname, '../dist/cli.js');
    const output = execFileSync(
      process.execPath,
      [cli, 'plan', directory, '--focus', 'shared.ts', '--json'],
      { encoding: 'utf8', windowsHide: true },
    );
    expect(JSON.parse(output)).toEqual(result);
    const service = await createIntakeService({ allowLocalIntake: true });
    try {
      const ingest = await service.app.inject({
        method: 'POST',
        url: '/api/analyze/local',
        payload: { dirPath: directory },
      });
      const cookie = ingest.headers['set-cookie'] as string;
      const url = ingest.json().viewUrl.replace('/view', '/change-lab');
      expect(
        (await service.app.inject({ method: 'POST', url, payload: { focusFile: 'shared.ts' } })).statusCode,
      ).toBe(403);
      const allowed = await service.app.inject({
        method: 'POST',
        url,
        headers: { cookie },
        payload: { focusFile: 'shared.ts' },
      });
      expect(allowed.statusCode).toBe(200);
      expect(allowed.json().baseline).toEqual(result.baseline);
      expect((await service.app.inject('/api/snapshots')).body).not.toContain(ingest.json().id);
      expect(readFileSync(path.join(directory, 'entry.ts'), 'utf8')).toBe(original);
    } finally {
      await service.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
