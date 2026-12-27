import type { DiffReport, RuleFinding, SnapshotGraph } from '../types';

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function sanitizeDownloadFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/_{2,}/g, '_');
}

export interface PositionedGraphLayout {
  width: number;
  height: number;
  graphHeight: number;
  nodeW: number;
  nodeH: number;
  positions: Map<string, { x: number; y: number }>;
  columns: Map<number, string[]>;
}

export function computeDeterministicLayout(
  nodeIds: string[],
  edges: Array<{ from: string; to: string }>,
  headerH = 92,
  footerH = 120,
): PositionedGraphLayout {
  const sorted = [...nodeIds].sort();
  const nodeSet = new Set(sorted);
  const outMap = new Map<string, string[]>();
  const inDeg = new Map<string, number>();

  for (const n of sorted) {
    outMap.set(n, []);
    inDeg.set(n, 0);
  }
  for (const e of edges) {
    if (nodeSet.has(e.from) && nodeSet.has(e.to) && e.from !== e.to) {
      outMap.get(e.from)!.push(e.to);
      inDeg.set(e.to, (inDeg.get(e.to) ?? 0) + 1);
    }
  }

  const colAssign = new Map<string, number>();
  const queue = sorted.filter((n) => (inDeg.get(n) ?? 0) === 0);
  const visited = new Set<string>(queue);
  for (const q of queue) colAssign.set(q, 0);

  let qi = 0;
  while (qi < queue.length) {
    const cur = queue[qi++];
    const curCol = colAssign.get(cur) ?? 0;
    for (const nxt of (outMap.get(cur) ?? []).sort()) {
      const nextCol = Math.min(curCol + 1, 6);
      if (!visited.has(nxt)) {
        visited.add(nxt);
        colAssign.set(nxt, nextCol);
        queue.push(nxt);
      } else if ((colAssign.get(nxt) ?? 0) < nextCol) {
        colAssign.set(nxt, nextCol);
      }
    }
  }

  let fallback = 0;
  for (const n of sorted) {
    if (!colAssign.has(n)) {
      colAssign.set(n, fallback % 4);
      fallback++;
    }
  }

  const columns = new Map<number, string[]>();
  for (const n of sorted) {
    const col = colAssign.get(n) ?? 0;
    const arr = columns.get(col) ?? [];
    arr.push(n);
    columns.set(col, arr);
  }

  const colKeys = Array.from(columns.keys()).sort((a, b) => a - b);

  const nodeW = 240;
  const nodeH = 58;
  const colGap = 150;
  const rowGap = 24;
  const subColGap = 28;
  const maxRowsPerSubCol = 10;
  const padX = 48;

  const positions = new Map<string, { x: number; y: number }>();
  let curX = padX;
  let maxRight = 960;
  let maxBottom = headerH + 220;

  for (const ck of colKeys) {
    const colNodes = columns.get(ck)!;
    const subColCount = Math.max(1, Math.ceil(colNodes.length / maxRowsPerSubCol));
    colNodes.forEach((n, idx) => {
      const subCol = Math.floor(idx / maxRowsPerSubCol);
      const row = idx % maxRowsPerSubCol;
      const x = curX + subCol * (nodeW + subColGap);
      const y = headerH + 28 + row * (nodeH + rowGap);
      positions.set(n, { x, y });
      if (x + nodeW > maxRight) maxRight = x + nodeW;
      if (y + nodeH > maxBottom) maxBottom = y + nodeH;
    });
    curX += subColCount * nodeW + (subColCount - 1) * subColGap + colGap;
  }

  const width = Math.max(1060, maxRight + padX);
  const graphHeight = Math.max(260, maxBottom - headerH + 48);
  const height = headerH + graphHeight + footerH + 24;

  return { width, height, graphHeight, nodeW, nodeH, positions, columns };
}

