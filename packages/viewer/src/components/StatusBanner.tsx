import React, { useState } from 'react';
import { AlertCircle, CheckCircle2, ChevronDown, ChevronRight } from 'lucide-react';
import type { SnapshotGraph } from '../types';

interface StatusBannerProps {
  completeness: string;
  notes: string[];
  snapshot: SnapshotGraph;
  onJumpToFile: (file: string, line?: number) => void;
}

export const StatusBanner: React.FC<StatusBannerProps> = ({
  completeness,
  notes,
  snapshot,
  onJumpToFile,
}) => {
  const [expanded, setExpanded] = useState(false);

  const isPartial = completeness !== 'complete';
  const issueCount =
    snapshot.unresolved.length +
    snapshot.modules.filter((m) => m.partialParse).length +
    snapshot.excluded.length;

  return (
    <div className={`status-banner ${isPartial ? 'status-partial' : 'status-complete'}`}>
      <div className="status-row">
        <div className="status-summary">
          {isPartial ? (
            <AlertCircle size={15} aria-hidden="true" />
          ) : (
            <CheckCircle2 size={15} aria-hidden="true" />
          )}
          <span>
            Analysis completeness: <strong>{completeness}</strong>
          </span>
          <span className="status-counts">
            · Unresolved/Dynamic: {snapshot.stats.unresolvedCount + snapshot.stats.dynamicCount}
            · Partial parses: {snapshot.stats.partialParseCount}
            · Excluded files: {snapshot.stats.excludedCount}
          </span>
        </div>

        {issueCount > 0 && (
          <button
            type="button"
            className="btn-ghost"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
          >
            {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
            Coverage &amp; Exclusions ({issueCount})
          </button>
        )}
      </div>

      {notes.length > 0 && (
        <ul className="status-notes">
          {notes.map((n, i) => (
            <li key={i}>{n}</li>
          ))}
        </ul>
      )}

      {expanded && (
        <div className="status-details">
          {snapshot.unresolved.length > 0 && (
            <div className="detail-block">
              <h4>Unresolved &amp; Dynamic Imports ({snapshot.unresolved.length})</h4>
              <ul>
                {snapshot.unresolved.map((u, i) => (
                  <li key={i}>
                    <button
                      type="button"
                      className="link-btn mono"
                      onClick={() => onJumpToFile(u.from, u.span.startLine)}
                    >
                      {u.from}:{u.span.startLine}
                    </button>{' '}
                    <span className="tag-pill">{u.status}</span>{' '}
                    <span className="mono">{u.specifier ?? u.rawSnippet}</span>
                    {u.note ? ` — ${u.note}` : ''}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {snapshot.modules.some((m) => m.partialParse) && (
            <div className="detail-block">
              <h4>Partial Syntax Parses</h4>
              <ul>
                {snapshot.modules
                  .filter((m) => m.partialParse)
                  .map((m) => (
                    <li key={m.id}>
                      <button
                        type="button"
                        className="link-btn mono"
                        onClick={() => onJumpToFile(m.id, m.diagnostics[0]?.span?.startLine)}
                      >
                        {m.id}
                      </button>{' '}
                      — {m.diagnostics.map((d) => d.message).join('; ')}
                    </li>
                  ))}
              </ul>
            </div>
          )}

          {snapshot.excluded.length > 0 && (
            <div className="detail-block">
              <h4>Excluded Files ({snapshot.excluded.length})</h4>
              <ul className="excluded-list">
                {snapshot.excluded.slice(0, 100).map((ex, i) => (
                  <li key={i}>
                    <span className="mono">{ex.path}</span>{' '}
                    <span className="tag-pill">{ex.reason}</span>
                    {ex.detail ? ` — ${ex.detail}` : ''}
                  </li>
                ))}
                {snapshot.excluded.length > 100 && (
                  <li>...and {snapshot.excluded.length - 100} more excluded files.</li>
                )}
              </ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
