import { useMemo, useState } from 'react';
import { Download, RotateCcw, GitCommitHorizontal } from 'lucide-react';
import {
  compose,
  patch,
  readBook,
  historyLimit,
  type Book,
  type Change,
  type Layer,
} from '../../../repolab/src/layers';
import type { RepoLabReport } from '../types';
import { save, studio, request, type Snapshot } from './api';

export function exampleBook(name: string, base: string, source: (p: string) => string): Book {
  const book: Book = { schema: 'repolab.history/1', name, base, layers: [], notes: [] };
  const file = 'src/payments/money.ts',
    after = source(file);
  if (
    name !== 'Checkout demo' ||
    !after.includes('Math.round(value * 100)') ||
    !source('src/web/checkout.ts').includes('checkout(') ||
    !source('src/payments/card.ts').includes('amount:')
  )
    return book;
  const before = after.replace('Math.round(value * 100)', 'Math.floor(value * 100)');
  const view = 'src/web/checkout.ts',
    checkout = source(view);
  const card = 'src/payments/card.ts',
    payment = source(card);
  book.notes = ['Illustrative checkout history, not Git commits. The latest files match this snapshot.'];
  book.layers = [
    {
      id: 'example-1',
      title: 'Use a named checkout action',
      changes: [{ file: view, before: checkout.replace('checkout(', 'submitOrder('), after: checkout }],
    },
    { id: 'example-2', title: 'Fix fractional cents lost on checkout', changes: [{ file, before, after }] },
    {
      id: 'example-3',
      title: 'Return the payment amount',
      changes: [{ file: card, before: payment.replace('amount:', 'total:'), after: payment }],
    },
  ];
  return book;
}
function diffText(changes: Change[]) {
  try {
    return { text: changes.map(patch).join(''), error: '' };
  } catch (e) {
    return { text: '', error: (e as Error).message };
  }
}
export function changesBetween(a: Map<string, string>, b: Map<string, string>) {
  const changes: Change[] = [];
  for (const file of new Set([...a.keys(), ...b.keys()])) {
    const before = a.get(file) ?? null,
      after = b.get(file) ?? null;
    if (before !== after) changes.push({ file, before, after });
  }
  return changes;
}
type Shared = {
  book: Book;
  files: string[];
  source: (file: string) => string;
  jump: (f: string) => void;
  load: (book: Book) => void;
  rewind: (i: number) => void;
  active: number;
};
export function HistoryBar({
  book,
  load,
  files,
  source,
  name,
  base,
}: Shared & { name: string; base: string }) {
  const [error, warn] = useState('');
  const [others, list] = useState<Snapshot[]>([]);
  async function protect(action: () => Promise<void>) {
    warn('');
    try {
      await action();
    } catch (e) {
      warn((e as Error).message);
    }
  }
  const useOther = async (id: string) => {
    const other = await request<RepoLabReport>('/api/snapshots/' + encodeURIComponent(id));
    if (other.mode !== 'open') throw Error('Choose a single snapshot.');
    const ref = other.snapshot.meta.commitId;
    const changes = changesBetween(
      new Map(other.snapshot.modules.map((m) => [m.id, other.sources[ref + ':' + m.id]])),
      new Map(files.map((f) => [f, source(f)])),
    );
    if (!changes.length) throw Error('No source differences between snapshots.');
    load(
      readBook({
        schema: 'repolab.history/1',
        name,
        base: ref,
        notes: ['Comparison of two saved source snapshots. Commit ancestry is unverified.'],
        layers: [{ id: base, title: 'Compare ' + ref.slice(0, 8) + ' with ' + base.slice(0, 8), changes }],
      }),
    );
  };
  return (
    <section className="bench-block">
      <div className="row">
        <GitCommitHorizontal size={18} />
        <b>{book.name}</b>
        <small>
          {book.layers.length} layers · base {book.base.slice(0, 12)}
        </small>
      </div>
      {book.notes.map((n, i) => (
        <p key={i}>{n}</p>
      ))}
      <details open={!book.layers.length || undefined}>
        <summary>Load history or compare saved snapshots</summary>
        <p>
          From a trusted Git checkout, export a history file. It contains source. Review before sharing.
          Imported changes stay in this tab.
        </p>
        <pre>repolab history . --limit 6 --out history.json</pre>
        <input
          aria-label="Import history"
          type="file"
          accept=".json"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f)
              void protect(async () => {
                if (f.size > historyLimit) throw Error('History exceeds 12 MB.');
                load(readBook(JSON.parse(await f.text())));
              });
          }}
        />
        <div className="row">
          <button
            onClick={() =>
              void protect(async () => {
                const data = await request<{ snapshots: Snapshot[] }>(
                  '/api/snapshots?q=' + encodeURIComponent(name),
                );
                const options = data.snapshots.filter((s) => s.id !== studio?.id && s.name === name);
                list(options);
                if (!options.length) throw Error('Save another revision of this repository first.');
              })
            }
          >
            Find saved revisions
          </button>
          {others.length > 0 && (
            <select
              aria-label="Choose earlier snapshot"
              value=""
              onChange={(e) => {
                if (e.target.value) void protect(() => useOther(e.target.value));
              }}
            >
              <option value="">Earlier snapshot…</option>
              {others.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.ref_name} · {s.commit_id.slice(0, 10)} · {s.created_at}
                </option>
              ))}
            </select>
          )}
          <button
            onClick={() => {
              load(exampleBook(name, base, source));
              warn('');
            }}
          >
            Reset history
          </button>
        </div>
        <small>Loading replaces this tab’s history. Download your layers first.</small>
      </details>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
