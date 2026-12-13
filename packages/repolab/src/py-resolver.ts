import path from 'node:path';
import type { FileExtraction, ResolvedImportInput } from './types.js';

const PYTHON_STDLIB_PREFIXES = new Set([
  'abc', 'argparse', 'asyncio', 'base64', 'collections', 'concurrent', 'contextlib',
  'copy', 'csv', 'dataclasses', 'datetime', 'decimal', 'enum', 'functools', 'glob',
  'hashlib', 'hmac', 'http', 'importlib', 'inspect', 'io', 'itertools', 'json',
  'logging', 'math', 'multiprocessing', 'os', 'pathlib', 'pickle', 'platform',
  'pprint', 'queue', 'random', 're', 'secrets', 'shutil', 'signal', 'socket',
  'sqlite3', 'ssl', 'statistics', 'string', 'subprocess', 'sys', 'tempfile',
  'textwrap', 'threading', 'time', 'traceback', 'typing', 'unittest', 'urllib',
  'uuid', 'warnings', 'weakref', 'xml', 'zipfile',
]);

export function resolvePythonImports(
  pyFiles: FileExtraction[],
  allAnalyzedPaths: Set<string>,
): ResolvedImportInput[] {
  const results: ResolvedImportInput[] = [];

  // Map dotted module candidates -> repo path
  const moduleToPath = new Map<string, string>();
  for (const p of allAnalyzedPaths) {
    const lower = p.toLowerCase();
    if (!lower.endsWith('.py') && !lower.endsWith('.pyi')) continue;
    const clean = p.replace(/\\/g, '/');
    const candidates = [clean];
    if (clean.startsWith('src/')) {
      candidates.push(clean.slice(4));
    }
    for (const c of candidates) {
      if (c.endsWith('/__init__.py')) {
        const mod = c.slice(0, -'/__init__.py'.length).replace(/\//g, '.');
        if (mod && !moduleToPath.has(mod)) moduleToPath.set(mod, p);
      } else {
        const noExt = c.replace(/\.(py|pyi)$/i, '');
        const mod = noExt.replace(/\//g, '.');
        if (mod && !moduleToPath.has(mod)) moduleToPath.set(mod, p);
      }
    }
  }

  for (const file of pyFiles) {
    const fromDir = path.posix.dirname(file.path);

    for (const imp of file.imports) {
      if (imp.kind === 'dynamic_unresolvable' || !imp.specifier) {
        results.push({
          fromFile: file.path,
          importIndex: imp.index,
          status: 'dynamic',
          resolvedPath: null,
          externalPackage: null,
          resolutionNote: 'Dynamic Python import cannot be statically resolved.',
        });
        continue;
      }

      const spec = imp.specifier.trim();

      // Relative Python import (starts with `.`)
      if (spec.startsWith('.')) {
        let dotCount = 0;
        while (dotCount < spec.length && spec[dotCount] === '.') {
          dotCount++;
        }
        const remainder = spec.slice(dotCount);
        let baseDir = fromDir;
        let escaped = false;
        for (let up = 1; up < dotCount; up++) {
          if (baseDir === '.' || baseDir === '') {
            escaped = true;
            break;
          }
          baseDir = path.posix.dirname(baseDir);
        }

        if (escaped) {
          results.push({
            fromFile: file.path,
            importIndex: imp.index,
            status: 'unresolved',
            resolvedPath: null,
            externalPackage: null,
            resolutionNote: `Relative Python import '${spec}' traverses above repository root.`,
          });
          continue;
        }

        const relSub = remainder ? remainder.replace(/\./g, '/') : '';
        const candidates: string[] = [];
        if (relSub) {
          const joined = baseDir === '.' ? relSub : `${baseDir}/${relSub}`;
          candidates.push(`${joined}.py`, `${joined}.pyi`, `${joined}/__init__.py`);
        } else {
          // `from . import foo` -> check `baseDir/foo.py` if single symbol, else `baseDir/__init__.py`
          for (const sym of imp.symbols) {
            if (sym && sym !== '*') {
              const joined = baseDir === '.' ? sym : `${baseDir}/${sym}`;
              candidates.push(`${joined}.py`, `${joined}/__init__.py`);
            }
          }
          const initPath = baseDir === '.' ? '__init__.py' : `${baseDir}/__init__.py`;
          candidates.push(initPath);
        }

        const hit = candidates.find((c) => allAnalyzedPaths.has(c));
        if (hit) {
          results.push({
            fromFile: file.path,
            importIndex: imp.index,
            status: 'resolved',
            resolvedPath: hit,
            externalPackage: null,
            resolutionNote: 'Resolved relative Python import.',
          });
        } else {
          results.push({
            fromFile: file.path,
            importIndex: imp.index,
            status: 'unresolved',
            resolvedPath: null,
            externalPackage: null,
            resolutionNote: `Relative Python import '${spec}' target not found in snapshot.`,
          });
        }
        continue;
      }

      // Absolute Python dotted import: try exact module, parent module (for `from pkg.mod import symbol` or `from pkg import submod`), then external/stdlib
      let hit = moduleToPath.get(spec);
      if (!hit && imp.symbols.length === 1 && imp.symbols[0] !== '*') {
        hit = moduleToPath.get(`${spec}.${imp.symbols[0]}`);
      }
      if (!hit && spec.includes('.')) {
        const parts = spec.split('.');
        while (parts.length > 1 && !hit) {
          parts.pop();
          hit = moduleToPath.get(parts.join('.'));
        }
      }

      if (hit) {
        results.push({
          fromFile: file.path,
          importIndex: imp.index,
          status: 'resolved',
          resolvedPath: hit,
          externalPackage: null,
          resolutionNote: 'Resolved internal Python module.',
        });
      } else {
        const topPkg = spec.split('.')[0];
        const isStdlib = PYTHON_STDLIB_PREFIXES.has(topPkg);
        results.push({
          fromFile: file.path,
          importIndex: imp.index,
          status: 'external',
          resolvedPath: null,
          externalPackage: topPkg,
          resolutionNote: isStdlib ? 'Python standard library module.' : 'External Python package.',
        });
      }
    }
  }

  return results;
}
