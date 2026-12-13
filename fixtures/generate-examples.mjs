import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixturesWorkDir = path.join(root, '.tmp', 'fixture-repos');
const examplesDir = path.join(root, 'examples');
const cliBin = process.env.REPOLAB_CLI_BIN ?? path.join(root, 'packages', 'repolab', 'dist', 'cli.js');

const FIXED_GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'RepoLab Fixture',
  GIT_AUTHOR_EMAIL: 'fixtures@repolab.dev',
  GIT_COMMITTER_NAME: 'RepoLab Fixture',
  GIT_COMMITTER_EMAIL: 'fixtures@repolab.dev',
  GIT_AUTHOR_DATE: '2026-01-15T10:00:00Z',
  GIT_COMMITTER_DATE: '2026-01-15T10:00:00Z',
};

function git(cwd, args, dateOffsetSec = 0) {
  const ts = new Date(Date.parse('2026-01-15T10:00:00Z') + dateOffsetSec * 1000).toISOString();
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...FIXED_GIT_ENV,
      GIT_AUTHOR_DATE: ts,
      GIT_COMMITTER_DATE: ts,
    },
    windowsHide: true,
  }).trim();
}

function writeFiles(repoDir, files) {
  for (const [relPath, content] of Object.entries(files)) {
    const abs = path.join(repoDir, relPath);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
}

function createForbiddenImportFixture() {
  const repoDir = path.join(fixturesWorkDir, 'forbidden-import-repo');
  rmSync(repoDir, { recursive: true, force: true });
  mkdirSync(repoDir, { recursive: true });

  git(repoDir, ['init', '-b', 'main']);

  writeFiles(repoDir, {
    'tsconfig.json': JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          jsx: 'react-jsx',
          strict: true,
          baseUrl: '.',
          paths: {
            '@ui/*': ['src/ui/*'],
            '@api/*': ['src/api/*'],
            '@db/*': ['src/db/*'],
          },
        },
      },
      null,
      2,
    ),
    '.repolab/rules.json': JSON.stringify(
      {
        version: '1',
        rules: [
          {
            id: 'no-ui-to-db',
            type: 'forbid_import',
            from: ['src/ui/**'],
            to: ['src/db/**'],
            includeTypeOnly: false,
            reason: 'Checkout UI imports the database layer directly.',
            description: 'UI components must call @api/* endpoints rather than importing @db/* modules directly.',
          },
          {
            id: 'no-new-cycles',
            type: 'no_new_cycles',
            includeTypeOnly: false,
          },
        ],
      },
      null,
      2,
    ),
    'src/db/ordersRepo.ts': [
      'export interface OrderRecord {',
      '  id: string;',
      '  totalCents: number;',
      '}',
      '',
      'export function insertOrder(totalCents: number): OrderRecord {',
      "  return { id: 'ord_001', totalCents };",
      '}',
      '',
    ].join('\n'),
    'src/api/checkout.ts': [
      "import { insertOrder, type OrderRecord } from '@db/ordersRepo';",
      '',
      'export function submitCheckout(totalCents: number): OrderRecord {',
      '  return insertOrder(totalCents);',
      '}',
      '',
    ].join('\n'),
    'src/ui/CheckoutPanel.tsx': [
      "import { submitCheckout } from '@api/checkout';",
      '',
      'export function CheckoutPanel({ totalCents }: { totalCents: number }) {',
      '  const handlePay = () => submitCheckout(totalCents);',
      '  return { label: "Pay now", onClick: handlePay };',
      '}',
      '',
    ].join('\n'),
  });

  git(repoDir, ['add', '.']);
  git(repoDir, ['commit', '-m', 'base: checkout UI calls API layer'], 0);
  const baseSha = git(repoDir, ['rev-parse', 'HEAD']);
  git(repoDir, ['tag', 'rev-base']);

  // Head commit introduces direct UI -> DB import
  writeFiles(repoDir, {
    'src/ui/CheckoutPanel.tsx': [
      "import { submitCheckout } from '@api/checkout';",
      "import { insertOrder } from '@db/ordersRepo';",
      '',
      'export function CheckoutPanel({ totalCents }: { totalCents: number }) {',
      '  const handleQuickSave = () => insertOrder(totalCents);',
      '  const handlePay = () => submitCheckout(totalCents);',
      '  return { label: "Pay now", onClick: handlePay, onQuickSave: handleQuickSave };',
      '}',
      '',
    ].join('\n'),
  });

  git(repoDir, ['add', '.'], 60);
  git(repoDir, ['commit', '-m', 'head: checkout UI imports ordersRepo directly'], 60);
  const headSha = git(repoDir, ['rev-parse', 'HEAD']);
  git(repoDir, ['tag', 'rev-head'], 60);

  return { repoDir, baseSha, headSha };
}

