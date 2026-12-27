import { createTwoFilesPatch, diffArrays } from 'diff';

export type Change = { file: string; before: string | null; after: string | null };
export type Layer = { id: string; title: string; changes: Change[] };
export type Book = {
  schema: 'repolab.history/1';
  name: string;
  base: string;
  head?: string;
  layers: Layer[];
  notes: string[];
};
export const historyLimit = 12_000_000;
export function safeFile(path: string) {
  return (
    typeof path === 'string' &&
    path.length > 0 &&
    path.length <= 512 &&
    !/[\x00-\x1f\\":\x7f]/.test(path) &&
    path.split('/').every((s) => s && !['.', '..', '.git'].includes(s.toLowerCase()) && !/[. ]$/.test(s))
  );
}
export function readBook(raw: unknown): Book {
  const book = raw as Book;
  if (
    book?.schema !== 'repolab.history/1' ||
    typeof book.name !== 'string' ||
    typeof book.base !== 'string' ||
    (book.head !== undefined && typeof book.head !== 'string') ||
    !Array.isArray(book.layers) ||
    book.layers.length > 40 ||
    !Array.isArray(book.notes) ||
    book.notes.some((n) => typeof n !== 'string') ||
    JSON.stringify(book).length > historyLimit
  )
    throw Error('Use a RepoLab history file with up to 40 layers and 12 MB of text.');
  const seen = new Set<string>(),
    last = new Map<string, string | null>();
  let count = 0;
  for (const layer of book.layers) {
    if (
      !layer ||
      typeof layer.id !== 'string' ||
      !layer.id ||
      typeof layer.title !== 'string' ||
      !Array.isArray(layer.changes) ||
      !layer.changes.length ||
      seen.has(layer.id)
    )
      throw Error('Invalid or duplicate layer.');
    seen.add(layer.id);
    const files = new Set<string>();
    for (const change of layer.changes) {
      if (
        !change ||
        !safeFile(change.file) ||
        files.has(change.file) ||
        ++count > 800 ||
        [change.before, change.after].some(
          (v) => v !== null && (typeof v !== 'string' || v.length > 500000 || v.includes('\0')),
        ) ||
        change.before === change.after
      )
        throw Error('Invalid change or history exceeds the file limits.');
      if (last.has(change.file) && last.get(change.file) !== change.before)
        throw Error('Broken layer chain for ' + change.file);
      files.add(change.file);
      last.set(change.file, change.after);
    }
  }
  return book;
}
export function patch(change: Change) {
  const { before, after, file } = change;
  if (!safeFile(file)) throw Error('Unsupported file path.');
  if (before === after) return '';
  const header =
    'diff --git a/' +
    file +
    ' b/' +
    file +
    '\n' +
    (before === null ? 'new file mode 100644\n' : after === null ? 'deleted file mode 100644\n' : '');
  const diff = createTwoFilesPatch(
    before === null ? '/dev/null' : 'a/' + file,
    after === null ? '/dev/null' : 'b/' + file,
    before ?? '',
    after ?? '',
    '',
    '',
    { context: 3, timeout: 140, maxEditLength: 5000 },
  );
  if (!diff) throw Error('Too many line changes in ' + file + '. Use a smaller layer.');
  return header + diff.slice(diff.indexOf('--- '));
}
type Line = { text: string };
const lines = (text: string) => (text.match(/[^\n]*\n|[^\n]+$/g) ?? []).map((text) => ({ text }));
type State = { original: Line[] | null; chosen: Line[] | null };
// Lines retain object identity across commits so a repeated line can never be
// matched to an arbitrary occurrence when an earlier layer has been removed.
function advance(s: State, c: Change, include: boolean) {
  const old = s.original;
  if (old === null || c.after === null) {
    const next = c.after === null ? null : lines(c.after);
    if (include) {
      if (old === null ? s.chosen !== null : s.chosen?.map((l) => l.text).join('') !== c.before)
        throw Error('file creation or removal depends on skipped work');
      s.chosen = next;
    }
    s.original = next;
    return;
  }
  if (s.chosen === old && include) {
    s.original = s.chosen = lines(c.after);
    return;
  }
  const parts = diffArrays(
    old.map((l) => l.text),
    lines(c.after).map((l) => l.text),
    { maxEditLength: 5000, timeout: 120 },
  );
  if (!parts) throw Error('line comparison limit exceeded');
  let cursor = 0;
  const next: Line[] = [];
  const edits: { at: number; remove: number; add: Line[] }[] = [];
  for (const part of parts) {
    if (!part.added && !part.removed) {
      next.push(...old.slice(cursor, cursor + part.count));
      cursor += part.count;
      continue;
    }
    let edit = edits.at(-1);
    if (!edit || edit.at + edit.remove !== cursor) {
      edit = { at: cursor, remove: 0, add: [] };
      edits.push(edit);
    }
    if (part.removed) {
      edit.remove += part.count;
      cursor += part.count;
    } else {
      edit.add = part.value.map((text) => ({ text }));
      next.push(...edit.add);
    }
  }
  if (include) {
    if (!s.chosen) throw Error('requires a skipped file');
    const chosen = s.chosen.slice();
    for (const edit of edits.reverse()) {
      let at = chosen.indexOf(old[edit.at]);
      if (edit.remove) {
        if (at < 0 || old.slice(edit.at, edit.at + edit.remove).some((l, i) => chosen[at + i] !== l))
          throw Error('overlapping edits at line ' + (edit.at + 1));
      } else {
        if (edit.at === old.length) at = chosen.length;
        if (at < 0 || (edit.at === 0 ? at !== 0 : old[edit.at - 1] !== chosen[at - 1]))
          throw Error('missing insert context near line ' + (edit.at + 1));
      }
      chosen.splice(at, edit.remove, ...edit.add);
    }
    s.chosen = chosen;
  }
  s.original = next;
}
export function compose(book: Book, skip: Set<string>) {
  readBook(book);
  const states = new Map<string, State>();
  const conflicts: string[] = [];
  const blocked = new Set<string>();
  const latest = new Map<string, string | null>();
  for (const layer of book.layers) {
    for (const change of layer.changes) {
      const { file } = change;
      latest.set(file, change.after);
      if (blocked.has(file)) continue;
      if (!states.has(file)) {
        const base = change.before === null ? null : lines(change.before);
        states.set(file, { original: base, chosen: base });
      }
      try {
        advance(states.get(file)!, change, !skip.has(layer.id));
      } catch (err) {
        blocked.add(file);
        conflicts.push(layer.title + ' · ' + file + ' · ' + (err as Error).message);
      }
    }
  }
  const restore: Change[] = [];
  for (const [file, s] of states) {
    if (blocked.has(file)) continue;
    const before = latest.get(file)!;
    const after = s.chosen?.map((l) => l.text).join('') ?? null;
    if (before !== after) restore.push({ file, before, after });
  }
  return { conflicts, restore, latest };
}