export function Layers({ book, files, source, jump, load, rewind }: Shared) {
  const [disabled, skip] = useState(new Set<string>());
  const [file, select] = useState('');
  const [draft, edit] = useState('');
  const [label, setLabel] = useState('');
  const [error, warn] = useState('');
  const view = useMemo(() => compose(book, disabled), [book, disabled]);
  const restore = useMemo(() => diffText(view.restore), [view]);
  const latest = (f: string) => (view.latest.has(f) ? (view.latest.get(f) ?? '') : source(f));
  const changeFile = (f: string) => {
    select(f);
    edit(latest(f));
  };
  function add() {
    try {
      const layer = {
        title: label.trim(),
        id: 'draft-' + crypto.randomUUID(),
        changes: [{ file, before: latest(file), after: draft }],
      };
      load(readBook({ ...book, layers: [...book.layers, layer] }));
      warn('');
    } catch (e) {
      warn((e as Error).message);
    }
  }
  return (
    <>
      <section className="bench-block">
        <h3>Choose what stays</h3>
        <p>
          Uncheck a layer to preview its removal. Later edits on the same lines block export. Text overlap
          cannot detect every behavioral dependency.
        </p>
        {book.layers.map((layer, i) => (
          <div className="layer-row" key={layer.id}>
            <label>
              <input
                type="checkbox"
                checked={!disabled.has(layer.id)}
                onChange={() => {
                  const set = new Set(disabled);
                  if (!set.delete(layer.id)) set.add(layer.id);
                  skip(set);
                }}
              />
              <span>
                {layer.title}
                <small>
                  {layer.id.slice(0, 12)} · {layer.changes.length} files
                </small>
              </span>
            </label>
            <button onClick={() => rewind(i)}>Rewind ↗</button>
          </div>
        ))}
        <div className="row">
          <button disabled={!disabled.size} onClick={() => skip(new Set())}>
            <RotateCcw size={14} />
            Restore all
          </button>
          <button disabled={!book.layers.length} onClick={() => save('history.json', JSON.stringify(book))}>
            <Download size={14} />
            Download history
          </button>
        </div>
        <details>
          <summary>Add a source edit as a layer</summary>
          <p>Edit a copy of a file at the tip of the full stack. This resets the preview selection.</p>
          <select aria-label="Layer file" value={file} onChange={(e) => changeFile(e.target.value)}>
            <option value="">Choose a file…</option>
            {files
              .filter((f) => view.latest.get(f) !== null)
              .map((f) => (
                <option key={f}>{f}</option>
              ))}
          </select>
          {file && (
            <>
              <input
                placeholder="Task or agent name"
                maxLength={120}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
              />
              <textarea
                aria-label="Edit source layer"
                value={draft}
                rows={8}
                spellCheck={false}
                onChange={(e) => edit(e.target.value)}
              />
              <button disabled={!label.trim() || draft === latest(file)} onClick={add}>
                Add layer
              </button>
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </details>
        <details>
          <summary>Checkpoint unfinished work from Git</summary>
          <pre>
            {
              'repolab history . --worktree --label first --out first.json\nrepolab history . --worktree --previous first.json --label next --out next.json'
            }
          </pre>
          <p>Use the same HEAD between checkpoints. Import the last file to review both changes.</p>
        </details>
      </section>
      {disabled.size > 0 && (
        <section className="bench-block">
          <h3>Undo preview · {view.restore.length} files</h3>
          {view.conflicts.map((c) => (
            <p key={c} role="alert">
              {c}
            </p>
          ))}
          {restore.error && <p role="alert">{restore.error}</p>}
          {view.restore.map((c) => (
            <button key={c.file} disabled={!files.includes(c.file)} onClick={() => jump(c.file)}>
              {c.file}
            </button>
          ))}
          <pre>{restore.text}</pre>
          <button
            className="primary"
            disabled={!restore.text || !!view.conflicts.length}
            onClick={() => save('restore.patch', restore.text)}
          >
            Download undo patch
          </button>
          <p>
            Applies against the full stack. Check with <code>git apply --check restore.patch</code> before
            applying. Your repository is untouched.
          </p>
        </section>
      )}
    </>
  );
}
export function Rewind({
  book,
  active,
  rewind,
  files,
  source,
}: {
  book: Book;
  active: number;
  rewind: (i: number) => void;
  files: string[];
  source: (f: string) => string;
}) {
  const layer = book.layers[active];
  if (!layer)
    return (
      <section className="bench-block">
        Load a Git history or choose a saved revision to start a challenge.
      </section>
    );
  return (
    <section className="bench-block">
      <label>
        Choose a change
        <select value={active} onChange={(e) => rewind(Number(e.target.value))}>
          {book.layers.map((l, i) => (
            <option key={l.id} value={i}>
              {l.title}
            </option>
          ))}
        </select>
      </label>
      <Challenge key={layer.id} {...{ layer, active, book, source, files }} />
      {book.layers.length > 1 && (
        <button onClick={() => rewind((active + 1) % book.layers.length)}>Next challenge →</button>
      )}
    </section>
  );
}
function Challenge({
  layer,
  book,
  active,
  source,
  files,
}: {
  layer: Layer;
  book: Book;
  active: number;
  source: (f: string) => string;
  files: string[];
}) {
  const [file, select] = useState('');
  const [proposal, edit] = useState('');
  const [shown, reveal] = useState(false);
  const [tried, setTried] = useState(false);
  const changes = layer.changes;
  const choices = useMemo(() => {
    const names = new Set<string>(book.layers.flatMap((l) => l.changes.map((c) => c.file)));
    if (book.layers[0]?.id.startsWith('example-')) for (const f of files) names.add(f);
    return [...names].sort();
  }, [book, files]);
  const original = (f: string) => {
    for (const l of book.layers.slice(active)) {
      const change = l.changes.find((c) => c.file === f);
      if (change) return change.before ?? '';
    }
    for (const l of book.layers.slice(0, active).reverse()) {
      const change = l.changes.find((c) => c.file === f);
      if (change) return change.after ?? '';
    }
    return source(f);
  };
  const picked = changes.find((c) => c.file === file);
  const repair = diffText(changes);
  return (
    <>
      <div className="row">
        <small>
          Before {layer.id.slice(0, 12)} · {choices.length} candidate files
        </small>
      </div>
      <h3>{layer.title}</h3>
      {layer.id === 'example-2' && (
        <p>A total of 1.239 should round to 124 cents. Checkout reports 123. Can you fix it?</p>
      )}
      <p>
        Choose a file and try the change against its earlier contents. The source panel always shows the open
        snapshot.
      </p>
      <select
        aria-label="Suspected file"
        value={file}
        onChange={(e) => {
          select(e.target.value);
          edit(original(e.target.value));
          setTried(false);
        }}
      >
        <option value="">Choose a suspect…</option>
        {choices.map((f) => (
          <option key={f}>{f}</option>
        ))}
      </select>
      {file && (
        <textarea
          aria-label="Your repair"
          value={proposal}
          onChange={(e) => {
            edit(e.target.value);
            setTried(false);
          }}
          rows={9}
          spellCheck={false}
        />
      )}
      <div className="row">
        <button className="primary" disabled={!file} onClick={() => setTried(true)}>
          Check attempt
        </button>
        <button onClick={() => reveal(!shown)}>{shown ? 'Hide change' : 'Reveal actual change'}</button>
      </div>
      {tried && (
        <p role="status">
          {!picked
            ? 'This file was unchanged. Try another.'
            : proposal === (picked.after ?? '')
              ? 'Your edit matches the recorded text.'
              : 'Right file. Your edit differs from the recorded version.'}{' '}
          Text comparison only. No code ran.
        </p>
      )}
      {shown && <pre>{repair.error || repair.text}</pre>}
    </>
  );
}
