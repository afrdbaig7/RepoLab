import { it, expect, describe } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { compose, patch, readBook, type Book } from '../src/layers.js';
import { history } from '../src/history.js';
import { investigate, readJourney, StepFailure, type OpenDriver, type Journey } from '../src/journeys.js';

describe('Trace history, Layers and Rewind', () => {
  it('preserves disjoint edits, blocks dependencies, and produces a patch Git accepts', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'repolab-layers-'));
    const git = (...args: string[]) =>
      execFileSync('git', args, { cwd: dir, windowsHide: true, encoding: 'utf8' });
    git('init', '-q');
    git('config', 'core.autocrlf', 'false');
    const file = path.join(dir, 'a.ts');
    const commit = (source: string, title: string) => {
      writeFileSync(file, source);
      git('add', 'a.ts');
      git('-c', 'user.name=RepoLab', '-c', 'user.email=fixture@example.org', 'commit', '-qm', title);
    };
    commit('one\ntwo\nthree\n', 'base');
    commit('ONE\ntwo\nthree\n', 'first');
    commit('ONE\ntwo\nTHREE\n', 'second');
    const book = history(dir);
    expect(book.layers.map((l) => l.title)).toEqual(['first', 'second']);
    const removal = compose(book, new Set([book.layers[0].id]));
    expect(removal.conflicts).toEqual([]);
    expect(removal.restore[0].after).toBe('one\ntwo\nTHREE\n');
    writeFileSync(path.join(dir, 'restore.patch'), patch(removal.restore[0]));
    git('apply', '--check', 'restore.patch');
    writeFileSync(file, 'new\ntwo\nTHREE\n');
    const wip = history(dir, { worktree: true, label: 'agent' });
    expect(compose(wip, new Set([book.layers[0].id])).conflicts).toHaveLength(1);
    writeFileSync(file, 'new\nTWO\nTHREE\n');
    const last = history(dir, { previous: wip, worktree: true, label: 'second agent' });
    expect(last.layers.at(-1)?.changes[0].before).toBe('new\ntwo\nTHREE\n');
    expect(readFileSync(file, 'utf8')).toBe('new\nTWO\nTHREE\n');
  });
  it('validates portable data and refuses a broken timeline', () => {
    const b: Book = {
      schema: 'repolab.history/1',
      base: 'a',
      name: 'repo',
      notes: [],
      layers: [
        { id: '1', title: 'add', changes: [{ file: 'x.ts', before: null, after: 'hello' }] },
        { id: '2', title: 'modify', changes: [{ file: 'x.ts', before: 'oops', after: 'world' }] },
      ],
    };
    expect(() => readBook(b)).toThrow(/chain/);
    b.layers[1].changes[0].before = 'hello';
    expect(compose(b, new Set(['1'])).conflicts).toHaveLength(1);
    b.layers[0].changes[0].file = '../x.ts';
    expect(() => readBook(b)).toThrow(/Invalid/);
  });
});
describe('Browser journeys', () => {
  const original: Journey = {
    name: 'submit',
    steps: [
      { action: 'click', selector: '#noise' },
      { action: 'fill', selector: '#title', value: 'ok' },
      { action: 'click', selector: '#submit' },
      { action: 'expect', selector: '#receipt', value: 'ok' },
    ],
  };
  const open: OpenDriver = async (start) => {
    let input = '',
      value = '';
    return {
      async perform(s, v) {
        if (s.action === 'fill') input = s.value;
        if (s.action === 'click' && s.selector === '#submit')
          value = v === start || v === 'fixed' ? input : 'expired';
        if (s.action === 'expect' && value !== s.value)
          throw new StepFailure('expected:' + value, 'Mismatch');
      },
      async close() {},
    };
  };
  it('sweeps all release boundaries in both directions and reduces only a valid failing transition', async () => {
    for (const rollback of [true, false]) {
      const result = await investigate('Handoff', original, open, { rollback });
      expect(result.trials.map((t) => t.outcome.passed)).toEqual([true, true, false, false, true]);
    }
    const j = readJourney(original);
    j.steps.splice(2, 0, { action: 'deploy' });
    const report = await investigate('Rescue', j, open);
    expect(report.reduced?.steps).toEqual(j.steps.slice(1));
    const proof = await investigate('Proof', report.reduced!, open, { fixed: true });
    expect(proof.summary).toContain('Fix verified');
    expect(proof.trials.map((t) => t.outcome.passed)).toEqual([false, false, true, true]);
    expect((await investigate('Proof', original, open)).summary).toContain('Inconclusive');
  });
  it('rejects actions outside the contract and never labels a flaky failure verified', async () => {
    expect(() => readJourney({ name: 'bad', steps: [{ action: 'eval' }] })).toThrow();
    await expect(
      investigate('Rescue', { name: 'x', steps: original.steps.slice(0, 1) }, open),
    ).rejects.toThrow(/assertion/);
    let k = 0;
    const unstable: OpenDriver = async (v) => {
      if (++k === 1)
        return {
          async perform() {
            throw new StepFailure('timeout', 'first');
          },
          async close() {},
        };
      return open(v);
    };
    expect((await investigate('Proof', original, unstable)).summary).toContain('inconsistent');
  });
});
