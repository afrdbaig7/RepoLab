import React, { useMemo, useState } from 'react';
import { FileCode2, FolderOpen, Search, AlertTriangle, Plus, Minus, Edit3 } from 'lucide-react';
import type { ModuleChange, ModuleNode, RuleFinding, SelectedLocation } from '../types';

interface FileTreeProps {
  modules: ModuleNode[];
  moduleChanges?: ModuleChange[];
  findings?: RuleFinding[];
  selectedFile: string | null;
  snapshotSide: 'head' | 'base';
  onSelectLocation: (loc: SelectedLocation) => void;
}

export const FileTree: React.FC<FileTreeProps> = ({
  modules,
  moduleChanges = [],
  findings = [],
  selectedFile,
  snapshotSide,
  onSelectLocation,
}) => {
  const [query, setQuery] = useState('');

  const changeByFile = useMemo(() => {
    const map = new Map<string, ModuleChange['change']>();
    for (const c of moduleChanges) map.set(c.id, c.change);
    return map;
  }, [moduleChanges]);

  const filesWithFindings = useMemo(() => {
    const set = new Set<string>();
    for (const f of findings) {
      if (f.status === 'resolved') continue;
      if (f.from) set.add(f.from);
      for (const r of f.sourceRefs) set.add(r.file);
    }
    return set;
  }, [findings]);

  const trimmed = query.trim().toLowerCase();

  const fuzzyMatches = (text: string, q: string): boolean => {
    if (!q) return true;
    const low = text.toLowerCase();
    if (low.includes(q)) return true;
    let qi = 0;
    for (let i = 0; i < low.length && qi < q.length; i++) {
      if (low[i] === q[qi]) qi++;
    }
    return qi === q.length;
  };

  const { filteredModules, symbolHits } = useMemo(() => {
    if (!trimmed) {
      return { filteredModules: modules, symbolHits: [] as Array<{ file: string; symbol: string; kind: string; line: number; span: ModuleNode['exports'][number]['span'] }> };
    }
    const fm = modules.filter(
      (m) =>
        fuzzyMatches(m.id, trimmed) ||
        fuzzyMatches(m.group, trimmed) ||
        m.exports.some((e) => fuzzyMatches(e.name, trimmed)),
    );
    const hits: Array<{ file: string; symbol: string; kind: string; line: number; span: ModuleNode['exports'][number]['span'] }> = [];
    for (const m of modules) {
      for (const ex of m.exports) {
        if (fuzzyMatches(ex.name, trimmed)) {
          hits.push({
            file: m.id,
            symbol: ex.name,
            kind: ex.kind,
            line: ex.span.startLine,
            span: ex.span,
          });
        }
      }
    }
    return { filteredModules: fm, symbolHits: hits.slice(0, 20) };
  }, [modules, trimmed]);

  const grouped = useMemo(() => {
    const map = new Map<string, ModuleNode[]>();
    for (const m of filteredModules) {
      const arr = map.get(m.group) ?? [];
      arr.push(m);
      map.set(m.group, arr);
    }
    return Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [filteredModules]);

  return (
    <aside className="sidebar" aria-label="Repository modules and symbol search">
      <div className="sidebar-search">
        <Search size={14} className="search-icon" aria-hidden="true" />
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search files or exported symbols..."
          aria-label="Search files or exported symbols"
        />
      </div>

      {symbolHits.length > 0 && (
        <div className="symbol-hits">
          <div className="section-label">Matching Symbols ({symbolHits.length})</div>
          {symbolHits.map((hit, idx) => (
            <button
              key={`${hit.file}:${hit.symbol}:${idx}`}
              type="button"
              className="symbol-hit-btn"
              onClick={() =>
                onSelectLocation({
                  file: hit.file,
                  snapshotSide,
                  span: hit.span,
                })
              }
            >
              <span className="symbol-name">{hit.symbol}</span>
              <span className="symbol-meta">
                {hit.kind} · {hit.file.split('/').pop()}:{hit.line}
              </span>
            </button>
          ))}
        </div>
      )}

      <div className="tree-scroll">
        {grouped.length === 0 ? (
          <div className="empty-muted">No matching modules.</div>
        ) : (
          grouped.map(([group, mods]) => (
            <div key={group} className="tree-group">
              <div className="tree-group-header">
                <FolderOpen size={13} aria-hidden="true" />
                <span>{group}</span>
                <span className="count-pill">{mods.length}</span>
              </div>
              <ul className="tree-list">
                {mods.map((m) => {
                  const isSelected = m.id === selectedFile;
                  const chg = changeByFile.get(m.id);
                  const hasFinding = filesWithFindings.has(m.id);
                  return (
                    <li key={m.id}>
                      <button
                        type="button"
                        className={`tree-item ${isSelected ? 'selected' : ''}`}
                        onClick={() =>
                          onSelectLocation({
                            file: m.id,
                            snapshotSide,
                            span: null,
                          })
                        }
                        title={m.id}
                      >
                        <FileCode2 size={13} aria-hidden="true" />
                        <span className="tree-filename">{m.id.split('/').pop()}</span>
                        <span className="tree-badges">
                          {hasFinding && (
                            <span className="badge badge-warn" title="Rule finding on module">
                              <AlertTriangle size={11} />
                            </span>
                          )}
                          {chg === 'added' && (
                            <span className="badge badge-add" title="Added">
                              <Plus size={11} />
                            </span>
                          )}
                          {chg === 'removed' && (
                            <span className="badge badge-rem" title="Removed">
                              <Minus size={11} />
                            </span>
                          )}
                          {chg === 'modified' && (
                            <span className="badge badge-mod" title="Modified">
                              <Edit3 size={10} />
                            </span>
                          )}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))
        )}
      </div>
    </aside>
  );
};
