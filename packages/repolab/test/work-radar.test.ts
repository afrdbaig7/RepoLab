import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createIntakeService } from '../src/service.js';
import { evaluateWorkRadar } from '../src/work-radar.js';
import { analyzeLocalDirectory } from '../src/analyze.js';

const tasks = [
  { id: 'web', name: 'Checkout UI', files: ['src/web/checkout.ts'] },
  { id: 'api', name: 'Order API', files: ['src/api/orders.ts'] },
  { id: 'shared', name: 'Order implementation', files: ['src/orders/service.ts'] },
];
describe('Parallel Work Radar', () => {
  it('finds handoffs across different files, proposes batches and exports source-linked task briefs', async () => {
    const service = await createIntakeService();
    try {
      const demo = (await service.app.inject({ method: 'POST', url: '/api/analyze/demo' })).json();
      const url = demo.viewUrl.replace('/view', '/work-radar');
      const response = await service.app.inject({ method: 'POST', url, payload: { tasks } });
      expect(response.statusCode).toBe(200);
      const result = response.json();
      expect(
        result.pairs.find(
          (p: { leftId: string; rightId: string }) => p.leftId === 'api' && p.rightId === 'web',
        ).kind,
      ).toBe('no_modeled_overlap');
      expect(result.pairs.filter((p: { kind: string }) => p.kind === 'dependency_handoff')).toHaveLength(2);
      expect(result.batches).toHaveLength(2);
      expect(result.batches.some((batch: string[]) => batch.includes('web') && batch.includes('api'))).toBe(
        true,
      );
      const handoff = result.handoffs.find((h: { taskId: string }) => h.taskId === 'shared');
      expect(handoff.markdown).toContain('Checkout UI');
      expect(handoff.markdown).toContain('src/web/checkout.ts:1');
      expect(handoff.markdown).toContain('purchase');
      expect(handoff.manifest.commitId).toBe(result.commitId);
      const imported = await service.app.inject({ method: 'POST', url, payload: { board: result.board } });
      expect(imported.json()).toEqual(result);
      const stale = structuredClone(result.board);
      stale.snapshot.configFingerprint = 'different';
      expect((await service.app.inject({ method: 'POST', url, payload: { board: stale } })).statusCode).toBe(
        400,
      );
      expect(
        (
          await service.app.inject({
            method: 'POST',
            url,
            payload: { tasks: [{ id: 'bad', name: 'Bad', files: ['../outside.ts'] }] },
          })
        ).statusCode,
      ).toBe(400);
      const before = (await service.app.inject(demo.viewUrl.replace('/view', ''))).json();
      expect(before.snapshot.modules).toHaveLength(6);
    } finally {
      await service.close();
    }
  });
  it('keeps private scope protected and produces the same report from the CLI', async () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'repolab-radar-'));
    writeFileSync(path.join(directory, 'caller.ts'), "import './shared';");
    writeFileSync(path.join(directory, 'shared.ts'), 'export const value=1;');
    const request = {
      tasks: [
        { id: 'caller', name: 'Caller', files: ['caller.ts'] },
        { id: 'shared', name: 'Shared', files: ['shared.ts'] },
      ],
    };
    const taskFile = path.join(directory, 'tasks.json');
    writeFileSync(taskFile, JSON.stringify(request.tasks));
    const report = analyzeLocalDirectory({ dirPath: directory });
    const expected = evaluateWorkRadar(report, request);
    const cli = path.resolve(import.meta.dirname, '../dist/cli.js');
    const output = execFileSync(process.execPath, [cli, 'radar', directory, '--tasks', taskFile, '--json'], {
      windowsHide: true,
      encoding: 'utf8',
    });
    expect(JSON.parse(output)).toEqual(expected);
    const service = await createIntakeService({ allowLocalIntake: true });
    try {
      const ingest = await service.app.inject({
        method: 'POST',
        url: '/api/analyze/local',
        payload: { dirPath: directory },
      });
      const url = ingest.json().viewUrl.replace('/view', '/work-radar');
      expect((await service.app.inject({ method: 'POST', url, payload: request })).statusCode).toBe(403);
      const allowed = await service.app.inject({
        method: 'POST',
        url,
        headers: { cookie: ingest.headers['set-cookie'] as string },
        payload: request,
      });
      expect(allowed.statusCode).toBe(200);
      expect(allowed.json().pairs[0].kind).toBe('dependency_handoff');
      expect((await service.app.inject('/api/snapshots')).body).not.toContain(ingest.json().id);
    } finally {
      await service.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
