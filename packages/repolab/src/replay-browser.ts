import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { chromium, type BrowserContext, type Page } from 'playwright-core';
import {
  investigate,
  readJourney,
  StepFailure,
  type Mode,
  type OpenDriver,
  type Step,
  type Version,
} from './journeys.js';

function local(value: string) {
  const u = new URL(value);
  if (
    u.protocol !== 'http:' ||
    !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) ||
    u.username ||
    u.password ||
    u.search ||
    u.hash
  )
    throw Error('Use a trusted HTTP loopback URL without credentials, query or fragment.');
  return u;
}
function binary(requested?: string) {
  const file = [
    requested,
    process.env.REPOLAB_CHROMIUM,
    chromium.executablePath(),
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/usr/bin/chromium',
    '/usr/bin/google-chrome',
  ].find((f) => f && existsSync(f));
  if (!file) throw Error('Pass --browser with a local Chrome or Chromium executable.');
  return file;
}
async function restrict(ctx: BrowserContext, start: URL, origin: () => string) {
  await ctx.routeWebSocket('**/*', (socket) => socket.close());
  await ctx.route('**/*', async (route) => {
    const u = new URL(route.request().url());
    if (u.origin !== start.origin) return route.abort();
    const target = new URL(origin());
    target.pathname = u.pathname;
    target.search = u.search;
    // Do not follow redirects outside the mapped app behind the browser's back.
    try {
      const response = await route.fetch({ url: target.href, maxRedirects: 0, timeout: 5000 });
      await route.fulfill({ response });
    } catch {
      await route.abort().catch(() => {});
    }
  });
}
async function record(page: Page, start: URL, out: string) {
  const steps: Step[] = [];
  await page.exposeBinding('__repoStep', ({ frame }, value) => {
    if (frame !== page.mainFrame() || steps.length >= 40) return;
    const step = readJourney({ name: 'Captured', steps: [value] }).steps[0];
    const last = steps.at(-1);
    if (step.action === 'fill' && last?.action === 'fill' && last.selector === step.selector) steps.pop();
    steps.push(step);
  });
  await page.addInitScript(() => {
    const record = (step: unknown) => (window as any).__repoStep(step);
    const path = (el: Element): string => {
      if (el.id) return '#' + CSS.escape(el.id);
      const test = el.getAttribute('data-testid');
      if (test) return '[data-testid="' + CSS.escape(test) + '"]';
      if (!el.parentElement) return el.tagName.toLowerCase();
      return (
        path(el.parentElement) +
        ' > :nth-child(' +
        (Array.from(el.parentElement.children).indexOf(el) + 1) +
        ')'
      );
    };
    document.addEventListener(
      'click',
      (e) => {
        if (!(e.target instanceof Element)) return;
        const el = e.target.closest('button,a,[role=button]') || e.target;
        if (el.matches('input,textarea,select,[contenteditable]')) return;
        if (e.altKey) {
          e.preventDefault();
          e.stopImmediatePropagation();
          record({ action: 'expect', selector: path(el), value: 'REPLACE_EXPECTED_TEXT' });
        } else record({ action: 'click', selector: path(el) });
      },
      true,
    );
    document.addEventListener(
      'input',
      (e) => {
        const el = e.target;
        if (
          !(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) ||
          el.matches('[type=password],[type=file],[type=hidden],[autocomplete*=password]')
        )
          return;
        record({ action: 'fill', selector: path(el), value: 'REPLACE_FIXTURE' });
      },
      true,
    );
  });
  await page.goto(start.href, { waitUntil: 'domcontentloaded' });
  const input = createInterface({ input: process.stdin, output: process.stdout });
  try {
    await input.question(
      'Interact with the app. Alt-click an element for an assertion. Press Enter here to finish.\n',
    );
  } finally {
    input.close();
  }
  const journey = readJourney({ name: 'Recorded journey', steps });
  writeFileSync(out, JSON.stringify(journey, null, 2), { flag: 'wx' });
  console.log('Review selectors and replace fixture and expected text placeholders in ' + out);
}
export async function browserCommand(
  command: string,
  file: string | undefined,
  flags: Map<string, string | boolean>,
) {
  const opt = (name: string) => (typeof flags.get(name) === 'string' ? String(flags.get(name)) : undefined);
  if (!opt('before')) throw Error('Provide --before with a trusted local test build URL.');
  const before = local(opt('before')!);
  const after = opt('after') ? local(opt('after')!) : undefined;
  const fixed = opt('fixed') ? local(opt('fixed')!) : undefined;
  const capture = command === 'capture';
  const out = opt('out');
  if (!out) throw Error('Choose a new JSON file with --out.');
  if (existsSync(out)) throw Error('Output already exists. Choose a new path.');
  const mode = ({ handoff: 'Handoff', rescue: 'Rescue', proof: 'Proof' } as Record<string, Mode>)[command];
  if (!capture && !file) throw Error('Pass a journey JSON file.');
  const raw = capture ? null : readFileSync(file!, 'utf8');
  if (raw && raw.length > 2_000_000) throw Error('Journey is too large.');
  const parsed = raw ? JSON.parse(raw) : null;
  const flow = capture ? null : readJourney(parsed.reduced ?? parsed.journey ?? parsed);
  if (flow && JSON.stringify(flow).includes('REPLACE_'))
    throw Error('Complete your fixture values and expected text first.');
  if (flow && !after && (mode !== 'Rescue' || flow.steps.some((s) => s.action === 'deploy')))
    throw Error('Pass --after with the second build URL.');
  if (flow && mode === 'Proof' && flow.steps.some((s) => s.action === 'deploy') && !fixed)
    throw Error('Pass --fixed for a deployment proof.');
  const urls = { before, after, fixed };
  const browser = await chromium.launch({ executablePath: binary(opt('browser')), headless: !capture });
  try {
    const context = () => browser.newContext({ serviceWorkers: 'block', acceptDownloads: false });
    if (capture) {
      const ctx = await context();
      await restrict(ctx, before, () => before.origin);
      await record(await ctx.newPage(), before, out);
      return;
    }
    // Compare actual outcomes within this run without serializing page text.
    const values = new Map<string, number>();
    const open: OpenDriver = async (start) => {
      const ctx = await context();
      let version: Version = start;
      const base = urls[start]!;
      try {
        await restrict(ctx, base, () => urls[version]!.origin);
        const page = await ctx.newPage();
        page.setDefaultTimeout(3000);
        const initial = await page.goto(base.href, { waitUntil: 'domcontentloaded', timeout: 10000 });
        if (!initial?.ok()) throw Error('App unavailable at ' + base.origin);
        return {
          async perform(step, next) {
            version = next;
            if (step.action === 'deploy') return;
            if (step.action === 'reload') {
              await page.reload({ waitUntil: 'domcontentloaded' });
              return;
            }
            if (!('selector' in step)) throw Error('Missing selector');
            const el = page.locator('css=' + step.selector);
            try {
              if (step.action === 'fill') {
                await el.fill(step.value);
                return;
              }
              if (step.action === 'click') {
                await el.click();
                return;
              }
              await el.waitFor({ state: 'visible' });
              const end = Date.now() + 1800;
              let actual = '';
              do {
                actual = step.action === 'value' ? await el.inputValue() : await el.innerText();
                if (actual.trim() === step.value.trim()) return;
                await new Promise((res) => setTimeout(res, 60));
              } while (Date.now() < end);
              if (!values.has(actual)) values.set(actual, values.size);
              throw new StepFailure(
                'mismatch-' + values.get(actual),
                'Expected ' + step.action + ' did not match ' + step.selector,
              );
            } catch (e) {
              if (e instanceof Error && e.name === 'TimeoutError')
                throw new StepFailure('timeout', 'Timed out waiting for ' + step.selector);
              throw e;
            }
          },
          close: () => ctx.close(),
        };
      } catch (err) {
        await ctx.close();
        throw err;
      }
    };
    const report = await investigate(mode, flow!, open, {
      rollback: flags.has('rollback'),
      fixed: !!fixed,
      cut: opt('cut') !== undefined ? Number(opt('cut')) : undefined,
      progress: (label) => console.error(label),
    });
    writeFileSync(out, JSON.stringify(report, null, 2), { flag: 'wx' });
    console.log(report.summary);
    if (
      mode === 'Proof'
        ? !report.summary.startsWith('Fix verified')
        : mode === 'Rescue'
          ? !report.reduced
          : report.trials.some((t) => !t.outcome.passed)
    )
      process.exitCode = 2;
  } finally {
    await browser.close();
  }
}