function createNewCycleFixture() {
  const repoDir = path.join(fixturesWorkDir, 'new-cycle-repo');
  rmSync(repoDir, { recursive: true, force: true });
  mkdirSync(repoDir, { recursive: true });

  git(repoDir, ['init', '-b', 'main']);

  writeFiles(repoDir, {
    'tsconfig.json': JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          strict: true,
        },
      },
      null,
      2,
    ),
    '.repolab/rules.json': JSON.stringify(
      {
        version: '1',
        rules: [
          {
            id: 'no-new-cycles',
            type: 'no_new_cycles',
            includeTypeOnly: false,
          },
        ],
      },
      null,
      2,
    ),
    'src/c.ts': [
      'export function formatLedgerEntry(amount: number): string {',
      '  return `USD ${amount.toFixed(2)}`;',
      '}',
      '',
    ].join('\n'),
    'src/b.ts': [
      "import { formatLedgerEntry } from './c';",
      '',
      'export function summarizeCharge(amount: number): string {',
      '  return formatLedgerEntry(amount);',
      '}',
      '',
    ].join('\n'),
    'src/a.ts': [
      "import { summarizeCharge } from './b';",
      '',
      'export const DEFAULT_CURRENCY = "USD";',
      '',
      'export function createInvoice(amount: number): string {',
      '  return summarizeCharge(amount);',
      '}',
      '',
    ].join('\n'),
  });

  git(repoDir, ['add', '.']);
  git(repoDir, ['commit', '-m', 'base: acyclic chain a -> b -> c'], 0);
  const baseSha = git(repoDir, ['rev-parse', 'HEAD']);
  git(repoDir, ['tag', 'rev-base']);

  // Head adds C -> A closing A -> B -> C -> A
  writeFiles(repoDir, {
    'src/c.ts': [
      "import { DEFAULT_CURRENCY } from './a';",
      '',
      'export function formatLedgerEntry(amount: number): string {',
      '  return `${DEFAULT_CURRENCY} ${amount.toFixed(2)}`;',
      '}',
      '',
    ].join('\n'),
  });

  git(repoDir, ['add', '.'], 60);
  git(repoDir, ['commit', '-m', 'head: c imports a, closing cycle a -> b -> c -> a'], 60);
  const headSha = git(repoDir, ['rev-parse', 'HEAD']);
  git(repoDir, ['tag', 'rev-head'], 60);

  return { repoDir, baseSha, headSha };
}

function runCliDiff(repoDir, baseRef, headRef, outDir) {
  execFileSync(
    process.execPath,
    [cliBin, 'diff', baseRef, headRef, '--repo', repoDir, '--out', outDir],
    {
      stdio: 'inherit',
      windowsHide: true,
    },
  );
}

