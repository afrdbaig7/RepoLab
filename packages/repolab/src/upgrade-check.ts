import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import * as ts from 'typescript';
import { buildOpenReportFromIntake } from './analyze.js';
import { loadGitSnapshot } from './git.js';
import { loadLocalDirectorySnapshot } from './intake.js';
import type { OpenReport } from './types.js';

export interface PackageArtifactSpec {
  packageName: string;
  version: string;
  /** Map of relative package paths (e.g. 'package.json', 'index.d.ts') to file text */
  files: Map<string, string>;
  integritySha256?: string;
}

export interface UpgradeDiagnosticItem {
  id: string;
  file: string;
  line: number;
  column: number;
  code: number;
  category: 'error' | 'warning' | 'suggestion' | 'message';
  message: string;
  classification: 'new_package_api' | 'unmatched_new_error' | 'pre_existing' | 'resolved';
  attributedApi?: string;
  declarationEvidence?: string;
  impactedEntryPoints: Array<{
    entryPoint: string;
    distance: number;
    witnessPath: string[];
  }>;
  snippet: string;
}

export interface UpgradeCheckReport {
  schemaVersion: 'repolab.upgrade.v1';
  packageName: string;
  fromVersion: string;
  toVersion: string;
  consumerRepository: string;
  consumerCommitId: string;
  typescriptVersion: string;
  analyzerVersion: string;
  completeness: 'complete' | 'incomplete';
  completenessReasons: string[];
  baselineStatus: 'verified' | 'mismatched' | 'not_found';
  baselineLockedVersion?: string | null;
  dependencyClosure: {
    oldDependencies: Record<string, string>;
    newDependencies: Record<string, string>;
    transitiveDiffCount: number;
  };
  newlyIntroducedCount: number;
  preExistingCount: number;
  resolvedCount: number;
  unaffectedModules: string[];
  diagnostics: UpgradeDiagnosticItem[];
  prSummaryMarkdown: string;
  surfaceDisclaimer: string;
}

export interface UpgradeOverlayResult {
  clearedDiagnostics: UpgradeDiagnosticItem[];
  residualNewDiagnostics: UpgradeDiagnosticItem[];
  beforeNewCount: number;
  afterNewCount: number;
  upgradeReport: UpgradeCheckReport;
}

