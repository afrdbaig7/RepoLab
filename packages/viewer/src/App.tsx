import React, { useEffect, useMemo, useState } from 'react';
import {
  Copy,
  Download,
  GitCompare,
  Layers,
  List,
  Map as MapIcon,
  Check,
  AlertTriangle,
} from 'lucide-react';
import { Brand, ThemeButton } from './studio/Portal';
import { StudioPanel, type StudioTab } from './studio/StudioPanel';
import { ChangeLab } from './studio/ChangeLab';
import { WorkRadar } from './studio/WorkRadar';
import { Blackout } from './studio/Blackout';
import { studio } from './studio/api';
import { allTools, extraTools, workflows, freshTabs } from './studio/workflows';
import { Workshop } from './studio/Workshop';
import { ToolIcon } from './studio/ToolIcon';
import { PanelLeft, Share2, X } from 'lucide-react';
import { ArchitectureGraph, type SelectedEdgeInfo } from './components/ArchitectureGraph';
import { DiffSummaryPanel } from './components/DiffSummaryPanel';
import { FileTree } from './components/FileTree';
import { InsightsPanel } from './components/InsightsPanel';
import { SourceViewer } from './components/SourceViewer';
import { StatusBanner } from './components/StatusBanner';
import type {
  DiffReport,
  ModuleNode,
  RepoLabReport,
  SelectedLocation,
  SnapshotGraph,
} from './types';
import {
  generateFullMapMermaid,
  generateSelectedDiffMermaid,
} from './utils/mermaid';
import {
  buildFullMapSvgForExport,
  buildSelectedDiffSvgForExport,
  downloadSvgAsPng,
} from './utils/pngExport';
import { buildPrCommentMarkdown } from './utils/prComment';

function loadEmbeddedReport(): RepoLabReport | null {
  const el = document.getElementById('repolab-report');
  if (el && el.textContent && el.textContent.trim()) {
    return JSON.parse(el.textContent) as RepoLabReport;
  }
  return null;
}

function ToolDrawer({ children, dismiss }: { children: React.ReactNode; dismiss: () => void }) {
  const ref = React.useRef<HTMLDialogElement>(null);
  React.useLayoutEffect(() => {
    const dialog = ref.current!;
    const desktop = matchMedia('(min-width: 1101px)');
    dialog.showModal();
    desktop.addEventListener('change', dismiss);
    return () => {
      desktop.removeEventListener('change', dismiss);
      dialog.close();
    };
  }, [dismiss]);

  return (
    <dialog
      ref={ref}
      className="tool-drawer"
      aria-label="Tools"
      onCancel={dismiss}
      onClick={(event) => {
        if (event.target === event.currentTarget) dismiss();
      }}
    >
      {children}
    </dialog>
  );
}

