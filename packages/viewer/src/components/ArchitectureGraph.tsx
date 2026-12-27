import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ZoomIn, ZoomOut, Maximize2, AlertTriangle, Focus } from 'lucide-react';
import type {
  DiffReport,
  GraphEdge,
  ModuleNode,
  OwnershipSummary,
  RuleFinding,
  SelectedLocation,
  SnapshotGraph,
} from '../types';
import { computeDeterministicLayout } from '../utils/pngExport';

export interface SelectedEdgeInfo {
  id: string;
  from: string;
  to: string;
  change: 'existing' | 'added' | 'removed';
  isTypeOnly: boolean;
  kinds: string[];
  evidence: GraphEdge['evidence'];
  finding?: RuleFinding;
}

interface ArchitectureGraphProps {
  mode: 'open' | 'diff';
  snapshot: SnapshotGraph;
  diffReport?: DiffReport;
  ownership?: OwnershipSummary | null;
  ownerColorMap?: Map<string, string>;
  visibleNodeIds: Set<string>;
  showContextEdges: boolean;
  selectedFile: string | null;
  selectedEdgeId: string | null;
  onSelectNode: (node: ModuleNode) => void;
  onSelectEdge: (edge: SelectedEdgeInfo) => void;
  onSelectLocation: (loc: SelectedLocation) => void;
}

