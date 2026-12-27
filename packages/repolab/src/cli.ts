#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  analyzeDiff,
  analyzeGitHubRepo,
  analyzeOpen,
  analyzeZipArchive,
  generateBaseline,
  suggestRules,
} from './analyze.js';
import { generateRepoDocs, type RepoDocKind } from './ai-features.js';
import { createEvidenceBundle } from './bundle.js';
import { buildContextPack } from './context-pack.js';
import { evaluateChangeLab, importChangePlan, renderChangeBrief, type LabRequest } from './change-lab.js';
import { evaluateWorkRadar, importRadarBoard, type WorkTask } from './work-radar.js';
import { evaluateBlackout, renderBlackoutBrief, type BlackoutRequest } from './blackout.js';
import {
  attachRuntimePluginEvidence,
  buildFlagshipReview,
  type CiTestEvidenceArtifact,
  type RuntimePluginEvidenceV2,
} from './flagship-review.js';
import { GraphGenerator } from './graph-generator.js';
import { runStdioMcpServer } from './mcp.js';
import { renderExplainerVideos } from './media.js';
import { runSourcePatchOverlay } from './overlay.js';
import { evaluateRuleExamples } from './rule-examples.js';
import { loadRuleSet, validateRuleSet } from './rules-io.js';
import {
  buildRevisionTimeline,
  checkAgentContextDrift,
  updateAgentContextFile,
} from './timeline-agents.js';
import {
  buildPinnedZodDemoArtifacts,
  buildUpgradeShareLink,
  evaluateUpgradeCheck,
  loadPackageArtifactFromDir,
} from './upgrade-check.js';
import {
  checkReadmeOrAssetDrift,
  writeLivingReadmeOrAsset,
} from './docs-sync.js';
import {
  renderDiffMermaid,
  renderDiffPng,
  renderFullMapMermaid,
  renderJobSummaryMarkdown,
  renderPrCommentMarkdown,
  renderStandaloneHtml,
} from './export.js';
import { loadNativeBinding } from './native.js';
import { openUrlInBrowser, resolveViewerDistDir, startReportServer } from './server.js';
import type { DiffReport, OpenReport } from './types.js';

function printHelp(): void {
  console.log(`RepoLab v1.0 — Deterministic Repository Explorer, Policy Gate & Upgrade Check

Usage:
  repolab history [repo] --out history.json [--limit 6] [--ref HEAD] [--worktree] [--label name] [--previous history.json]
  repolab capture --before http://localhost:3000 --out journey.json [--browser path]
  repolab handoff journey.json --before URL --after URL --out report.json [--rollback] [--cut 2]
  repolab rescue journey.json --before URL --out report.json [--after URL]
  repolab proof journey.json --before URL --after URL --out report.json [--fixed URL]
  repolab open <local-path|zip-file|github-url> [--ref <git-ref>] [--out <directory>] [--port <port>] [--no-browser] [--no-serve]
  repolab serve [--host <127.0.0.1>] [--port <port>] [--db <sqlite-path>] [--allow-local]
  repolab radar [<repo>] --tasks <tasks.json> [--document <board.json>] [--ref <ref>] [--include-type-only] [--json] [--out <file>]
  repolab blackout [<repo>] [--origin <file> [--shield <file>] | --scenario <request.json>] [--ref <ref>] [--json] [--out <file>]
  repolab plan [<repo>] --focus <file> [--boundary <file>] [--scenarios <plans.json>] [--document <plan.json>] [--ref <ref>] [--include-type-only] [--json] [--out <file>]
  repolab diff <base-ref> <head-ref> [options]
  repolab review <base-ref> <head-ref> [--repo <path>] [--evidence <file>] [--runtime-evidence <file>] [--enforce] [--out <dir>]
  repolab overlay <base-ref> <head-ref> --patch <unified-diff-file> [--repo <path>]
  repolab rule-test [<local-repository>] [--rules <file>] [--head-rules <file>]
  repolab bundle <base-ref> <head-ref> [--repo <path>] [--minimize] [--out <dir>]
  repolab timeline <ref1,ref2,...> [--repo <path>]
  repolab agent-map <base-ref> <head-ref> [--repo <path>] [--target AGENTS.md] [--write|--check]
  repolab upgrade [<repo>] --package <pkg> --from <ver> --to <ver> [--from-pkg <dir>] [--to-pkg <dir>] [--out <dir>]
  repolab suggest-rules [<local-repository>] [--ref <git-ref>] [--rules <path>] [--out <file>] [--json]
  repolab baseline generate [<local-repository>] [--ref <git-ref>] [--rules <path>] [--out <file>] [--write]
  repolab readme generate [<local-repository>] [--ref <git-ref>] [--target <file>] [--asset <file>] [--write]
  repolab readme check [<local-repository>] [--ref <git-ref>] [--target <file>] [--asset <file>]
  repolab context-pack [<local-repository>] [--ref <git-ref>] [--focus <file>] [--folders <a,b>] [--symbols <a,b>] [--budget <tokens>] [--out <dir>]
  repolab docs generate [<local-repository>] [--ref <git-ref>] [--scope <repo|module>] [--module <path>] [--out <dir>]
  repolab analyze-json <source> [--ref <git-ref>] [--out <file>]
  repolab export <source> --format <json|graphml|csv|html> [--ref <git-ref>] [--out <file-or-prefix>]
  repolab mcp [--repo <dir>] [--ref <git-ref>]
  repolab video <source> [--ref <git-ref>] [--out <dir>] [--ffmpeg <path>] [--allow-silent]

Diff Options:
  --repo <path>          Path to local Git repository (default: .)
  --rules <path>         Explicit rules JSON path (overrides trusted base .repolab/rules.json)
  --baseline <path>      Explicit baseline JSON path (overrides trusted base .repolab/baseline.json)
  --ignore <path>        Explicit ignore YAML path (overrides trusted base .repolab/ignore.yml)
  --policy-ref <ref>     Git ref to load trusted policy/baseline/ignores from (default: base-ref)
  --enforce              Enforce approved blocking rules (exit 2 on new confirmed unsuppressed violations)
  --strict-incomplete    With --enforce, exit 3 when analysis completeness is partial
  --eval-date <date>     UTC YYYY-MM-DD date for evaluating ignore expiry (default: today)
  --summary <file>       Write GitHub Actions Job Summary Markdown to <file>
  --pr-comment <file>    Write copyable PR Comment Markdown to <file>
  --artifact-url <url>   Optional artifact link to include in the PR comment Markdown
  --out <directory>      Write report.json, index.html, diff.mmd, diff.png, and pr-comment.md
  --open                 Open the diff report in the browser viewer
  --port <port>          Loopback HTTP port for viewer (default: random free port)
  --no-browser           Do not launch a web browser automatically

Exit Codes (with --enforce):
  0  Policy passed (no new confirmed unsuppressed blocking violation)
  1  Operational or incompatible baseline/config error
  2  Blocking policy violation detected
  3  Incomplete analysis under --strict-incomplete
`);
}

