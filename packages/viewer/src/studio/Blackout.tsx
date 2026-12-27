import { useEffect, useMemo, useState, type CSSProperties } from 'react';
import {
  Activity,
  ArrowRight,
  Crosshair,
  Download,
  Link,
  Pause,
  Play,
  RotateCcw,
  ScanSearch,
  Shield,
  Zap,
} from 'lucide-react';
import type {
  BlackoutReport,
  BlackoutRequest,
  Diagnosis,
  Simulation,
  WaveNode,
} from '../../../repolab/src/blackout';
import type { SelectedLocation, SnapshotGraph } from '../types';
import { endpoint, request, save, studio } from './api';

type Mode = BlackoutRequest['mode'];
type Query<M extends Mode> = Extract<BlackoutRequest, { mode: M }>;
type SelectFile = (location: SelectedLocation) => void;
type Result = BlackoutReport & { brief: string };
type Props = {
  snapshot: SnapshotGraph;
  active: boolean;
  onSelect: SelectFile;
  copy: (value: string, label: string) => Promise<void>;
  copied: string | null;
};

const basename = (path: string) => path.split('/').pop();
function FilePicker({
  label,
  value,
  options,
  change,
  placeholder,
}: {
  label: string;
  value: string;
  options: string[];
  change: (value: string) => void;
  placeholder?: string;
}) {
  return (
    <label className="bo-field">
      {label}
      <select aria-label={label} value={value} onChange={(e) => change(e.target.value)}>
        {placeholder && <option value="">{placeholder}</option>}
        {options.map((file) => (
          <option key={file} value={file}>
            {file}
          </option>
        ))}
      </select>
    </label>
  );
}