export const App: React.FC = () => {
  const [report, setReport] = useState<RepoLabReport | null>(() => loadEmbeddedReport());
  const [error, setError] = useState<string | null>(null);
  const [snapshotSide, setSnapshotSide] = useState<'head' | 'base'>('head');
  const [viewMode, setViewMode] = useState<'neighborhood' | 'full' | 'list' | 'insights'>('neighborhood');
  const [menuOpen, toggleMenu] = useState(false);
  const dismissMenu = React.useCallback(() => toggleMenu(false), []);
  const [tab, changeTab] = useState<StudioTab>(() => {
    const requested = new URLSearchParams(location.hash.slice(1)).get('tab');
    return studio && allTools.some(([t])=>t===requested) ? requested as StudioTab : studio ? 'Diagram' : 'Graph';
  });
  function setTab(next:StudioTab){
    const params=new URLSearchParams(location.hash.slice(1));
    params.set('tab',next);
    history.replaceState(null,'','#'+params);
    changeTab(next);
    toggleMenu(false);
  }
  const [relation, setRelation] = useState('all');
  const [showContextEdges, setShowContextEdges] = useState(true);
  const [groupFilter, setGroupFilter] = useState<string>('all');
  const [languageFilter, setLanguageFilter] = useState<string>('all');
  const [ownerFilter, setOwnerFilter] = useState<string>('all');
  const [pathFrom, setPathFrom] = useState<string>('');
  const [pathTo, setPathTo] = useState<string>('');
  const [selectedLocation, setSelectedLocation] = useState<SelectedLocation | null>(null);
  const [selectedEdge, setSelectedEdge] = useState<SelectedEdgeInfo | null>(null);
  const [copiedMsg, setCopiedMsg] = useState<string | null>(null);
  const [mermaidPreview, setMermaidPreview] = useState<string | null>(null);
  const [showAllFindings, setShowAllFindings] = useState(false);
  const [rightTab, setRightTab] = useState<'code' | 'inspector'>('code');

  useEffect(() => {
    if (report) return;
    fetch('/api/report.json')
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status} loading /api/report.json`);
        return res.json();
      })
      .then((data: RepoLabReport) => setReport(data))
      .catch((err) => setError((err as Error).message));
  }, [report]);

  useEffect(() => {
    if (!report || selectedLocation) return;
    if (report.mode === 'diff') {
      const firstFinding = report.findings.find((f) => f.status !== 'resolved');
      if (firstFinding && firstFinding.sourceRefs[0]) {
        const ref = firstFinding.sourceRefs[0];
        setSelectedLocation({
          file: ref.file,
          snapshotSide: 'head',
          span: ref.span,
        });
        return;
      }
      const firstAdded = report.addedEdges[0]?.evidence[0];
      if (firstAdded) {
        setSelectedLocation({
          file: firstAdded.sourcePath,
          snapshotSide: 'head',
          span: firstAdded.span,
        });
        return;
      }
      const firstMod = report.head.modules[0];
      if (firstMod) {
        setSelectedLocation({ file: firstMod.id, snapshotSide: 'head', span: null });
      }
    } else {
      const firstMod = report.snapshot.modules[0];
      if (firstMod) {
        setSelectedLocation(current=>current??{ file: firstMod.id, snapshotSide: 'head', span: null });
      }
    }
  }, [report, selectedLocation]);

  const activeSnapshot: SnapshotGraph | null = useMemo(() => {
    if (!report) return null;
    if (report.mode === 'open') return report.snapshot;
    return snapshotSide === 'base' ? report.base : report.head;
  }, [report, snapshotSide]);

  const graphSnapshot = useMemo(() => {
    if (!activeSnapshot || relation === 'all') return activeSnapshot;
    return { ...activeSnapshot, edges: activeSnapshot.edges.filter(e => e.kinds.some(k => k === relation)) };
  }, [activeSnapshot, relation]);

  const allGroups = useMemo(() => {
    if (!activeSnapshot) return [];
    const set = new Set(activeSnapshot.modules.map((m) => m.group));
    return Array.from(set).sort();
  }, [activeSnapshot]);

  const ownerColorMap = useMemo(() => {
    const palette = ['#38bdf8', '#34d399', '#fbbf24', '#f472b6', '#a78bfa', '#fb7185', '#2dd4bf'];
    const map = new Map<string, string>();
    if (report?.mode === 'diff' && report.ownership) {
      report.ownership.uniqueOwners.forEach((o, i) => {
        map.set(o, palette[i % palette.length]);
      });
    }
    return map;
  }, [report]);

  const allLanguages = useMemo(() => {
    if (!activeSnapshot) return [];
    return Array.from(new Set(activeSnapshot.modules.map((m) => m.language))).sort();
  }, [activeSnapshot]);

  const foundShortestPath = useMemo(() => {
    if (!graphSnapshot || !pathFrom || !pathTo) return null;
    if (pathFrom === pathTo) return [pathFrom];
    const adj = new Map<string, string[]>();
    for (const e of graphSnapshot.edges) {
      const list = adj.get(e.from) ?? [];
      list.push(e.to);
      adj.set(e.from, list);
    }
    const queue = [pathFrom];
    const visited = new Set([pathFrom]);
    const parent = new Map<string, string>();
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (cur === pathTo) {
        const res = [pathTo];
        let walk = pathTo;
        while (parent.has(walk)) {
          walk = parent.get(walk)!;
          res.push(walk);
        }
        return res.reverse();
      }
      for (const nxt of (adj.get(cur) ?? []).sort()) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          parent.set(nxt, cur);
          queue.push(nxt);
        }
      }
    }
    return [];
  }, [graphSnapshot, pathFrom, pathTo]);

  const visibleNodeIds = useMemo(() => {
    if (!report || !activeSnapshot) return new Set<string>();

    const byId = new Map(activeSnapshot.modules.map(m => [m.id, m]));
    const matchesGroupAndOwner = (id: string) => {
      const m =
        byId.get(id) ??
        (report.mode === 'diff' ? report.base.modules.find((mod) => mod.id === id) : undefined);
      if (groupFilter !== 'all' && m?.group !== groupFilter) return false;
      if (languageFilter !== 'all' && m?.language !== languageFilter) return false;
      if (ownerFilter !== 'all' && report.mode === 'diff' && report.ownership) {
        const mo = report.ownership.modules[id];
        const owners = mo?.declaredOwners ?? [];
        if (ownerFilter === 'unmatched') return owners.length === 0;
        if (ownerFilter === 'mixed') return owners.length > 1;
        return owners.includes(ownerFilter);
      }
      return true;
    };

    if (report.mode === 'open' || viewMode === 'full') {
      return new Set(activeSnapshot.modules.map((m) => m.id).filter(matchesGroupAndOwner));
    }

    const diff = report as DiffReport;
    const set = new Set<string>();
    for (const e of [...diff.addedEdges, ...diff.removedEdges]) {
      set.add(e.from);
      set.add(e.to);
    }
    for (const c of diff.cycleDiffs) {
      if (c.classification === 'new' || c.classification === 'expanded') {
        for (const m of c.members) set.add(m);
      }
    }
    for (const mc of diff.moduleChanges) {
      set.add(mc.id);
    }

    if (showContextEdges) {
      const seed = new Set(set);
      for (const e of diff.head.edges) {
        if (seed.has(e.from) || seed.has(e.to)) {
          set.add(e.from);
          set.add(e.to);
        }
      }
    }

    if (set.size === 0) {
      for (const m of diff.head.modules.slice(0, 12)) {
        set.add(m.id);
      }
    }

    return new Set(Array.from(set).filter(matchesGroupAndOwner));
  }, [report, activeSnapshot, viewMode, groupFilter, languageFilter, ownerFilter, showContextEdges]);

  const selectedModuleNode: ModuleNode | null = useMemo(() => {
    if (!activeSnapshot || !selectedLocation) return null;
    return activeSnapshot.modules.find((m) => m.id === selectedLocation.file) ?? null;
  }, [activeSnapshot, selectedLocation]);

  const nodeConnections = useMemo(() => {
    if (!activeSnapshot || !selectedModuleNode) return { incoming: [], outgoing: [] };
    return {
      incoming: activeSnapshot.edges.filter((e) => e.to === selectedModuleNode.id),
      outgoing: activeSnapshot.edges.filter((e) => e.from === selectedModuleNode.id),
    };
  }, [activeSnapshot, selectedModuleNode]);

  if (error) {
    return (
      <div className="fatal-screen">
        <h1>Unable to load RepoLab report</h1>
        <p>{error}</p>
      </div>
    );
  }

  if (!report || !activeSnapshot || !graphSnapshot) {
    return <div className="fatal-screen">Loading RepoLab architecture report...</div>;
  }

  const handleSelectLocation = (loc: SelectedLocation) => {
    setSelectedEdge(null);
    setRightTab('code');
    setSnapshotSide(loc.snapshotSide);
    setSelectedLocation(loc);
  };

  const handleSelectNode = (node: ModuleNode) => {
    setSelectedEdge(null);
    setRightTab('code');
    setSelectedLocation({
      file: node.id,
      snapshotSide,
      span: null,
    });
  };

  const handleSelectEdge = (edge: SelectedEdgeInfo) => {
    setSelectedEdge(edge);
    setRightTab('inspector');
    const ev = edge.evidence[0];
    const targetSide = edge.change === 'removed' ? 'base' : 'head';
    if (report.mode === 'diff') setSnapshotSide(targetSide);
    if (ev) {
      setSelectedLocation({
        file: ev.sourcePath,
        snapshotSide: targetSide,
        span: ev.span,
      });
    } else {
      setSelectedLocation({
        file: edge.from,
        snapshotSide: targetSide,
        span: null,
      });
    }
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedMsg(label);
      setTimeout(() => setCopiedMsg(null), 2200);
    } catch {
      setMermaidPreview(text);
    }
  };

  const handleCopyDiffMermaid = () => {
    if (report.mode !== 'diff') return;
    const mmd = generateSelectedDiffMermaid(report, visibleNodeIds, showContextEdges);
    void copyText(mmd, 'Copied Diff Mermaid');
  };

  const handleDownloadDiffPng = async () => {
    if (report.mode !== 'diff') return;
    const { svg, width, height } = buildSelectedDiffSvgForExport(
      report,
      visibleNodeIds,
      showContextEdges,
    );
    const name = `${report.head.meta.repositoryName}-diff-${report.base.meta.commitId.slice(0, 7)}-${report.head.meta.commitId.slice(0, 7)}.png`;
    await downloadSvgAsPng(svg, width, height, name);
  };

  const handleCopyPrComment = () => {
    if (report.mode !== 'diff') return;
    const md = buildPrCommentMarkdown(report);
    void copyText(md, 'Copied PR Comment');
  };

  const handleCopyFullMermaid = () => {
    const mmd = generateFullMapMermaid(activeSnapshot);
    void copyText(mmd, 'Copied Full Map Mermaid');
  };

  const handleDownloadFullPng = async () => {
    const { svg, width, height } = buildFullMapSvgForExport(activeSnapshot);
    const name = `${activeSnapshot.meta.repositoryName}-map-${activeSnapshot.meta.commitId.slice(0, 7)}.png`;
    await downloadSvgAsPng(svg, width, height, name);
  };

  const navigation = studio && (
    <nav className="studio worknav" aria-label="Snapshot tools">
      {menuOpen && (
        <div className="drawer-head">
          <Brand />
          <button type="button" className="quiet" aria-label="Close tool menu" onClick={dismissMenu}>
            <X size={18} />
          </button>
        </div>
      )}
      {[...workflows, { title: 'More tools', tools: extraTools }].map((group) => (
        <div key={group.title} className="workflow-nav" role="group" aria-label={group.title}>
          <span>{group.title}</span>
          {group.tools.map(([key, title]) => (
            <button key={key} aria-pressed={tab === key} onClick={() => setTab(key)}>
              <ToolIcon name={key} />
              {title}
            </button>
          ))}
        </div>
      ))}
      <div className="rail-links">
        <a href="/browse">Browse diagrams</a>
        <a href="/reels">Reels</a>
        {studio.owner && studio.visibility === 'public' && (
          <a href={'/' + studio.owner + '/' + studio.repo + '.md?snapshot=' + studio.id}>Markdown ↗</a>
        )}
      </div>
    </nav>
  );

  return (
    <div className={studio ? 'app-shell connected' : 'app-shell'}>
      <header className="topbar">
        <div className="brand-block">
          {studio && (
            <button
              type="button"
              aria-label="Toggle tool menu"
              aria-haspopup="dialog"
              aria-expanded={menuOpen}
              className="mobile-toggle"
              onClick={() => toggleMenu(true)}
            >
              <PanelLeft size={18} />
            </button>
          )}
          {studio ? <Brand/> : <span className="brand-logo">RepoLab</span>}
          <span className="repo-name">{activeSnapshot.meta.repositoryName}</span>
          {report.mode === 'diff' ? (
            <span className="rev-badge mono">
              <GitCompare size={13} />
              {report.base.meta.refName} ({report.base.meta.commitId.slice(0, 7)}) →{' '}
              {report.head.meta.refName} ({report.head.meta.commitId.slice(0, 7)})
            </span>
          ) : (
            <span className="rev-badge mono">
              {activeSnapshot.meta.refName} @ {activeSnapshot.meta.commitId.replace(/^content:/, '').slice(0, 7)}
            </span>
          )}
          {studio ? <span className="engine-pill">{studio.visibility}</span> :
            <span className="engine-pill mono">repolab-core v{report.analyzerVersion}</span>}
        </div>

        <div className="toolbar-actions">
          {report.mode === 'diff' && (
            <>
              <div className="segmented" role="group" aria-label="Snapshot side">
                <button
                  type="button"
                  className={snapshotSide === 'base' ? 'active' : ''}
                  onClick={() => setSnapshotSide('base')}
                >
                  Base
                </button>
                <button
                  type="button"
                  className={snapshotSide === 'head' ? 'active' : ''}
                  onClick={() => setSnapshotSide('head')}
                >
                  Head
                </button>
              </div>

              <div className="segmented" role="group" aria-label="View mode">
                <button
                  type="button"
                  className={viewMode === 'neighborhood' ? 'active' : ''}
                  onClick={() => setViewMode('neighborhood')}
                >
                  <Layers size={13} /> Diff View
                </button>
                <button
                  type="button"
                  className={viewMode === 'full' ? 'active' : ''}
                  onClick={() => setViewMode('full')}
                >
                  <MapIcon size={13} /> Full Map
                </button>
                <button
                  type="button"
                  className={viewMode === 'list' ? 'active' : ''}
                  onClick={() => setViewMode('list')}
                >
                  <List size={13} /> Accessible List
                </button>
              </div>

              <div className="export-group" aria-label="Selected diff exports">
                <button type="button" className="btn-primary" onClick={handleCopyDiffMermaid}>
                  {copiedMsg === 'Copied Diff Mermaid' ? <Check size={13} /> : <Copy size={13} />}
                  Copy Diff Mermaid
                </button>
                <button type="button" className="btn-primary" onClick={() => void handleDownloadDiffPng()}>
                  <Download size={13} />
                  Download Diff PNG
                </button>
                <button type="button" className="btn-secondary" onClick={handleCopyPrComment}>
                  {copiedMsg === 'Copied PR Comment' ? <Check size={13} /> : <Copy size={13} />}
                  Copy PR Comment
                </button>
              </div>
            </>
          )}

          {studio && <div className="row studio">
            {studio.visibility === 'public' && <button
              aria-label={copiedMsg === 'Link copied' ? 'Link copied' : 'Share snapshot'}
              className="share-snapshot"
              onClick={() => void copyText(location.origin + '/api/snapshots/' + studio?.id + '/view', 'Link copied')}
            >
              {copiedMsg === 'Link copied' ? <Check size={15} /> : <Share2 size={15} />}
              <span>{copiedMsg === 'Link copied' ? 'Link copied' : 'Share snapshot'}</span>
            </button>}
            {studio.owner && <a href={'/?repo=' + encodeURIComponent(studio.owner + '/' + studio.repo) +
              '&ref=' + encodeURIComponent(activeSnapshot.meta.refName) + (studio.visibility === 'private' ? '&private=1' : '')}>Regenerate</a>}
            <ThemeButton/>
          </div>}
          {!studio && <div className="export-group-secondary" aria-label="Full map exports">
            <button
              type="button"
              className={viewMode === 'insights' ? 'btn-primary' : 'btn-secondary'}
              onClick={() => setViewMode(viewMode === 'insights' ? 'neighborhood' : 'insights')}
            >
              Tools & AI
            </button>
            <button type="button" className="btn-secondary" onClick={handleCopyFullMermaid}>
              {copiedMsg === 'Copied Full Map Mermaid' ? <Check size={13} /> : <Copy size={13} />}
              Full Map Mermaid
            </button>
            <button type="button" className="btn-secondary" onClick={() => void handleDownloadFullPng()}>
              <Download size={13} />
              Full Map PNG
            </button>
          </div>}
        </div>
      </header>
      {menuOpen ? <ToolDrawer dismiss={dismissMenu}>{navigation}</ToolDrawer> : navigation}

      <StatusBanner
        completeness={report.mode === 'diff' ? report.completeness : activeSnapshot.meta.completeness}
        notes={report.mode === 'diff' ? report.completenessNotes : activeSnapshot.meta.completenessNotes}
        snapshot={activeSnapshot}
        onJumpToFile={(file, line) =>
          handleSelectLocation({
            file,
            snapshotSide,
            span: line
              ? {
                  byteStart: 0,
                  byteEnd: 0,
                  utf16Start: 0,
                  utf16End: 0,
                  startLine: line,
                  startCol: 1,
                  endLine: line,
                  endCol: 1,
                }
              : null,
          })
        }
      />

      {report.mode === 'diff' && report.findings.length > 0 && (() => {
        const defaultFindings = report.findings.filter(
          (f) => f.status === 'new' && f.disposition !== 'baselined' && f.disposition !== 'ignored',
        );
        const shownFindings = showAllFindings ? report.findings : defaultFindings;
        const hiddenCount = report.findings.length - defaultFindings.length;
        return (
          <div className="findings-strip" role="region" aria-label="Rule findings summary">
            {report.policy && (
              <span className="tag-pill mono">
                {report.policy.enforce
                  ? report.policy.policyPassed
                    ? 'POLICY: PASS'
                    : `POLICY: FAIL (exit ${report.policy.exitCode})`
                  : 'REPORT-ONLY'}
              </span>
            )}
            {shownFindings.length === 0 && (
              <span className="muted-sm">No new unsuppressed violations.</span>
            )}
            {shownFindings.map((f) => {
              const sevLabel = (f.severity ?? 'blocking') === 'blocking' ? 'Blocking' : 'Worth a look';
              const evLabel = f.evidence ?? 'confirmed';
              return (
                <button
                  key={f.id}
                  type="button"
                  className="finding-pill"
                  onClick={() => {
                    const ref = f.sourceRefs[0];
                    if (ref) {
                      handleSelectLocation({
                        file: ref.file,
                        snapshotSide: f.status === 'resolved' ? 'base' : 'head',
                        span: ref.span,
                      });
                    }
                  }}
                >
                  <AlertTriangle size={13} />
                  <span className="mono">[{f.ruleId} · {sevLabel} · {evLabel}]</span>
                  <span>{f.shortWhy}</span>
                  {f.sourceRefs[0]?.span && (
                    <span className="mono muted-sm">
                      ({f.sourceRefs[0].file}:{f.sourceRefs[0].span.startLine})
                    </span>
                  )}
                </button>
              );
            })}
            {hiddenCount > 0 && (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setShowAllFindings((v) => !v)}
              >
                {showAllFindings ? 'New unsuppressed only' : `+${hiddenCount} baselined/existing/ignored`}
              </button>
            )}
          </div>
        );
      })()}

      <main className={'workspace' + (studio && !['Graph','List','Tools'].includes(tab) ? ' wide' : '')}>
        <FileTree
          modules={activeSnapshot.modules}
          moduleChanges={report.mode === 'diff' ? report.moduleChanges : []}
          findings={report.mode === 'diff' ? report.findings : []}
          selectedFile={selectedLocation?.file ?? null}
          snapshotSide={snapshotSide}
          onSelectLocation={handleSelectLocation}
        />

        <section className="center-pane" aria-label="Architecture view">
          {studio && <Workshop tab={tab} visible={freshTabs.includes(tab)} snapshot={activeSnapshot} sources={report.sources} onSelect={handleSelectLocation} navigate={setTab}/>}
          {studio && <div className="blackout-pane" hidden={tab !== 'Blackout'}>
            <Blackout snapshot={activeSnapshot} active={tab === 'Blackout'} onSelect={handleSelectLocation} copy={copyText} copied={copiedMsg}/>
          </div>}
          {studio && <div className="radar-pane" hidden={tab !== 'Radar'}>
            <WorkRadar snapshot={activeSnapshot} onSelect={handleSelectLocation}/>
          </div>}
          {studio && <div className="lab-pane" hidden={tab !== 'Lab'}>
            <ChangeLab snapshot={activeSnapshot} onSelect={handleSelectLocation}/>
          </div>}
          {studio && <StudioPanel tab={tab} snapshot={activeSnapshot} selected={selectedLocation?.file}
            onSelect={handleSelectLocation} copy={copyText} copied={copiedMsg}/>}
          {(!studio || tab === 'Graph' || tab === 'List') && <div className="filter-bar">
            {studio && tab==='Graph'&&<div className="studio row">
              <button onClick={handleCopyFullMermaid}>{copiedMsg === 'Copied Full Map Mermaid' ? 'Copied' : 'Full map Mermaid'}</button>
              <button onClick={()=>void handleDownloadFullPng()}>Full map PNG</button>
            </div>}
            {report.mode === 'open' && <label>Relation{' '}
              <select aria-label="Relationship type" value={relation} onChange={e => setRelation(e.target.value)}>
                <option value="all">All types</option>
                {[...new Set(activeSnapshot.edges.flatMap(e => e.kinds))].sort().map(k => <option key={k}>{k}</option>)}
              </select>
            </label>}
            <label>
              Group:{' '}
              <select
                value={groupFilter}
                onChange={(e) => setGroupFilter(e.target.value)}
                aria-label="Filter by module group"
              >
                <option value="all">All groups ({activeSnapshot.modules.length})</option>
                {allGroups.map((g) => (
                  <option key={g} value={g}>
                    {g}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Language:{' '}
              <select
                value={languageFilter}
                onChange={(e) => setLanguageFilter(e.target.value)}
                aria-label="Filter by module language"
              >
                <option value="all">All languages</option>
                {allLanguages.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </select>
            </label>
            <label className="path-pickers">
              Path:{' '}
              <select
                value={pathFrom}
                onChange={(e) => setPathFrom(e.target.value)}
                aria-label="Path start module"
              >
                <option value="">From...</option>
                {activeSnapshot.modules.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.id}
                  </option>
                ))}
              </select>
              {' → '}
              <select
                value={pathTo}
                onChange={(e) => setPathTo(e.target.value)}
                aria-label="Path target module"
              >
                <option value="">To...</option>
                {activeSnapshot.modules.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.id}
                  </option>
                ))}
              </select>
            </label>
            {report.mode === 'diff' && report.ownership && (
              <label>
                Owner:{' '}
                <select
                  value={ownerFilter}
                  onChange={(e) => setOwnerFilter(e.target.value)}
                  aria-label="Filter by declared CODEOWNERS owner"
                >
                  <option value="all">All owners</option>
                  <option value="unmatched">Unmatched</option>
                  <option value="mixed">Mixed / multiple owners</option>
                  {report.ownership.uniqueOwners.map((o) => (
                    <option key={o} value={o}>
                      {o}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {report.mode === 'diff' && (
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={showContextEdges}
                  onChange={(e) => setShowContextEdges(e.target.checked)}
                />
                Show unchanged context edges
              </label>
            )}
            <span className="muted-sm">
              Showing {visibleNodeIds.size} module(s)
              {foundShortestPath !== null && (
                <>
                  {' '}
                  · Path:{' '}
                  {foundShortestPath.length === 0 ? 'no static path' : foundShortestPath.map((file, i) => {
                    const evidence = graphSnapshot.edges.find(e => e.from === file && e.to === foundShortestPath[i + 1])?.evidence[0];
                    return <React.Fragment key={file}>{i > 0 && ' → '}
                      <button className="link-btn mono" onClick={() => handleSelectLocation({ file, span: evidence?.span, snapshotSide })}>
                        {file}{evidence && ':L' + evidence.span.startLine}
                      </button>
                    </React.Fragment>;
                  })}
                </>
              )}
            </span>
          </div>}

          {studio && tab === 'List' ? (
            <div className="studio tool-body">
              <h2>Dependencies</h2>
              {graphSnapshot.edges.filter(edge => visibleNodeIds.has(edge.from) && visibleNodeIds.has(edge.to)).map(edge =>
                <button className="edge-row" key={edge.id} onClick={() => handleSelectEdge({ ...edge, change: 'existing' })}>
                  {edge.from}:{edge.evidence[0]?.span.startLine} → {edge.to} · {edge.kinds.join(', ')}
                </button>)}
              {!graphSnapshot.edges.some(e => visibleNodeIds.has(e.from) && visibleNodeIds.has(e.to)) && <p>No dependencies match these filters.</p>}
            </div>
          ) : viewMode === 'insights' || tab === 'Tools' ? (
            <InsightsPanel
              report={report}
              snapshot={activeSnapshot}
              onSelectLocation={handleSelectLocation}
            />
          ) : report.mode === 'diff' && viewMode === 'list' ? (
            <DiffSummaryPanel report={report} onSelectLocation={handleSelectLocation} />
          ) : (!studio || tab === 'Graph') && (
            <ArchitectureGraph
              mode={report.mode === 'diff' && viewMode !== 'full' ? 'diff' : report.mode}
              snapshot={graphSnapshot}
              diffReport={report.mode === 'diff' ? report : undefined}
              ownership={report.mode === 'diff' ? report.ownership : null}
              ownerColorMap={ownerColorMap}
              visibleNodeIds={visibleNodeIds}
              showContextEdges={showContextEdges}
              selectedFile={selectedLocation?.file ?? null}
              selectedEdgeId={selectedEdge?.id ?? null}
              onSelectNode={handleSelectNode}
              onSelectEdge={handleSelectEdge}
              onSelectLocation={handleSelectLocation}
            />
          )}
        </section>

        <section className="right-pane" aria-label="Inspector and source viewer">
          <div className="right-pane-tabs">
            <div className="segmented" role="tablist" aria-label="Right pane tabs">
              <button
                type="button"
                className={rightTab === 'code' ? 'active' : ''}
                onClick={() => setRightTab('code')}
              >
                Source Code
              </button>
              <button
                type="button"
                className={rightTab === 'inspector' ? 'active' : ''}
                onClick={() => setRightTab('inspector')}
              >
                {selectedEdge
                  ? 'Edge Evidence'
                  : selectedModuleNode
                    ? `Connections (${selectedModuleNode.inDegree}↓ ${selectedModuleNode.outDegree}↑)`
                    : 'Inspector'}
              </button>
            </div>
            {selectedModuleNode && (
              <span className="muted-sm mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {selectedModuleNode.id}
              </span>
            )}
          </div>

          {rightTab === 'inspector' ? (
            <div className="inspector-box">
            {selectedEdge ? (
              <div>
                <div className="inspector-title mono">
                  {selectedEdge.from} → {selectedEdge.to}
                </div>
                <div className="inspector-meta">
                  <span className="tag-pill">{selectedEdge.change}</span>
                  <span className="tag-pill">{selectedEdge.kinds.join(', ')}</span>
                  {selectedEdge.isTypeOnly && <span className="tag-pill">type-only</span>}
                </div>
                {selectedEdge.finding && (
                  <div className="inspector-finding">
                    <strong>{selectedEdge.finding.ruleId} (report-only):</strong>{' '}
                    {selectedEdge.finding.explanation}
                  </div>
                )}
                <div className="inspector-links">
                  {selectedEdge.evidence.map((ev, i) => (
                    <button
                      key={i}
                      type="button"
                      className="link-btn mono"
                      onClick={() =>
                        handleSelectLocation({
                          file: ev.sourcePath,
                          snapshotSide: selectedEdge.change === 'removed' ? 'base' : 'head',
                          span: ev.span,
                        })
                      }
                    >
                      L{ev.span.startLine}: {ev.rawSnippet}
                    </button>
                  ))}
                </div>
              </div>
            ) : selectedModuleNode ? (
              <div>
                <div className="inspector-title mono">{selectedModuleNode.id}</div>
                <div className="inspector-meta">
                  <span className="tag-pill">{selectedModuleNode.group}</span>
                  <span className="tag-pill">{selectedModuleNode.language}</span>
                  <span className="muted-sm">
                    in: {selectedModuleNode.inDegree} · out: {selectedModuleNode.outDegree} ·{' '}
                    {selectedModuleNode.lineCount} lines
                  </span>
                </div>
                {selectedModuleNode.frameworks && selectedModuleNode.frameworks.length > 0 && (
                  <div className="inspector-meta">
                    {selectedModuleNode.frameworks.map((fw, fi) => (
                      <span key={fi} className="tag-pill" title={`${fw.semanticLevel}: ${fw.note}`}>
                        {fw.framework}: {fw.kind}
                        {fw.routePath ? ` (${fw.routePath})` : ''}
                      </span>
                    ))}
                  </div>
                )}
                {report.mode === 'diff' && report.ownership?.modules[selectedModuleNode.id] && (() => {
                  const mo = report.ownership.modules[selectedModuleNode.id];
                  return (
                    <div className="inspector-meta">
                      <span className="tag-pill">
                        Declared owners:{' '}
                        {mo.declaredOwners.length > 0 ? mo.declaredOwners.join(', ') : 'unmatched'}
                      </span>
                      {mo.matchedPattern && (
                        <span className="muted-sm mono">
                          pattern {mo.matchedPattern} ({mo.sourceFile}:{mo.sourceLine})
                        </span>
                      )}
                    </div>
                  );
                })()}
                <div className="deps-columns">
                  <div>
                    <div className="section-label">Incoming ({nodeConnections.incoming.length})</div>
                    {nodeConnections.incoming.map((e) => (
                      <button
                        key={e.id}
                        type="button"
                        className="link-btn mono"
                        onClick={() =>
                          handleSelectLocation({
                            file: e.from,
                            snapshotSide,
                            span: e.evidence[0]?.span,
                          })
                        }
                      >
                        ← {e.from} (L{e.evidence[0]?.span.startLine ?? 1})
                      </button>
                    ))}
                  </div>
                  <div>
                    <div className="section-label">Outgoing ({nodeConnections.outgoing.length})</div>
                    {nodeConnections.outgoing.map((e) => (
                      <button
                        key={e.id}
                        type="button"
                        className="link-btn mono"
                        onClick={() =>
                          handleSelectLocation({
                            file: e.to,
                            snapshotSide,
                            span: null,
                          })
                        }
                      >
                        → {e.to} (from L{e.evidence[0]?.span.startLine ?? 1})
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div className="empty-muted">Select a node or edge to inspect dependencies.</div>
            )}
            </div>
          ) : (
            <SourceViewer
              location={selectedLocation}
              sources={report.sources}
              snapshotMeta={activeSnapshot.meta}
            />
          )}
        </section>
      </main>

      {mermaidPreview && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Mermaid export">
          <div className="modal-card">
            <div className="modal-header">
              <strong>Copy text</strong>
              <button type="button" className="btn-secondary" onClick={() => setMermaidPreview(null)}>
                Close
              </button>
            </div>
            <textarea readOnly value={mermaidPreview} rows={14} className="mono" />
          </div>
        </div>
      )}
    </div>
  );
};
