import path from 'node:path';

export const DEFAULT_MAX_FILE_BYTES = 1024 * 1024; // 1 MiB
export const DEFAULT_MAX_SOURCE_FILES = 10_000;

const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'dist',
  'build',
  'out',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.turbo',
  '.cache',
  'coverage',
  'target',
  'vendor',
  '.venv',
  'venv',
  '__pycache__',
]);

const BINARY_OR_NON_SOURCE_EXTENSIONS = new Set([
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.ico',
  '.svg',
  '.bmp',
  '.woff',
  '.woff2',
  '.ttf',
  '.eot',
  '.otf',
  '.pdf',
  '.zip',
  '.tar',
  '.gz',
  '.tgz',
  '.7z',
  '.exe',
  '.dll',
  '.so',
  '.dylib',
  '.node',
  '.wasm',
  '.mp4',
  '.mp3',
  '.wav',
  '.lock',
  '.map',
  '.mmd',
  '.sqlite',
  '.db',
]);

const SECRET_EXTENSIONS = new Set([
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.jks',
  '.keystore',
]);

const SECRET_BASENAMES = new Set([
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  '.npmrc',
  '.netrc',
]);

const SUPPORTED_JS_TS_EXTENSIONS = [
  '.d.ts',
  '.d.mts',
  '.d.cts',
  '.tsx',
  '.ts',
  '.mts',
  '.cts',
  '.jsx',
  '.js',
  '.mjs',
  '.cjs',
];

const SUPPORTED_PYTHON_EXTENSIONS = ['.py', '.pyi'];

export function isSupportedJsTsPath(repoPath: string): boolean {
  const lower = repoPath.toLowerCase();
  if (lower.endsWith('.min.js') || lower.endsWith('.min.mjs') || lower.endsWith('.min.cjs')) {
    return false;
  }
  return SUPPORTED_JS_TS_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function isSupportedPythonPath(repoPath: string): boolean {
  const lower = repoPath.toLowerCase();
  return SUPPORTED_PYTHON_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function isNotebookPath(repoPath: string): boolean {
  return repoPath.toLowerCase().endsWith('.ipynb');
}

export function isSupportedSourcePath(repoPath: string): boolean {
  return isSupportedJsTsPath(repoPath) || isSupportedPythonPath(repoPath) || isNotebookPath(repoPath);
}

export function isResolverConfigPath(repoPath: string): boolean {
  const base = path.posix.basename(repoPath).toLowerCase();
  return (
    base === 'package.json' ||
    base === 'tsconfig.json' ||
    base === 'jsconfig.json' ||
    (base.startsWith('tsconfig.') && base.endsWith('.json'))
  );
}

export function isRulesConfigPath(repoPath: string): boolean {
  return (
    repoPath === '.repolab/rules.json' ||
    repoPath === 'repolab.rules.json' ||
    repoPath === '.repolab/baseline.json' ||
    repoPath === '.repolab/ignore.yml' ||
    repoPath === '.repolab/ignore.yaml' ||
    repoPath === '.github/CODEOWNERS' ||
    repoPath === 'CODEOWNERS' ||
    repoPath === 'docs/CODEOWNERS'
  );
}

export function classifyPathExclusion(
  repoPath: string,
): { excluded: true; reason: string; detail: string } | { excluded: false } {
  const normalized = repoPath.replace(/\\/g, '/').replace(/^\.\//, '');
  const segments = normalized.split('/');

  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..') {
      return {
        excluded: true,
        reason: 'unsafe_path',
        detail: 'Path contains empty or traversal segments.',
      };
    }
    if (IGNORED_DIRS.has(seg)) {
      return {
        excluded: true,
        reason: 'ignored_dir',
        detail: `Inside ignored directory '${seg}'.`,
      };
    }
  }

  const base = segments[segments.length - 1];
  const lowerBase = base.toLowerCase();

  if (lowerBase === '.env' || lowerBase.startsWith('.env.') || SECRET_BASENAMES.has(lowerBase)) {
    return {
      excluded: true,
      reason: 'secret_pattern',
      detail: 'Excluded potential credential or environment secret file.',
    };
  }

  const ext = path.posix.extname(lowerBase);
  if (SECRET_EXTENSIONS.has(ext)) {
    return {
      excluded: true,
      reason: 'secret_pattern',
      detail: `Excluded potential key/certificate file (${ext}).`,
    };
  }

  if (lowerBase.endsWith('.min.js') || lowerBase.endsWith('.min.mjs') || lowerBase.endsWith('.min.cjs')) {
    return {
      excluded: true,
      reason: 'generated_file',
      detail: 'Excluded minified bundle file.',
    };
  }

  if (BINARY_OR_NON_SOURCE_EXTENSIONS.has(ext)) {
    return {
      excluded: true,
      reason: 'binary_or_asset',
      detail: `Excluded non-source file (${ext}).`,
    };
  }

  return { excluded: false };
}

export function looksBinary(buffer: Buffer): boolean {
  const sampleLen = Math.min(buffer.length, 8192);
  for (let i = 0; i < sampleLen; i++) {
    if (buffer[i] === 0) {
      return true;
    }
  }
  return false;
}
