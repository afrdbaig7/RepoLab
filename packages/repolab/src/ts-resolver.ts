import { createHash } from 'node:crypto';
import path from 'node:path';
import ts from 'typescript';
import type { FileExtraction, ResolvedImportInput } from './types.js';

const VIRTUAL_ROOT = '/__repolab_snapshot__';

function toVirtualPath(repoPath: string): string {
  const clean = repoPath.replace(/\\/g, '/').replace(/^\/+/, '').replace(/^\.\//, '');
  return `${VIRTUAL_ROOT}/${clean}`;
}

function fromVirtualPath(virtualPath: string): string | null {
  const norm = path.posix.normalize(virtualPath.replace(/\\/g, '/'));
  if (norm.startsWith(`${VIRTUAL_ROOT}/`)) {
    return norm.slice(VIRTUAL_ROOT.length + 1);
  }
  return null;
}

function normalizeVirtual(p: string): string {
  return path.posix.normalize(p.replace(/\\/g, '/'));
}

function extractPackageName(specifier: string): string {
  if (specifier.startsWith('node:')) {
    return specifier;
  }
  const parts = specifier.split('/');
  if (specifier.startsWith('@') && parts.length >= 2) {
    return `${parts[0]}/${parts[1]}`;
  }
  return parts[0] ?? specifier;
}

function matchesTsconfigPathPattern(specifier: string, paths: ts.MapLike<string[]> | undefined): boolean {
  if (!paths) return false;
  for (const pattern of Object.keys(paths)) {
    const starIdx = pattern.indexOf('*');
    if (starIdx === -1) {
      if (specifier === pattern) return true;
    } else {
      const prefix = pattern.slice(0, starIdx);
      const suffix = pattern.slice(starIdx + 1);
      if (specifier.startsWith(prefix) && specifier.endsWith(suffix)) {
        return true;
      }
    }
  }
  return false;
}

export class SnapshotTsResolver {
  private readonly virtualFiles = new Map<string, string>();
  private readonly virtualDirs = new Set<string>([VIRTUAL_ROOT, '/']);
  private readonly analyzedModuleSet = new Set<string>();
  private readonly parsedConfigCache = new Map<string, ts.CompilerOptions>();
  private readonly resolutionCacheByConfig = new Map<string, ts.ModuleResolutionCache>();
  private readonly defaultOptions: ts.CompilerOptions;
  private readonly host: ts.ModuleResolutionHost;
  private readonly parseHost: ts.ParseConfigHost;

  public readonly configFingerprint: string;

  constructor(
    sourceFiles: Array<{ path: string; content: string }>,
    configFiles: Map<string, string>,
  ) {
    for (const f of sourceFiles) {
      const clean = f.path.replace(/\\/g, '/').replace(/^\.\//, '');
      this.analyzedModuleSet.add(clean);
      this.addVirtualFile(clean, f.content);
    }

    const fpHash = createHash('sha256');
    const sortedConfigs = Array.from(configFiles.entries()).sort(([a], [b]) => a.localeCompare(b));
    for (const [cfgPath, cfgContent] of sortedConfigs) {
      const clean = cfgPath.replace(/\\/g, '/').replace(/^\.\//, '');
      this.addVirtualFile(clean, cfgContent);
      fpHash.update(clean);
      fpHash.update('\0');
      fpHash.update(cfgContent);
      fpHash.update('\0');
    }
    this.configFingerprint = fpHash.digest('hex');

    this.defaultOptions = {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      allowJs: true,
      checkJs: false,
      jsx: ts.JsxEmit.ReactJSX,
      resolveJsonModule: true,
      allowImportingTsExtensions: true,
    };

    const virtualFiles = this.virtualFiles;
    const virtualDirs = this.virtualDirs;

    this.host = {
      fileExists: (fileName) => virtualFiles.has(normalizeVirtual(fileName)),
      readFile: (fileName) => virtualFiles.get(normalizeVirtual(fileName)),
      directoryExists: (dirName) => virtualDirs.has(normalizeVirtual(dirName)),
      getDirectories: (dirName) => {
        const norm = normalizeVirtual(dirName).replace(/\/+$/, '');
        const prefix = `${norm}/`;
        const children = new Set<string>();
        for (const d of virtualDirs) {
          if (d.startsWith(prefix)) {
            const rest = d.slice(prefix.length);
            if (rest && !rest.includes('/')) {
              children.add(rest);
            }
          }
        }
        return Array.from(children).sort();
      },
      realpath: (p) => normalizeVirtual(p),
      getCurrentDirectory: () => VIRTUAL_ROOT,
    };

    this.parseHost = {
      useCaseSensitiveFileNames: true,
      readDirectory: (rootDir, extensions) => {
        const normRoot = normalizeVirtual(rootDir).replace(/\/+$/, '');
        const prefix = `${normRoot}/`;
        const matches: string[] = [];
        for (const filePath of virtualFiles.keys()) {
          if (!filePath.startsWith(prefix)) continue;
          if (!extensions || extensions.length === 0 || extensions.some((ext) => filePath.endsWith(ext))) {
            matches.push(filePath);
          }
        }
        return matches.sort();
      },
      fileExists: this.host.fileExists,
      readFile: this.host.readFile,
    };
  }

  private addVirtualFile(repoRelativePath: string, content: string): void {
    const vPath = toVirtualPath(repoRelativePath);
    this.virtualFiles.set(vPath, content);

    let dir = path.posix.dirname(vPath);
    while (dir && dir.startsWith(VIRTUAL_ROOT)) {
      this.virtualDirs.add(dir);
      if (dir === VIRTUAL_ROOT) break;
      dir = path.posix.dirname(dir);
    }
  }

  private findNearestConfigPath(repoRelativeFile: string): string | null {
    let dir = path.posix.dirname(toVirtualPath(repoRelativeFile));
    while (dir.startsWith(VIRTUAL_ROOT)) {
      const tsConfig = `${dir}/tsconfig.json`;
      if (this.virtualFiles.has(tsConfig)) {
        return tsConfig;
      }
      const jsConfig = `${dir}/jsconfig.json`;
      if (this.virtualFiles.has(jsConfig)) {
        return jsConfig;
      }
      if (dir === VIRTUAL_ROOT) break;
      dir = path.posix.dirname(dir);
    }
    return null;
  }

  private getCompilerOptions(configVirtualPath: string | null): ts.CompilerOptions {
    if (!configVirtualPath) {
      return this.defaultOptions;
    }
    const cached = this.parsedConfigCache.get(configVirtualPath);
    if (cached) return cached;

    const raw = this.virtualFiles.get(configVirtualPath);
    if (!raw) return this.defaultOptions;

    const readRes = ts.readConfigFile(configVirtualPath, (p) => this.virtualFiles.get(normalizeVirtual(p)));
    if (readRes.error || !readRes.config) {
      this.parsedConfigCache.set(configVirtualPath, this.defaultOptions);
      return this.defaultOptions;
    }

    const basePath = path.posix.dirname(configVirtualPath);
    const parsed = ts.parseJsonConfigFileContent(
      readRes.config,
      this.parseHost,
      basePath,
      undefined,
      configVirtualPath,
    );

    const opts: ts.CompilerOptions = {
      ...this.defaultOptions,
      ...parsed.options,
      allowJs: parsed.options.allowJs ?? true,
      allowImportingTsExtensions: parsed.options.allowImportingTsExtensions ?? true,
    };
    if (opts.moduleResolution === undefined) {
      opts.moduleResolution = ts.ModuleResolutionKind.Bundler;
    }

    this.parsedConfigCache.set(configVirtualPath, opts);
    return opts;
  }

  private getResolutionCache(cacheKey: string, options: ts.CompilerOptions): ts.ModuleResolutionCache {
    let cache = this.resolutionCacheByConfig.get(cacheKey);
    if (!cache) {
      cache = ts.createModuleResolutionCache(VIRTUAL_ROOT, (s) => s, options);
      this.resolutionCacheByConfig.set(cacheKey, cache);
    }
    return cache;
  }

  public resolveAll(extractions: FileExtraction[]): ResolvedImportInput[] {
    const results: ResolvedImportInput[] = [];

    for (const file of extractions) {
      const configPath = this.findNearestConfigPath(file.path);
      const options = this.getCompilerOptions(configPath);
      const cacheKey = configPath ?? '__default__';
      const cache = this.getResolutionCache(cacheKey, options);
      const vFrom = toVirtualPath(file.path);

      for (const imp of file.imports) {
        if (imp.kind === 'dynamic_unresolvable' || !imp.specifier) {
          results.push({
            fromFile: file.path,
            importIndex: imp.index,
            status: 'dynamic',
            resolvedPath: null,
            externalPackage: null,
            resolutionNote: 'Dynamic import/require with non-static specifier.',
          });
          continue;
        }

        const spec = imp.specifier;
        if (spec.startsWith('node:')) {
          results.push({
            fromFile: file.path,
            importIndex: imp.index,
            status: 'external',
            resolvedPath: null,
            externalPackage: spec,
            resolutionNote: 'Node.js built-in module.',
          });
          continue;
        }

        const resolved = ts.resolveModuleName(spec, vFrom, options, this.host, cache);
        if (resolved.resolvedModule) {
          const repoRel = fromVirtualPath(resolved.resolvedModule.resolvedFileName);
          if (repoRel && this.analyzedModuleSet.has(repoRel)) {
            results.push({
              fromFile: file.path,
              importIndex: imp.index,
              status: 'resolved',
              resolvedPath: repoRel,
              externalPackage: null,
              resolutionNote: configPath
                ? `Resolved via ${fromVirtualPath(configPath)}`
                : 'Resolved via snapshot TS module resolution.',
            });
          } else if (repoRel) {
            results.push({
              fromFile: file.path,
              importIndex: imp.index,
              status: 'unsupported',
              resolvedPath: null,
              externalPackage: null,
              resolutionNote: `Resolved target '${repoRel}' is outside supported JS/TS module types.`,
            });
          } else {
            results.push({
              fromFile: file.path,
              importIndex: imp.index,
              status: 'external',
              resolvedPath: null,
              externalPackage: extractPackageName(spec),
              resolutionNote: 'Resolved outside snapshot internal files.',
            });
          }
          continue;
        }

        // Not resolved in snapshot virtual FS: classify internal unresolved vs external dependency
        const isRelative = spec.startsWith('./') || spec.startsWith('../') || spec.startsWith('/');
        const isSubpathImport = spec.startsWith('#');
        const isConfiguredAlias = matchesTsconfigPathPattern(spec, options.paths);

        if (isRelative || isSubpathImport || isConfiguredAlias) {
          results.push({
            fromFile: file.path,
            importIndex: imp.index,
            status: 'unresolved',
            resolvedPath: null,
            externalPackage: null,
            resolutionNote: isConfiguredAlias
              ? `Configured alias '${spec}' did not match an existing module in this snapshot.`
              : `Relative or subpath import '${spec}' could not be resolved in this snapshot.`,
          });
        } else {
          results.push({
            fromFile: file.path,
            importIndex: imp.index,
            status: 'external',
            resolvedPath: null,
            externalPackage: extractPackageName(spec),
            resolutionNote: 'External package or runtime module (not analyzed inside snapshot).',
          });
        }
      }
    }

    return results;
  }
}
