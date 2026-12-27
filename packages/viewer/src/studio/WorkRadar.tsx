import { useRef, useState } from 'react';
import { Download, Plus, Radio, Upload, Users, X } from 'lucide-react';
import type {
  PairKind,
  RadarBoard,
  RadarPath,
  RadarResponse,
  WorkTask,
} from '../../../repolab/src/work-radar';
import type { SelectedLocation, SnapshotGraph } from '../types';
import { endpoint, request, save } from './api';

const labels: Record<PairKind, string> = {
  shared_file: 'Shared edit',
  dependency_handoff: 'Dependency handoff',
  shared_entry_point: 'Shared entry point',
  shared_consumer: 'Shared consumer',
  no_modeled_overlap: 'None found',
  unknown: 'Unknown',
};
function EvidencePath({
  path,
  name,
  onSelect,
}: {
  path: RadarPath;
  name: string;
  onSelect: (loc: SelectedLocation) => void;
}) {
  return (
    <div className="radar-path">
      <small>Path to {name}</small>
      <div>
        {path.files.map((file, i) => (
          <span key={file}>
            <button onClick={() => onSelect({ file, span: path.steps[i]?.span, snapshotSide: 'head' })}>
              {file}
              {path.steps[i]?.span ? ' · L' + path.steps[i].span!.startLine : ''}
            </button>
            {i < path.files.length - 1 && <span title={path.steps[i]?.snippet || ''}>→</span>}
          </span>
        ))}
        {path.truncated && <small>Path display truncated after 64 files.</small>}
      </div>
    </div>
  );
}

