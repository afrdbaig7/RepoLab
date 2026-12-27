import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { SelectedLocation, SnapshotGraph } from '../types';
import type { ChatTurn, RepoChatResult, RepoDocsResult } from '../../../repolab/src/ai-features';
import type { ContextPackResult } from '../../../repolab/src/context-pack';
import type { ProviderDiagnosticStatus as ProviderDiagnostic } from '../../../repolab/src/providers';
import {
  endpoint,
  request,
  save,
  streamDiagram,
  studio,
  type Diagram,
  type Snapshot,
  type Video,
} from './api';
import { DiagramView } from './DiagramView';
import { Player } from './Portal';

import { freshTabs, type StudioTab } from './workflows';
export type { StudioTab } from './workflows';
interface Props {
  snapshot: SnapshotGraph;
  selected?: string;
  tab: StudioTab;
  onSelect: (location: SelectedLocation) => void;
  copy: (text: string, label: string) => void;
  copied: string | null;
}

export function StudioPanel({ snapshot, selected, tab, onSelect, copy, copied }: Props) {
  const [providers, setProviders] = useState<ProviderDiagnostic[]>([]);
  const [provider, setProvider] = useState('openai');
  const [model, setModel] = useState('');
  const [key, setKey] = useState('');
  const [baseline, setBaseline] = useState<Diagram>();
  const [diagram, setDiagram] = useState<Diagram>();
  const [partial, setPartial] = useState('');
  const [question, setQuestion] = useState('');
  const [messages, setMessages] = useState<Array<{ question: string; reply: RepoChatResult }>>([]);
  const [pack, setPack] = useState<ContextPackResult>();
  const [docs, setDocs] = useState<RepoDocsResult>();
  const [docIndex, setDocIndex] = useState(0);
  const [videos, setVideos] = useState<Video[]>([]);
  const [busy, setBusy] = useState<StudioTab>();
  const [error, setError] = useState('');
  const [freshness, setFreshness] = useState('');
  const controller = useRef<AbortController | null>(null);
  const current = providers.find((p) => p.provider === provider);
  const settings = { provider, model: model.trim() || undefined, apiKey: key.trim() || undefined };

  useEffect(() => {
    document.title = snapshot.meta.repositoryName + ' · RepoLab';
    const initial = new AbortController();
    const fail = (err: Error) => {
      if (!initial.signal.aborted) setError(err.message);
    };
    request<Diagram>(endpoint + 'ai-diagram', { saved: true }, initial.signal)
      .then((result) => {
        if (result.mode === 'ai') {
          setDiagram(result);
          request<Diagram>(endpoint + 'ai-diagram', {}, initial.signal)
            .then(setBaseline)
            .catch(fail);
        } else setBaseline(result);
      })
      .catch(fail);
    request<{ providers: ProviderDiagnostic[] }>('/api/providers/status', undefined, initial.signal)
      .then((res) => {
        setProviders(res.providers);
        setProvider(res.providers.find((p) => p.configured)?.provider ?? 'openai');
      })
      .catch(fail);
    request<{ videos: Video[] }>('/api/videos', undefined, initial.signal)
      .then((res) => setVideos(res.videos.filter((v) => v.snapshotId === studio?.id)))
      .catch(fail);
    return () => {
      initial.abort();
      controller.current?.abort();
    };
  }, [snapshot]);

  function jump(file: string, startLine?: number, endLine?: number) {
    onSelect({
      file,
      snapshotSide: 'head',
      span: startLine
        ? {
            startLine,
            endLine: endLine ?? startLine,
            startCol: 1,
            endCol: 1,
            byteStart: 0,
            byteEnd: 0,
            utf16Start: 0,
            utf16End: 0,
          }
        : null,
    });
  }

  async function run(action: (signal: AbortSignal) => Promise<void>) {
    const ctrl = new AbortController();
    controller.current = ctrl;
    setBusy(tab);
    setError('');
    setPartial('');
    try {
      await action(ctrl.signal);
    } catch (err) {
      setError(ctrl.signal.aborted ? 'Request canceled.' : (err as Error).message);
    } finally {
      setBusy(undefined);
      setPartial('');
    }
  }

  function explain() {
    void run(async (signal) => {
      const result = await streamDiagram({ ...settings, save: true }, signal, setPartial);
      if (result.status !== 'ready')
        throw new Error(result.errorMessage ?? result.unsupportedLinks[0]?.reason ?? result.status);
      setDiagram(result);
    });
  }

  function ask(e: FormEvent) {
    e.preventDefault();
    if (!question.trim()) return;
    void run(async (signal) => {
      const history: ChatTurn[] = messages.flatMap(({ question, reply }) => [
        { role: 'user' as const, content: question },
        { role: 'assistant' as const, content: reply.answer },
      ]);
      const reply = await request<RepoChatResult>(
        endpoint + 'chat',
        { ...settings, history, question },
        signal,
      );
      if (reply.status !== 'answered') throw new Error(reply.errorMessage ?? reply.status);
      setMessages([...messages, { question, reply }]);
      setQuestion('');
    });
  }

  function buildPack(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const split = (name: string) =>
      String(form.get(name))
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    void run(async (signal) => {
      const data = await request<ContextPackResult>(
        endpoint + 'context-pack',
        {
          files: form.getAll('files'),
          folders: split('folders'),
          symbols: split('symbols'),
          tokenBudget: Number(form.get('budget')),
          focusFile: form.get('focus'),
          neighborhoodDepth: Number(form.get('depth')),
          direction: form.get('direction'),
        },
        signal,
      );
      setPack(data);
    });
  }

  function generateDocs(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const targetModule = String(form.get('target') || '').trim();
    void run(async (signal) => {
      const result = await request<RepoDocsResult>(
        endpoint + 'docs',
        {
          scope: targetModule ? 'module' : 'repo',
          targetModule: targetModule || undefined,
          ...(form.has('ai') ? settings : {}),
        },
        signal,
      );
      setDocs(result);
      setDocIndex(0);
      setFreshness('');
      if (result.errorMessage) throw new Error(result.errorMessage);
    });
  }

  function compareDocs() {
    void run(async (signal) => {
      const { snapshots } = await request<{ snapshots: Snapshot[] }>('/api/snapshots', undefined, signal);
      const latest = snapshots.find(
        (s) =>
          s.name === snapshot.meta.repositoryName &&
          s.ref_name === snapshot.meta.refName &&
          s.visibility === studio?.visibility &&
          s.owner === studio.owner &&
          s.repo === studio.repo,
      );
      if (!latest) throw new Error('No recent snapshot found for this ref.');
      const result = await request<{ stale: boolean }>(
        '/api/snapshots/' + latest.id + '/docs/staleness',
        { snapshotIdentity: docs?.snapshotIdentity },
        signal,
      );
      setFreshness(
        result.stale
          ? 'Stale · a newer snapshot is available'
          : 'Current for the latest saved snapshot of this ref',
      );
    });
  }

  function render(silent: boolean) {
    void run(async (signal) => {
      const video = await request<Video & { videoId: string }>(
        endpoint + 'videos',
        {
          allowSilentAudioFallback: silent,
          targetDurationSec: 60,
        },
        signal,
      );
      setVideos((prev) => [{ ...video, id: video.videoId }, ...prev]);
    });
  }

  if (['Tools', 'List', 'Graph', 'Lab', 'Radar', 'Blackout', ...freshTabs].includes(tab)) return null;
  const doc = docs?.documents[docIndex];
  const map = diagram ?? baseline;
  return (
    <section className="studio tool-body">
      {['Diagram', 'Chat', 'Docs'].includes(tab) && (
        <details className="model-config">
          <summary>
            AI settings · {provider} / {model || current?.model}{' '}
            {key
              ? ' · personal key'
              : current?.configured
                ? ''
                : provider === 'local'
                  ? ' · localhost default'
                  : ' · key needed'}
          </summary>
          <div className="row">
            <select
              aria-label="Provider"
              value={provider}
              onChange={(e) => {
                setKey('');
                setProvider(e.target.value);
                setModel('');
                setMessages([]);
              }}
            >
              {providers.map((p) => (
                <option key={p.provider} value={p.provider}>
                  {p.provider}
                  {p.configured ? ' · configured' : ''}
                </option>
              ))}
            </select>
            <input
              value={model}
              onChange={(e) => setModel(e.target.value)}
              aria-label="Model"
              placeholder={current?.model}
            />
            {provider !== 'local' && (
              <input
                type="password"
                value={key}
                autoComplete="off"
                onChange={(e) => setKey(e.target.value)}
                aria-label="Personal API key"
                placeholder="Personal API key"
              />
            )}
          </div>
          <p>
            AI actions send selected source and repository context through this server to the provider.
            Successful diagrams are saved with the snapshot. A personal key is used for this page only.
            Changing providers clears the chat.
          </p>
        </details>
      )}
      {busy && (
        <div role="status" className="row">
          {busy} · Working…
          {busy !== 'Video' && <button onClick={() => controller.current?.abort()}>Cancel</button>}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {tab === 'Diagram' && (
        <>
          <div className="row">
            <h2>{diagram ? 'AI architecture' : 'Architecture'}</h2>
            <small>
              {snapshot.modules.length} files · {snapshot.edges.length} dependencies
            </small>
            <button className="primary" disabled={!!busy} onClick={explain}>
              {diagram ? 'Regenerate with AI' : 'Explain with AI'}
            </button>
            {diagram && <button onClick={() => setDiagram(undefined)}>Analyzed map</button>}
          </div>
          {partial && <p aria-live="polite">{partial}</p>}
          {map ? (
            <DiagramView data={map} selected={selected} jump={jump} copied={copied} copy={copy} />
          ) : error ? (
            <button onClick={() => location.reload()}>Retry</button>
          ) : (
            <p>Drawing components…</p>
          )}
        </>
      )}
      {tab === 'Chat' && (
        <>
          <div className="row">
            <h2>Chat with this repository</h2>
            {!!messages.length && (
              <button disabled={!!busy} onClick={() => setMessages([])}>
                New chat
              </button>
            )}
          </div>
          {!messages.length && (
            <p>Ask about architecture, files or symbols. Answers include links to verified source lines.</p>
          )}
          {messages.map(({ question, reply }, i) => (
            <article key={i}>
              <strong>{question}</strong>
              <p className="explanation">{reply.answer}</p>
              <div className="row">
                {reply.citations.map((c, j) => (
                  <button key={j} title={c.excerpt} onClick={() => jump(c.file, c.startLine, c.endLine)}>
                    {c.file} · L{c.startLine}–{c.endLine}
                  </button>
                ))}
              </div>
            </article>
          ))}
          <form className="row chat" onSubmit={ask}>
            <input
              required
              aria-label="Question"
              placeholder="Where does execution start?"
              value={question}
              disabled={!!busy}
              onChange={(e) => setQuestion(e.target.value)}
            />
            <button disabled={!!busy} className="primary">
              Ask
            </button>
          </form>
        </>
      )}
      <div hidden={tab !== 'Context'}>
        <h2>LLM context builder</h2>
        <form onSubmit={buildPack} onChange={() => setPack(undefined)}>
          <div className="fields">
            <label>
              Focus file
              <select name="focus" defaultValue="">
                <option value="">No neighborhood</option>
                {snapshot.modules.map((m) => (
                  <option key={m.id}>{m.id}</option>
                ))}
              </select>
            </label>
            <label>
              Direction
              <select name="direction">
                <option value="both">Both</option>
                <option>inbound</option>
                <option>outbound</option>
              </select>
            </label>
            <label>
              Hops
              <input name="depth" type="number" required min="0" max="4" defaultValue="1" />
            </label>
            <label>
              Token budget
              <input name="budget" type="number" required min="32" max="1000000" defaultValue="8000" />
            </label>
            <label>
              Folders
              <input name="folders" placeholder="src/api, lib" />
            </label>
            <label>
              Exported symbols
              <input name="symbols" placeholder="checkout, purchase" />
            </label>
          </div>
          <details>
            <summary>Choose individual files</summary>
            <div className="choose">
              {snapshot.modules.map((m) => (
                <label key={m.id}>
                  <input type="checkbox" name="files" value={m.id} /> {m.id}
                </label>
              ))}
            </div>
          </details>
          <button className="primary" disabled={!!busy}>
            Build context
          </button>{' '}
          <small>Leave filters empty for the whole snapshot.</small>
        </form>
        {pack && (
          <>
            <p>
              {pack.manifest.selectedFiles.length} files · ~{pack.manifest.estimatedTokens} tokens ·{' '}
              {pack.manifest.truncated ? 'Truncated' : 'Full excerpts'} · {pack.manifest.omittedFiles.length}{' '}
              omitted
            </p>
            <div className="row">
              <button onClick={() => copy(pack.markdown, 'Context')}>
                {copied === 'Context' ? 'Copied' : 'Copy context'}
              </button>
              <button onClick={() => save('context.md', pack.markdown)}>Markdown</button>
              <button onClick={() => save('manifest.json', JSON.stringify(pack.manifest, null, 2))}>
                JSON manifest
              </button>
            </div>
            <pre>{pack.markdown}</pre>
          </>
        )}
      </div>
      <div hidden={tab !== 'Docs'}>
        <h2>Generate documentation</h2>
        <form className="row" onSubmit={generateDocs}>
          <input
            name="target"
            list="module-targets"
            aria-label="Documentation scope"
            placeholder="Whole repo or file/folder"
          />
          <datalist id="module-targets">
            {snapshot.modules.map((m) => (
              <option key={m.id}>{m.id}</option>
            ))}
          </datalist>
          <label>
            <input type="checkbox" name="ai" /> AI summary
          </label>
          <button disabled={!!busy} className="primary">
            Generate docs
          </button>
        </form>
        {docs && doc && (
          <>
            <div className="row">
              {docs.documents.map((d, i) => (
                <button key={d.kind} aria-pressed={docIndex === i} onClick={() => setDocIndex(i)}>
                  {d.title}
                </button>
              ))}
            </div>
            <div className="row">
              <button onClick={() => copy(doc.markdown, 'Docs')}>
                {copied === 'Docs' ? 'Copied' : 'Copy Markdown'}
              </button>
              <button onClick={() => save(doc.filename, doc.markdown)}>Download {doc.filename}</button>
              <button disabled={!!busy} onClick={compareDocs}>
                Check for changes
              </button>
              {freshness}
            </div>
            <details>
              <summary>Source links ({doc.citedFiles.length})</summary>
              {doc.citedFiles.map((file) => (
                <button key={file} onClick={() => jump(file)}>
                  {file}
                </button>
              ))}
            </details>
            <pre>{doc.markdown}</pre>
          </>
        )}
      </div>
      {tab === 'Video' && (
        <>
          <h2>Repository explainer</h2>
          <p>
            Generate a one-minute video with captions in landscape and portrait. Narration sends the scene
            text, including file paths, to the configured speech service.
          </p>
          <div className="row">
            <button disabled={!!busy} className="primary" onClick={() => render(false)}>
              Create narrated video
            </button>
            <button disabled={!!busy} onClick={() => render(true)}>
              Silent video
            </button>
            <a href="/videos">Public gallery</a>
          </div>
          {videos.map((video) => (
            <article key={video.id}>
              <Player video={video} />
            </article>
          ))}
        </>
      )}
    </section>
  );
}