export const ArchitectureGraph: React.FC<ArchitectureGraphProps> = ({
  mode,
  snapshot,
  diffReport,
  ownership,
  ownerColorMap,
  visibleNodeIds,
  showContextEdges,
  selectedFile,
  selectedEdgeId,
  onSelectNode,
  onSelectEdge,
  onSelectLocation,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [hoveredWhyId, setHoveredWhyId] = useState<string | null>(null);
  const [isolateNeighborhood, setIsolateNeighborhood] = useState(
    () => mode === 'open' && visibleNodeIds.size > 20,
  );
  const [dragState, setDragState] = useState<{
    active: boolean;
    startX: number;
    startY: number;
    scrollLeft: number;
    scrollTop: number;
  } | null>(null);

  const findingByEdge = useMemo(() => {
    const map = new Map<string, RuleFinding>();
    if (!diffReport) return map;
    for (const f of diffReport.findings) {
      if (f.edgeId && (f.status === 'new' || f.status === 'existing')) {
        map.set(f.edgeId, f);
      }
    }
    return map;
  }, [diffReport]);

  const moduleMap = useMemo(() => {
    const map = new Map<string, ModuleNode>();
    for (const m of snapshot.modules) map.set(m.id, m);
    if (diffReport) {
      for (const m of diffReport.base.modules) {
        if (!map.has(m.id)) map.set(m.id, m);
      }
    }
    return map;
  }, [snapshot, diffReport]);

  const { nodes, edgesToDraw, layout, focusedSet, vertical } = useMemo(() => {
    const allEdges: SelectedEdgeInfo[] = [];

    if (mode === 'diff' && diffReport) {
      const addedSet = new Set(diffReport.addedEdges.map((e) => e.id));
      if (showContextEdges) {
        for (const e of diffReport.head.edges) {
          if (!visibleNodeIds.has(e.from) || !visibleNodeIds.has(e.to) || addedSet.has(e.id)) continue;
          allEdges.push({
            id: e.id,
            from: e.from,
            to: e.to,
            change: 'existing',
            isTypeOnly: e.isTypeOnly,
            kinds: e.kinds,
            evidence: e.evidence,
            finding: findingByEdge.get(e.id),
          });
        }
      }
      for (const e of diffReport.addedEdges) {
        if (!visibleNodeIds.has(e.from) || !visibleNodeIds.has(e.to)) continue;
        allEdges.push({
          id: e.id,
          from: e.from,
          to: e.to,
          change: 'added',
          isTypeOnly: e.isTypeOnly,
          kinds: e.kinds,
          evidence: e.evidence,
          finding: findingByEdge.get(e.id),
        });
      }
      for (const e of diffReport.removedEdges) {
        if (!visibleNodeIds.has(e.from) || !visibleNodeIds.has(e.to)) continue;
        allEdges.push({
          id: e.id,
          from: e.from,
          to: e.to,
          change: 'removed',
          isTypeOnly: e.isTypeOnly,
          kinds: e.kinds,
          evidence: e.evidence,
        });
      }
    } else {
      for (const e of snapshot.edges) {
        if (!visibleNodeIds.has(e.from) || !visibleNodeIds.has(e.to)) continue;
        allEdges.push({
          id: e.id,
          from: e.from,
          to: e.to,
          change: 'existing',
          isTypeOnly: e.isTypeOnly,
          kinds: e.kinds,
          evidence: e.evidence,
        });
      }
    }

    const neighborSet = new Set<string>();
    if (selectedFile && visibleNodeIds.has(selectedFile)) {
      neighborSet.add(selectedFile);
      for (const e of allEdges) {
        if (e.from === selectedFile) neighborSet.add(e.to);
        if (e.to === selectedFile) neighborSet.add(e.from);
      }
    }

    const activeNodeIds =
      isolateNeighborhood && visibleNodeIds.size > 8 && neighborSet.size > 0
        ? Array.from(neighborSet).sort()
        : Array.from(visibleNodeIds).sort();

    const activeNodeSet = new Set(activeNodeIds);
    const activeEdges = allEdges.filter(
      (e) => activeNodeSet.has(e.from) && activeNodeSet.has(e.to),
    );

    const l = computeDeterministicLayout(activeNodeIds, activeEdges, 36, 36);
    // Use the available height for long, narrow dependency chains in the
    // interactive view. Keep cyclic graphs and exported coordinates unchanged.
    const ranks = [...l.columns].sort(([a],[b])=>a-b).map(([,ids])=>ids);
    const widest = Math.max(1,...ranks.map(ids=>ids.length));
    const vertical = mode==='open' && widest<=3 && widest<=ranks.length &&
      activeEdges.every(e=>l.positions.get(e.from)!.x<l.positions.get(e.to)!.x);
    if(vertical){
      const stride = l.nodeW + 20;
      l.width = widest*stride + 12;
      l.height = ranks.length*(l.nodeH+62)-26;
      ranks.forEach((ids,i)=>ids.forEach((id,j)=>{
        l.positions.set(id,{x:(l.width-ids.length*stride)/2+10+j*stride,y:18+i*(l.nodeH+62)});
      }));
    }
    return {
      vertical,
      nodes: activeNodeIds,
      edgesToDraw: activeEdges,
      layout: l,
      focusedSet: neighborSet,
    };
  }, [
    mode,
    snapshot,
    diffReport,
    visibleNodeIds,
    showContextEdges,
    findingByEdge,
    selectedFile,
    isolateNeighborhood,
  ]);

  const fitToContainer = () => {
    const el = scrollRef.current;
    if (!el || layout.width === 0 || layout.height === 0) return;
    const availW = Math.max(320, el.clientWidth - 24);
    const availH = Math.max(240, el.clientHeight - 24);
    const scale = Math.min(1.05, Math.max(0.32, Math.min(availW / layout.width, availH / layout.height)));
    setZoom(Number(scale.toFixed(2)));
  };

  useEffect(() => {
    fitToContainer();
    const resize=new ResizeObserver(()=>fitToContainer());
    if(scrollRef.current)resize.observe(scrollRef.current);
    return ()=>resize.disconnect();
  }, [layout.width, layout.height, isolateNeighborhood]);

  const activeWhyFinding = useMemo(() => {
    if (!hoveredWhyId) return null;
    return edgesToDraw.find((e) => e.id === hoveredWhyId)?.finding ?? null;
  }, [hoveredWhyId, edgesToDraw]);

  const changeByNode = useMemo(() => {
    const map = new Map<string, string>();
    if (diffReport) {
      for (const mc of diffReport.moduleChanges) map.set(mc.id, mc.change);
    }
    return map;
  }, [diffReport]);

  return (
    <div className="graph-container">
      <div className="graph-controls">
        <div className="graph-legend">
          {selectedFile ? (
            <>
              <span className="legend-item">
                <span className="dot" style={{ background: '#38bdf8' }} /> Inbound
              </span>
              <span className="legend-item">
                <span className="dot" style={{ background: '#10b981' }} /> Outbound
              </span>
            </>
          ) : (
            <span className="legend-item">
              <span className="dot dot-existing" /> Dependency
            </span>
          )}
          {mode === 'diff' && (
            <>
              <span className="legend-item">
                <span className="dot dot-added" /> Added
              </span>
              <span className="legend-item">
                <span className="dot dot-removed" /> Removed
              </span>
              <span className="legend-item">
                <span className="dot dot-viol" /> Rule / Cycle Finding
              </span>
            </>
          )}
        </div>
        <div className="zoom-buttons">
          {selectedFile && visibleNodeIds.size > 8 && (
            <button
              type="button"
              className={isolateNeighborhood ? 'btn-primary' : 'btn-secondary'}
              onClick={() => setIsolateNeighborhood((v) => !v)}
              title="Toggle between focused 1-hop neighborhood and full visible graph"
            >
              <Focus size={13} />
              {isolateNeighborhood ? `Focus (${nodes.length}/${visibleNodeIds.size})` : `Show Focus`}
            </button>
          )}
          <button
            type="button"
            className="btn-icon"
            onClick={() => setZoom((z) => Math.max(0.25, Number((z - 0.15).toFixed(2))))}
            title="Zoom out"
            aria-label="Zoom out"
          >
            <ZoomOut size={14} />
          </button>
          <span className="zoom-readout mono">{Math.round(zoom * 100)}%</span>
          <button
            type="button"
            className="btn-icon"
            onClick={() => setZoom((z) => Math.min(2, Number((z + 0.15).toFixed(2))))}
            title="Zoom in"
            aria-label="Zoom in"
          >
            <ZoomIn size={14} />
          </button>
          <button
            type="button"
            className="btn-icon"
            onClick={fitToContainer}
            title="Fit graph to view"
            aria-label="Fit graph to view"
          >
            <Maximize2 size={14} />
          </button>
        </div>
      </div>

      {activeWhyFinding && (
        <div className="why-popover" role="status" aria-live="polite">
          <div className="why-popover-head">
            <AlertTriangle size={14} />
            <strong>{activeWhyFinding.ruleId}</strong>
            <span className="tag-pill">{activeWhyFinding.mode}</span>
          </div>
          <p>{activeWhyFinding.explanation}</p>
          <div className="why-refs">
            {activeWhyFinding.sourceRefs.map((ref, idx) => (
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
        </div>
      )}

      <div
        ref={scrollRef}
        className="graph-scroll"
        onMouseDown={(e) => {
          if ((e.target as HTMLElement).closest('.graph-node-group, .graph-edge-group')) return;
          const el = scrollRef.current;
          if (!el) return;
          setDragState({
            active: true,
            startX: e.clientX,
            startY: e.clientY,
            scrollLeft: el.scrollLeft,
            scrollTop: el.scrollTop,
          });
        }}
        onMouseMove={(e) => {
          if (!dragState?.active || !scrollRef.current) return;
          scrollRef.current.scrollLeft = dragState.scrollLeft - (e.clientX - dragState.startX);
          scrollRef.current.scrollTop = dragState.scrollTop - (e.clientY - dragState.startY);
        }}
        onMouseUp={() => setDragState(null)}
        onMouseLeave={() => setDragState(null)}
      >
        {nodes.length === 0 ? (
          <div className="empty-muted">No modules match the current filter.</div>
        ) : (
          <svg
            width={Math.round(layout.width * zoom)}
            height={Math.round(layout.height * zoom)}
            viewBox={`0 0 ${layout.width} ${layout.height}`}
            className="graph-svg"
            role="img"
            aria-label="Interactive repository dependency graph"
            style={{ cursor: dragState?.active ? 'grabbing' : 'grab' }}
          >
            <defs>
              <marker id="g-arr-ctx" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
                <polygon points="0 0, 8 3, 0 6" fill="#64748b" />
              </marker>
              <marker id="g-arr-in" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
                <polygon points="0 0, 8 3, 0 6" fill="#38bdf8" />
              </marker>
              <marker id="g-arr-add" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
                <polygon points="0 0, 8 3, 0 6" fill="#10b981" />
              </marker>
              <marker id="g-arr-rem" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
                <polygon points="0 0, 8 3, 0 6" fill="#ef4444" />
              </marker>
              <marker id="g-arr-viol" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
                <polygon points="0 0, 8 3, 0 6" fill="#f43f5e" />
              </marker>
            </defs>

            {edgesToDraw.map((edge) => {
              const p1 = layout.positions.get(edge.from);
              const p2 = layout.positions.get(edge.to);
              if (!p1 || !p2) return null;

              const x1 = p1.x + layout.nodeW;
              const y1 = p1.y + layout.nodeH / 2;
              const x2 = p2.x;
              const y2 = p2.y + layout.nodeH / 2;

              let pathD: string;
              if (vertical) {
                const sx=p1.x+layout.nodeW/2, sy=p1.y+layout.nodeH;
                const tx=p2.x+layout.nodeW/2, ty=p2.y;
                const mid=(sy+ty)/2;
                pathD=`M ${sx} ${sy} C ${sx} ${mid}, ${tx} ${mid}, ${tx} ${ty}`;
              } else if (edge.from === edge.to) {
                const cx = p1.x + layout.nodeW / 2;
                const cy = p1.y;
                pathD = `M ${cx - 20} ${cy} C ${cx - 30} ${cy - 44}, ${cx + 30} ${cy - 44}, ${cx + 20} ${cy}`;
              } else if (x2 >= x1 - 10) {
                const curve = Math.max(48, Math.abs(x2 - x1) * 0.45);
                pathD = `M ${x1} ${y1} C ${x1 + curve} ${y1}, ${x2 - curve} ${y2}, ${x2} ${y2}`;
              } else {
                const sx = p1.x + layout.nodeW / 2;
                const sy = p1.y + layout.nodeH;
                const tx = p2.x + layout.nodeW / 2;
                const ty = p2.y + layout.nodeH;
                const arcY = Math.max(sy, ty) + 48;
                pathD = `M ${sx} ${sy} C ${sx} ${arcY}, ${tx} ${arcY}, ${tx} ${ty}`;
              }

              const hasFinding = Boolean(edge.finding);
              const isSelected = edge.id === selectedEdgeId;
              const touchesSelected =
                Boolean(selectedFile) && (edge.from === selectedFile || edge.to === selectedFile);
              const isInboundSelected = selectedFile && edge.to === selectedFile;
              const isOutboundSelected = selectedFile && edge.from === selectedFile;

              const dimmed =
                Boolean(selectedFile) &&
                !touchesSelected &&
                !hasFinding &&
                edge.change === 'existing' &&
                edgesToDraw.length > 12;

              const color = hasFinding
                ? '#f43f5e'
                : edge.change === 'added'
                  ? '#10b981'
                  : edge.change === 'removed'
                    ? '#ef4444'
                    : isOutboundSelected
                      ? '#10b981'
                      : isInboundSelected
                        ? '#38bdf8'
                        : '#64748b';

              const marker = hasFinding
                ? 'g-arr-viol'
                : edge.change === 'added' || isOutboundSelected
                  ? 'g-arr-add'
                  : edge.change === 'removed'
                    ? 'g-arr-rem'
                    : isInboundSelected
                      ? 'g-arr-in'
                      : 'g-arr-ctx';

              const strokeW = isSelected ? 3.5 : hasFinding ? 3 : touchesSelected || edge.change !== 'existing' ? 2.2 : 1.3;
              const dash = edge.change === 'removed' ? '6 4' : edge.isTypeOnly ? '4 4' : undefined;

              return (
                <g
                  key={edge.id}
                  className="graph-edge-group"
                  style={{ opacity: dimmed ? 0.14 : 0.95 }}
                  role="button"
                  tabIndex={0}
                  aria-label={`Dependency from ${edge.from} to ${edge.to}${edge.finding ? `: ${edge.finding.shortWhy}` : ''}`}
                  onClick={() => onSelectEdge(edge)}
                  onFocus={() => hasFinding && setHoveredWhyId(edge.id)}
                  onBlur={() => hasFinding && setHoveredWhyId(null)}
                  onMouseEnter={() => hasFinding && setHoveredWhyId(edge.id)}
                  onMouseLeave={() => hasFinding && setHoveredWhyId(null)}
                  onKeyDown={(evKey) => {
                    if (evKey.key === 'Enter' || evKey.key === ' ') {
                      evKey.preventDefault();
                      onSelectEdge(edge);
                    }
                  }}
                >
                  <path d={pathD} fill="none" stroke="transparent" strokeWidth={14} />
                  <path
                    d={pathD}
                    fill="none"
                    stroke={color}
                    strokeWidth={strokeW}
                    strokeDasharray={dash}
                    markerEnd={`url(#${marker})`}
                  />
                </g>
              );
            })}

            {nodes.map((nodeId) => {
              const pos = layout.positions.get(nodeId);
              if (!pos) return null;
              const mod = moduleMap.get(nodeId);
              const chg = changeByNode.get(nodeId);
              const isSelected = nodeId === selectedFile;
              const isDimmed =
                Boolean(selectedFile) &&
                focusedSet.size > 0 &&
                !focusedSet.has(nodeId) &&
                nodes.length > 14 &&
                !chg;

              const stroke = isSelected
                ? '#38bdf8'
                : chg === 'added'
                  ? '#10b981'
                  : chg === 'removed'
                    ? '#ef4444'
                    : chg === 'modified'
                      ? '#f59e0b'
                      : '#334155';

              const fill = isSelected
                ? '#0c233a'
                : chg === 'added'
                  ? '#052e16'
                  : chg === 'removed'
                    ? '#450a0a'
                    : '#131d31';

              const parts = nodeId.split('/');
              const shortName = parts.pop() ?? nodeId;
              const folderPath = parts.join('/');
              const modOwnership = ownership?.modules[nodeId];
              const owners = modOwnership?.declaredOwners ?? [];
              const accent =
                owners.length === 1
                  ? ownerColorMap?.get(owners[0])
                  : isSelected
                    ? '#38bdf8'
                    : '#475569';

              return (
                <g
                  key={nodeId}
                  transform={`translate(${pos.x}, ${pos.y})`}
                  className="graph-node-group"
                  style={{ opacity: isDimmed ? 0.32 : 1 }}
                  role="button"
                  tabIndex={0}
                  aria-label={`Module ${nodeId}, in ${mod?.inDegree ?? 0}, out ${mod?.outDegree ?? 0}`}
                  onClick={() => mod && onSelectNode(mod)}
                  onKeyDown={(evKey) => {
                    if ((evKey.key === 'Enter' || evKey.key === ' ') && mod) {
                      evKey.preventDefault();
                      onSelectNode(mod);
                    }
                  }}
                >
                  <rect
                    width={layout.nodeW}
                    height={layout.nodeH}
                    rx={10}
                    fill={fill}
                    stroke={isSelected ? '#38bdf8' : stroke}
                    strokeWidth={isSelected ? 2.5 : 1.4}
                  />
                  <rect x={0} y={6} width={4} height={layout.nodeH - 12} rx={2} fill={accent} />
                  <text x={14} y={22} fill="#f8fafc" fontSize={13} fontWeight={600}>
                    {shortName.length > 22 ? `${shortName.slice(0, 19)}...` : shortName}
                  </text>
                  <text x={14} y={39} fill="#94a3b8" fontSize={10} fontFamily="Consolas, monospace">
                    {(folderPath || 'root').length > 26
                      ? `...${(folderPath || 'root').slice(-23)}`
                      : folderPath || 'root'}
                  </text>
                  {mod && (
                    <g transform={`translate(${layout.nodeW - 58}, 10)`}>
                      <rect width={48} height={18} rx={5} fill="#0f172a" stroke="#334155" />
                      <text x={24} y={13} textAnchor="middle" fill="#cbd5e1" fontSize={10}>
                        {mod.inDegree}↓ {mod.outDegree}↑
                      </text>
                    </g>
                  )}
                </g>
              );
            })}

            {edgesToDraw.map((edge) => {
              const p1 = layout.positions.get(edge.from);
              const p2 = layout.positions.get(edge.to);
              if (!p1 || !p2) return null;
              const ev = edge.evidence[0];
              const badgeText = edge.finding
                ? `WHY: ${edge.finding.shortWhy}`
                : edge.change === 'added'
                  ? `+ ${ev ? `L${ev.span.startLine}` : 'added'}`
                  : edge.change === 'removed'
                    ? '- removed'
                    : null;
              if (!badgeText) return null;

              const x1 = p1.x + layout.nodeW;
              const y1 = p1.y + layout.nodeH / 2;
              const x2 = p2.x;
              const y2 = p2.y + layout.nodeH / 2;

              let lx: number;
              let ly: number;
              if (edge.from === edge.to) {
                lx = p1.x + layout.nodeW / 2;
                ly = p1.y - 38;
              } else if (x2 >= x1 - 10) {
                lx = (x1 + x2) / 2;
                ly = (y1 + y2) / 2 - 12;
              } else {
                const sx = p1.x + layout.nodeW / 2;
                const sy = p1.y + layout.nodeH;
                const tx = p2.x + layout.nodeW / 2;
                const ty = p2.y + layout.nodeH;
                lx = (sx + tx) / 2;
                ly = Math.max(sy, ty) + 38;
              }

              const hasFinding = Boolean(edge.finding);
              const isSelected = edge.id === selectedEdgeId;
              const color = hasFinding ? '#f43f5e' : edge.change === 'added' ? '#10b981' : '#ef4444';
              const shown = badgeText.length > 64 ? `${badgeText.slice(0, 61)}...` : badgeText;
              const badgeW = Math.min(440, Math.max(110, shown.length * 6.8 + 22));

              return (
                <g
                  key={`lbl-${edge.id}`}
                  transform={`translate(${lx - badgeW / 2}, ${ly - 12})`}
                  className="graph-edge-group"
                  onClick={() => onSelectEdge(edge)}
                  onMouseEnter={() => hasFinding && setHoveredWhyId(edge.id)}
                  onMouseLeave={() => hasFinding && setHoveredWhyId(null)}
                >
                  <rect
                    width={badgeW}
                    height={22}
                    rx={6}
                    fill={hasFinding ? '#4c0519' : '#0f172a'}
                    stroke={color}
                    strokeWidth={isSelected ? 2 : 1.2}
                  />
                  <text x={badgeW / 2} y={15} textAnchor="middle" fill="#f8fafc" fontSize={11} fontWeight={600}>
                    {shown}
                  </text>
                </g>
              );
            })}
          </svg>
        )}
      </div>
    </div>
  );
};
