import { useMemo, useRef, useState, useEffect } from 'react';
import { ScanLine, ArrowRight } from 'lucide-react';
import type { SnapshotGraph, GraphEdge } from '../types';
import type { Book } from '../../../repolab/src/layers';
type OcrLine = { text: string; bbox: { x0: number; y0: number; x1: number; y1: number } };
type Result = { data: { blocks?: { paragraphs: { lines: OcrLine[] }[] }[]; text: string } };
type OCR = {
  createWorker: (
    lang: string,
    mode: number,
    opts: object,
  ) => Promise<{
    recognize: (file: File, options: object, output: object) => Promise<Result>;
    terminate: () => Promise<void>;
  }>;
};
async function readImage(file: File) {
  const url = location.origin + '/studio-ocr/';
  const ocr = () => (window as Window & { Tesseract?: OCR }).Tesseract;
  if (!ocr())
    await new Promise<void>((resolve, reject) => {
      const script = document.createElement('script');
      script.onload = () => resolve();
      script.onerror = () => reject(Error('Local OCR assets unavailable.'));
      script.src = url + 'tesseract.js';
      document.head.appendChild(script);
    });
  const worker = await ocr()!.createWorker('eng', 1, {
    workerPath: url + 'worker.js',
    corePath: url + 'core.js',
    langPath: url,
    workerBlobURL: false,
    cacheMethod: 'none',
  });
  try {
    return (await worker.recognize(file, {}, { blocks: true, text: true })).data;
  } finally {
    await worker.terminate();
  }
}
function routes(snapshot: SnapshotGraph, start: string) {
  const byFile = new Map<string, GraphEdge[]>();
  for (const edge of snapshot.edges) {
    if (edge.isTypeOnly || !edge.evidence.length) continue;
    let list = byFile.get(edge.from);
    if (!list) byFile.set(edge.from, (list = []));
    list.push(edge);
  }
  const paths = new Map<string, GraphEdge[]>([[start, []]]);
  for (const [file, path] of paths) {
    if (path.length >= 10) continue;
    for (const edge of byFile.get(file) ?? []) {
      if (!paths.has(edge.to)) paths.set(edge.to, [...path, edge]);
      if (paths.size >= 300) return paths;
    }
  }
  return paths;
}
const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
export function Trace({
  snapshot,
  source,
  jump,
  book,
  rewind,
  seed,
}: {
  seed?: { text: string };
  snapshot: SnapshotGraph;
  source: (id: string) => string;
  jump: (id: string, line?: number) => void;
  book: Book;
  rewind: (i: number) => void;
}) {
  const [query, search] = useState(
    snapshot.modules.some((m) => m.id === 'src/web/checkout.ts') ? 'checkout' : '',
  );
  const [choice, select] = useState(0);
  const [dest, choose] = useState('');
  const [image, show] = useState('');
  const [boxes, setBoxes] = useState<OcrLine[]>([]);
  const [size, setSize] = useState([1, 1]);
  const [reading, busy] = useState(false);
  const [status, setStatus] = useState('');
  const fileInput = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (seed) find(seed.text);
  }, [seed]);
  function find(value: string) {
    search(value);
    select(0);
    choose('');
  }
  async function scan(file: File) {
    busy(true);
    setStatus('Reading labels on this device…');
    setBoxes([]);
    show('');
    try {
      if (file.size > 8_000_000 || !['image/png', 'image/jpeg', 'image/webp'].includes(file.type))
        throw Error('Choose a PNG, JPEG or WebP under 8 MB.');
      const bitmap = await createImageBitmap(file);
      const { width, height } = bitmap;
      bitmap.close();
      if (width * height > 12_000_000) throw Error('Crop your screenshot below 12 megapixels.');
      setSize([width, height]);
      const reader = new FileReader();
      reader.onload = () => show(String(reader.result));
      reader.readAsDataURL(file);
      const data = await readImage(file);
      const lines = (data.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((p) => p.lines)).slice(0, 80);
      setBoxes(lines);
      const first = (lines[0]?.text ?? data.text).trim().slice(0, 120);
      if (first) find(first);
      setStatus(
        first
          ? 'Pick a highlighted label or edit the detected text.'
          : 'No text detected. Type a label below.',
      );
    } catch (e) {
      setStatus((e as Error).message);
    } finally {
      busy(false);
    }
  }
  const hits = useMemo(() => {
    const key = norm(query.trim());
    const matches: { file: string; line: number; text: string; rank: number }[] = [];
    if (!key) return matches;
    for (const module of snapshot.modules) {
      const lines = source(module.id).split('\n');
      for (let i = 0; i < lines.length; i++) {
        const text = lines[i].trim();
        if (!norm(text).includes(key)) continue;
        const rank =
          Number(text.toLowerCase().includes(query.trim().toLowerCase())) +
          Number(/['"<>]/.test(text)) * 2 +
          Number(/\.[jt]sx$/.test(module.id));
        matches.push({ file: module.id, line: i + 1, text: text.slice(0, 210), rank });
        if (matches.length >= 500) break;
      }
      if (matches.length >= 500) break;
    }
    return matches.sort((a, b) => b.rank - a.rank);
  }, [snapshot, query, source]);
  const current = hits[choice];
  const selectSource = useRef(jump);
  selectSource.current = jump;
  useEffect(() => {
    if (current) selectSource.current(current.file, current.line);
  }, [current]);
  const paths = useMemo(
    () => (current ? routes(snapshot, current.file) : new Map<string, GraphEdge[]>()),
    [current, snapshot],
  );
  const target = dest || Array.from(paths.keys()).at(-1) || '';
  const chain = paths.get(target) ?? [];
  const files = new Set([current?.file, ...chain.map((edge) => edge.to)]);
  const changes = book.layers
    .map((l, i) => ({ ...l, i }))
    .filter(
      (l) =>
        book.name === snapshot.meta.repositoryName &&
        (!book.head || book.head === snapshot.meta.commitId) &&
        l.changes.some((c) => files.has(c.file)),
    );
  return (
    <>
      <section className="bench-block">
        <div className="row">
          <input
            hidden
            ref={fileInput}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void scan(f);
              e.target.value = '';
            }}
          />
          <button disabled={reading} onClick={() => fileInput.current?.click()}>
            <ScanLine size={15} />
            Read screenshot
          </button>
          <small>English OCR runs locally. Images stay in this tab.</small>
        </div>
        {image && (
          <div className="screen-labels">
            <img src={image} alt="Screenshot being traced" />
            {boxes.map(({ text, bbox: b }, i) => (
              <button
                key={i}
                title={text}
                aria-label={'Find ' + text}
                style={{
                  left: (b.x0 / size[0]) * 100 + '%',
                  top: (b.y0 / size[1]) * 100 + '%',
                  width: ((b.x1 - b.x0) / size[0]) * 100 + '%',
                  height: ((b.y1 - b.y0) / size[1]) * 100 + '%',
                }}
                onClick={() => find(text.trim())}
              />
            ))}
          </div>
        )}
        <div role="status">{status}</div>
        <input
          className="full"
          type="search"
          placeholder="Search a button label, symbol or error message"
          aria-label="Trace text"
          maxLength={120}
          value={query}
          onChange={(e) => find(e.target.value)}
        />
        {query && (
          <small>
            {hits.length}
            {hits.length >= 500 ? '+' : ''} possible matches · literal and normalized text · up to 40 shown
          </small>
        )}
        <div className="bench-list">
          {hits.slice(0, 40).map((h, i) => (
            <button
              key={i}
              aria-pressed={i === choice}
              onClick={() => {
                select(i);
                choose('');
                jump(h.file, h.line);
              }}
            >
              <strong>
                {h.file} · {h.line}
              </strong>
              <code>{h.text}</code>
            </button>
          ))}
        </div>
      </section>
      {current && (
        <section className="bench-block">
          <h3>Follow the imports</h3>
          <small>
            Static evidence only. Dynamic and unresolved paths may be missing. Limited to 300 files and 10
            hops.
          </small>
          <label>
            Destination
            <select value={target} onChange={(e) => choose(e.target.value)}>
              {[...paths.keys()].map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
          </label>
          <div className="trace-path">
            <button onClick={() => jump(current.file, current.line)}>
              {current.file} · {current.line}
            </button>
            {chain.map((edge) => (
              <div key={edge.id}>
                <button
                  title={edge.evidence[0].rawSnippet}
                  onClick={() => jump(edge.from, edge.evidence[0].span.startLine)}
                >
                  Line {edge.evidence[0].span.startLine} <ArrowRight size={14} /> {edge.to}
                </button>
              </div>
            ))}
          </div>
          <h3>Changes on this path</h3>
          {changes.length ? (
            changes.map((l) => (
              <button key={l.id} onClick={() => rewind(l.i)}>
                {l.title} ↗
              </button>
            ))
          ) : (
            <small>Load a matching Git history in Layers to see changes.</small>
          )}
        </section>
      )}
    </>
  );
}