const BOOLEAN_FLAGS = new Set([
  'worktree',
  'rollback',
  'no-browser',
  'no-serve',
  'open',
  'help',
  'version',
  'enforce',
  'strict-incomplete',
  'json',
  'write',
  'allow-local',
  'include-type-only',
]);

function parseArgs(argv: string[]): { positionals: string[]; flags: Map<string, string | boolean> } {
  const positionals: string[] = [];
  const flags = new Map<string, string | boolean>();

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--') {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq !== -1) {
        flags.set(arg.slice(2, eq), arg.slice(eq + 1));
      } else {
        const key = arg.slice(2);
        if (BOOLEAN_FLAGS.has(key)) {
          flags.set(key, true);
        } else {
          const val = argv[i + 1];
          if (val === undefined || val.startsWith('--')) {
            throw new Error(`Missing value for flag --${key}`);
          }
          flags.set(key, val);
          i++;
        }
      }
    } else if (arg === '-h') {
      flags.set('help', true);
    } else if (arg === '-v') {
      flags.set('version', true);
    } else {
      positionals.push(arg);
    }
  }

  return { positionals, flags };
}

function writeOpenOutputs(outDir: string, report: OpenReport): void {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
  writeFileSync(path.join(outDir, 'map.mmd'), renderFullMapMermaid(report.snapshot), 'utf8');
  const viewerDir = resolveViewerDistDir();
  const template = readFileSync(path.join(viewerDir, 'index.html'), 'utf8');
  writeFileSync(path.join(outDir, 'index.html'), renderStandaloneHtml(report, template), 'utf8');
}

function writeDiffOutputs(outDir: string, report: DiffReport, artifactUrl?: string): void {
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
  writeFileSync(path.join(outDir, 'diff.mmd'), renderDiffMermaid(report), 'utf8');
  writeFileSync(path.join(outDir, 'diff.png'), renderDiffPng(report));
  writeFileSync(path.join(outDir, 'pr-comment.md'), renderPrCommentMarkdown(report, { artifactUrl }), 'utf8');
  const viewerDir = resolveViewerDistDir();
  const template = readFileSync(path.join(viewerDir, 'index.html'), 'utf8');
  writeFileSync(path.join(outDir, 'index.html'), renderStandaloneHtml(report, template), 'utf8');
}

function printDiffSummary(report: DiffReport, outDir?: string): void {
  const baseShort = report.base.meta.commitId.slice(0, 7);
  const headShort = report.head.meta.commitId.slice(0, 7);
  const polShort = report.policy?.policyRevision
    ? report.policy.policyRevision.slice(0, 7)
    : baseShort;

  console.log(
    `RepoLab Diff (${report.head.meta.repositoryName}): ${report.base.meta.refName} (${baseShort}) -> ${report.head.meta.refName} (${headShort})`,
  );
  console.log(
    `Engine: repolab-core v${report.analyzerVersion} | Policy rev: ${polShort} | Completeness: ${report.completeness}`,
  );
  console.log(
    `Modules: +${report.stats.addedModules} -${report.stats.removedModules} ~${report.stats.modifiedModules} | Edges: +${report.stats.addedEdges} -${report.stats.removedEdges} (${report.stats.unchangedEdges} unchanged)`,
  );
  console.log(
    `Cycles: ${report.stats.newCycles} new/expanded, ${report.stats.existingCycles} existing, ${report.stats.resolvedCycles} resolved`,
  );
  console.log(
    `Findings: ${report.stats.newFindings} new (${report.stats.blockingNewFindings} blocking unsuppressed), ${report.stats.existingFindings} existing, ${report.stats.resolvedFindings} resolved | Baselined: ${report.stats.baselinedFindings} | Ignored: ${report.stats.ignoredFindings} (${report.stats.expiredIgnoredFindings} expired)`,
  );

  if (report.findings.length > 0) {
    for (const f of report.findings) {
      const refs = f.sourceRefs
        .map((r) => (r.span ? `${r.file}:${r.span.startLine}` : r.file))
        .join(', ');
      const sevLabel = f.severity === 'blocking' ? 'Blocking' : 'Worth a look';
      console.log(
        `  - [${f.status.toUpperCase()} | ${sevLabel} | ${f.evidence} | disp:${f.disposition}] ${f.ruleId}: ${f.shortWhy} (${refs})`,
      );
    }
  }

  if (report.policy && report.policy.proposedPolicyChanges.length > 0) {
    console.log('Proposed policy edits on head (not applied to enforcement):');
    for (const ch of report.policy.proposedPolicyChanges) {
      console.log(`  * ${ch.file} (${ch.changeType}): ${ch.summary}`);
    }
  }

  if (report.completenessNotes.length > 0) {
    console.log('Completeness notes:');
    for (const note of report.completenessNotes) {
      console.log(`  * ${note}`);
    }
  }

  if (outDir) {
    console.log(`Outputs written to: ${path.resolve(outDir)}`);
  }
}

