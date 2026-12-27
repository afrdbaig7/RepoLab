import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadGitSnapshot, resolveCommitSha } from './git.js';
import { loadLocalDirectorySnapshot } from './intake.js';
import { readBook, safeFile, type Book, type Change } from './layers.js';

export function history(
  repo: string,
  opts: { ref?: string; limit?: number; worktree?: boolean; label?: string; previous?: Book } = {},
): Book {
  const limit = opts.limit ?? 6;
  if (!Number.isInteger(limit) || limit < 1 || limit > 30) throw Error('Choose 1–30 commits.');
  const git = (...args: string[]) =>
    execFileSync('git', args, { encoding: 'utf8', cwd: repo, windowsHide: true, maxBuffer: 8_000_000 });
  const head = resolveCommitSha(repo, opts.ref ?? 'HEAD');
  const hashes = git('rev-list', '--first-parent', '--max-count=' + String(limit + 1), head)
    .trim()
    .split('\n')
    .reverse();
  const base = hashes.shift()!;
  const name = path.basename(path.resolve(repo));
  const fresh: Book = {
    schema: 'repolab.history/1',
    name,
    base,
    head,
    layers: [],
    notes: ['Only accepted JS, TS and Python source files are included. Renames appear as delete and add.'],
  };
  const book = opts.previous ? readBook(opts.previous) : fresh;
  if (opts.previous && (book.name !== name || book.base !== base || book.head !== head || !opts.worktree))
    throw Error('Resume the same repository, ref and limit with --worktree.');
  const sources = (input: { sourceFiles: { path: string; content: string }[] }) =>
    new Map(
      input.sourceFiles
        .filter((f) => safeFile(f.path) && /\.(?:[cm]?[jt]sx?|py)$/i.test(f.path))
        .map((f) => [f.path, f.content]),
    );
  const load = (id: string) => {
    const snapshot = loadGitSnapshot(repo, id);
    if (snapshot.excluded.some((e) => e.reason === 'file_limit' || e.reason === 'size_limit'))
      throw Error('History exceeded source limits. Use a smaller repository.');
    return sources(snapshot);
  };
  let previous = load(opts.previous ? head : base);
  function append(id: string, title: string, current: Map<string, string>) {
    const changes: Change[] = [];
    for (const file of new Set([...previous.keys(), ...current.keys()])) {
      const before = previous.get(file) ?? null,
        after = current.get(file) ?? null;
      if (before !== after) changes.push({ file, before, after });
    }
    if (changes.length) book.layers.push({ id, title, changes });
    previous = current;
    readBook(book);
  }
  if (!opts.previous)
    for (const id of hashes) {
      append(id, git('show', '-s', '--format=%s', id).trim(), load(id));
    }
  if (opts.worktree) {
    if (head !== resolveCommitSha(repo, 'HEAD')) throw Error('Capture pending work against HEAD.');
    if (opts.previous) {
      for (const layer of book.layers) {
        if (layer.id.startsWith('work-')) {
          for (const c of layer.changes) {
            if ((previous.get(c.file) ?? null) !== c.before)
              throw Error('Checkpoint no longer matches HEAD.');
            if (c.after === null) previous.delete(c.file);
            else previous.set(c.file, c.after);
          }
        }
      }
    }
    const allowed = new Set(git('ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0'));
    const local = loadLocalDirectorySnapshot(repo, { allowedPaths: allowed });
    if (local.excluded.some((e) => e.reason === 'file_limit' || e.reason === 'size_limit'))
      throw Error('Working tree exceeds source limits.');
    const files = sources(local);
    for (const key of files.keys()) if (!allowed.has(key)) files.delete(key);
    append('work-' + randomUUID(), opts.label || 'Working tree', files);
  }
  return readBook(book);
}
export function historyCommand(repo: string, flags: Map<string, string | boolean>) {
  const value = (key: string) => (typeof flags.get(key) === 'string' ? String(flags.get(key)) : undefined);
  const out = value('out'),
    previous = value('previous');
  if (!out) throw Error('Choose a new local history file with --out.');
  const book = history(repo, {
    ref: value('ref'),
    limit: Number(value('limit') || 6),
    worktree: flags.has('worktree'),
    label: value('label'),
    previous: previous ? readBook(JSON.parse(readFileSync(previous, 'utf8'))) : undefined,
  });
  writeFileSync(out, JSON.stringify(book), { flag: 'wx' });
  console.log(
    'Saved ' + book.layers.length + ' source layers. This file contains source text. Review before sharing.',
  );
}