export function WorkRadar({
  snapshot,
  onSelect,
}: {
  snapshot: SnapshotGraph;
  onSelect: (loc: SelectedLocation) => void;
}) {
  const [tasks, setTasks] = useState<WorkTask[]>([
    { id: 'task1', name: 'Feature A', objective: '', files: [] },
    { id: 'task2', name: 'Feature B', objective: '', files: [] },
  ]);
  const [types, setTypes] = useState(false);
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState<RadarResponse>();
  const [pairIndex, setPairIndex] = useState(0);
  const [taskId, setTaskId] = useState('');
  const [preview, setPreview] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const limited = snapshot.modules.length > 2000 || snapshot.edges.length > 20000;
  const files = snapshot.modules
    .filter((m) => m.id.toLowerCase().includes(filter.toLowerCase()))
    .slice(0, 300);
  function resetResult() {
    setResult(undefined);
    setError('');
  }
  function update(id: string, patch: Partial<WorkTask>) {
    resetResult();
    setTasks((current) => current.map((task) => (task.id === id ? { ...task, ...patch } : task)));
  }
  function addTask() {
    let i = 1;
    while (tasks.some((task) => task.id === 'task' + i)) i++;
    resetResult();
    setTasks([...tasks, { id: 'task' + i, name: 'Task ' + i, objective: '', files: [] }]);
  }
  function example() {
    const edges = snapshot.edges.filter((e) => types || !e.isTypeOnly);
    const target = snapshot.modules.find(
      (m) => new Set(edges.filter((e) => e.to === m.id).map((e) => e.from)).size >= 2,
    );
    const callers = target && [...new Set(edges.filter((e) => e.to === target.id).map((e) => e.from))].sort();
    if (!target || !callers || callers.length < 2) {
      setError(
        'The three-task example needs a module with two callers. Choose task files manually for this repository.',
      );
      return;
    }
    resetResult();
    setTasks([
      {
        id: 'task1',
        name: 'Update first caller',
        objective: 'Change the first caller while keeping its dependency contract compatible.',
        files: [callers[0]],
      },
      {
        id: 'task2',
        name: 'Update second caller',
        objective: 'Change the second caller and review behavior at its entry point.',
        files: [callers[1]],
      },
      {
        id: 'task3',
        name: 'Refactor shared module',
        objective: 'Refactor the shared module and coordinate its interface with both callers.',
        files: [target.id],
      },
    ]);
  }
  async function analyze(board?: RadarBoard) {
    setBusy(true);
    setError('');
    try {
      const data = await request<RadarResponse>(
        endpoint + 'work-radar',
        board ? { board } : { tasks, includeTypeOnly: types },
      );
      setResult(data);
      setPairIndex(0);
      setTaskId(data.tasks[0]?.task.id || '');
      setPreview(false);
      if (board) {
        setTasks(data.request.tasks);
        setTypes(Boolean(data.request.includeTypeOnly));
      }
    } catch (err) {
      setResult(undefined);
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const taskName = (id: string) => result?.request.tasks.find((task) => task.id === id)?.name ?? id;
  const selected = result?.pairs[pairIndex];
  const handoff = result?.handoffs.find((item) => item.taskId === taskId);
  const impact = result?.tasks.find((item) => item.task.id === taskId);
  const warnings =
    result?.pairs.filter((pair) => pair.kind !== 'no_modeled_overlap' && pair.kind !== 'unknown').length || 0;
  return (
    <section className="studio tool-body work-radar" aria-label="Parallel Work Radar">
      <div className="radar-heading">
        <div>
          <h2><Radio size={22} /> Work Radar</h2>
          <p>Choose the files each task will edit to find shared dependencies and potential conflicts.</p>
        </div>
        <span className="radar-local">No AI key needed</span>
      </div>
      <div className="row">
        <button disabled={busy} onClick={example}>
          <Users size={15} /> Try three tasks
        </button>
        <button disabled={busy} onClick={() => fileInput.current?.click()}>
          <Upload size={14} /> Import task board
        </button>
        <input
          hidden
          type="file"
          ref={fileInput}
          accept=".json,application/json"
          aria-label="Import radar board"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            if (file.size > 256 * 1024) {
              setError('Task boards must be smaller than 256 KB.');
              return;
            }
            try {
              await analyze(JSON.parse(await file.text()));
            } catch {
              setError('Choose a valid JSON task board.');
            }
          }}
        />
      </div>
      <fieldset disabled={busy} className="radar-editor">
        <div className="row">
          <h3>
            Planned work <small>{tasks.length} / 12</small>
          </h3>
          <button disabled={tasks.length >= 12} onClick={addTask}>
            <Plus size={14} /> Add task
          </button>
        </div>
        <div className="radar-options">
          <label>
            Find edit files
            <input
              type="search"
              aria-label="Find task files"
              placeholder="Filter by file path"
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
            />
          </label>
          <label className="radar-check">
            <input
              type="checkbox"
              checked={types}
              onChange={(e) => {
                resetResult();
                setTypes(e.target.checked);
              }}
            />{' '}
            Include type-only dependencies
          </label>
        </div>
        <div className="radar-task-grid">
          {tasks.map((task, i) => (
            <article key={task.id}>
              <div className="row">
                <span className="radar-task-number">{String(i + 1).padStart(2, '0')}</span>
                <label>
                  Task name
                  <input
                    value={task.name}
                    maxLength={80}
                    aria-label={'Task ' + (i + 1) + ' name'}
                    onChange={(e) => update(task.id, { name: e.target.value })}
                  />
                </label>
                <button
                  aria-label={'Remove task ' + (i + 1)}
                  disabled={tasks.length <= 1}
                  onClick={() => {
                    resetResult();
                    setTasks(tasks.filter((t) => t.id !== task.id));
                  }}
                >
                  <X size={14} />
                </button>
              </div>
              <label>
                Objective
                <textarea
                  rows={2}
                  maxLength={4000}
                  value={task.objective || ''}
                  aria-label={'Task ' + (i + 1) + ' objective'}
                  onChange={(e) => update(task.id, { objective: e.target.value })}
                />
              </label>
              <details>
                <summary>Choose edit files · {task.files.length} / 12</summary>
                <div className="radar-file-list">
                  {files.map((m) => (
                    <label key={m.id}>
                      <input
                        type="checkbox"
                        checked={task.files.includes(m.id)}
                        aria-label={task.name + ' edit ' + m.id}
                        disabled={!task.files.includes(m.id) && task.files.length >= 12}
                        onChange={(e) =>
                          update(task.id, {
                            files: e.target.checked
                              ? [...task.files, m.id]
                              : task.files.filter((file) => file !== m.id),
                          })
                        }
                      />
                      {m.id}
                    </label>
                  ))}
                  {files.length < snapshot.modules.length && (
                    <small>Showing up to 300 matching files. Refine the file filter for more.</small>
                  )}
                </div>
              </details>
              <div className="radar-scope">
                {task.files.map((file) => (
                  <button
                    key={file}
                    title="Remove from edit scope"
                    onClick={() => update(task.id, { files: task.files.filter((f) => f !== file) })}
                  >
                    {file}
                    <X size={12} />
                  </button>
                ))}
                {!task.files.length && <small>Select the files this task plans to edit.</small>}
              </div>
            </article>
          ))}
        </div>
      </fieldset>
      <div className="row">
        <button
          className="primary"
          disabled={busy || limited || tasks.some((task) => !task.files.length || !task.name.trim())}
          onClick={() => void analyze()}
        >
          <Radio size={16} />
          {busy ? 'Mapping coordination…' : 'Scan planned work'}
        </button>
        <small>Reads the pinned dependency graph. Tasks and agents are not executed.</small>
      </div>
      {limited && (
        <p role="alert">Work Radar supports snapshots with up to 2,000 files and 20,000 dependencies.</p>
      )}
      {error && <p role="alert">{error}</p>}
      {result && (
        <>
          <div className="radar-stats">
            <div>
              <strong>{result.tasks.length}</strong> planned tasks
            </div>
            <div>
              <strong>{warnings}</strong> coordination pairs
            </div>
            <div>
              <strong>{result.batches.length}</strong> suggested batches
            </div>
            <div>
              <strong>{result.pairs.filter((pair) => pair.kind === 'unknown').length}</strong> inconclusive
              pairs
            </div>
          </div>
          <div className="row">
            <h3>Where the work meets</h3>
            <button onClick={() => save('repolab-task-board.json', JSON.stringify(result.board, null, 2))}>
              Save board
            </button>
            <button onClick={() => save('repolab-coordination.md', result.summary)}>
              <Download size={14} /> Coordination brief
            </button>
          </div>
          <p className="radar-hint">
            Select a cell to inspect the reason and source evidence. “None found” applies to this dependency
            model.
          </p>
          <div className="radar-matrix-wrap">
            <table className="radar-matrix">
              <caption>
                Snapshot {result.commitId.replace(/^content:/, '').slice(0, 12)} · {result.completeness}{' '}
                analysis
              </caption>
              <thead>
                <tr>
                  <th>Task</th>
                  {result.request.tasks.map((task) => (
                    <th key={task.id}>{task.name}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.request.tasks.map((a) => (
                  <tr key={a.id}>
                    <th>{a.name}</th>
                    {result.request.tasks.map((b) => {
                      const index = result.pairs.findIndex(
                        (pair) =>
                          (pair.leftId === a.id && pair.rightId === b.id) ||
                          (pair.rightId === a.id && pair.leftId === b.id),
                      );
                      const pair = result.pairs[index];
                      return (
                        <td key={b.id}>
                          {pair ? (
                            <button
                              className={'radar-cell radar-' + pair.kind}
                              aria-pressed={pairIndex === index}
                              aria-label={'Inspect ' + a.name + ' and ' + b.name}
                              onClick={() => setPairIndex(index)}
                            >
                              {labels[pair.kind]}
                            </button>
                          ) : (
                            <span aria-label="Same task">—</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {selected && (
            <article className={'radar-inspection radar-kind-' + selected.kind}>
              <span className="radar-pair-kind">{labels[selected.kind]}</span>
              <h3>
                {taskName(selected.leftId)} <span>×</span> {taskName(selected.rightId)}
              </h3>
              <p>{selected.explanation}</p>
              {!!selected.sharedFiles.length && (
                <div className="row">
                  {selected.sharedFiles.map((file) => (
                    <button key={file} onClick={() => onSelect({ file, snapshotSide: 'head' })}>
                      {file}
                    </button>
                  ))}
                </div>
              )}
              {selected.paths.map((path, i) => (
                <EvidencePath key={i} path={path} name={taskName(path.taskId)} onSelect={onSelect} />
              ))}
              {!!selected.commonConsumerCount && (
                <small>{selected.commonConsumerCount} common consumer(s) in the analyzed graph.</small>
              )}
            </article>
          )}
          <h3>Suggested work batches</h3>
          <p className="radar-hint">
            Tasks with modeled coordination needs are separated. Review these groups with your team before
            working in parallel. Group numbers do not prescribe execution order.
          </p>
          <div className="radar-batches">
            {result.batches.map((ids, i) => (
              <article key={i}>
                <span>Batch {i + 1}</span>
                {ids.map((id) => (
                  <button key={id} aria-pressed={taskId === id} onClick={() => setTaskId(id)}>
                    {taskName(id)}
                  </button>
                ))}
              </article>
            ))}
          </div>
          <div className="row">
            <h3>Task handoff</h3>
            <select aria-label="Task handoff" value={taskId} onChange={(e) => setTaskId(e.target.value)}>
              {result.tasks.map(({ task }) => (
                <option key={task.id} value={task.id}>
                  {task.name}
                </option>
              ))}
            </select>
          </div>
          {handoff && impact && (
            <article className="radar-handoff">
              <h4>{impact.task.name}</h4>
              <p>
                {impact.consumerCount} dependent file(s) · {impact.entryPointCount} entry point candidate(s)
              </p>
              <p>
                The brief includes the declared edit scope, coordination needs and source context for a
                developer or coding assistant.
              </p>
              <div className="row">
                <button onClick={() => save(impact.task.id + '-handoff.md', handoff.markdown)}>
                  <Download size={14} /> Download task brief
                </button>
                <button onClick={() => setPreview(!preview)}>
                  {preview ? 'Hide brief' : 'Preview brief'}
                </button>
                <button
                  onClick={() =>
                    save(impact.task.id + '-context.json', JSON.stringify(handoff.manifest, null, 2))
                  }
                >
                  Context manifest
                </button>
              </div>
              {preview && <pre>{handoff.markdown}</pre>}
              <details>
                <summary>Entry point evidence</summary>
                {impact.entryPaths.map((path, i) => (
                  <EvidencePath key={i} path={path} name={impact.task.name} onSelect={onSelect} />
                ))}
                {!impact.entryPaths.length && (
                  <p>No candidate entry point reaches the edit scope in this graph.</p>
                )}
                {impact.pathsTruncated && <small>Entry witness display is bounded.</small>}
              </details>
            </article>
          )}
          <details className="radar-limits">
            <summary>What this radar can establish</summary>
            {result.notes.map((note) => (
              <p key={note}>{note}</p>
            ))}
          </details>
        </>
      )}
    </section>
  );
}
