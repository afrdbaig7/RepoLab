import React, { useEffect, useMemo, useRef } from 'react';
import { ExternalLink, FileCode } from 'lucide-react';
import type { SelectedLocation, SnapshotMeta } from '../types';
import { tokenizeLine } from '../utils/syntaxHighlight';

interface SourceViewerProps {
  location: SelectedLocation | null;
  sources: Record<string, string>;
  snapshotMeta: SnapshotMeta;
}

export const SourceViewer: React.FC<SourceViewerProps> = ({
  location,
  sources,
  snapshotMeta,
}) => {
  const highlightRef = useRef<HTMLDivElement | null>(null);

  const sourceKey = location ? `${snapshotMeta.commitId}:${location.file}` : '';
  const fallbackSource = location ? sources[sourceKey] : undefined;

  const lines = useMemo(() => {
    if (fallbackSource === undefined) return [];
    return fallbackSource.split(/\r?\n/);
  }, [fallbackSource]);

  useEffect(() => {
    if (highlightRef.current) {
      highlightRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [location?.file, location?.span?.startLine, snapshotMeta.commitId]);

  if (!location) {
    return (
      <div className="source-empty">
        Select a module, edge, or finding to inspect its exact source code and line references.
      </div>
    );
  }

  const startLine = location.span?.startLine ?? null;
  const endLine = location.span?.endLine ?? startLine;

  const githubPermalink =
    snapshotMeta.originUrl && snapshotMeta.originUrl.includes('github.com')
      ? `${snapshotMeta.originUrl.replace(/\/$/, '')}/blob/${snapshotMeta.commitId}/${location.file}${
          startLine ? `#L${startLine}${endLine && endLine !== startLine ? `-L${endLine}` : ''}` : ''
        }`
      : null;

  return (
    <div className="source-viewer" aria-label={`Source code for ${location.file}`}>
      <div className="source-header">
        <div className="source-title">
          <FileCode size={14} aria-hidden="true" />
          <span className="mono">{location.file}</span>
          <span className="commit-tag mono">
            {snapshotMeta.refName} @ {snapshotMeta.commitId.replace(/^content:/, '').slice(0, 7)}
          </span>
          {startLine && (
            <span className="line-tag mono">
              L{startLine}
              {endLine && endLine !== startLine ? `–L${endLine}` : ''}
            </span>
          )}
        </div>
        {githubPermalink && (
          <a
            href={githubPermalink}
            target="_blank"
            rel="noreferrer"
            className="permalink-link"
          >
            Permalink <ExternalLink size={12} />
          </a>
        )}
      </div>

      {fallbackSource === undefined ? (
        <div className="source-empty">
          Source not present in {snapshotMeta.refName} ({snapshotMeta.commitId.slice(0, 7)}). Switch snapshot side to inspect the other revision.
        </div>
      ) : (
        <div className="code-scroll" role="region" aria-label="Source lines">
          {lines.map((lineText, idx) => {
            const lineNum = idx + 1;
            const isHighlighted =
              startLine !== null && endLine !== null && lineNum >= startLine && lineNum <= endLine;
            const tokens = tokenizeLine(lineText);
            return (
              <div
                key={lineNum}
                ref={isHighlighted && lineNum === startLine ? highlightRef : undefined}
                className={`code-line ${isHighlighted ? 'code-line-highlight' : ''}`}
              >
                <span className="line-no">{lineNum}</span>
                <span className="line-code">
                  {tokens.length === 0 ? ' ' : tokens.map((tok, ti) => (
                    <span key={ti} className={`tok-${tok.type}`}>
                      {tok.text}
                    </span>
                  ))}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