export function buildSelectedDiffSvgForExport(
  report: DiffReport,
  visibleNodeIds: Set<string>,
  showContextEdges: boolean,
): { svg: string; width: number; height: number } {
  const baseShort = report.base.meta.commitId.slice(0, 7);
  const headShort = report.head.meta.commitId.slice(0, 7);
  const nodes = Array.from(visibleNodeIds).sort();

  const findingByEdge = new Map<string, RuleFinding>();
  for (const f of report.findings) {
    if (f.edgeId && (f.status === 'new' || f.status === 'existing')) {
      findingByEdge.set(f.edgeId, f);
    }
  }

  const addedIds = new Set(report.addedEdges.map((e) => e.id));
  const contextEdges = showContextEdges
    ? report.head.edges.filter(
        (e) => visibleNodeIds.has(e.from) && visibleNodeIds.has(e.to) && !addedIds.has(e.id),
      )
    : [];
  const addedEdges = report.addedEdges.filter(
    (e) => visibleNodeIds.has(e.from) && visibleNodeIds.has(e.to),
  );
  const removedEdges = report.removedEdges.filter(
    (e) => visibleNodeIds.has(e.from) && visibleNodeIds.has(e.to),
  );

  const activeFindings = report.findings.filter(
    (f) => f.status === 'new' || f.status === 'existing',
  );
  const footerH = Math.max(76, 40 + activeFindings.length * 44);
  const headerH = 112;

  const layout = computeDeterministicLayout(
    nodes,
    [...contextEdges, ...addedEdges],
    headerH,
    footerH,
  );
  const { width, height, graphHeight, nodeW, nodeH, positions } = layout;

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<defs>`,
    `  <marker id="arr-ctx" markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto"><polygon points="0 0, 10 3.5, 0 7" fill="#64748b"/></marker>`,
    `  <marker id="arr-add" markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto"><polygon points="0 0, 10 3.5, 0 7" fill="#059669"/></marker>`,
    `  <marker id="arr-rem" markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto"><polygon points="0 0, 10 3.5, 0 7" fill="#dc2626"/></marker>`,
    `  <marker id="arr-viol" markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto"><polygon points="0 0, 10 3.5, 0 7" fill="#e11d48"/></marker>`,
    `</defs>`,
    `<rect width="${width}" height="${height}" fill="#0f172a"/>`,
    `<rect x="16" y="16" width="${width - 32}" height="86" rx="10" fill="#1e293b" stroke="#334155"/>`,
    `<text x="32" y="42" fill="#f8fafc" font-family="Segoe UI, Arial, sans-serif" font-size="16" font-weight="700">RepoLab Diff: ${escapeXml(report.head.meta.repositoryName)} (${escapeXml(report.base.meta.refName)} ${escapeXml(baseShort)} -&gt; ${escapeXml(report.head.meta.refName)} ${escapeXml(headShort)})</text>`,
    `<text x="32" y="64" fill="#94a3b8" font-family="Segoe UI, Arial, sans-serif" font-size="12">Visible nodes: ${nodes.length} | Added: ${addedEdges.length} | Removed: ${removedEdges.length} | Findings: ${activeFindings.length}</text>`,
    `<g transform="translate(32, 78)">`,
    `  <rect x="0" y="0" width="12" height="12" rx="2" fill="#059669"/><text x="18" y="10" fill="#cbd5e1" font-family="Segoe UI, Arial, sans-serif" font-size="11">Added Edge</text>`,
    `  <rect x="115" y="0" width="12" height="12" rx="2" fill="#dc2626"/><text x="133" y="10" fill="#cbd5e1" font-family="Segoe UI, Arial, sans-serif" font-size="11">Removed Edge</text>`,
    `  <rect x="245" y="0" width="12" height="12" rx="2" fill="#e11d48"/><text x="263" y="10" fill="#cbd5e1" font-family="Segoe UI, Arial, sans-serif" font-size="11">Rule Violation / New Cycle</text>`,
    `  <rect x="440" y="0" width="12" height="12" rx="2" fill="#64748b"/><text x="458" y="10" fill="#cbd5e1" font-family="Segoe UI, Arial, sans-serif" font-size="11">Unchanged Context</text>`,
    `</g>`,
  ];

  const labelOverlays: string[] = [];

  const drawEdge = (
    from: string,
    to: string,
    color: string,
    marker: string,
    dashed: boolean,
    strokeW: number,
    label?: string,
    curveOffset = 0,
  ) => {
    const p1 = positions.get(from);
    const p2 = positions.get(to);
    if (!p1 || !p2) return;

    const x1 = p1.x + nodeW;
    const y1 = p1.y + nodeH / 2;
    const x2 = p2.x;
    const y2 = p2.y + nodeH / 2;

    let d: string;
    let lx: number;
    let ly: number;

    if (from === to) {
      const cx = p1.x + nodeW / 2;
      const cy = p1.y;
      d = `M ${cx - 20} ${cy} C ${cx - 30} ${cy - 44}, ${cx + 30} ${cy - 44}, ${cx + 20} ${cy}`;
      lx = cx;
      ly = cy - 38;
    } else if (x2 >= x1) {
      const mx = (x1 + x2) / 2;
      const cy = (y1 + y2) / 2 + curveOffset;
      d = `M ${x1} ${y1} Q ${mx} ${cy}, ${x2} ${y2}`;
      lx = mx;
      ly = (y1 + y2) / 2 + curveOffset * 0.5 - 10;
    } else {
      const sx = p1.x + nodeW / 2;
      const sy = p1.y + nodeH;
      const tx = p2.x + nodeW / 2;
      const ty = p2.y + nodeH;
      const arcY = Math.max(sy, ty) + 58;
      d = `M ${sx} ${sy} C ${sx} ${arcY}, ${tx} ${arcY}, ${tx} ${ty}`;
      lx = (sx + tx) / 2;
      ly = arcY - 8;
    }

    parts.push(
      `<path d="${d}" fill="none" stroke="${color}" stroke-width="${strokeW}"${dashed ? ' stroke-dasharray="6 4"' : ''} marker-end="url(#${marker})"/>`,
    );

    if (label) {
      const safe = escapeXml(label.slice(0, 96));
      const boxW = Math.min(580, Math.max(130, safe.length * 6.8 + 26));
      labelOverlays.push(
        `<rect x="${lx - boxW / 2}" y="${ly - 13}" width="${boxW}" height="22" rx="6" fill="#1e293b" stroke="${color}"/>`,
        `<text x="${lx}" y="${ly + 2}" text-anchor="middle" fill="#f8fafc" font-family="Segoe UI, Arial, sans-serif" font-size="11" font-weight="600">${safe}</text>`,
      );
    }
  };

  for (const e of contextEdges) drawEdge(e.from, e.to, '#64748b', 'arr-ctx', e.isTypeOnly, 1.5);
  for (const e of removedEdges) {
    const ev = e.evidence[0];
    drawEdge(e.from, e.to, '#dc2626', 'arr-rem', true, 2.2, ev ? `- removed (${ev.sourcePath}:${ev.span.startLine})` : '- removed', -36);
  }
  for (const e of addedEdges) {
    const finding = findingByEdge.get(e.id);
    const ev = e.evidence[0];
    const loc = ev ? `${ev.sourcePath}:${ev.span.startLine}` : '';
    const p1 = positions.get(e.from);
    const p2 = positions.get(e.to);
    const spansMultipleCols = p1 && p2 && p2.x - (p1.x + nodeW) > 220;
    const curveOffset = spansMultipleCols ? 96 : 0;
    if (finding) {
      drawEdge(e.from, e.to, '#e11d48', 'arr-viol', false, 3, `WHY: ${finding.shortWhy} (${loc})`, curveOffset);
    } else {
      drawEdge(e.from, e.to, '#059669', 'arr-add', false, 2.5, `+ added (${loc})`, curveOffset);
    }
  }

  for (const n of nodes) {
    const pos = positions.get(n)!;
    const isAdded = report.moduleChanges.some((m) => m.id === n && m.change === 'added');
    const isRemoved = report.moduleChanges.some((m) => m.id === n && m.change === 'removed');
    const border = isAdded ? '#10b981' : isRemoved ? '#ef4444' : '#475569';
    const fill = isAdded ? '#064e3b' : isRemoved ? '#450a0a' : '#1e293b';
    const shortName = n.split('/').pop() ?? n;
    parts.push(
      `<rect x="${pos.x}" y="${pos.y}" width="${nodeW}" height="${nodeH}" rx="8" fill="${fill}" stroke="${border}" stroke-width="1.8"/>`,
      `<text x="${pos.x + 12}" y="${pos.y + 22}" fill="#f8fafc" font-family="Segoe UI, Arial, sans-serif" font-size="13" font-weight="600">${escapeXml(shortName)}</text>`,
      `<text x="${pos.x + 12}" y="${pos.y + 40}" fill="#94a3b8" font-family="Consolas, monospace" font-size="10">${escapeXml(n.slice(0, 32))}</text>`,
    );
  }

  parts.push(...labelOverlays);

  const footerY = headerH + graphHeight;
  parts.push(
    `<rect x="16" y="${footerY}" width="${width - 32}" height="${footerH}" rx="10" fill="#1e293b" stroke="#334155"/>`,
    `<text x="32" y="${footerY + 24}" fill="#f8fafc" font-family="Segoe UI, Arial, sans-serif" font-size="13" font-weight="700">Rule Explanations &amp; Source Evidence (Report-Only)</text>`,
  );

  if (activeFindings.length === 0) {
    parts.push(
      `<text x="32" y="${footerY + 48}" fill="#34d399" font-family="Segoe UI, Arial, sans-serif" font-size="12">No rule violations detected in selected diff.</text>`,
    );
  } else {
    activeFindings.forEach((f, idx) => {
      const fy = footerY + 48 + idx * 42;
      const refs = f.sourceRefs
        .map((r) => (r.span ? `${r.file}:${r.span.startLine}` : r.file))
        .join(', ');
      parts.push(
        `<text x="32" y="${fy}" fill="#fda4af" font-family="Segoe UI, Arial, sans-serif" font-size="12" font-weight="700">[${escapeXml(f.ruleId)}] ${escapeXml(f.shortWhy)}</text>`,
        `<text x="32" y="${fy + 16}" fill="#cbd5e1" font-family="Consolas, monospace" font-size="11">Source: ${escapeXml(refs.slice(0, 130))}</text>`,
      );
    });
  }

  parts.push('</svg>');
  return { svg: parts.join('\n'), width, height };
}