async function main(): Promise<void> {
  const { positionals, flags } = parseArgs(process.argv.slice(2));

  if (flags.get('version')) {
    const native = loadNativeBinding();
    console.log(`repolab CLI 0.2.0 (repolab-core ${native.engineVersion()})`);
    return;
  }

  if (flags.get('help') || positionals.length === 0) {
    printHelp();
    return;
  }

  const cmd = positionals[0];
  if (cmd === 'history') {
    const { historyCommand } = await import('./history.js');
    return historyCommand(positionals[1] ?? '.', flags);
  }
  if (['capture', 'handoff', 'rescue', 'proof'].includes(cmd)) {
    const { browserCommand } = await import('./replay-browser.js');
    return browserCommand(cmd, positionals[1], flags);
  }

  if (cmd === 'blackout') {
    const scenario = flags.get('scenario');
    if (scenario && (flags.has('origin') || flags.has('shield'))) throw new Error('Use --scenario alone or --origin with an optional --shield.');
    const request: BlackoutRequest = typeof scenario === 'string'
      ? JSON.parse(readFileSync(path.resolve(scenario), 'utf8'))
      : { mode: 'simulate', origin: flags.get('origin') as string | undefined, shield: flags.get('shield') as string | undefined };
    const result = evaluateBlackout(analyzeOpen({
      repoPath: positionals[1] ?? '.',
      refName: typeof flags.get('ref') === 'string' ? String(flags.get('ref')) : 'HEAD',
    }), request);
    const text = flags.get('json') ? JSON.stringify(result, null, 2) : renderBlackoutBrief(result);
    if (typeof flags.get('out') === 'string') writeFileSync(path.resolve(String(flags.get('out'))), text, 'utf8');
    else process.stdout.write(text);
    return;
  }

  if (cmd === 'radar') {
    const report = analyzeOpen({
      repoPath: positionals[1] ?? '.',
      refName: typeof flags.get('ref') === 'string' ? String(flags.get('ref')) : 'HEAD',
    });
    const boardFile = flags.get('document');
    const tasksFile = flags.get('tasks');
    if (typeof boardFile !== 'string' && typeof tasksFile !== 'string') throw new Error('Use --tasks <tasks.json> or --document <board.json>.');
    const result = typeof boardFile === 'string'
      ? importRadarBoard(report, JSON.parse(readFileSync(path.resolve(boardFile), 'utf8')))
      : evaluateWorkRadar(report, {
          tasks: JSON.parse(readFileSync(path.resolve(String(tasksFile)), 'utf8')) as WorkTask[],
          includeTypeOnly: Boolean(flags.get('include-type-only')),
        });
    const text = flags.get('json') ? JSON.stringify(result, null, 2) : result.summary;
    if (typeof flags.get('out') === 'string') writeFileSync(path.resolve(String(flags.get('out'))), text, 'utf8');
    else process.stdout.write(text);
    return;
  }

  if (cmd === 'plan') {
    const report = analyzeOpen({
      repoPath: positionals[1] ?? '.',
      refName: typeof flags.get('ref') === 'string' ? String(flags.get('ref')) : 'HEAD',
    });
    const documentPath = flags.get('document');
    const focusFile = flags.get('focus');
    if (!documentPath && typeof focusFile !== 'string') throw new Error('Use --focus <file> or --document <plan.json>.');
    const request: LabRequest = {
      focusFile: String(focusFile),
      boundaryFile: typeof flags.get('boundary') === 'string' ? String(flags.get('boundary')) : null,
      includeTypeOnly: Boolean(flags.get('include-type-only')),
      plans: typeof flags.get('scenarios') === 'string'
        ? JSON.parse(readFileSync(path.resolve(String(flags.get('scenarios'))), 'utf8')) : [],
    };
    const result = typeof documentPath === 'string'
      ? importChangePlan(report, JSON.parse(readFileSync(path.resolve(documentPath), 'utf8')))
      : evaluateChangeLab(report, request);
    const text = flags.get('json') ? JSON.stringify(result, null, 2) : renderChangeBrief(result);
    if (typeof flags.get('out') === 'string') writeFileSync(path.resolve(String(flags.get('out'))), text, 'utf8');
    else process.stdout.write(text);
    return;
  }

  if (cmd === 'serve') {
    const { createIntakeService } = await import('./service.js');
    const host = typeof flags.get('host') === 'string' ? (flags.get('host') as string) : '127.0.0.1';
    const port = typeof flags.get('port') === 'string' ? Number(flags.get('port')) : 4180;
    const dbPath = typeof flags.get('db') === 'string' ? (flags.get('db') as string) : ':memory:';
    const allowLocalIntake = Boolean(flags.get('allow-local'));

    const srv = await createIntakeService({
      host,
      port,
      dbPath,
      allowLocalIntake,
    });
    const url = await srv.start();
    console.log(`RepoLab intake service listening at ${url}`);
    const shutdown = async () => {
      await srv.close();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    return;
  }

  if (cmd === 'open') {
    const target = positionals[1] ?? '.';
    const refName = typeof flags.get('ref') === 'string' ? (flags.get('ref') as string) : undefined;
    const outDir = typeof flags.get('out') === 'string' ? (flags.get('out') as string) : undefined;
    const port = typeof flags.get('port') === 'string' ? Number(flags.get('port')) : 0;
    const noBrowser = Boolean(flags.get('no-browser'));
    const noServe = Boolean(flags.get('no-serve'));

    let report: OpenReport;
    if (target.toLowerCase().endsWith('.zip')) {
      report = await analyzeZipArchive({ zipPath: target });
    } else if (/^https?:\/\/github\.com\//i.test(target)) {
      const gh = await analyzeGitHubRepo({
        urlOrSlug: target,
        ref: refName,
        token: process.env.GITHUB_TOKEN,
      });
      report = gh.report;
    } else {
      report = analyzeOpen({ repoPath: target, refName });
    }
    console.log(
      `Analyzed ${report.snapshot.meta.repositoryName} @ ${report.snapshot.meta.commitId.slice(0, 7)} (${report.snapshot.stats.moduleCount} modules, ${report.snapshot.stats.edgeCount} edges, completeness: ${report.snapshot.meta.completeness})`,
    );

    if (outDir) {
      writeOpenOutputs(outDir, report);
      console.log(`Outputs written to: ${path.resolve(outDir)}`);
      if (noServe) return;
    }

    const srv = await startReportServer(report, { port });
    console.log(`RepoLab viewer running at ${srv.url}`);
    if (!noBrowser) {
      openUrlInBrowser(srv.url);
    }

    const shutdown = async () => {
      await srv.close();
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    return;
  }

  if (cmd === 'diff') {
    const baseRef = positionals[1];
    const headRef = positionals[2];
    if (!baseRef || !headRef) {
      throw new Error('Usage: repolab diff <base-ref> <head-ref> [--repo <path>] [--rules <path>] [--out <directory>]');
    }

    const repoPath = typeof flags.get('repo') === 'string' ? (flags.get('repo') as string) : '.';
    const rulesPath = typeof flags.get('rules') === 'string' ? (flags.get('rules') as string) : undefined;
    const baselinePath = typeof flags.get('baseline') === 'string' ? (flags.get('baseline') as string) : undefined;
    const ignorePath = typeof flags.get('ignore') === 'string' ? (flags.get('ignore') as string) : undefined;
    const policyRef = typeof flags.get('policy-ref') === 'string' ? (flags.get('policy-ref') as string) : undefined;
    const enforce = Boolean(flags.get('enforce'));
    const strictIncomplete = Boolean(flags.get('strict-incomplete'));
    const evalDate = typeof flags.get('eval-date') === 'string' ? (flags.get('eval-date') as string) : undefined;
    const summaryPath = typeof flags.get('summary') === 'string' ? (flags.get('summary') as string) : undefined;
    const prCommentPath = typeof flags.get('pr-comment') === 'string' ? (flags.get('pr-comment') as string) : undefined;
    const artifactUrl = typeof flags.get('artifact-url') === 'string' ? (flags.get('artifact-url') as string) : undefined;
    const outDir = typeof flags.get('out') === 'string' ? (flags.get('out') as string) : './repolab-report';
    const shouldOpen = Boolean(flags.get('open'));
    const noBrowser = Boolean(flags.get('no-browser'));
    const port = typeof flags.get('port') === 'string' ? Number(flags.get('port')) : 0;

    const report = analyzeDiff({
      repoPath,
      baseRef,
      headRef,
      rulesPath,
      baselinePath,
      ignorePath,
      policyRef,
      enforce,
      strictIncomplete,
      evalDate,
    });

    writeDiffOutputs(outDir, report, artifactUrl);

    if (summaryPath) {
      const md = renderJobSummaryMarkdown(report);
      mkdirSync(path.dirname(path.resolve(summaryPath)), { recursive: true });
      writeFileSync(summaryPath, md, 'utf8');
    }

    if (prCommentPath) {
      const commentMd = renderPrCommentMarkdown(report, { artifactUrl });
      mkdirSync(path.dirname(path.resolve(prCommentPath)), { recursive: true });
      writeFileSync(prCommentPath, commentMd, 'utf8');
    }

    printDiffSummary(report, outDir);

    if (shouldOpen) {
      const srv = await startReportServer(report, { port });
      console.log(`RepoLab diff viewer running at ${srv.url}`);
      if (!noBrowser) {
        openUrlInBrowser(srv.url);
      }
      const shutdown = async () => {
        await srv.close();
        process.exit(report.policy?.exitCode ?? 0);
      };
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
      return;
    }

    if (report.policy && report.policy.exitCode !== 0) {
      process.exit(report.policy.exitCode);
    }
    return;
  }

  if (cmd === 'suggest-rules') {
    const repoPath = positionals[1] ?? '.';
    const refName = typeof flags.get('ref') === 'string' ? (flags.get('ref') as string) : 'HEAD';
    const rulesPath = typeof flags.get('rules') === 'string' ? (flags.get('rules') as string) : undefined;
    const outFile = typeof flags.get('out') === 'string' ? (flags.get('out') as string) : undefined;
    const asJson = Boolean(flags.get('json'));

    const report = suggestRules({ repoPath, refName, rulesPath });

    if (outFile) {
      mkdirSync(path.dirname(path.resolve(outFile)), { recursive: true });
      writeFileSync(outFile, JSON.stringify(report, null, 2), 'utf8');
    }

    if (asJson) {
      console.log(JSON.stringify(report, null, 2));
      return;
    }

    console.log(
      `Candidate rule suggestions for ${report.refName} (${report.commitId.slice(0, 7)}) — completeness: ${report.completeness}`,
    );
    if (report.suggestions.length === 0) {
      console.log('No candidate architectural boundaries proposed.');
      return;
    }
    for (const s of report.suggestions) {
      console.log(`\n[${s.origin} | ${s.severity}] ${s.id}: ${s.fromGroup} -> ${s.toGroup}`);
      console.log(`  Scope: ${s.scopeNote}`);
      for (const a of s.assumptions) {
        console.log(`  Assumption: ${a}`);
      }
    }
    console.log('\nReviewable .repolab/rules.json snippet (advisory until explicitly committed):');
    console.log(report.recommendedRulesJson);
    return;
  }

  if (cmd === 'baseline') {
    const sub = positionals[1];
    if (sub !== 'generate' && sub !== 'refresh') {
      throw new Error('Usage: repolab baseline generate [<local-repository>] [--ref <git-ref>] [--rules <path>] [--out <file>] [--write]');
    }
    const repoPath = positionals[2] ?? '.';
    const refName = typeof flags.get('ref') === 'string' ? (flags.get('ref') as string) : 'HEAD';
    const rulesPath = typeof flags.get('rules') === 'string' ? (flags.get('rules') as string) : undefined;
    const outFile = typeof flags.get('out') === 'string' ? (flags.get('out') as string) : undefined;
    const shouldWrite = Boolean(flags.get('write'));

    const res = generateBaseline({ repoPath, refName, rulesPath });
    console.log(
      `Generated baseline for ${res.baseline.baselineRevision.slice(0, 7)}: ${res.baseline.entries.length} entries (+${res.addedEntries} added, -${res.removedEntries} removed, ${res.retainedEntries} retained)`,
    );

    const targetPath = outFile
      ? path.resolve(outFile)
      : shouldWrite
        ? path.join(path.resolve(repoPath), '.repolab', 'baseline.json')
        : null;

    if (targetPath) {
      mkdirSync(path.dirname(targetPath), { recursive: true });
      writeFileSync(targetPath, JSON.stringify(res.baseline, null, 2) + '\n', 'utf8');
      console.log(`Baseline written to: ${targetPath}`);
    } else {
      console.log(JSON.stringify(res.baseline, null, 2));
    }
    return;
  }

  if (cmd === 'readme') {
    const sub = positionals[1];
    if (sub !== 'generate' && sub !== 'check') {
      throw new Error('Usage: repolab readme <generate|check> [<local-repository>] [--ref <git-ref>] [--target <README.md>] [--asset <file>] [--write]');
    }
    const repoArg = positionals[2] ?? '.';
    const refName = typeof flags.get('ref') === 'string' ? (flags.get('ref') as string) : 'HEAD';
    const assetFlag = typeof flags.get('asset') === 'string' ? (flags.get('asset') as string) : undefined;
    const targetFlag = typeof flags.get('target') === 'string' ? (flags.get('target') as string) : 'README.md';
    const isAssetFile = Boolean(assetFlag);
    const targetFile = path.resolve(repoArg, assetFlag ?? targetFlag);

    const openReport = analyzeOpen({ repoPath: repoArg, refName });

    if (sub === 'generate') {
      const shouldWrite = Boolean(flags.get('write'));
      const res = writeLivingReadmeOrAsset({
        snapshot: openReport.snapshot,
        targetFile,
        isAssetFile,
        write: shouldWrite,
      });
      if (shouldWrite) {
        console.log(
          res.changed
            ? `Updated living architecture diagram in ${targetFile}`
            : `No changes needed; ${targetFile} is already up to date.`,
        );
      } else {
        console.log(res.content);
      }
      return;
    }

    const drift = checkReadmeOrAssetDrift({
      snapshot: openReport.snapshot,
      targetFile,
      isAssetFile,
      repoArg,
    });
    if (drift.inSync) {
      console.log(drift.reason);
      return;
    }
    console.error(`DRIFT DETECTED: ${drift.reason}`);
    if (drift.addedLines.length > 0) {
      console.error('Expected lines missing from target:');
      for (const l of drift.addedLines.slice(0, 12)) {
        console.error(`  + ${l}`);
      }
    }
    if (drift.removedLines.length > 0) {
      console.error('Stale lines present in target:');
      for (const l of drift.removedLines.slice(0, 12)) {
        console.error(`  - ${l}`);
      }
    }
    console.error(`Regenerate with:\n  ${drift.regenerationCommand}`);
    process.exit(2);
  }

  if (cmd === 'context-pack') {
    const repoArg = positionals[1] ?? '.';
    const refName = typeof flags.get('ref') === 'string' ? (flags.get('ref') as string) : 'HEAD';
    const focusFile = typeof flags.get('focus') === 'string' ? (flags.get('focus') as string) : undefined;
    const foldersRaw = typeof flags.get('folders') === 'string' ? (flags.get('folders') as string) : '';
    const symbolsRaw = typeof flags.get('symbols') === 'string' ? (flags.get('symbols') as string) : '';
    const budgetRaw = typeof flags.get('budget') === 'string' ? Number(flags.get('budget')) : undefined;
    const outDir = typeof flags.get('out') === 'string' ? path.resolve(flags.get('out') as string) : null;

    const openReport = analyzeOpen({ repoPath: repoArg, refName });
    const pack = buildContextPack(openReport, {
      focusFile,
      folders: foldersRaw ? foldersRaw.split(',').map((s) => s.trim()) : undefined,
      symbols: symbolsRaw ? symbolsRaw.split(',').map((s) => s.trim()) : undefined,
      tokenBudget: Number.isFinite(budgetRaw) ? budgetRaw : undefined,
    });
    if (outDir) {
      mkdirSync(outDir, { recursive: true });
      writeFileSync(path.join(outDir, 'context.md'), pack.markdown, 'utf8');
      writeFileSync(path.join(outDir, 'context-manifest.json'), JSON.stringify(pack.manifest, null, 2), 'utf8');
      console.log(`Context pack written to ${outDir}`);
    } else {
      console.log(pack.markdown);
    }
    return;
  }

  if (cmd === 'docs' && positionals[1] === 'generate') {
    const repoArg = positionals[2] ?? '.';
    const refName = typeof flags.get('ref') === 'string' ? (flags.get('ref') as string) : 'HEAD';
    const scope = flags.get('scope') === 'module' ? 'module' : 'repo';
    const targetModule = typeof flags.get('module') === 'string' ? (flags.get('module') as string) : undefined;
    const outDir = typeof flags.get('out') === 'string'
      ? path.resolve(flags.get('out') as string)
      : path.resolve(repoArg, 'repolab-docs');

    const openReport = analyzeOpen({ repoPath: repoArg, refName });
    const docsRes = await generateRepoDocs({
      report: openReport,
      scope,
      targetModule,
      kinds: ['architecture', 'entry_points', 'modules', 'onboarding'] as RepoDocKind[],
    });
    if (docsRes.status === 'error') {
      throw new Error(docsRes.errorMessage ?? 'Documentation generation failed.');
    }
    mkdirSync(outDir, { recursive: true });
    for (const d of docsRes.documents) {
      writeFileSync(path.join(outDir, d.filename), d.markdown, 'utf8');
    }
    writeFileSync(
      path.join(outDir, 'docs-manifest.json'),
      JSON.stringify({ snapshotIdentity: docsRes.snapshotIdentity, files: docsRes.documents.map((d) => d.filename) }, null, 2),
      'utf8',
    );
    console.log(`Generated ${docsRes.documents.length} repository documentation files in ${outDir}`);
    return;
  }

  if (cmd === 'analyze-json') {
    const srcArg = positionals[1] ?? '.';
    const refName = typeof flags.get('ref') === 'string' ? (flags.get('ref') as string) : 'HEAD';
    const outFile = typeof flags.get('out') === 'string' ? path.resolve(flags.get('out') as string) : null;
    const gen = await GraphGenerator.fromSource(srcArg, { ref: refName });
    const json = gen.toJson();
    if (outFile) {
      mkdirSync(path.dirname(outFile), { recursive: true });
      writeFileSync(outFile, json, 'utf8');
    } else {
      process.stdout.write(json);
    }
    return;
  }

  if (cmd === 'export') {
    const srcArg = positionals[1] ?? '.';
    const refName = typeof flags.get('ref') === 'string' ? (flags.get('ref') as string) : 'HEAD';
    const fmt = typeof flags.get('format') === 'string' ? (flags.get('format') as string).toLowerCase() : 'json';
    const outTarget = typeof flags.get('out') === 'string' ? path.resolve(flags.get('out') as string) : null;
    const gen = await GraphGenerator.fromSource(srcArg, { ref: refName });

    if (fmt === 'json') {
      const text = gen.toJson();
      if (outTarget) writeFileSync(outTarget, text, 'utf8');
      else process.stdout.write(text);
      return;
    }
    if (fmt === 'graphml') {
      const text = gen.toGraphml();
      if (outTarget) writeFileSync(outTarget, text, 'utf8');
      else process.stdout.write(text);
      return;
    }
    if (fmt === 'html') {
      const text = gen.toHtml();
      if (outTarget) writeFileSync(outTarget, text, 'utf8');
      else process.stdout.write(text);
      return;
    }
    if (fmt === 'csv') {
      if (outTarget) {
        const res = gen.saveCsv(outTarget);
        console.log(`Exported CSV to ${res.nodesPath} and ${res.edgesPath}`);
      } else {
        process.stdout.write(JSON.stringify(gen.toCsv(), null, 2));
      }
      return;
    }
    throw new Error(`Unsupported export format '${fmt}'. Use json, graphml, csv, or html.`);
  }

  if (cmd === 'mcp') {
    const repoArg = typeof flags.get('repo') === 'string' ? (flags.get('repo') as string) : '.';
    const refName = typeof flags.get('ref') === 'string' ? (flags.get('ref') as string) : 'HEAD';
    await runStdioMcpServer({ localRepoPath: repoArg, refName });
    return;
  }

  if (cmd === 'video') {
    const srcArg = positionals[1] ?? '.';
    const refName = typeof flags.get('ref') === 'string' ? (flags.get('ref') as string) : 'HEAD';
    const outDir = typeof flags.get('out') === 'string' ? path.resolve(flags.get('out') as string) : path.resolve('repolab-video');
    const ffmpegPath = typeof flags.get('ffmpeg') === 'string' ? (flags.get('ffmpeg') as string) : undefined;
    const allowSilentAudioFallback = Boolean(flags.get('allow-silent'));
    const gen = await GraphGenerator.fromSource(srcArg, { ref: refName });
    const res = await renderExplainerVideos({
      report: gen.report,
      outDir,
      ffmpegPath,
      allowSilentAudioFallback,
    });
    console.log(JSON.stringify({ status: res.status, missingPrerequisites: res.missingPrerequisites, landscape: res.landscape, vertical: res.vertical, srtPath: res.srtPath, vttPath: res.vttPath }, null, 2));
    if (res.status !== 'rendered') {
      process.exitCode = 1;
    }
    return;
  }

  if (cmd === 'review') {
    const baseRef = positionals[1];
    const headRef = positionals[2];
    if (!baseRef || !headRef) {
      throw new Error('Usage: repolab review <base-ref> <head-ref> [--repo <path>] [--evidence <file>] [--runtime-evidence <file>] [--out <dir>]');
    }
    const repoPath = typeof flags.get('repo') === 'string' ? (flags.get('repo') as string) : '.';
    const evidencePath = typeof flags.get('evidence') === 'string' ? (flags.get('evidence') as string) : null;
    const runtimeEvidencePath = typeof flags.get('runtime-evidence') === 'string' ? (flags.get('runtime-evidence') as string) : null;
    const outDir = typeof flags.get('out') === 'string' ? (flags.get('out') as string) : null;

    const evidenceRaw = evidencePath ? JSON.parse(readFileSync(path.resolve(evidencePath), 'utf8')) : [];
    const evidence: CiTestEvidenceArtifact[] = Array.isArray(evidenceRaw) ? evidenceRaw : [evidenceRaw];

    const diff = analyzeDiff({ repoPath, baseRef, headRef, enforce: Boolean(flags.get('enforce')) });
    const flagship = buildFlagshipReview(diff, evidence);

    let finalReport: unknown = flagship;
    if (runtimeEvidencePath) {
      const rtRaw = JSON.parse(readFileSync(path.resolve(runtimeEvidencePath), 'utf8'));
      const rtArr: RuntimePluginEvidenceV2[] = Array.isArray(rtRaw) ? rtRaw : [rtRaw];
      finalReport = attachRuntimePluginEvidence(flagship, rtArr);
    }

    if (outDir) {
      const absOut = path.resolve(outDir);
      mkdirSync(absOut, { recursive: true });
      writeFileSync(path.join(absOut, 'flagship-review.json'), JSON.stringify(finalReport, null, 2), 'utf8');
      console.log(`Flagship review written to ${absOut}`);
    } else {
      console.log(JSON.stringify(finalReport, null, 2));
    }
    return;
  }

  if (cmd === 'overlay') {
    const baseRef = positionals[1];
    const headRef = positionals[2];
    const patchFile = typeof flags.get('patch') === 'string' ? (flags.get('patch') as string) : null;
    if (!baseRef || !headRef || !patchFile) {
      throw new Error('Usage: repolab overlay <base-ref> <head-ref> --patch <unified-diff-file> [--repo <path>]');
    }
    const repoPath = typeof flags.get('repo') === 'string' ? (flags.get('repo') as string) : '.';
    const unifiedDiff = readFileSync(path.resolve(patchFile), 'utf8');
    const preview = runSourcePatchOverlay({ repoPath, baseRef, headRef, unifiedDiff, enforce: true });
    console.log(JSON.stringify({
      origin: preview.origin,
      status: preview.status,
      rejectionReason: preview.rejectionReason,
      overlayHash: preview.overlayHash,
      touchedFiles: preview.touchedFiles,
      clearedCount: preview.clearedFindings.length,
      introducedCount: preview.introducedFindings.length,
      newCyclesIntroduced: preview.newCyclesIntroduced,
    }, null, 2));
    if (preview.status === 'rejected') process.exitCode = 1;
    return;
  }

  if (cmd === 'rule-test') {
    const repoPath = positionals[1] ?? '.';
    const rulesPath = typeof flags.get('rules') === 'string' ? (flags.get('rules') as string) : undefined;
    const headRulesPath = typeof flags.get('head-rules') === 'string' ? (flags.get('head-rules') as string) : undefined;
    const ruleSet = loadRuleSet(path.resolve(repoPath), rulesPath);
    const headRuleSet = headRulesPath
      ? validateRuleSet(JSON.parse(readFileSync(path.resolve(headRulesPath), 'utf8')), headRulesPath)
      : undefined;
    const report = evaluateRuleExamples(ruleSet, headRuleSet);
    console.log(JSON.stringify(report, null, 2));
    if (report.failedCount > 0) process.exitCode = 2;
    return;
  }

  if (cmd === 'bundle') {
    const baseRef = positionals[1];
    const headRef = positionals[2];
    if (!baseRef || !headRef) {
      throw new Error('Usage: repolab bundle <base-ref> <head-ref> [--repo <path>] [--out <dir>] [--minimize] [--evidence <file>]');
    }
    const repoPath = typeof flags.get('repo') === 'string' ? (flags.get('repo') as string) : '.';
    const outDir = typeof flags.get('out') === 'string' ? path.resolve(flags.get('out') as string) : path.resolve('repolab-bundle');
    const minimizeSource = Boolean(flags.get('minimize'));
    const evidencePath = typeof flags.get('evidence') === 'string' ? (flags.get('evidence') as string) : null;
    const ciEvidence: CiTestEvidenceArtifact[] = evidencePath
      ? [JSON.parse(readFileSync(path.resolve(evidencePath), 'utf8')) as CiTestEvidenceArtifact].flat()
      : [];
    const diff = analyzeDiff({ repoPath, baseRef, headRef, enforce: true });
    const flagshipReview = buildFlagshipReview(diff, ciEvidence);
    const manifest = createEvidenceBundle({
      report: diff,
      flagshipReview,
      ciEvidence,
      outDir,
      minimizeSource,
      repoArg: repoPath,
    });
    console.log(`Reproducible evidence bundle written to ${outDir} (${manifest.artifacts.length} artifacts)`);
    return;
  }

  if (cmd === 'timeline') {
    const refsRaw = positionals[1];
    if (!refsRaw) throw new Error('Usage: repolab timeline <ref1,ref2,...> [--repo <path>]');
    const repoPath = typeof flags.get('repo') === 'string' ? (flags.get('repo') as string) : '.';
    const tl = buildRevisionTimeline({ repoPath, refs: refsRaw.split(',').map((s) => s.trim()) });
    console.log(JSON.stringify(tl, null, 2));
    return;
  }

  if (cmd === 'agent-map') {
    const baseRef = positionals[1];
    const headRef = positionals[2];
    if (!baseRef || !headRef) {
      throw new Error('Usage: repolab agent-map <base-ref> <head-ref> [--repo <path>] [--target AGENTS.md] [--write|--check]');
    }
    const repoPath = typeof flags.get('repo') === 'string' ? (flags.get('repo') as string) : '.';
    const targetFile = path.resolve(repoPath, typeof flags.get('target') === 'string' ? (flags.get('target') as string) : 'AGENTS.md');
    const diff = analyzeDiff({ repoPath, baseRef, headRef, enforce: true });
    const flagship = buildFlagshipReview(diff);
    if (flags.get('check')) {
      const drift = checkAgentContextDrift({ targetFile, diffReport: diff, flagshipReview: flagship });
      console.log(drift.reason);
      if (!drift.inSync) process.exit(2);
      return;
    }
    const res = updateAgentContextFile({
      targetFile,
      diffReport: diff,
      flagshipReview: flagship,
      write: Boolean(flags.get('write')),
    });
    if (!flags.get('write')) console.log(res.content);
    else console.log(res.changed ? `Updated agent map in ${targetFile}` : `Agent map already up to date in ${targetFile}`);
    return;
  }

  if (cmd === 'upgrade') {
    const repoArg = positionals[1] ?? '.';
    const pkgName = typeof flags.get('package') === 'string' ? (flags.get('package') as string) : 'zod';
    const fromVer = typeof flags.get('from') === 'string' ? (flags.get('from') as string) : '';
    const toVer = typeof flags.get('to') === 'string' ? (flags.get('to') as string) : '';
    if (!fromVer || !toVer) {
      throw new Error('Usage: repolab upgrade [<repo>] --package <pkg> --from <ver> --to <ver> [--from-pkg <dir>] [--to-pkg <dir>] [--out <dir>]');
    }
    const refName = typeof flags.get('ref') === 'string' ? (flags.get('ref') as string) : 'HEAD';
    const fromPkgDir = typeof flags.get('from-pkg') === 'string' ? (flags.get('from-pkg') as string) : null;
    const toPkgDir = typeof flags.get('to-pkg') === 'string' ? (flags.get('to-pkg') as string) : null;

    let oldPkg;
    let newPkg;
    if (fromPkgDir && toPkgDir) {
      oldPkg = loadPackageArtifactFromDir(fromPkgDir, pkgName, fromVer);
      newPkg = loadPackageArtifactFromDir(toPkgDir, pkgName, toVer);
    } else if (pkgName === 'zod') {
      const demo = buildPinnedZodDemoArtifacts();
      oldPkg = { ...demo.oldPackage, version: fromVer };
      newPkg = { ...demo.newPackage, version: toVer };
    } else {
      throw new Error('Specify --from-pkg <dir> and --to-pkg <dir> for pinned offline package comparison.');
    }

    const report = evaluateUpgradeCheck({
      repoPath: repoArg,
      refName,
      oldPackage: oldPkg,
      newPackage: newPkg,
    });
    const outDir = typeof flags.get('out') === 'string' ? path.resolve(flags.get('out') as string) : null;
    if (outDir) {
      mkdirSync(outDir, { recursive: true });
      writeFileSync(path.join(outDir, 'upgrade-report.json'), JSON.stringify(report, null, 2), 'utf8');
      writeFileSync(path.join(outDir, 'upgrade-summary.md'), report.prSummaryMarkdown, 'utf8');
    }
    const shareHost = typeof flags.get('share-host') === 'string' ? (flags.get('share-host') as string) : 'https://repolab.dev';
    const share = buildUpgradeShareLink(shareHost, pkgName, fromVer, toVer);
    console.log(JSON.stringify({ ...report, shareLink: share }, null, 2));
    if (report.completeness === 'incomplete') process.exitCode = 3;
    else if (report.newlyIntroducedCount > 0) process.exitCode = 2;
    return;
  }

  throw new Error(`Unknown command '${cmd}'. Run 'repolab --help' for usage.`);
}

main().catch((err) => {
  console.error(`Error: ${(err as Error).message}`);
  process.exit(1);
});