function Wave({
  simulation,
  onSelect,
  active,
}: {
  simulation: Simulation;
  onSelect: SelectFile;
  active: boolean;
}) {
  const { wave, origin, saved } = simulation;
  const byFile = useMemo(() => new Map(wave.map((node) => [node.file, node])), [wave]);
  const layers = useMemo(() => {
    const groups: WaveNode[][] = [];
    for (const node of wave) (groups[node.hop] ??= []).push(node);
    return groups;
  }, [wave]);
  const last = layers.length - 1;
  const [hop, setHop] = useState(last);
  const [playing, setPlaying] = useState(false);
  const [focus, setFocus] = useState(wave[wave.length - 1].file);
  const selected = byFile.get(focus)!;
  const chain = [selected];
  while (chain.at(-1)?.via) chain.push(byFile.get(chain.at(-1)!.via!)!);
  const start = Math.max(0, hop - 3);
  const shown = layers.slice(start, hop + 1);
  const height = Math.max(...shown.map((nodes) => Math.min(nodes.length, 5))) * 54 + 26;
  const width = Math.max(2, shown.length) * 168;
  const positions = new Map<string, { x: number; y: number }>();
  shown.forEach((nodes, i) => {
    const inChain = chain.find((n) => n.hop === i + start);
    const visible = nodes.slice(0, 5);
    if (inChain && !visible.includes(inChain)) visible[4] = inChain;
    visible.forEach((node, j) =>
      positions.set(node.file, {
        x: ((i + 0.5) * width) / shown.length,
        y: height / 2 + (j - (visible.length - 1) / 2) * 54,
      }),
    );
  });
  function scrub(to: number) {
    setHop(to);
    setFocus(layers[to][0].file);
  }
  useEffect(() => {
    if (!playing || !active) return;
    if (hop === last) {
      setPlaying(false);
      return;
    }
    const timeout = setTimeout(() => scrub(hop + 1), 800);
    return () => clearTimeout(timeout);
  }, [playing, active, hop, last]);
  function inspect(node: WaveNode) {
    setPlaying(false);
    setFocus(node.file);
    if (node.hop > hop || node.hop < start) setHop(node.hop);
    onSelect({ file: node.file, snapshotSide: 'head', span: node.span });
  }
  return (
    <>
      <div className="bo-metrics" aria-live="polite">
        <div>
          <strong>{wave.length - 1}</strong>affected consumers
        </div>
        <div>
          <strong>{wave.filter((n) => n.entry).length}</strong>entry candidates
        </div>
        <div>
          <strong>{last}</strong>max import hops
        </div>
        <div>
          <strong>{saved.length}</strong>protected files
        </div>
      </div>
      {saved.length > 0 && (
        <div className="bo-protected">
          <Shield size={15} /> Fallback protects {saved.length} {saved.length === 1 ? 'file' : 'files'},
          including the fallback itself.
          <details>
            <summary>See protected files</summary>
            {saved.map((file) => (
              <button key={file} onClick={() => onSelect({ file, snapshotSide: 'head' })}>
                {file}
              </button>
            ))}
          </details>
        </div>
      )}
      <div className="bo-chart">
        <div className="bo-chart-top">
          <strong>
            <Activity size={16} /> Failure propagation
          </strong>
          <small>
            Hops {start}–{hop} of {last}
          </small>
        </div>
        <div className="bo-viewport">
          <div className="bo-map" style={{ minWidth: width, height: height + 28 }}>
            <svg viewBox={'0 0 ' + width + ' ' + height} preserveAspectRatio="none" aria-hidden="true">
              {[...positions].map(([file, { x, y }]) => {
                const node = byFile.get(file)!;
                const from = node.via && positions.get(node.via);
                if (!from) return null;
                const mid = (from.x + x) / 2;
                return (
                  <path
                    key={file}
                    className={chain.includes(node) ? 'live' : ''}
                    d={['M', from.x, from.y, 'C', mid, from.y, mid, y, x, y].join(' ')}
                  />
                );
              })}
            </svg>
            {[...positions].map(([file, { x, y }]) => {
              const node = byFile.get(file)!;
              return (
                <button
                  key={file}
                  title={file}
                  aria-label={'Trace ' + file}
                  aria-pressed={focus === file}
                  className={'bo-node ' + (file === origin ? 'origin' : 'hit')}
                  style={
                    {
                      left: (x / width) * 100 + '%',
                      top: y + 28,
                      '--delay': Math.min(node.hop - start, 3) * 100 + 'ms',
                    } as CSSProperties
                  }
                  onClick={() => inspect(node)}
                >
                  <i />
                  <span>{basename(file)}</span>
                </button>
              );
            })}
            {shown.map((nodes, i) => (
              <small className="bo-col" style={{ left: ((i + 0.5) / shown.length) * 100 + '%' }} key={i}>
                {i + start === 0 ? 'Origin' : 'Hop ' + (start + i)}
                {nodes.length > 5 ? ' · 5 of ' + nodes.length : ''}
              </small>
            ))}
          </div>
        </div>
        {last > 0 && (
          <div className="bo-play">
            <button
              onClick={() => {
                if (!playing && hop === last) scrub(0);
                setPlaying(!playing);
              }}
            >
              {playing ? <Pause size={13} /> : <Play size={13} />}
              {playing ? 'Pause' : 'Replay'}
            </button>
            <input
              aria-label="Propagation hop"
              type="range"
              min={0}
              max={last}
              value={hop}
              onChange={(e) => {
                setPlaying(false);
                scrub(Number(e.target.value));
              }}
            />
            <button
              onClick={() => {
                setPlaying(false);
                scrub(last);
              }}
            >
              End
            </button>
          </div>
        )}
      </div>
      <FilePicker
        label="Trace any affected file"
        value={focus}
        options={wave.map((n) => n.file)}
        change={(file) => inspect(byFile.get(file)!)}
      />
      <div className="bo-trace">
        <small>Import path to the origin · Select a step to open its source</small>
        <div>
          {chain.map((node) => (
            <span key={node.file}>
              <button title={node.kind ?? node.file} onClick={() => inspect(node)}>
                {node.file}
                {node.span ? ' · L' + node.span.startLine : ''}
              </button>
              {node.via && <ArrowRight size={14} />}
            </span>
          ))}
        </div>
        {last === 0 && <small>No other file reaches this origin in the current model.</small>}
      </div>
    </>
  );
}

function CaseFiles({
  diagnosis,
  mode,
  remove,
}: {
  diagnosis: Diagnosis;
  mode: Mode;
  remove: (file: string) => void;
}) {
  return (
    <div className="bo-observations">
      {(['affected', 'clear'] as const).map((status) => (
        <div key={status}>
          <strong>
            {status === 'affected' ? 'Affected' : 'Clear'} · {diagnosis[status].length}
          </strong>
          {diagnosis[status].map((file) =>
            mode === 'solve' ? (
              <button key={file} aria-label={'Remove ' + file} onClick={() => remove(file)}>
                {file} ×
              </button>
            ) : (
              <span key={file}>{file}</span>
            ),
          )}
        </div>
      ))}
    </div>
  );
}

function initialCase() {
  const hash = new URLSearchParams(location.hash.slice(1));
  const code = hash.get('case');
  const challenge = code !== null && /^\d{1,10}$/.test(code) && Number(code) <= 4294967295;
  return { challenge, seed: challenge ? Number(code) : 27, origin: hash.get('origin') || undefined };
}