export function buildFullMapSvgForExport(snapshot: SnapshotGraph): { svg: string; width: number; height: number } {
  const nodes = snapshot.modules.map((m) => m.id);
  const layout = computeDeterministicLayout(nodes, snapshot.edges, 80, 32);
  const { width, height, nodeW, nodeH, positions } = layout;
  const shortCommit = snapshot.meta.commitId.slice(0, 7);

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<defs><marker id="arr-ctx" markerWidth="10" markerHeight="7" refX="9" refY="3.5" orient="auto"><polygon points="0 0, 10 3.5, 0 7" fill="#64748b"/></marker></defs>`,
    `<rect width="${width}" height="${height}" fill="#0f172a"/>`,
    `<rect x="16" y="16" width="${width - 32}" height="52" rx="10" fill="#1e293b" stroke="#334155"/>`,
    `<text x="32" y="47" fill="#f8fafc" font-family="Segoe UI, Arial, sans-serif" font-size="15" font-weight="700">RepoLab Full Map: ${escapeXml(snapshot.meta.repositoryName)} @ ${escapeXml(shortCommit)} (${snapshot.stats.moduleCount} modules, ${snapshot.stats.edgeCount} edges)</text>`,
  ];

  for (const e of snapshot.edges) {
    const p1 = positions.get(e.from);
    const p2 = positions.get(e.to);
    if (!p1 || !p2) continue;
    const x1 = p1.x + nodeW;
    const y1 = p1.y + nodeH / 2;
    const x2 = p2.x;
    const y2 = p2.y + nodeH / 2;
    const mx = (x1 + x2) / 2;
    const d = x2 >= x1
      ? `M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`
      : `M ${p1.x + nodeW / 2} ${p1.y + nodeH} C ${p1.x + nodeW / 2} ${Math.max(p1.y, p2.y) + 96}, ${p2.x + nodeW / 2} ${Math.max(p1.y, p2.y) + 96}, ${p2.x + nodeW / 2} ${p2.y + nodeH}`;
    parts.push(`<path d="${d}" fill="none" stroke="#64748b" stroke-width="1.5"${e.isTypeOnly ? ' stroke-dasharray="4 4"' : ''} marker-end="url(#arr-ctx)"/>`);
  }

  for (const n of nodes) {
    const pos = positions.get(n)!;
    const shortName = n.split('/').pop() ?? n;
    parts.push(
      `<rect x="${pos.x}" y="${pos.y}" width="${nodeW}" height="${nodeH}" rx="8" fill="#1e293b" stroke="#475569" stroke-width="1.5"/>`,
      `<text x="${pos.x + 12}" y="${pos.y + 22}" fill="#f8fafc" font-family="Segoe UI, Arial, sans-serif" font-size="13" font-weight="600">${escapeXml(shortName)}</text>`,
      `<text x="${pos.x + 12}" y="${pos.y + 40}" fill="#94a3b8" font-family="Consolas, monospace" font-size="10">${escapeXml(n.slice(0, 32))}</text>`,
    );
  }

  parts.push('</svg>');
  return { svg: parts.join('\n'), width, height };
}

export async function downloadSvgAsPng(
  svg: string,
  width: number,
  height: number,
  filename: string,
): Promise<void> {
  const safeName = sanitizeDownloadFilename(filename);
  const svgBlob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(svgBlob);

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Failed to render SVG into image for PNG export.'));
      image.src = url;
    });

    const scale = Math.min(2, 4096 / Math.max(width, height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context is unavailable.');
    ctx.scale(canvas.width / width, canvas.height / height);
    ctx.drawImage(img, 0, 0, width, height);

    const pngBlob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new Error('Canvas PNG export returned null blob.'));
      }, 'image/png');
    });

    const pngUrl = URL.createObjectURL(pngBlob);
    const a = document.createElement('a');
    a.href = pngUrl;
    a.download = safeName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(pngUrl);
  } finally {
    URL.revokeObjectURL(url);
  }
}
