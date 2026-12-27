import { useRef, useState } from 'react';
import { ArrowRight, Download, FlaskConical, Plus, RotateCcw, Upload, X } from 'lucide-react';
import type {
  ChangePlan,
  LabOutcome,
  LabPath,
  LabReport,
  PlanDocument,
} from '../../../repolab/src/change-lab';
import type { SelectedLocation, SnapshotGraph } from '../types';
import { endpoint, request, save } from './api';

type Result = LabReport & { brief: string; document: PlanDocument };
const isolation = (value: LabOutcome) =>
  !value.isolation
    ? 'Choose a boundary'
    : { reachable: 'Still connected', no_path_in_analyzed_graph: 'No modeled path', unknown: 'Inconclusive' }[
        value.isolation.status
      ];

function Witness({
  path,
  jump,
}: {
  path: LabPath;
  jump: (file: string, span?: SelectedLocation['span']) => void;
}) {
  return (
    <div className="lab-witness">
      <div className="lab-path">
        {path.files.map((file, i) => {
          const step = path.steps[i];
          return (
            <span key={file}>
              <button
                title={file}
                onClick={() => jump(file, step?.origin === 'snapshot' ? step.span : undefined)}
              >
                {file}
                {step?.origin === 'snapshot' && step.span ? ' · L' + step.span.startLine : ''}
              </button>
              {step && (
                <span
                  className={step.origin === 'proposed' ? 'lab-proposed' : 'lab-arrow'}
                  title={step.snippet || 'Proposed dependency with no source evidence'}
                >
                  {step.origin === 'proposed' ? 'proposed →' : '→'}
                </span>
              )}
            </span>
          );
        })}
      </div>
      {path.truncated && <small>Path display truncated after 64 files.</small>}
    </div>
  );
}

