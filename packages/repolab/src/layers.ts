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
