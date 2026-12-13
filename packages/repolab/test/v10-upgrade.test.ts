import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as ts from 'typescript';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildPinnedZodDemoArtifacts,
  buildUpgradeShareLink,
  createIntakeService,
  evaluateUpgradeCheck,
  runUpgradeOverlayFix,
  type PackageArtifactSpec,
} from '../src/index.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop()!;
    rmSync(d, { recursive: true, force: true });
  }
});

describe('RepoLab v1.0 Upgrade Check — Will this release break my app?', () => {
  it('reproduces pinned Zod v3 -> v4 required_error break across local re-export, isolates unaffected route, matches clean tsc, and clears via overlay', async () => {
    const demo = buildPinnedZodDemoArtifacts();
    const report = evaluateUpgradeCheck({
      consumerSources: demo.consumerSources,
      consumerConfigs: demo.consumerConfigs,
      oldPackage: demo.oldPackage,
      newPackage: demo.newPackage,
    });

    expect(report.completeness).toBe('complete');
    expect(report.baselineStatus).toBe('verified');
    expect(report.typescriptVersion).toBe(ts.version);
    expect(report.newlyIntroducedCount).toBe(1);
    expect(report.preExistingCount).toBe(0);

    const diag = report.diagnostics.find((d) => d.classification === 'new_package_api')!;
    expect(diag.file).toBe('src/schemas/signupSchema.ts');
    expect(diag.line).toBe(4);
    expect(diag.message).toContain('required_error');
    expect(diag.impactedEntryPoints.map((e) => e.entryPoint)).toContain('src/routes/signup.ts');

    // Second route stays completely unaffected
    expect(report.unaffectedModules).toContain('src/routes/health.ts');
    expect(report.diagnostics.some((d) => d.file === 'src/routes/health.ts')).toBe(false);

    // Overlay fix replacing required_error -> error clears the diagnostic cleanly
    const fixedSchema = [
      "import { z } from '../lib/validation';",
      '',
      'export const signupSchema = z.object({',
      "  email: z.string({ error: 'Email is required' }),",
      '});',
      '',
    ].join('\n');
    const overlayRes = runUpgradeOverlayFix({
      beforeReport: report,
      consumerSources: demo.consumerSources,
      consumerConfigs: demo.consumerConfigs,
      edits: [{ path: 'src/schemas/signupSchema.ts', content: fixedSchema }],
      oldPackage: demo.oldPackage,
      newPackage: demo.newPackage,
    });
    expect(overlayRes.beforeNewCount).toBe(1);
    expect(overlayRes.afterNewCount).toBe(0);
    expect(overlayRes.clearedDiagnostics.length).toBe(1);

    // Release-note share link opens anonymously with zero consumer secrets & interactive HTTP overlay clears finding
    const svc = await createIntakeService();
    const baseUrl = await svc.start();
    try {
      const share = buildUpgradeShareLink(baseUrl, 'zod', '3.24.2', '4.0.0');
      expect(share.markdownLink).toContain('Check this upgrade against your app');
      expect(share.url).not.toContain('signupSchema'); // No private consumer paths in public share link!

      const landingRes = await fetch(share.url);
      expect(landingRes.status).toBe(200);
      const html = await landingRes.text();
      expect(html).toContain('Upgrade Check: zod 3.24.2');
      expect(html).toContain('src/schemas/signupSchema.ts:4');
      expect(html).toContain('src/routes/signup.ts');
      expect(html).toContain('npx repolab upgrade . --package zod --from 3.24.2 --to 4.0.0');
      expect(html).toContain('id="schema-editor"');
      expect(html).toContain('id="run-overlay-btn"');

      const httpOverlay = await (
        await fetch(`${baseUrl}/api/upgrade/overlay`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            edits: [{ path: 'src/schemas/signupSchema.ts', content: fixedSchema }],
          }),
        })
      ).json() as { afterNewCount: number; clearedDiagnostics: unknown[] };
      expect(httpOverlay.afterNewCount).toBe(0);
      expect(httpOverlay.clearedDiagnostics.length).toBe(1);
    } finally {
      await svc.close();
    }
  });

  it('keeps pre-existing unrelated errors separate and flags incomplete for missing .d.ts or baseline mismatch + CLI check', () => {
    const demo = buildPinnedZodDemoArtifacts();

    // 1. Pre-existing unrelated TS error stays out of newlyIntroducedCount
    const sourcesWithPreExisting = demo.consumerSources.map((s) =>
      s.path === 'src/routes/health.ts'
        ? {
            path: s.path,
            content: s.content + "\nexport const brokenPreExisting: number = 'oops';\n",
          }
        : s,
    );
    const preReport = evaluateUpgradeCheck({
      consumerSources: sourcesWithPreExisting,
      consumerConfigs: demo.consumerConfigs,
      oldPackage: demo.oldPackage,
      newPackage: demo.newPackage,
    });
    expect(preReport.preExistingCount).toBe(1);
    expect(preReport.newlyIntroducedCount).toBe(1);

    // 2. Missing package declarations -> completeness: 'incomplete'
    const noDtsPkg: PackageArtifactSpec = {
      packageName: 'zod',
      version: '4.0.0',
      files: new Map([['package.json', '{"name":"zod","version":"4.0.0"}']]),
    };
    const missingDtsReport = evaluateUpgradeCheck({
      consumerSources: demo.consumerSources,
      consumerConfigs: demo.consumerConfigs,
      oldPackage: demo.oldPackage,
      newPackage: noDtsPkg,
    });
    expect(missingDtsReport.completeness).toBe('incomplete');
    expect(missingDtsReport.completenessReasons.some((r) => r.includes('missing TypeScript'))).toBe(true);

    // 3. Mismatched baseline version -> baselineStatus: 'mismatched' & completeness: 'incomplete'
    const mismatchConfigs = new Map(demo.consumerConfigs);
    mismatchConfigs.set('package.json', JSON.stringify({ name: 'app', dependencies: { zod: '3.20.0' } }));
    const mismatchReport = evaluateUpgradeCheck({
      consumerSources: demo.consumerSources,
      consumerConfigs: mismatchConfigs,
      oldPackage: demo.oldPackage,
      newPackage: demo.newPackage,
    });
    expect(mismatchReport.baselineStatus).toBe('mismatched');
    expect(mismatchReport.completeness).toBe('incomplete');

    // 4. Local CLI execution on disk directory fixture (keeps repo untouched, returns exit code 2 for breaking error)
    const appDir = makeTempDir('repolab-v10-cli-');
    for (const s of demo.consumerSources) {
      const target = path.join(appDir, s.path);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, s.content, 'utf8');
    }
    for (const [k, v] of demo.consumerConfigs.entries()) {
      writeFileSync(path.join(appDir, k), v, 'utf8');
    }
    const cliPath = path.resolve(__dirname, '../dist/cli.js');
    let cliExit = 0;
    let cliOut = '';
    try {
      cliOut = execFileSync(
        process.execPath,
        [cliPath, 'upgrade', appDir, '--package', 'zod', '--from', '3.24.2', '--to', '4.0.0'],
        { encoding: 'utf8', windowsHide: true },
      );
    } catch (err) {
      const e = err as { status?: number; stdout?: string | Buffer };
      cliExit = e.status ?? 1;
      cliOut = typeof e.stdout === 'string' ? e.stdout : e.stdout?.toString('utf8') ?? '';
    }
    expect(cliExit).toBe(2);
    const parsedCli = JSON.parse(cliOut) as { newlyIntroducedCount: number; completeness: string };
    expect(parsedCli.completeness).toBe('complete');
    expect(parsedCli.newlyIntroducedCount).toBe(1);
  });
});
