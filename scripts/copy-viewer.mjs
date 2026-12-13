import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDist = path.join(root, 'packages', 'viewer', 'dist');
const dstDist = path.join(root, 'packages', 'repolab', 'viewer-dist');

if (!existsSync(path.join(srcDist, 'index.html'))) {
  throw new Error(`Viewer dist not found at ${srcDist}. Run 'npm --workspace=packages/viewer run build' first.`);
}

rmSync(dstDist, { recursive: true, force: true });
mkdirSync(dstDist, { recursive: true });
cpSync(srcDist, dstDist, { recursive: true });
console.log(`Copied viewer assets to ${dstDist}`);
