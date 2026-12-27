import { describe, expect, it, vi } from 'vitest';
import { createIntakeService } from '../src/service.js';

describe('RepoLab Studio', () => {
  it('opens and reuses demo snapshots, scopes context and docs, and bounds the exported Markdown', async () => {
    const service = await createIntakeService();
    const { app } = service;
    try {
      for (const path of ['/', '/browse', '/videos', '/reels', '/mcp']) {
        const page = await app.inject(path);
        expect(page.statusCode).toBe(200);
        expect(page.body).toContain('id="studio-data"');
      }
      const demo = async () =>
        (await app.inject({ method: 'POST', url: '/api/analyze/demo' })).json().viewUrl;
      const url = await demo();
      expect(await demo()).toBe(url);
      const view = await app.inject(url);
      expect(view.body).toContain('"page":"workspace"');
      expect(view.body).toContain('src/orders/service.ts');
      const list = await app.inject('/api/snapshots?q=checkout&sort=name');
      expect(list.json().snapshots).toHaveLength(1);
      expect((await app.inject('/api/snapshots?stars=5')).json().snapshots).toHaveLength(0);
      const post = async (action: string, payload: Record<string, unknown>) =>
        (await app.inject({ method: 'POST', url: url.replace('/view', '/' + action), payload })).json();
      const drawing = await post('ai-diagram', {});
      expect(drawing.drawing.boxes).toHaveLength(5);
      expect(drawing.drawing.svg).not.toMatch(/NaN|undefined/);
      expect(drawing.connections).toHaveLength(4);
      const docs = await post('docs', { scope: 'module', targetModule: 'src/payments' });
      expect(docs.documents[0].markdown).toContain('money.ts');
      expect(docs.documents[0].markdown).not.toContain('service.ts');
      const pack = await post('context-pack', { symbols: ['purchase'] });
      expect(pack.manifest.selectedFiles).toEqual(['src/orders/service.ts']);
      const noMatch = await post('context-pack', { folders: ['unknown'] });
      expect(noMatch.manifest.selectedFiles).toEqual([]);
      for (const tokenBudget of [32, 150, 2000]) {
        const result = await post('context-pack', { tokenBudget });
        expect(result.markdown.length).toBeLessThanOrEqual(tokenBudget * 4);
        expect(result.manifest.estimatedTokens).toBe(Math.ceil(result.markdown.length / 4));
      }
    } finally {
      await service.close();
    }
  });

  it('checks directed AI paths and only caches successful diagrams for the intended snapshot', async () => {
    const service = await createIntakeService();
    const { app } = service;
    const demo = (await app.inject({ method: 'POST', url: '/api/analyze/demo' })).json();
    const url = demo.viewUrl.replace('/view', '/ai-diagram');
    const payload = { provider: 'openai', apiKey: 'fixture-key', save: true };
    let valid = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string, options: RequestInit) => {
        expect(input).toBe('https://api.openai.com/v1/chat/completions');
        expect(options.headers).toMatchObject({ Authorization: 'Bearer fixture-key' });
        const content = JSON.stringify({
          explanation: 'Order processing',
          components: [
            { id: 'a', label: 'Checkout <source>', files: ['src/web/checkout.ts'] },
            { id: 'b', label: 'Data', files: ['src/data/store.ts'] },
          ],
          connections: [valid ? { from: 'a', to: 'b' } : { from: 'b', to: 'a' }],
        });
        return new Response('data: ' + JSON.stringify({ choices: [{ delta: { content } }] }) + '\n\n');
      }),
    );
    try {
      const first = await app.inject({ method: 'POST', url, payload });
      expect(first.json().status).toBe('ready');
      expect(first.json().drawing.svg).toContain('Checkout &lt;source&gt;');
      valid = false;
      const invalid = await app.inject({ method: 'POST', url, payload });
      expect(invalid.json().status).toBe('unsupported_evidence');
      const cached = await app.inject({ method: 'POST', url, payload: { saved: true } });
      expect(cached.json().mode).toBe('ai');
      expect(cached.body).not.toContain(payload.apiKey);
      expect((await app.inject({ method: 'POST', url, payload: {} })).json().mode).toBe('deterministic');
    } finally {
      vi.unstubAllGlobals();
      await service.close();
    }
  });
});