export function Blackout({ snapshot, active, onSelect, copy, copied }: Props) {
  const [initial] = useState(initialCase);
  const [mode, setMode] = useState<Mode>(initial.challenge ? 'drill' : 'simulate');
  const [sim, setSim] = useState<Query<'simulate'>>({ mode: 'simulate', origin: initial.origin });
  const [solve, setSolve] = useState<Query<'solve'>>({ mode: 'solve', affected: [], clear: [] });
  const [drill, setDrill] = useState<Query<'drill'>>({ mode: 'drill', seed: initial.seed, probes: [] });
  const [guesses, setGuesses] = useState(0);
  const [testFile, setTestFile] = useState('');
  const [pick, setPick] = useState('');
  const [loaded, setLoaded] = useState<{ query: BlackoutRequest; result?: Result; error?: string }>();
  const limited = snapshot.modules.length > 2000 || snapshot.edges.length > 20000 || !snapshot.modules.length;
  const files = useMemo(() => snapshot.modules.map((m) => m.id).sort(), [snapshot]);
  const query = mode === 'simulate' ? sim : mode === 'drill' ? drill : solve;
  const waiting = mode === 'solve' && !solve.affected.length;
  const ready = loaded?.query === query;
  const result = ready ? loaded?.result : undefined;
  const error = ready ? loaded?.error : undefined;
  useEffect(() => {
    if (!active || limited || waiting || ready) return;
    const controller = new AbortController();
    request<Result>(endpoint + 'blackout', query, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setLoaded({ query, result: data });
      })
      .catch((err: Error) => {
        if (!controller.signal.aborted) setLoaded({ query, error: err.message });
      });
    return () => controller.abort();
  }, [query, active, limited, waiting, ready]);
  const diagnosis = result?.diagnosis;
  const simulation = result?.simulation;
  const mystery = mode === 'drill';
  const solved = mystery && Boolean(simulation);
  const observed = new Set([...(diagnosis?.affected || []), ...(diagnosis?.clear || [])]);
  const available = files.filter((f) => !observed.has(f));
  const test = available.includes(testFile) ? testFile : available[0] || '';
  const candidate = diagnosis?.candidates.includes(pick) ? pick : diagnosis?.candidates[0] || '';
  const next = diagnosis?.nextProbe;
  const busy = !ready && !waiting;
  const full = mystery ? (drill.probes?.length ?? 0) >= 64 : observed.size >= 64;
  function observe(file: string, affected: boolean) {
    setTestFile('');
    if (mystery) {
      setDrill({ mode: 'drill', seed: drill.seed, probes: [...(drill.probes || []), file] });
    } else {
      setSolve({
        mode: 'solve',
        affected: [...solve.affected, ...(affected ? [file] : [])],
        clear: [...(solve.clear || []), ...(affected ? [] : [file])],
      });
    }
  }
  function resetDrill(seed: number) {
    setDrill({ mode: 'drill', seed, probes: [] });
    setGuesses(0);
    setTestFile('');
    setPick('');
  }
  function remove(file: string) {
    const affected = solve.affected.filter((f) => f !== file);
    setSolve({
      mode: 'solve',
      affected,
      clear: affected.length ? solve.clear?.filter((f) => f !== file) : [],
    });
  }
  return (
    <section className="studio tool-body blackout" aria-label="RepoLab Blackout">
      <div className="bo-head">
        <h2>
          <Zap size={24} /> Blackout
        </h2>
        <div className="row">
          <button aria-pressed={mode === 'simulate'} onClick={() => setMode('simulate')}>
            <Activity size={15} />
            Simulate
          </button>
          <button aria-pressed={mode === 'solve'} onClick={() => setMode('solve')}>
            <ScanSearch size={15} />
            Diagnose
          </button>
          <button aria-pressed={mystery} onClick={() => setMode('drill')}>
            <Crosshair size={15} />
            Mystery
          </button>
        </div>
      </div>
      <p className="bo-intro">
        {mode === 'simulate'
          ? 'Fail one file. Add a fallback to see which consumers still depend on it through other paths.'
          : mystery
            ? 'One file has failed. Probe other files to narrow the suspects, then guess the origin.'
            : 'Mark affected and clear files to find a single origin consistent with those observations.'}
      </p>
      <small>
        Static simulation · Affected files include the origin and every file that imports it directly or
        indirectly. No code runs.
      </small>
      {limited ? (
        <p role="alert">Blackout needs 1 to 2,000 analyzed files and at most 20,000 dependencies.</p>
      ) : (
        <>
          {result?.incomplete && (
            <p role="alert">
              Analysis is incomplete. Unresolved imports or missing files can change these results.
            </p>
          )}
          {mystery && (
            <div className="bo-drill-top row">
              <strong>Case #{drill.seed}</strong>
              <small>
                {drill.probes?.length} {drill.probes?.length === 1 ? 'probe' : 'probes'} · {guesses}{' '}
                {guesses === 1 ? 'guess' : 'guesses'}
              </small>
              <button onClick={() => resetDrill((drill.seed + 1) >>> 0)}>New case</button>
              <button onClick={() => resetDrill(drill.seed)}>
                <RotateCcw size={13} />
                Restart
              </button>
              {studio?.visibility === 'public' && (
                <button
                  onClick={() =>
                    void copy(
                      location.origin + endpoint + 'view#tab=Blackout&case=' + drill.seed,
                      'Case copied',
                    )
                  }
                >
                  <Link size={13} />
                  {copied === 'Case copied' ? 'Case copied' : 'Copy challenge link'}
                </button>
              )}
            </div>
          )}
          {error && (
            <p role="alert">
              {error}{' '}
              <button
                onClick={() => {
                  setSim({ mode: 'simulate' });
                  setMode('simulate');
                  setLoaded(undefined);
                }}
              >
                Reset simulation
              </button>
            </p>
          )}
          {busy && <p role="status">Tracing dependencies…</p>}
          {mode === 'simulate' && simulation && (
            <div className="bo-fields">
              <FilePicker
                label="Failed file"
                value={simulation.origin}
                options={files}
                change={(origin) => setSim({ mode: 'simulate', origin })}
              />
              <FilePicker
                label="Fallback at"
                value={simulation.shield ?? ''}
                options={[...simulation.wave.slice(1).map((n) => n.file), ...simulation.saved].sort()}
                change={(shield) =>
                  setSim({ mode: 'simulate', origin: simulation.origin, shield: shield || undefined })
                }
                placeholder="No fallback"
              />
            </div>
          )}
          {mode === 'simulate' && simulation && result && result.fallbacks.length > 0 && (
            <details className="bo-options">
              <summary>
                Compare fallbacks · {basename(result.fallbacks[0].file)} protects{' '}
                {result.fallbacks[0].savedFiles} {result.fallbacks[0].savedFiles === 1 ? 'file' : 'files'}
              </summary>
              <p>
                Each fallback is tested on its own. Options are ranked by entry points protected, then total
                files protected. Review the import before choosing a design.
              </p>
              {result.fallbacks.map((option) => (
                <div key={option.file} className="row">
                  <button
                    onClick={() => onSelect({ file: option.file, snapshotSide: 'head', span: option.span })}
                  >
                    {option.file}
                    {option.span ? ' · L' + option.span.startLine : ''}
                  </button>
                  <small>
                    {option.savedEntries} {option.savedEntries === 1 ? 'entry' : 'entries'} ·{' '}
                    {option.savedFiles} {option.savedFiles === 1 ? 'file' : 'files'}
                  </small>
                  <button
                    aria-pressed={simulation.shield === option.file}
                    aria-label={'Try fallback at ' + option.file}
                    onClick={() =>
                      setSim({
                        mode: 'simulate',
                        origin: simulation.origin,
                        shield: simulation.shield === option.file ? undefined : option.file,
                      })
                    }
                  >
                    {simulation.shield === option.file ? 'Remove fallback' : 'Try fallback'}
                  </button>
                </div>
              ))}
            </details>
          )}
          {(diagnosis || waiting) && (
            <>
              {diagnosis && <CaseFiles diagnosis={diagnosis} mode={mode} remove={remove} />}
              {!solved && (
                <div className="row bo-toggle">
                  {available.length > 0 && !full && (
                    <>
                      <FilePicker
                        label={mystery ? 'Choose a file to probe' : 'Add an observation'}
                        options={available}
                        value={test}
                        change={setTestFile}
                      />
                      <button onClick={() => observe(test, true)}>
                        {mystery ? 'Probe file' : 'Mark affected'}
                      </button>
                      {!mystery && (
                        <button disabled={waiting} onClick={() => observe(test, false)}>
                          Mark clear
                        </button>
                      )}
                    </>
                  )}
                  {full && <small>Observation limit reached.</small>}
                  {!mystery && !waiting && (
                    <button onClick={() => setSolve({ mode: 'solve', affected: [], clear: [] })}>
                      Clear all
                    </button>
                  )}
                </div>
              )}
              {diagnosis && (
                <div className="bo-solve" aria-live="polite">
                  {solved && simulation ? (
                    <>
                      <h3>
                        {result?.verdict === 'revealed'
                          ? 'Answer revealed'
                          : result?.verdict === 'equivalent'
                            ? 'Equivalent origin found'
                            : 'Case solved'}
                      </h3>
                      <p>
                        The hidden file was <strong>{simulation.origin}</strong>.{' '}
                        {result?.verdict === 'equivalent'
                          ? 'Your guess is in the same dependency cycle. Every probe gives identical results.'
                          : ''}
                      </p>
                      <button
                        onClick={() => {
                          setSim({ mode: 'simulate', origin: simulation.origin });
                          setMode('simulate');
                        }}
                      >
                        Test a fallback <ArrowRight size={13} />
                      </button>
                    </>
                  ) : (
                    <>
                      <h3>
                        {diagnosis.candidates.length} matching{' '}
                        {diagnosis.candidates.length === 1 ? 'origin' : 'origins'}
                      </h3>
                      {result?.verdict === 'miss' && (
                        <p role="status">That guess missed. Try another probe.</p>
                      )}
                      {next && !full && (
                        <div className="bo-next">
                          <span>
                            Best next check · <strong>{next.file}</strong>
                          </span>
                          <small>
                            Leaves {next.ifAffected} if affected, {next.ifClear} if clear. This check
                            minimizes the larger group.
                          </small>
                          <div className="bo-split">
                            <i
                              style={{ width: (next.ifAffected / diagnosis.candidates.length) * 100 + '%' }}
                            />
                          </div>
                          <div className="row">
                            <button className="primary" onClick={() => observe(next.file, true)}>
                              {mystery ? 'Probe suggested file' : 'It’s affected'}
                            </button>
                            {!mystery && (
                              <button onClick={() => observe(next.file, false)}>It’s clear</button>
                            )}
                          </div>
                        </div>
                      )}
                      {!next && diagnosis.candidates.length > 1 && (
                        <p>These files share a cycle. No file probe can separate them in this model.</p>
                      )}
                      {!diagnosis.candidates.length && (
                        <p>
                          No single origin matches. Recheck your observations, missing imports or the
                          possibility of multiple failures.
                        </p>
                      )}
                      {diagnosis.candidates.length > 0 && (
                        <div className="bo-toggle row">
                          <FilePicker
                            label={mystery ? 'Your suspect' : 'Preview an origin'}
                            value={mystery ? candidate : simulation?.origin || ''}
                            options={diagnosis.candidates}
                            change={(file) =>
                              mystery ? setPick(file) : setSolve({ ...solve, inspect: file })
                            }
                          />
                          {mystery && (
                            <button
                              className="primary"
                              onClick={() => {
                                setGuesses(guesses + 1);
                                setDrill({ ...drill, guess: candidate });
                              }}
                            >
                              Guess origin
                            </button>
                          )}
                          {mystery && (
                            <button onClick={() => setDrill({ ...drill, reveal: true })}>
                              Reveal answer
                            </button>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>
              )}
            </>
          )}
          {simulation && (
            <>
              <Wave simulation={simulation} active={active} onSelect={onSelect} />
              {mode === 'simulate' && simulation.wave.length > 1 && !simulation.shield && (
                <button
                  onClick={() => {
                    const entries = simulation.wave.slice(1).filter((n) => n.entry);
                    const symptoms = (entries.length ? entries : simulation.wave.slice(1))
                      .slice(-2)
                      .map((n) => n.file);
                    setSolve({ mode: 'solve', affected: symptoms, clear: [] });
                    setMode('solve');
                  }}
                >
                  Diagnose these symptoms <ArrowRight size={14} />
                </button>
              )}
            </>
          )}
          {result && (
            <div className="row bo-download">
              <button onClick={() => save('repolab-blackout.md', result.brief)}>
                <Download size={14} />
                Download findings
              </button>
              <button onClick={() => save('repolab-blackout.json', JSON.stringify(result, null, 2))}>
                Export JSON
              </button>
            </div>
          )}
          <details>
            <summary>How Blackout works</summary>
            <p>
              One failed file affects every consumer that can reach it through a non-type import. A fallback
              blocks propagation at that file. Another import can bypass it. Hops measure import distance. The
              diagram shows one shortest path per displayed file and up to five files per hop. The file picker
              and export include the full wave.
            </p>
            <p>
              Entry candidates are import roots and detected routes or pages. External systems, conditional
              execution, existing error handling and missing imports can change real outcomes. Verify with
              tests and runtime observations.
            </p>
            <p>
              Diagnosis checks this one-file model. A clear observation rules out every origin reachable from
              it. Mystery uses a repeatable case on this snapshot. Challenge links start the same case with no
              guesses or probes.
            </p>
          </details>
        </>
      )}
    </section>
  );
}