function writeLandingHtml(forbiddenInfo, cycleInfo) {
  const fReport = JSON.parse(readFileSync(path.join(examplesDir, 'forbidden-import', 'report.json'), 'utf8'));
  const cReport = JSON.parse(readFileSync(path.join(examplesDir, 'new-cycle', 'report.json'), 'utf8'));

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>RepoLab v0.1 — Worked Examples</title>
  <style>
    body { font-family: 'Segoe UI', system-ui, sans-serif; background: #0b1120; color: #e2e8f0; margin: 0; padding: 40px 24px; }
    .container { max-width: 960px; margin: 0 auto; }
    h1 { color: #38bdf8; margin-bottom: 8px; }
    p.sub { color: #94a3b8; margin-bottom: 28px; }
    .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap: 20px; }
    .card { background: #1e293b; border: 1px solid #334155; border-radius: 12px; padding: 20px; }
    .card h2 { margin-top: 0; font-size: 18px; color: #f8fafc; }
    .pill { display: inline-block; background: #4c0519; border: 1px solid #e11d48; color: #fecdd3; font-size: 12px; padding: 3px 8px; border-radius: 999px; margin-bottom: 10px; }
    .meta { font-family: Consolas, monospace; font-size: 12px; color: #94a3b8; margin: 8px 0 14px; }
    .links { display: flex; gap: 10px; flex-wrap: wrap; }
    a.btn { display: inline-block; background: #0284c7; color: #fff; text-decoration: none; padding: 8px 14px; border-radius: 7px; font-weight: 600; font-size: 13px; }
    a.btn-sec { background: #334155; color: #e2e8f0; }
    img.preview { width: 100%; border-radius: 8px; border: 1px solid #334155; margin-top: 14px; }
  </style>
</head>
<body>
  <div class="container">
    <h1>RepoLab v0.1 — Deterministic Architecture Diff Examples</h1>
    <p class="sub">Generated directly from real Git histories by the packaged RepoLab CLI and Rust/Oxc engine (<code>repolab-core v${fReport.analyzerVersion}</code>).</p>
    <div class="grid">
      <div class="card">
        <h2>1. Forbidden Import</h2>
        <div class="pill">${fReport.findings[0]?.shortWhy ?? ''}</div>
        <p>Checkout UI calls an API module in <code>base</code>; <code>head</code> adds a direct import from the database module.</p>
        <div class="meta">
          Base: ${forbiddenInfo.baseSha.slice(0, 7)} → Head: ${forbiddenInfo.headSha.slice(0, 7)}<br/>
          Rule: <code>${fReport.findings[0]?.ruleId}</code> · Source: <code>${fReport.findings[0]?.sourceRefs[0]?.file}:${fReport.findings[0]?.sourceRefs[0]?.span?.startLine}</code>
        </div>
        <div class="links">
          <a class="btn" href="./forbidden-import/index.html">Open Interactive Report</a>
          <a class="btn btn-sec" href="./forbidden-import/diff.mmd">Mermaid</a>
          <a class="btn btn-sec" href="./forbidden-import/report.json">JSON</a>
        </div>
        <img class="preview" src="./forbidden-import/diff.png" alt="Forbidden import diff preview" />
      </div>

      <div class="card">
        <h2>2. New Dependency Cycle</h2>
        <div class="pill">${cReport.findings[0]?.shortWhy ?? ''}</div>
        <p>Base contains an acyclic chain <code>a.ts → b.ts → c.ts</code>; <code>head</code> adds <code>c.ts → a.ts</code>.</p>
        <div class="meta">
          Base: ${cycleInfo.baseSha.slice(0, 7)} → Head: ${cycleInfo.headSha.slice(0, 7)}<br/>
          Rule: <code>${cReport.findings[0]?.ruleId}</code> · Closing edge: <code>${cReport.findings[0]?.from}:${cReport.cycleDiffs[0]?.closingEdge?.span?.startLine}</code>
        </div>
        <div class="links">
          <a class="btn" href="./new-cycle/index.html">Open Interactive Report</a>
          <a class="btn btn-sec" href="./new-cycle/diff.mmd">Mermaid</a>
          <a class="btn btn-sec" href="./new-cycle/report.json">JSON</a>
        </div>
        <img class="preview" src="./new-cycle/diff.png" alt="New dependency cycle diff preview" />
      </div>
    </div>
  </div>
</body>
</html>
`;
  writeFileSync(path.join(examplesDir, 'index.html'), html, 'utf8');
}

rmSync(examplesDir, { recursive: true, force: true });
mkdirSync(examplesDir, { recursive: true });

const forbiddenInfo = createForbiddenImportFixture();
runCliDiff(forbiddenInfo.repoDir, 'rev-base', 'rev-head', path.join(examplesDir, 'forbidden-import'));

const cycleInfo = createNewCycleFixture();
runCliDiff(cycleInfo.repoDir, 'rev-base', 'rev-head', path.join(examplesDir, 'new-cycle'));

writeLandingHtml(forbiddenInfo, cycleInfo);
console.log('Generated static worked examples in:', examplesDir);