export function loadPackageArtifactFromDir(
  dirPath: string,
  expectedPackageName: string,
  expectedVersion?: string,
): PackageArtifactSpec {
  const abs = path.resolve(dirPath);
  const files = new Map<string, string>();
  const walk = (cur: string, relBase: string) => {
    for (const entry of readdirSync(cur, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(cur, entry.name);
      const rel = relBase ? `${relBase}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (entry.name !== 'node_modules' && entry.name !== '.git') walk(full, rel);
      } else if (entry.isFile()) {
        if (rel === 'package.json' || rel.endsWith('.d.ts') || rel.endsWith('.d.mts') || rel.endsWith('.js')) {
          files.set(rel, readFileSync(full, 'utf8'));
        }
      }
    }
  };
  if (existsSync(abs)) {
    walk(abs, '');
  }
  const pkgJsonRaw = files.get('package.json');
  let version = expectedVersion ?? 'unknown';
  let pkgName = expectedPackageName;
  if (pkgJsonRaw) {
    try {
      const parsed = JSON.parse(pkgJsonRaw) as { name?: string; version?: string };
      if (parsed.version) version = expectedVersion ?? parsed.version;
      if (parsed.name) pkgName = parsed.name;
    } catch {
      // ignore malformed
    }
  }
  return { packageName: pkgName, version, files };
}

function parsePackageDependencies(pkgJsonText: string | undefined): Record<string, string> {
  if (!pkgJsonText) return {};
  try {
    const obj = JSON.parse(pkgJsonText) as { dependencies?: Record<string, string> };
    return obj.dependencies ?? {};
  } catch {
    return {};
  }
}

function hasDeclarationFiles(pkg: PackageArtifactSpec): boolean {
  for (const key of pkg.files.keys()) {
    if (key.endsWith('.d.ts') || key.endsWith('.d.mts') || key.endsWith('.d.cts')) {
      return true;
    }
  }
  return false;
}

function inspectLockedBaseline(
  configFiles: Map<string, string>,
  packageName: string,
  expectedFromVersion: string,
): { status: 'verified' | 'mismatched' | 'not_found'; lockedVersion: string | null } {
  const lockRaw = configFiles.get('package-lock.json');
  if (lockRaw) {
    try {
      const lock = JSON.parse(lockRaw) as {
        packages?: Record<string, { version?: string }>;
        dependencies?: Record<string, { version?: string }>;
      };
      const nodeModEntry = lock.packages?.[`node_modules/${packageName}`]?.version
        ?? lock.dependencies?.[packageName]?.version;
      if (nodeModEntry) {
        return {
          status: nodeModEntry === expectedFromVersion ? 'verified' : 'mismatched',
          lockedVersion: nodeModEntry,
        };
      }
    } catch {
      // ignore invalid lockfile json
    }
  }
  const pkgRaw = configFiles.get('package.json');
  if (pkgRaw) {
    try {
      const pkg = JSON.parse(pkgRaw) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const spec = pkg.dependencies?.[packageName] ?? pkg.devDependencies?.[packageName];
      if (spec) {
        const normalizedSpec = spec.replace(/^[~^=]/, '');
        return {
          status: normalizedSpec === expectedFromVersion || spec === expectedFromVersion ? 'verified' : 'mismatched',
          lockedVersion: spec,
        };
      }
    } catch {
      // ignore
    }
  }
  return { status: 'not_found', lockedVersion: null };
}

const MINIMAL_LIB_DTS = `
interface Array<T> { length: number; map<U>(fn: (v: T) => U): U[]; filter(fn: (v: T) => unknown): T[]; }
interface String { length: number; trim(): string; includes(s: string): boolean; }
interface Number {}
interface Boolean {}
interface Object {}
interface Function {}
interface RegExp {}
interface IArguments {}
interface Promise<T> {}
declare var undefined: undefined;
`;

interface RawTsDiag {
  key: string;
  file: string;
  line: number;
  column: number;
  code: number;
  category: 'error' | 'warning' | 'suggestion' | 'message';
  message: string;
  snippet: string;
}

function runIsolatedTypeScriptCheck(
  consumerSources: Array<{ path: string; content: string }>,
  consumerConfigs: Map<string, string>,
  pkg: PackageArtifactSpec,
): { diagnostics: RawTsDiag[]; unresolvedPkgImports: number } {
  const virtualFiles = new Map<string, string>();
  const rootPrefix = '/virtual/';

  for (const sf of consumerSources) {
    if (/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/i.test(sf.path)) {
      virtualFiles.set(`${rootPrefix}${sf.path}`, sf.content);
    }
  }
  for (const [cfgPath, cfgText] of consumerConfigs.entries()) {
    virtualFiles.set(`${rootPrefix}${cfgPath}`, cfgText);
  }
  for (const [pkgFile, pkgContent] of pkg.files.entries()) {
    const clean = pkgFile.replace(/^\/+/, '');
    virtualFiles.set(`${rootPrefix}node_modules/${pkg.packageName}/${clean}`, pkgContent);
  }
  virtualFiles.set(`${rootPrefix}__repolab_lib.d.ts`, MINIMAL_LIB_DTS);

  const tsconfigText = consumerConfigs.get('tsconfig.json');
  let compilerOptions: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    strict: true,
    noEmit: true,
    allowJs: true,
    jsx: ts.JsxEmit.ReactJSX,
    skipLibCheck: true,
    noLib: true,
  };
  if (tsconfigText) {
    const parsed = ts.parseConfigFileTextToJson(`${rootPrefix}tsconfig.json`, tsconfigText);
    if (parsed.config && typeof parsed.config === 'object') {
      const conv = ts.convertCompilerOptionsFromJson(
        (parsed.config as { compilerOptions?: Record<string, unknown> }).compilerOptions ?? {},
        rootPrefix,
      );
      compilerOptions = {
        ...compilerOptions,
        ...conv.options,
        noEmit: true,
        noLib: true,
        skipLibCheck: true,
        // Security: disable any untrusted compiler plugins from consumer tsconfig!
        plugins: [],
      };
    }
  }

  const rootNames = [
    `${rootPrefix}__repolab_lib.d.ts`,
    ...consumerSources
      .filter((s) => /\.(ts|tsx|mts|cts)$/i.test(s.path))
      .map((s) => `${rootPrefix}${s.path}`),
  ];

  const host: ts.CompilerHost = {
    getSourceFile(fileName, languageVersion) {
      const normalized = fileName.replace(/\\/g, '/');
      const text = virtualFiles.get(normalized);
      if (text === undefined) return undefined;
      return ts.createSourceFile(normalized, text, languageVersion, true);
    },
    getDefaultLibFileName: () => `${rootPrefix}__repolab_lib.d.ts`,
    writeFile: () => {
      // No-op: snapshot analysis never writes to disk
    },
    getCurrentDirectory: () => '/virtual',
    getDirectories: () => [],
    fileExists: (f) => virtualFiles.has(f.replace(/\\/g, '/')),
    readFile: (f) => virtualFiles.get(f.replace(/\\/g, '/')),
    getCanonicalFileName: (f) => f.replace(/\\/g, '/'),
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
  };

  const program = ts.createProgram(rootNames, compilerOptions, host);
  const allDiags = [
    ...program.getSemanticDiagnostics(),
    ...program.getSyntacticDiagnostics(),
  ];

  const out: RawTsDiag[] = [];
  let unresolvedPkgImports = 0;

  for (const d of allDiags) {
    if (!d.file) continue;
    const normFile = d.file.fileName.replace(/\\/g, '/');
    if (!normFile.startsWith(rootPrefix) || normFile.includes('node_modules/') || normFile.endsWith('__repolab_lib.d.ts')) {
      continue;
    }
    const relPath = normFile.slice(rootPrefix.length);
    const pos = d.file.getLineAndCharacterOfPosition(d.start ?? 0);
    const line = pos.line + 1;
    const column = pos.character + 1;
    const msg = ts.flattenDiagnosticMessageText(d.messageText, ' ');
    if (d.code === 2307 && msg.includes(pkg.packageName)) {
      unresolvedPkgImports++;
    }
    const srcLines = (virtualFiles.get(normFile) ?? '').split(/\r?\n/);
    const snippet = srcLines[line - 1] ?? '';
    const catMap: Record<ts.DiagnosticCategory, RawTsDiag['category']> = {
      [ts.DiagnosticCategory.Error]: 'error',
      [ts.DiagnosticCategory.Warning]: 'warning',
      [ts.DiagnosticCategory.Suggestion]: 'suggestion',
      [ts.DiagnosticCategory.Message]: 'message',
    };

    out.push({
      key: `${relPath}:${line}:${d.code}:${msg}`,
      file: relPath,
      line,
      column,
      code: d.code,
      category: catMap[d.category],
      message: msg,
      snippet,
    });
  }

  return { diagnostics: out, unresolvedPkgImports };
}

function findReachableEntryPoints(
  openReport: OpenReport,
  targetFile: string,
): Array<{ entryPoint: string; distance: number; witnessPath: string[] }> {
  const snap = openReport.snapshot;
  const modMap = new Map(snap.modules.map((m) => [m.id, m]));
  const isEntry = (id: string) => {
    const m = modMap.get(id);
    return Boolean(m && (m.inDegree === 0 || (m.frameworks && m.frameworks.length > 0)));
  };

  const revAdj = new Map<string, string[]>();
  for (const e of snap.edges) {
    const list = revAdj.get(e.to) ?? [];
    list.push(e.from);
    revAdj.set(e.to, list);
  }

  const hits: Array<{ entryPoint: string; distance: number; witnessPath: string[] }> = [];
  const queue: Array<{ cur: string; path: string[] }> = [{ cur: targetFile, path: [targetFile] }];
  const visited = new Set<string>([targetFile]);

  while (queue.length > 0) {
    const st = queue.shift()!;
    if (isEntry(st.cur)) {
      hits.push({
        entryPoint: st.cur,
        distance: st.path.length - 1,
        witnessPath: [...st.path].reverse(),
      });
    }
    if (st.path.length > 10) continue;
    for (const prev of (revAdj.get(st.cur) ?? []).sort()) {
      if (visited.has(prev)) continue;
      visited.add(prev);
      queue.push({ cur: prev, path: [...st.path, prev] });
    }
  }
  return hits.sort((a, b) => a.distance - b.distance || a.entryPoint.localeCompare(b.entryPoint));
}

function buildTransitiveFilePackageReachability(openReport: OpenReport, packageName: string): Set<string> {
  const directImporters = new Set<string>();
  const ext = openReport.snapshot.externals.find((e) => e.packageName === packageName);
  for (const imp of ext?.importers ?? []) directImporters.add(imp);

  // Backward along module graph: files importing directImporters (such as wrappers/re-exports)
  const queue = Array.from(directImporters);
  const visited = new Set<string>(queue);
  while (queue.length > 0) {
    const cur = queue.shift()!;
    for (const e of openReport.snapshot.edges) {
      if (e.to === cur && !visited.has(e.from)) {
        visited.add(e.from);
        queue.push(e.from);
      }
    }
  }
  return visited;
}

export function evaluateUpgradeCheck(options: {
  repoPath?: string;
  refName?: string;
  consumerSources?: Array<{ path: string; content: string }>;
  consumerConfigs?: Map<string, string>;
  oldPackage: PackageArtifactSpec;
  newPackage: PackageArtifactSpec;
}): UpgradeCheckReport {
  let snap;
  if (options.consumerSources) {
    snap = {
      commitId: 'snapshot-inline',
      refName: options.refName ?? 'HEAD',
      repositoryName: 'inline-consumer',
      originUrl: null,
      sourceFiles: options.consumerSources,
      configFiles: options.consumerConfigs ?? new Map<string, string>(),
      excluded: [],
      extraNotes: [],
    };
  } else if (options.repoPath) {
    const absRepo = path.resolve(options.repoPath);
    snap = existsSync(path.join(absRepo, '.git'))
      ? loadGitSnapshot(absRepo, options.refName ?? 'HEAD')
      : loadLocalDirectorySnapshot(absRepo);
    // Load lockfile if present in consumer repo root cleanly for baseline verification
    for (const lockName of ['package-lock.json', 'package.json', 'tsconfig.json']) {
      if (!snap.configFiles.has(lockName)) {
        const p = path.join(absRepo, lockName);
        if (existsSync(p)) {
          snap.configFiles.set(lockName, readFileSync(p, 'utf8'));
        }
      }
    }
  } else {
    throw new Error('Upgrade Check requires either repoPath or consumerSources.');
  }

  const openReport = buildOpenReportFromIntake(snap);
  const completenessReasons: string[] = [];

  if (!hasDeclarationFiles(options.oldPackage)) {
    completenessReasons.push(
      `Baseline package '${options.oldPackage.packageName}@${options.oldPackage.version}' is missing TypeScript (.d.ts) declarations.`,
    );
  }
  if (!hasDeclarationFiles(options.newPackage)) {
    completenessReasons.push(
      `Target package '${options.newPackage.packageName}@${options.newPackage.version}' is missing TypeScript (.d.ts) declarations.`,
    );
  }

  const baselineCheck = inspectLockedBaseline(
    snap.configFiles,
    options.oldPackage.packageName,
    options.oldPackage.version,
  );
  if (baselineCheck.status === 'mismatched') {
    completenessReasons.push(
      `Installed/locked baseline version '${baselineCheck.lockedVersion}' does not match '--from ${options.oldPackage.version}'.`,
    );
  }

  const oldRun = runIsolatedTypeScriptCheck(snap.sourceFiles, snap.configFiles, options.oldPackage);
  const newRun = runIsolatedTypeScriptCheck(snap.sourceFiles, snap.configFiles, options.newPackage);

  if (oldRun.unresolvedPkgImports > 0 || newRun.unresolvedPkgImports > 0) {
    completenessReasons.push(
      `Failed to resolve '${options.oldPackage.packageName}' declarations in one or both compiler hosts.`,
    );
  }

  const pkgImporters = buildTransitiveFilePackageReachability(openReport, options.oldPackage.packageName);
  const oldByKey = new Map(oldRun.diagnostics.map((d) => [d.key, d]));
  const newByKey = new Map(newRun.diagnostics.map((d) => [d.key, d]));

  const diagnostics: UpgradeDiagnosticItem[] = [];
  const affectedFiles = new Set<string>();

  for (const nd of newRun.diagnostics) {
    if (oldByKey.has(nd.key)) {
      diagnostics.push({
        id: `pre:${nd.key}`,
        file: nd.file,
        line: nd.line,
        column: nd.column,
        code: nd.code,
        category: nd.category,
        message: nd.message,
        classification: 'pre_existing',
        impactedEntryPoints: [],
        snippet: nd.snippet,
      });
      continue;
    }

    const usesPkg = pkgImporters.has(nd.file) || nd.snippet.includes(options.oldPackage.packageName);
    const classification: UpgradeDiagnosticItem['classification'] = usesPkg
      ? 'new_package_api'
      : 'unmatched_new_error';
    affectedFiles.add(nd.file);

    const apiMatch = /'([A-Za-z0-9_$]+)'/.exec(nd.message);
    diagnostics.push({
      id: `new:${nd.key}`,
      file: nd.file,
      line: nd.line,
      column: nd.column,
      code: nd.code,
      category: nd.category,
      message: nd.message,
      classification,
      attributedApi: usesPkg ? apiMatch?.[1] : undefined,
      declarationEvidence: usesPkg
        ? `${options.oldPackage.packageName}@${options.oldPackage.version} -> ${options.newPackage.version}`
        : undefined,
      impactedEntryPoints: findReachableEntryPoints(openReport, nd.file),
      snippet: nd.snippet,
    });
  }

  for (const od of oldRun.diagnostics) {
    if (!newByKey.has(od.key)) {
      diagnostics.push({
        id: `res:${od.key}`,
        file: od.file,
        line: od.line,
        column: od.column,
        code: od.code,
        category: od.category,
        message: od.message,
        classification: 'resolved',
        impactedEntryPoints: [],
        snippet: od.snippet,
      });
    }
  }

  const oldDeps = parsePackageDependencies(options.oldPackage.files.get('package.json'));
  const newDeps = parsePackageDependencies(options.newPackage.files.get('package.json'));
  const allDepKeys = new Set([...Object.keys(oldDeps), ...Object.keys(newDeps)]);
  let transitiveDiffCount = 0;
  for (const k of allDepKeys) {
    if (oldDeps[k] !== newDeps[k]) transitiveDiffCount++;
  }

  const newlyIntroduced = diagnostics.filter(
    (d) => d.classification === 'new_package_api' || d.classification === 'unmatched_new_error',
  );
  const preExisting = diagnostics.filter((d) => d.classification === 'pre_existing');
  const resolved = diagnostics.filter((d) => d.classification === 'resolved');
  const unaffectedModules = openReport.snapshot.modules
    .map((m) => m.id)
    .filter((id) => !affectedFiles.has(id))
    .sort();

  const completeness: UpgradeCheckReport['completeness'] =
    completenessReasons.length > 0 ? 'incomplete' : 'complete';

  const summaryLines = [
    `### Upgrade Check: \`${options.oldPackage.packageName}\` \`${options.oldPackage.version}\` → \`${options.newPackage.version}\``,
    '',
    `- **Completeness**: \`${completeness}\` | **TypeScript**: \`${ts.version}\` | **New errors**: ${newlyIntroduced.length} | **Pre-existing**: ${preExisting.length}`,
    ...newlyIntroduced.slice(0, 8).map(
      (d) =>
        `- **\`${d.file}:${d.line}\`** (\`TS${d.code}\`, ${d.classification}): ${d.message}${
          d.impactedEntryPoints.length > 0
            ? ` — reaches \`${d.impactedEntryPoints.map((e) => e.entryPoint).join(', ')}\``
            : ''
        }`,
    ),
  ];

  return {
    schemaVersion: 'repolab.upgrade.v1',
    packageName: options.oldPackage.packageName,
    fromVersion: options.oldPackage.version,
    toVersion: options.newPackage.version,
    consumerRepository: openReport.snapshot.meta.repositoryName,
    consumerCommitId: openReport.snapshot.meta.commitId,
    typescriptVersion: ts.version,
    analyzerVersion: openReport.analyzerVersion,
    completeness,
    completenessReasons,
    baselineStatus: baselineCheck.status,
    baselineLockedVersion: baselineCheck.lockedVersion,
    dependencyClosure: {
      oldDependencies: oldDeps,
      newDependencies: newDeps,
      transitiveDiffCount,
    },
    newlyIntroducedCount: newlyIntroduced.length,
    preExistingCount: preExisting.length,
    resolvedCount: resolved.length,
    unaffectedModules,
    diagnostics,
    prSummaryMarkdown: summaryLines.join('\n') + '\n',
    surfaceDisclaimer:
      'Static TypeScript comparison covers only checked type declarations and consumer usage; runtime semantics require separate test evidence.',
  };
}

export function runUpgradeOverlayFix(options: {
  beforeReport: UpgradeCheckReport;
  consumerSources: Array<{ path: string; content: string }>;
  consumerConfigs: Map<string, string>;
  edits: Array<{ path: string; content: string }>;
  oldPackage: PackageArtifactSpec;
  newPackage: PackageArtifactSpec;
}): UpgradeOverlayResult {
  const editMap = new Map(options.edits.map((e) => [e.path, e.content]));
  const updatedSources = options.consumerSources.map((s) =>
    editMap.has(s.path) ? { path: s.path, content: editMap.get(s.path)! } : s,
  );
  const afterReport = evaluateUpgradeCheck({
    consumerSources: updatedSources,
    consumerConfigs: options.consumerConfigs,
    oldPackage: options.oldPackage,
    newPackage: options.newPackage,
  });

  const isNew = (d: UpgradeDiagnosticItem) =>
    d.classification === 'new_package_api' || d.classification === 'unmatched_new_error';

  const beforeNew = options.beforeReport.diagnostics.filter(isNew);
  const afterNew = afterReport.diagnostics.filter(isNew);
  const afterKeys = new Set(afterNew.map((d) => `${d.file}:${d.code}:${d.message}`));

  return {
    clearedDiagnostics: beforeNew.filter((d) => !afterKeys.has(`${d.file}:${d.code}:${d.message}`)),
    residualNewDiagnostics: afterNew,
    beforeNewCount: beforeNew.length,
    afterNewCount: afterNew.length,
    upgradeReport: afterReport,
  };
}

export function buildUpgradeShareLink(
  hostUrl: string,
  packageName: string,
  fromVersion: string,
  toVersion: string,
): { url: string; markdownLink: string } {
  const base = hostUrl.replace(/\/+$/, '');
  const u = new URL(`${base}/upgrade`);
  u.searchParams.set('package', packageName);
  u.searchParams.set('from', fromVersion);
  u.searchParams.set('to', toVersion);
  const url = u.toString();
  return {
    url,
    markdownLink: `[Check this upgrade against your app](${url})`,
  };
}

/** Pinned worked Zod v3 -> v4 demo fixtures matching https://zod.dev/v4/changelog (`required_error` removed). */
export function buildPinnedZodDemoArtifacts(): {
  oldPackage: PackageArtifactSpec;
  newPackage: PackageArtifactSpec;
  consumerSources: Array<{ path: string; content: string }>;
  consumerConfigs: Map<string, string>;
} {
  const oldPackage: PackageArtifactSpec = {
    packageName: 'zod',
    version: '3.24.2',
    integritySha256: 'sha256-zod-3.24.2-pinned-dts',
    files: new Map<string, string>([
      [
        'package.json',
        JSON.stringify({ name: 'zod', version: '3.24.2', types: 'index.d.ts', dependencies: {} }),
      ],
      [
        'index.d.ts',
        [
          'export interface ZodStringParams { required_error?: string; invalid_type_error?: string; message?: string; }',
          'export interface ZodTypeAny { parse(v: unknown): unknown; }',
          'export declare const z: {',
          '  string(params?: ZodStringParams): ZodTypeAny;',
          '  object<T extends Record<string, ZodTypeAny>>(shape: T): ZodTypeAny;',
          '};',
          '',
        ].join('\n'),
      ],
    ]),
  };

  const newPackage: PackageArtifactSpec = {
    packageName: 'zod',
    version: '4.0.0',
    integritySha256: 'sha256-zod-4.0.0-pinned-dts',
    files: new Map<string, string>([
      [
        'package.json',
        JSON.stringify({ name: 'zod', version: '4.0.0', types: 'index.d.ts', dependencies: {} }),
      ],
      [
        'index.d.ts',
        [
          '// Per Zod v4 changelog (https://zod.dev/v4/changelog): `required_error` removed in favor of unified `error`',
          'export interface ZodStringParams { error?: string; }',
          'export interface ZodTypeAny { parse(v: unknown): unknown; }',
          'export declare const z: {',
          '  string(params?: ZodStringParams): ZodTypeAny;',
          '  object<T extends Record<string, ZodTypeAny>>(shape: T): ZodTypeAny;',
          '};',
          '',
        ].join('\n'),
      ],
    ]),
  };

  const consumerSources: Array<{ path: string; content: string }> = [
    {
      path: 'src/lib/validation.ts',
      content: "export { z } from 'zod';\n",
    },
    {
      path: 'src/schemas/signupSchema.ts',
      content: [
        "import { z } from '../lib/validation';",
        '',
        'export const signupSchema = z.object({',
        "  email: z.string({ required_error: 'Email is required' }),",
        '});',
        '',
      ].join('\n'),
    },
    {
      path: 'src/routes/signup.ts',
      content: [
        "import { signupSchema } from '../schemas/signupSchema';",
        'export function handleSignup(body: unknown) {',
        '  return signupSchema.parse(body);',
        '}',
        '',
      ].join('\n'),
    },
    {
      path: 'src/routes/health.ts',
      content: [
        "import { z } from '../lib/validation';",
        'export const healthSchema = z.object({ status: z.string() });',
        'export function handleHealth(input: unknown) {',
        '  return healthSchema.parse(input);',
        '}',
        '',
      ].join('\n'),
    },
  ];

  const consumerConfigs = new Map<string, string>([
    [
      'package.json',
      JSON.stringify({ name: 'zod-demo-app', version: '1.0.0', dependencies: { zod: '3.24.2' } }),
    ],
    [
      'tsconfig.json',
      JSON.stringify({ compilerOptions: { target: 'ES2022', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true } }),
    ],
  ]);

  return { oldPackage, newPackage, consumerSources, consumerConfigs };
}
