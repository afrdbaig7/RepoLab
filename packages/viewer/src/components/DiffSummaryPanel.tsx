import React, { useState } from 'react';
import { AlertTriangle, GitCommit, Plus, Minus, RefreshCw, ShieldAlert, Users, Zap } from 'lucide-react';
import type { DiffReport, RuleFinding, SelectedLocation } from '../types';

interface DiffSummaryPanelProps {
  report: DiffReport;
  onSelectLocation: (loc: SelectedLocation) => void;
}

function isNewUnsuppressed(f: RuleFinding): boolean {
  const disp = f.disposition ?? 'none';
  return f.status === 'new' && disp !== 'baselined' && disp !== 'ignored';
}

export const DiffSummaryPanel: React.FC<DiffSummaryPanelProps> = ({
  report,
  onSelectLocation,
}) => {
  const [showSuppressedAndExisting, setShowSuppressedAndExisting] = useState(false);

  const visibleFindings = showSuppressedAndExisting
    ? report.findings
    : report.findings.filter(isNewUnsuppressed);

  const hiddenCount = report.findings.length - report.findings.filter(isNewUnsuppressed).length;

  return (
    <div className="diff-list-panel" role="region" aria-label="Accessible diff changes and findings">
      {report.policy && (
        <section className="list-section">
          <h3>
            <ShieldAlert size={15} /> Policy &amp; Governance
          </h3>
          <div className="card">
            <div className="card-header">
              <span className="tag-pill">
                {report.policy.enforce
                  ? report.policy.policyPassed
                    ? 'Policy Passed'
                    : `Policy Failed (exit ${report.policy.exitCode})`
                  : 'Report-Only'}
              </span>
              <span className="mono muted-sm">
                Trusted policy rev: {report.policy.policyRevision.slice(0, 7)}
              </span>
              <span className="mono muted-sm">
                Baseline: {report.policy.baselineStatus}
              </span>
            </div>
            {report.policy.baselineNote && (
              <p className="card-desc">{report.policy.baselineNote}</p>
            )}
            {report.policy.proposedPolicyChanges.length > 0 && (
              <div className="policy-edits-box">
                <strong>Proposed Policy Edits on Head (Not Applied to Gate):</strong>
                <ul>
                  {report.policy.proposedPolicyChanges.map((ch, i) => (
                    <li key={i} className="mono">
                      [{ch.changeType}] {ch.file} — {ch.summary}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {report.policy.ignoreEvaluations.length > 0 && (
              <div className="policy-edits-box">
                <strong>Ignore Entries ({report.policy.ignoreEvaluations.length}):</strong>
                <ul>
                  {report.policy.ignoreEvaluations.map((ig) => (
                    <li key={ig.id}>
                      <span className="tag-pill">{ig.status}</span>{' '}
                      <span className="mono">{ig.id}</span> ({ig.ruleId})
                      {ig.expires ? ` · expires ${ig.expires}` : ''} — {ig.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </section>
      )}

      <section className="list-section">
        <div className="section-head-row">
          <h3>
            <AlertTriangle size={15} /> Rule Findings ({visibleFindings.length} shown of {report.findings.length})
          </h3>
          {hiddenCount > 0 && (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => setShowSuppressedAndExisting((v) => !v)}
            >
              {showSuppressedAndExisting
                ? 'Show only new unsuppressed'
                : `Show baselined, existing & ignored (${hiddenCount})`}
            </button>
          )}
        </div>
        {visibleFindings.length === 0 ? (
          <p className="empty-muted">No new unsuppressed rule violations triggered by this comparison.</p>
        ) : (
          <ul className="cards-list">
            {visibleFindings.map((f) => {
              const sevLabel = (f.severity ?? 'blocking') === 'blocking' ? 'Blocking' : 'Worth a look';
              const evLabel = f.evidence ?? 'confirmed';
              const dispLabel = f.disposition ?? 'none';
              return (
                <li key={f.id} className={`card card-${f.status}`}>
                  <div className="card-header">
                    <span className="tag-pill">{f.status}</span>
                    <span className="tag-pill">{sevLabel}</span>
                    <span className="tag-pill">evidence: {evLabel}</span>
                    {dispLabel !== 'none' && <span className="tag-pill">disp: {dispLabel}</span>}
                    <strong className="mono">{f.ruleId}</strong>
                  </div>
                  <p className="card-why">{f.shortWhy}</p>
                  <p className="card-desc">{f.explanation}</p>
                  {f.evidenceNotes && f.evidenceNotes.length > 0 && (
                    <ul className="status-notes">
                      {f.evidenceNotes.map((n, idx) => (
                        <li key={idx}>{n}</li>
                      ))}
                    </ul>
                  )}
                  <div className="card-refs">
                    {f.sourceRefs.map((ref, idx) => (
                      <button
                        key={idx}
                        type="button"
                        className="link-btn mono"
                        onClick={() =>
                          onSelectLocation({
                            file: ref.file,
                            snapshotSide: 'head',
                            span: ref.span,
                          })
                        }
                      >
                        {ref.file}
                        {ref.span ? `:${ref.span.startLine}` : ''}
                      </button>
                    ))}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="list-section">
        <h3>
          <RefreshCw size={15} /> Cycle Groups ({report.cycleDiffs.length})
        </h3>
        {report.cycleDiffs.length === 0 ? (
          <p className="empty-muted">No dependency cycles detected in base or head.</p>
        ) : (
          <ul className="cards-list">
            {report.cycleDiffs.map((cd) => (
              <li key={cd.id} className="card">
                <div className="card-header">
                  <span className="tag-pill">{cd.classification}</span>
                  <span className="mono">{cd.witnessPath.join(' → ')}</span>
                </div>
                <div className="card-refs">
                  {cd.witnessSteps.map((step, idx) => (
                    <button
                      key={idx}
                      type="button"
                      className="link-btn mono"
                      onClick={() =>
                        onSelectLocation({
                          file: step.from,
                          snapshotSide: cd.classification === 'resolved' ? 'base' : 'head',
                          span: step.span,
                        })
                      }
                    >
                      {step.from}
                      {step.span ? `:${step.span.startLine}` : ''} → {step.to}
                    </button>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="list-section">
        <h3>
          <Plus size={15} /> Added Edges ({report.addedEdges.length})
        </h3>
        {report.addedEdges.length === 0 ? (
          <p className="empty-muted">No dependency edges added.</p>
        ) : (
          <ul className="cards-list">
            {report.addedEdges.map((e) => {
              const ev = e.evidence[0];
              return (
                <li key={e.id} className="card">
                  <div className="card-header">
                    <span className="mono">
                      {e.from} → {e.to}
                    </span>
                    {e.isTypeOnly && <span className="tag-pill">type-only</span>}
                  </div>
                  {ev && (
                    <button
                      type="button"
                      className="link-btn mono"
                      onClick={() =>
                        onSelectLocation({
                          file: ev.sourcePath,
                          snapshotSide: 'head',
                          span: ev.span,
                        })
                      }
                    >
                      {ev.sourcePath}:{ev.span.startLine} — {ev.rawSnippet}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="list-section">
        <h3>
          <Minus size={15} /> Removed Edges ({report.removedEdges.length})
        </h3>
        {report.removedEdges.length === 0 ? (
          <p className="empty-muted">No dependency edges removed.</p>
        ) : (
          <ul className="cards-list">
            {report.removedEdges.map((e) => {
              const ev = e.evidence[0];
              return (
                <li key={e.id} className="card">
                  <div className="card-header">
                    <span className="mono">
                      {e.from} → {e.to}
                    </span>
                  </div>
                  {ev && (
                    <button
                      type="button"
                      className="link-btn mono"
                      onClick={() =>
                        onSelectLocation({
                          file: ev.sourcePath,
                          snapshotSide: 'base',
                          span: ev.span,
                        })
                      }
                    >
                      base {ev.sourcePath}:{ev.span.startLine} — {ev.rawSnippet}
                    </button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="list-section">
        <h3>
          <GitCommit size={15} /> Changed Modules ({report.moduleChanges.length})
        </h3>
        {report.moduleChanges.length === 0 ? (
          <p className="empty-muted">No changed modules.</p>
        ) : (
          <ul className="cards-list">
            {report.moduleChanges.map((mc) => (
              <li key={mc.id} className="card">
                <button
                  type="button"
                  className="link-btn mono"
                  onClick={() =>
                    onSelectLocation({
                      file: mc.id,
                      snapshotSide: mc.change === 'removed' ? 'base' : 'head',
                      span: null,
                    })
                  }
                >
                  [{mc.change}] {mc.id}
                </button>
                <span className="muted-sm">
                  {' '}
                  (content: {mc.contentChanged ? 'changed' : 'same'}, edges:{' '}
                  {mc.edgesChanged ? 'changed' : 'same'})
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {report.blastRadius && (
        <section className="list-section">
          <h3>
            <Zap size={15} /> Blast Radius — Potential Static Impact
          </h3>
          <div className="card">
            <p className="card-desc">
              {report.blastRadius.label}. Completeness: <strong>{report.blastRadius.completeness}</strong>{' '}
              (unresolved: {report.blastRadius.unresolvedCount}, dynamic: {report.blastRadius.dynamicCount}
              {report.blastRadius.truncatedAny ? ', truncated at traversal bounds' : ''}).
            </p>
            {report.blastRadius.impacts.map((imp) => (
              <div key={imp.changedModule} className="policy-edits-box">
                <div className="mono">
                  <strong>{imp.changedModule}</strong> <span className="tag-pill">{imp.changeKind}</span>
                  {imp.truncated && <span className="tag-pill">truncated</span>}
                </div>
                {imp.impactedEntryPoints.length === 0 ? (
                  <p className="muted-sm">No reachable entry points found in static import graph.</p>
                ) : (
                  <ul>
                    {imp.impactedEntryPoints.map((hit, hi) => (
                      <li key={hi}>
                        <span className="tag-pill">{hit.snapshot}</span>{' '}
                        <span className="tag-pill">dist {hit.distance}</span>{' '}
                        <button
                          type="button"
                          className="link-btn mono"
                          style={{ display: 'inline' }}
                          onClick={() =>
                            onSelectLocation({
                              file: hit.entryPoint,
                              snapshotSide: hit.snapshot,
                              span: hit.witnessSteps[0]?.span,
                            })
                          }
                        >
                          {hit.entryPoint}
                        </button>{' '}
                        <span className="muted-sm">
                          ({hit.entryPointKind}
                          {hit.declaredOwners.length > 0 ? ` · owners: ${hit.declaredOwners.join(', ')}` : ''})
                        </span>
                        <div className="mono muted-sm">Path: {hit.witnessPath.join(' → ')}</div>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        </section>
      )}

      {report.ownership && (
        <section className="list-section">
          <h3>
            <Users size={15} /> Declared Owners ({report.ownership.sourceFile ?? 'none'})
          </h3>
          <div className="card">
            <ul className="status-notes">
              {report.ownership.coverageNotes.map((n, i) => (
                <li key={i}>{n}</li>
              ))}
            </ul>
          </div>
        </section>
      )}
    </div>
  );
};