export function ChangeLab({
  snapshot,
  onSelect,
}: {
  snapshot: SnapshotGraph;
  onSelect: (location: SelectedLocation) => void;
}) {
  const ranked = [...snapshot.modules].sort((a, b) => b.inDegree - a.inDegree || a.id.localeCompare(b.id));
  const [focus, setFocus] = useState(ranked[0]?.id ?? '');
  const [boundary, setBoundary] = useState('');
  const [includeTypes, setIncludeTypes] = useState(false);
  const [plans, setPlans] = useState<ChangePlan[]>([
    { name: 'Plan A', rationale: '', removeEdgeIds: [], addEdges: [] },
  ]);
  const [result, setResult] = useState<Result>();
  const [active, setActive] = useState(-1);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [edgeSearch, setEdgeSearch] = useState('');
  const importRef = useRef<HTMLInputElement>(null);
  const eligible = snapshot.edges.filter((e) => includeTypes || !e.isTypeOnly);
  const visibleEdges = eligible
    .filter((e) => (e.from + ' ' + e.to).toLowerCase().includes(edgeSearch.toLowerCase()))
    .slice(0, 300);
  const limited = snapshot.modules.length > 2000 || snapshot.edges.length > 20000;
  function invalidate() {
    setResult(undefined);
    setError('');
  }
  function update(i: number, patch: Partial<ChangePlan>) {
    invalidate();
    setPlans((current) => current.map((plan, j) => (i === j ? { ...plan, ...patch } : plan)));
  }
  async function analyze(document?: PlanDocument) {
    setBusy(true);
    setError('');
    try {
      const data = await request<Result>(
        endpoint + 'change-lab',
        document
          ? { document }
          : {
              focusFile: focus,
              boundaryFile: boundary || null,
              includeTypeOnly: includeTypes,
              plans,
            },
      );
      setResult(data);
      setActive(-1);
      if (document) {
        setFocus(data.request.focusFile);
        setBoundary(data.request.boundaryFile || '');
        setIncludeTypes(Boolean(data.request.includeTypeOnly));
        setPlans(data.request.plans ?? []);
      }
    } catch (err) {
      setResult(undefined);
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function example() {
    const module = ranked.find((m) =>
      eligible.some(
        (e) => e.from === m.id && !eligible.some((back) => back.from === e.to && back.to === e.from),
      ),
    );
    const edge = eligible.find(
      (e) => e.from === module?.id && !eligible.some((back) => back.from === e.to && back.to === e.from),
    );
    if (!edge) {
      setError('This graph has no suitable one-way dependency for the example. Add a plan manually.');
      return;
    }
    invalidate();
    setFocus(edge.from);
    setBoundary(edge.to);
    setPlans([
      {
        name: 'Decouple boundary',
        rationale:
          'Explore the structural effect of removing this dependency. A source implementation must preserve required behavior.',
        removeEdgeIds: [edge.id],
        addEdges: [],
      },
      {
        name: 'Add a reverse dependency',
        rationale: 'Compare against a connection back to the caller and inspect the cycle this introduces.',
        removeEdgeIds: [],
        addEdges: [{ from: edge.to, to: edge.from }],
      },
    ]);
  }
  function jump(file: string, span?: SelectedLocation['span']) {
    onSelect({ file, span, snapshotSide: 'head' });
  }
  const chosen = result && (active < 0 ? result.baseline : result.plans[active]?.outcome);
  const columns = result
    ? [
        { name: 'Current design', outcome: result.baseline },
        ...result.plans.map((p) => ({ name: p.plan.name, outcome: p.outcome })),
      ]
    : [];
  const selectedPlan = result && active >= 0 ? result.plans[active] : undefined;
  return (
    <section className="studio tool-body change-lab" aria-label="Change Lab">
      <div className="lab-heading">
        <div>
          <h2><FlaskConical size={22} /> Change Lab</h2>
          <p>Compare refactoring plans and see which files, boundaries and cycles would change.</p>
        </div>
        <span className="lab-local">No AI key needed</span>
      </div>
      <div className="row lab-actions">
        <button disabled={busy} onClick={example}>
          <FlaskConical size={15} /> Try two example plans
        </button>
        <button disabled={busy} onClick={() => importRef.current?.click()}>
          <Upload size={15} /> Import plan
        </button>
        <input
          hidden
          ref={importRef}
          type="file"
          accept=".json,application/json"
          aria-label="Import change plan"
          onChange={async (e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            if (file.size > 256 * 1024) {
              setError('Plan files must be smaller than 256 KB.');
              return;
            }
            try {
              await analyze(JSON.parse(await file.text()));
            } catch {
              setError('Choose a valid JSON plan file.');
            }
          }}
        />
      </div>
      <fieldset className="lab-config" disabled={busy}>
        <label>
          File you expect to change
          <select
            aria-label="Change focus file"
            value={focus}
            onChange={(e) => {
              invalidate();
              setFocus(e.target.value);
                if (boundary === e.target.value) setBoundary('');
            }}
          >
            {snapshot.modules.map((m) => (
              <option key={m.id}>{m.id}</option>
            ))}
          </select>
        </label>
        <label>
          File it should be isolated from
          <select
            aria-label="Isolation boundary"
            value={boundary}
            onChange={(e) => {
              invalidate();
              setBoundary(e.target.value);
            }}
          >
            <option value="">Skip isolation check</option>
            {snapshot.modules
              .filter((m) => m.id !== focus)
              .map((m) => (
                <option key={m.id}>{m.id}</option>
              ))}
          </select>
        </label>
        <label className="lab-checkbox">
          <input
            type="checkbox"
            checked={includeTypes}
            onChange={(e) => {
              invalidate();
              setIncludeTypes(e.target.checked);
              if (!e.target.checked)
                setPlans((current) =>
                  current.map((p) => ({
                    ...p,
                    removeEdgeIds: p.removeEdgeIds?.filter(
                      (id) => !snapshot.edges.find((edge) => edge.id === id)?.isTypeOnly,
                    ),
                  })),
                );
            }}
          />
          Include type-only dependencies
        </label>
      </fieldset>
      <div className="row">
        <h3>
          Alternative plans <small>{plans.length} / 4</small>
        </h3>
        <button
          disabled={busy || plans.length >= 4}
          onClick={() => {
            invalidate();
            setPlans([
              ...plans,
              { name: 'Plan ' + String.fromCharCode(65 + plans.length), removeEdgeIds: [], addEdges: [] },
            ]);
          }}
        >
          <Plus size={15} /> Add plan
        </button>
      </div>
      <p className="lab-hint">
        Remove an import connection, propose a new one, or combine both to model moving a responsibility.
      </p>
      <label className="lab-filter">
        Find dependencies to remove
        <input
          type="search"
          aria-label="Find dependencies to remove"
          placeholder="Filter by a source or target path"
          value={edgeSearch}
          onChange={(e) => setEdgeSearch(e.target.value)}
        />
      </label>
      <fieldset className="lab-plans-fieldset" disabled={busy}>
        <div className="lab-plan-grid">
          {plans.map((plan, i) => (
            <article className="lab-plan" key={i}>
              <div className="row">
                <label>
                  Plan name
                  <input
                    aria-label={'Plan ' + (i + 1) + ' name'}
                    maxLength={80}
                    required
                    value={plan.name}
                    onChange={(e) => update(i, { name: e.target.value })}
                  />
                </label>
                <button
                  aria-label={'Remove plan ' + (i + 1)}
                  onClick={() => {
                    invalidate();
                    setPlans(plans.filter((_, j) => j !== i));
                  }}
                >
                  <X size={15} />
                </button>
              </div>
              <label>
                Why consider it?
                <textarea
                  aria-label={'Plan ' + (i + 1) + ' rationale'}
                  maxLength={4000}
                  rows={2}
                  value={plan.rationale || ''}
                  onChange={(e) => update(i, { rationale: e.target.value })}
                />
              </label>
              <label>
                Remove an existing connection
                <select
                  aria-label={'Plan ' + (i + 1) + ' remove dependency'}
                    disabled={(plan.removeEdgeIds?.length || 0) + (plan.addEdges?.length || 0) >= 24}
                  value=""
                  onChange={(e) =>
                    update(i, {
                      removeEdgeIds: [...(plan.removeEdgeIds || []), e.target.value],
                    })
                  }
                >
                  <option value="">Choose a dependency</option>
                  {visibleEdges
                    .filter((edge) => !plan.removeEdgeIds?.includes(edge.id))
                    .map((edge) => (
                      <option key={edge.id} value={edge.id}>
                        {edge.from} → {edge.to}
                      </option>
                    ))}
                </select>
              </label>
              {visibleEdges.length < eligible.length && (
                <small>Showing up to 300 matching dependencies. Refine the filter to find more.</small>
              )}
              {plan.removeEdgeIds?.map((id) => {
                const edge = snapshot.edges.find((e) => e.id === id);
                return (
                  <div className="lab-edit" key={id}>
                    <span>
                      − {edge?.from} → {edge?.to}
                    </span>
                    <button
                      aria-label="Undo removal"
                      onClick={() =>
                        update(i, { removeEdgeIds: plan.removeEdgeIds?.filter((key) => key !== id) })
                      }
                    >
                      <RotateCcw size={13} />
                    </button>
                  </div>
                );
              })}
              {plan.addEdges?.map((edge, j) => (
                <div className="lab-add" key={j}>
                  <label>
                    From
                    <select
                      aria-label={'Plan ' + (i + 1) + ' connection ' + (j + 1) + ' from'}
                      value={edge.from}
                      onChange={(e) =>
                        update(i, {
                          addEdges: plan.addEdges?.map((a, k) =>
                            k === j ? { ...a, from: e.target.value } : a,
                          ),
                        })
                      }
                    >
                      {snapshot.modules.map((m) => (
                        <option key={m.id}>{m.id}</option>
                      ))}
                    </select>
                  </label>
                  <ArrowRight size={14} />
                  <label>
                    To
                    <select
                      aria-label={'Plan ' + (i + 1) + ' connection ' + (j + 1) + ' to'}
                      value={edge.to}
                      onChange={(e) =>
                        update(i, {
                          addEdges: plan.addEdges?.map((a, k) =>
                            k === j ? { ...a, to: e.target.value } : a,
                          ),
                        })
                      }
                    >
                      {snapshot.modules.map((m) => (
                        <option key={m.id}>{m.id}</option>
                      ))}
                    </select>
                  </label>
                  <button
                    aria-label="Remove proposed connection"
                    onClick={() => update(i, { addEdges: plan.addEdges?.filter((_, k) => k !== j) })}
                  >
                    <X size={13} />
                  </button>
                </div>
              ))}
              <button
                disabled={(plan.removeEdgeIds?.length || 0) + (plan.addEdges?.length || 0) >= 24}
                onClick={() =>
                  update(i, {
                    addEdges: [
                      ...(plan.addEdges || []),
                      {
                        from: focus,
                        to: boundary || snapshot.modules.find((m) => m.id !== focus)?.id || focus,
                      },
                    ],
                  })
                }
              >
                <Plus size={14} /> Propose connection
              </button>
            </article>
          ))}
        </div>
      </fieldset>
      <div className="row">
        <button className="primary" disabled={busy || limited || !focus} onClick={() => void analyze()}>
          <FlaskConical size={16} />
          {busy ? 'Comparing…' : 'Compare plans'}
        </button>
        <small>Source files stay unchanged. Results describe the proposed dependency graph.</small>
      </div>
      {limited && (
        <p role="alert">Change Lab supports snapshots with up to 2,000 files and 20,000 dependencies.</p>
      )}
      {error && <p role="alert">{error}</p>}
      {result && (
        <>
          <div className="row lab-result-heading">
            <h3>Design comparison</h3>
            <button onClick={() => save('repolab-change-brief.md', result.brief)}>
              <Download size={14} /> Decision brief
            </button>
            <button
              onClick={() => save('repolab-change-plan.json', JSON.stringify(result.document, null, 2))}
            >
              Save plan
            </button>
            <button onClick={() => save('repolab-change-report.json', JSON.stringify(result, null, 2))}>
              Evidence JSON
            </button>
          </div>
          <div className="lab-table-wrap">
            <table className="lab-comparison">
              <caption>
                Same snapshot · {result.commitId.replace(/^content:/, '').slice(0, 12)} ·{' '}
                {result.completeness} analysis
              </caption>
              <thead>
                <tr>
                  <th>Structural measure</th>
                  {columns.map((c, i) => (
                    <th key={i}>{c.name}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <tr>
                  <th>Files depending on focus</th>
                  {columns.map((c, i) => (
                    <td key={i}>{c.outcome.affectedCount}</td>
                  ))}
                </tr>
                <tr>
                  <th>Entry point candidates</th>
                  {columns.map((c, i) => (
                    <td key={i}>{c.outcome.entryPointCount}</td>
                  ))}
                </tr>
                <tr>
                  <th>Cycle groups</th>
                  {columns.map((c, i) => (
                    <td key={i}>{c.outcome.cycleGroups.length}</td>
                  ))}
                </tr>
                <tr>
                  <th>Isolation boundary</th>
                  {columns.map((c, i) => (
                    <td key={i} className={'isolation-' + c.outcome.isolation?.status}>
                      {isolation(c.outcome)}
                    </td>
                  ))}
                </tr>
                <tr>
                  <th>Dependency edits</th>
                  <td>—</td>
                  {result.plans.map((p, i) => (
                    <td key={i}>{(p.plan.removeEdgeIds?.length || 0) + (p.plan.addEdges?.length || 0)}</td>
                  ))}
                </tr>
              </tbody>
            </table>
          </div>
          <div className="row lab-scenarios" aria-label="Inspect design">
            {columns.map((c, i) => (
              <button key={i} aria-pressed={active === i - 1} onClick={() => setActive(i - 1)}>
                {c.name}
              </button>
            ))}
          </div>
          {selectedPlan && (
            <div className="lab-deltas">
              <div>
                <strong>{selectedPlan.introducedCycleGroups.length}</strong> new or changed cycle groups
              </div>
              <div>
                <strong>{selectedPlan.noLongerAffectedFiles.length}</strong> files no longer depending on
                focus
              </div>
              <div>
                <strong>{selectedPlan.newlyAffectedFiles.length}</strong> newly dependent files
              </div>
            </div>
          )}
          {chosen && (
            <div className="lab-evidence">
              {selectedPlan?.plan.rationale && <p>{selectedPlan.plan.rationale}</p>}
              {!!selectedPlan?.touchedFiles.length && (
                <details>
                  <summary>Files needing dependency edits ({selectedPlan.touchedFiles.length})</summary>
                  {selectedPlan.touchedFiles.map((file) => (
                    <button key={file} onClick={() => jump(file)}>
                      {file}
                    </button>
                  ))}
                </details>
              )}
              {chosen.isolation && (
                <article className="lab-isolation">
                  <h4>Isolation check · {isolation(chosen)}</h4>
                  {chosen.isolation.path ? (
                    <Witness path={chosen.isolation.path} jump={jump} />
                  ) : (
                    <p>
                      {chosen.isolation.status === 'unknown'
                        ? 'No path was found, but incomplete analysis prevents an isolation conclusion.'
                        : 'No dependency path was found from the focus file to the boundary in this model.'}
                    </p>
                  )}
                </article>
              )}
              <h4>Entry points that can reach the focus file</h4>
              {!chosen.entryPoints.length && (
                <p>
                  No baseline entry point candidates reach this file. Inspect cycles and dependent files
                  below.
                </p>
              )}
              {chosen.entryPoints.map((path) => (
                <div key={path.file}>
                  <small>{path.reason}</small>
                  <Witness path={path} jump={jump} />
                </div>
              ))}
              <details>
                <summary>Dependent files ({chosen.affectedCount})</summary>
                {chosen.witnesses.map((path) => (
                  <Witness key={path.file} path={path} jump={jump} />
                ))}
                {chosen.pathsTruncated && (
                  <p>Showing bounded witnesses. Download Evidence JSON for the full affected-file list.</p>
                )}
              </details>
              <details>
                <summary>Cycle groups ({chosen.cycleGroups.length})</summary>
                {chosen.cycleGroups.map((group, i) => (
                  <div className="row" key={i}>
                    {group.map((file) => (
                      <button key={file} onClick={() => jump(file)}>
                        {file}
                      </button>
                    ))}
                  </div>
                ))}
              </details>
            </div>
          )}
          <details className="lab-limits">
            <summary>What this comparison establishes</summary>
            {result.notes.map((note) => (
              <p key={note}>{note}</p>
            ))}
          </details>
        </>
      )}
    </section>
  );
}
