import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createIntakeService } from '../src/service.js';
import { evaluateBlackout, renderBlackoutBrief, type BlackoutRequest } from '../src/blackout.js';
import { analyzeLocalDirectory } from '../src/analyze.js';

const origin = 'src/payments/money.ts';
const web = 'src/web/checkout.ts';
const api = 'src/api/orders.ts';

describe('Blackout', () => {
  it('uses the checkout analyzer for the preview without publishing and reports line evidence', async () => {
    const service = await createIntakeService();
    try {
      const preview = (await service.app.inject('/api/blackout/preview')).json();
      expect(preview.simulations).toHaveLength(6);
      expect((await service.app.inject('/api/snapshots')).json().snapshots).toHaveLength(0);
      const demo = (await service.app.inject({ method: 'POST', url: '/api/analyze/demo' })).json();
      const url = demo.viewUrl.replace('/view', '/blackout');
      const run = (payload: BlackoutRequest) => service.app.inject({ method: 'POST', url, payload });
      const baseline = (await run({ mode: 'simulate', origin })).json();
      expect(baseline.simulation).toEqual(
        preview.simulations.find((s: { origin: string }) => s.origin === origin),
      );
      expect(baseline.simulation.wave).toHaveLength(5);
      expect(baseline.fallbacks[0]).toMatchObject({
        file: 'src/payments/card.ts',
        savedEntries: 2,
        savedFiles: 4,
        span: { startLine: 1 },
      });
      expect(baseline.brief).toContain(web + ':1');
      const shield = (await run({ mode: 'simulate', origin, shield: 'src/orders/service.ts' })).json();
      expect(shield.simulation.saved).toHaveLength(3);
      expect(shield.simulation.wave).toHaveLength(2);
      const solve = (await run({ mode: 'solve', affected: [web, api] })).json();
      expect(solve.diagnosis.candidates).toHaveLength(4);
      expect(solve.diagnosis.nextProbe).toEqual({ file: 'src/payments/card.ts', ifAffected: 2, ifClear: 2 });
      expect((await run({ mode: 'solve', affected: [web], clear: [web] })).statusCode).toBe(400);
      expect((await run({ mode: 'simulate', origin: 'missing.ts' })).statusCode).toBe(400);
    } finally {
      await service.close();
    }
  });

  it('repeats a case, keeps solutions out of unrevealed responses and accepts a correct guess', async () => {
    const service = await createIntakeService();
    try {
      const demo = (await service.app.inject({ method: 'POST', url: '/api/analyze/demo' })).json();
      const url = demo.viewUrl.replace('/view', '/blackout');
      const drill = async (payload: object) =>
        (
          await service.app.inject({ method: 'POST', url, payload: { mode: 'drill', seed: 27, ...payload } })
        ).json();
      const open = await drill({});
      expect(open.simulation).toBeNull();
      expect(open.verdict).toBe('open');
      expect(open.brief).not.toContain('Simulated origin');
      const probe = await drill({ probes: [open.diagnosis.nextProbe.file] });
      expect(probe.diagnosis.candidates).toHaveLength(2);
      const wrong = await drill({ guess: 'src/data/store.ts' });
      expect(wrong.verdict).toBe('miss');
      expect(wrong.simulation).toBeNull();
      const reveal = await drill({ reveal: true });
      expect(reveal.simulation.origin).toBe(origin);
      const result = await drill({ guess: origin });
      expect(result.verdict).toBe('solved');
      expect(result.simulation).toEqual(reveal.simulation);
      expect(await drill({})).toEqual(open);
    } finally {
      await service.close();
    }
  });

  it('enforces session access before validation and matches CLI, TypeScript and web reports', async () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), 'repolab-blackout-'));
    const service = await createIntakeService({ allowLocalIntake: true });
    try {
      writeFileSync(path.join(directory, 'web.ts'), "import './db';");
      writeFileSync(path.join(directory, 'db.ts'), 'export const db = 1;');
      const query: BlackoutRequest = { mode: 'solve', affected: ['web.ts'], inspect: 'db.ts' };
      const input = path.join(directory, 'scenario.json');
      writeFileSync(input, JSON.stringify(query));
      const snapshot = analyzeLocalDirectory({ dirPath: directory });
      const expected = evaluateBlackout(snapshot, query);
      const cli = path.resolve(import.meta.dirname, '../dist/cli.js');
      const run = (args: string[]) =>
        execFileSync(process.execPath, [cli, 'blackout', directory, ...args], {
          windowsHide: true,
          encoding: 'utf8',
        });
      expect(JSON.parse(run(['--scenario', input, '--json']))).toEqual(expected);
      expect(run(['--origin', 'db.ts'])).toContain('web.ts:1');
      const ingest = await service.app.inject({
        method: 'POST',
        url: '/api/analyze/local',
        payload: { dirPath: directory },
      });
      const url = ingest.json().viewUrl.replace('/view', '/blackout');
      expect((await service.app.inject({ method: 'POST', url, payload: query })).statusCode).toBe(403);
      expect((await service.app.inject({ method: 'POST', url, payload: { mode: 'drill' } })).statusCode).toBe(
        403,
      );
      const allowed = await service.app.inject({
        method: 'POST',
        url,
        headers: { cookie: ingest.headers['set-cookie'] as string },
        payload: query,
      });
      expect(allowed.statusCode).toBe(200);
      expect(allowed.json()).toEqual({ ...expected, brief: renderBlackoutBrief(expected) });
    } finally {
      await service.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
