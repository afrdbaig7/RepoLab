import { Resvg } from '@resvg/resvg-js';
import type { DiffEdge, DiffReport, RepoLabReport, RuleFinding, SnapshotGraph } from './types.js';

function sanitizeMermaidId(raw: string, idx: number): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_]/g, '_');
  return `n_${idx}_${cleaned.slice(0, 32)}`;
}

export function escapeMermaidText(text: string): string {
  return text
    .replace(/[\r\n]+/g, ' ')
    .replace(/"/g, '#quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\|/g, '/')
    .replace(/\[/g, '(')
    .replace(/\]/g, ')')
    .slice(0, 140);
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function sanitizeFilename(name: string): string {
  return name.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/_{2,}/g, '_');
}

export interface DiffFilterOptions {
  visibleModules?: Set<string>;
  includeContextEdges?: boolean;
}

export function renderDiffMermaid(report: DiffReport, options: DiffFilterOptions = {}): string {
  const baseShort = report.base.meta.commitId.slice(0, 7);
  const headShort = report.head.meta.commitId.slice(0, 7);

  const findingByEdge = new Map<string, RuleFinding>();
  for (const f of report.findings) {
    if (f.edgeId && (f.status === 'new' || f.status === 'existing')) {
      findingByEdge.set(f.edgeId, f);
    }
  }

  const changedEdges: DiffEdge[] = [...report.addedEdges, ...report.removedEdges].filter((e) => {
    if (!options.visibleModules) return true;
    return options.visibleModules.has(e.from) && options.visibleModules.has(e.to);
  });

  const changedModules = new Set<string>();
  for (const e of changedEdges) {
    changedModules.add(e.from);
    changedModules.add(e.to);
  }
  const relevantNodes = new Set<string>(changedModules);
  for (const c of report.cycleDiffs) {
    if (c.classification === 'new' || c.classification === 'expanded') {
      for (const m of c.members) {
        if (!options.visibleModules || options.visibleModules.has(m)) {
          relevantNodes.add(m);
        }
      }
    }
  }

  // Include 1-hop context neighbors of changed modules when enabled
  if (options.includeContextEdges ?? true) {
    for (const e of report.head.edges) {
      if (changedModules.has(e.from) || changedModules.has(e.to)) {
        if (!options.visibleModules || (options.visibleModules.has(e.from) && options.visibleModules.has(e.to))) {
          relevantNodes.add(e.from);
          relevantNodes.add(e.to);
        }
      }
    }
  }

  const contextEdges = (options.includeContextEdges ?? true)
    ? report.head.edges.filter(
        (e) =>
          relevantNodes.has(e.from) &&
          relevantNodes.has(e.to) &&
          !changedEdges.some((ce) => ce.from === e.from && ce.to === e.to),
      )
    : [];

  if (relevantNodes.size === 0) {
    for (const m of report.head.modules.slice(0, 12)) {
      if (!options.visibleModules || options.visibleModules.has(m.id)) {
        relevantNodes.add(m.id);
      }
    }
  }

  const sortedNodes = Array.from(relevantNodes).sort();
  const nodeIds = new Map<string, string>();
  sortedNodes.forEach((n, idx) => nodeIds.set(n, sanitizeMermaidId(n, idx)));

  const lines: string[] = [
    `%% RepoLab Diff: ${report.head.meta.repositoryName} (${baseShort}..${headShort})`,
    'flowchart LR',
    `  subgraph Legend["Legend (${escapeMermaidText(baseShort)} -> ${escapeMermaidText(headShort)})"]`,
    '    direction LR',
    '    L_add["+ Added Edge"]:::addedNode',
    '    L_rem["- Removed Edge"]:::removedNode',
    '    L_viol["! Rule / Cycle Finding"]:::violNode',
    '  end',
  ];

  for (const modPath of sortedNodes) {
    const id = nodeIds.get(modPath)!;
    const label = escapeMermaidText(modPath);
    const isAdded = report.moduleChanges.some((m) => m.id === modPath && m.change === 'added');
    const isRemoved = report.moduleChanges.some((m) => m.id === modPath && m.change === 'removed');
    const cls = isAdded ? ':::addedNode' : isRemoved ? ':::removedNode' : '';
    lines.push(`  ${id}["${label}"]${cls}`);
  }

  let edgeIdx = 0;
  const violationEdgeIndices: number[] = [];
  const addedEdgeIndices: number[] = [];
  const removedEdgeIndices: number[] = [];

  for (const e of contextEdges) {
    const fromId = nodeIds.get(e.from);
    const toId = nodeIds.get(e.to);
    if (!fromId || !toId) continue;
    const ev = e.evidence[0];
    const lineTag = ev ? `L${ev.span.startLine}` : '';
    lines.push(`  ${fromId} -->|"${escapeMermaidText(lineTag)}"| ${toId}`);
    edgeIdx++;
  }

  for (const e of report.addedEdges) {
    const fromId = nodeIds.get(e.from);
    const toId = nodeIds.get(e.to);
    if (!fromId || !toId) continue;
    const ev = e.evidence[0];
    const loc = ev ? `${ev.sourcePath}:${ev.span.startLine}` : '';
    const finding = findingByEdge.get(e.id);
    const label = finding
      ? `! WHY: ${finding.shortWhy} (${loc})`
      : `+ added (${loc})`;
    lines.push(`  ${fromId} ==>|"${escapeMermaidText(label)}"| ${toId}`);
    if (finding) {
      violationEdgeIndices.push(edgeIdx);
    } else {
      addedEdgeIndices.push(edgeIdx);
    }
    edgeIdx++;
  }

  for (const e of report.removedEdges) {
    const fromId = nodeIds.get(e.from);
    const toId = nodeIds.get(e.to);
    if (!fromId || !toId) continue;
    const ev = e.evidence[0];
    const loc = ev ? `base L${ev.span.startLine}` : 'removed';
    lines.push(`  ${fromId} -.->|"${escapeMermaidText(`- removed (${loc})`)}"| ${toId}`);
    removedEdgeIndices.push(edgeIdx);
    edgeIdx++;
  }

  lines.push('  classDef addedNode fill:#ecfdf5,stroke:#059669,color:#065f46');
  lines.push('  classDef removedNode fill:#fef2f2,stroke:#dc2626,color:#991b1b');
  lines.push('  classDef violNode fill:#fff1f2,stroke:#e11d48,color:#881337');

  if (addedEdgeIndices.length > 0) {
    lines.push(`  linkStyle ${addedEdgeIndices.join(',')} stroke:#059669,stroke-width:2.5px`);
  }
  if (removedEdgeIndices.length > 0) {
    lines.push(`  linkStyle ${removedEdgeIndices.join(',')} stroke:#dc2626,stroke-dasharray:5 5`);
  }
  if (violationEdgeIndices.length > 0) {
    lines.push(`  linkStyle ${violationEdgeIndices.join(',')} stroke:#e11d48,stroke-width:3px`);
  }

  return lines.join('\n') + '\n';
}

export function renderFullMapMermaid(snapshot: SnapshotGraph): string {
  const shortCommit = snapshot.meta.commitId.slice(0, 7);
  const lines: string[] = [
    `%% RepoLab Full Map: ${snapshot.meta.repositoryName} @ ${shortCommit}`,
    'flowchart LR',
  ];

  const byGroup = new Map<string, string[]>();
  const nodeIds = new Map<string, string>();
  snapshot.modules.forEach((m, idx) => {
    nodeIds.set(m.id, sanitizeMermaidId(m.id, idx));
    const arr = byGroup.get(m.group) ?? [];
    arr.push(m.id);
    byGroup.set(m.group, arr);
  });

  let gIdx = 0;
  for (const [group, modIds] of Array.from(byGroup.entries()).sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`  subgraph g_${gIdx++}["${escapeMermaidText(group)}"]`);
    for (const m of modIds) {
      lines.push(`    ${nodeIds.get(m)}["${escapeMermaidText(m)}"]`);
    }
    lines.push('  end');
  }

  for (const edge of snapshot.edges) {
    const f = nodeIds.get(edge.from);
    const t = nodeIds.get(edge.to);
    if (!f || !t) continue;
    const arrow = edge.isTypeOnly ? '-.->' : '-->';
    lines.push(`  ${f} ${arrow} ${t}`);
  }

  return lines.join('\n') + '\n';
}

export function renderDiffSvg(report: DiffReport, options: DiffFilterOptions = {}): string {
  const baseShort = report.base.meta.commitId.slice(0, 7);
  const headShort = report.head.meta.commitId.slice(0, 7);

  const findingByEdge = new Map<string, RuleFinding>();
  for (const f of report.findings) {
    if (f.edgeId && (f.status === 'new' || f.status === 'existing')) {
      findingByEdge.set(f.edgeId, f);
    }
  }

  const changedEdges = [...report.addedEdges, ...report.removedEdges].filter((e) => {
    if (!options.visibleModules) return true;
    return options.visibleModules.has(e.from) && options.visibleModules.has(e.to);
  });

  const changedModules = new Set<string>();
  for (const e of changedEdges) {
    changedModules.add(e.from);
    changedModules.add(e.to);
  }
  const relevantSet = new Set<string>(changedModules);
  for (const c of report.cycleDiffs) {
    if (c.classification === 'new' || c.classification === 'expanded') {
      for (const m of c.members) {
        if (!options.visibleModules || options.visibleModules.has(m)) {
          relevantSet.add(m);
        }
      }
    }
  }
  if (options.includeContextEdges ?? true) {
    for (const e of report.head.edges) {
      if (changedModules.has(e.from) || changedModules.has(e.to)) {
        if (!options.visibleModules || (options.visibleModules.has(e.from) && options.visibleModules.has(e.to))) {
          relevantSet.add(e.from);
          relevantSet.add(e.to);
        }
      }
    }
  }
  if (relevantSet.size === 0) {
    for (const m of report.head.modules.slice(0, 12)) {
      if (!options.visibleModules || options.visibleModules.has(m.id)) {
        relevantSet.add(m.id);
      }
    }
  }

  const nodes = Array.from(relevantSet).sort();
  const contextEdges = (options.includeContextEdges ?? true)
    ? report.head.edges.filter(
        (e) =>
          relevantSet.has(e.from) &&
          relevantSet.has(e.to) &&
          !changedEdges.some((ce) => ce.from === e.from && ce.to === e.to),
      )
    : [];

  // Deterministic horizontal layered layout based on topological / lexicographical rank
  const outMap = new Map<string, string[]>();
  const inDegree = new Map<string, number>();
  for (const n of nodes) {
    outMap.set(n, []);
    inDegree.set(n, 0);
  }
  for (const e of [...contextEdges, ...report.addedEdges]) {
    if (relevantSet.has(e.from) && relevantSet.has(e.to) && e.from !== e.to) {
      outMap.get(e.from)!.push(e.to);
      inDegree.set(e.to, (inDegree.get(e.to) ?? 0) + 1);
    }
  }

  const colAssign = new Map<string, number>();
  const queue = nodes.filter((n) => (inDegree.get(n) ?? 0) === 0);
  const visited = new Set<string>(queue);
  for (const q of queue) colAssign.set(q, 0);
  let headIdx = 0;
  while (headIdx < queue.length) {
    const cur = queue[headIdx++];
    const curCol = colAssign.get(cur) ?? 0;
    for (const nxt of (outMap.get(cur) ?? []).sort()) {
      const nextCol = Math.min(curCol + 1, 5);
      if (!visited.has(nxt)) {
        colAssign.set(nxt, nextCol);
        visited.add(nxt);
        queue.push(nxt);
      } else if ((colAssign.get(nxt) ?? 0) < nextCol) {
        colAssign.set(nxt, nextCol);
      }
    }
  }
  let fallbackCol = 0;
  for (const n of nodes) {
    if (!colAssign.has(n)) {
      colAssign.set(n, fallbackCol % 4);
      fallbackCol++;
    }
  }

  const columns = new Map<number, string[]>();
  for (const n of nodes) {
    const c = colAssign.get(n) ?? 0;
    const arr = columns.get(c) ?? [];
    arr.push(n);
    columns.set(c, arr);
  }
  const colKeys = Array.from(columns.keys()).sort((a, b) => a - b);
  const maxRows = Math.max(1, ...Array.from(columns.values()).map((a) => a.length));

  const nodeW = 220;
  const nodeH = 56;
  const colGap = 210;
  const rowGap = 86;
  const padX = 56;
  const headerH = 112;
  const footerFindingsH = Math.max(76, 40 + report.findings.length * 46);

  const width = Math.max(1060, Math.min(2200, padX * 2 + colKeys.length * nodeW + Math.max(0, colKeys.length - 1) * colGap));
  const graphH = Math.max(260, maxRows * nodeH + Math.max(0, maxRows - 1) * rowGap + 96);
  const height = Math.min(1600, headerH + graphH + footerFindingsH + 24);

  const posMap = new Map<string, { x: number; y: number }>();
  colKeys.forEach((ck, ci) => {
    const colNodes = columns.get(ck)!;
    colNodes.forEach((n, ri) => {
      posMap.set(n, {
        x: padX + ci * (nodeW + colGap),
        y: headerH + 34 + ri * (nodeH + rowGap),
      });
    });
  });

  const svgParts: string[] = [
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
    `<text x="32" y="64" fill="#94a3b8" font-family="Segoe UI, Arial, sans-serif" font-size="12">Added edges: ${report.stats.addedEdges} | Removed edges: ${report.stats.removedEdges} | Findings (report-only): ${report.findings.length} | Completeness: ${escapeXml(report.completeness)}</text>`,
    `<g transform="translate(32, 78)">`,
    `  <rect x="0" y="0" width="12" height="12" rx="2" fill="#059669"/><text x="18" y="10" fill="#cbd5e1" font-family="Segoe UI, Arial, sans-serif" font-size="11">Added Edge</text>`,
    `  <rect x="115" y="0" width="12" height="12" rx="2" fill="#dc2626"/><text x="133" y="10" fill="#cbd5e1" font-family="Segoe UI, Arial, sans-serif" font-size="11">Removed Edge</text>`,
    `  <rect x="245" y="0" width="12" height="12" rx="2" fill="#e11d48"/><text x="263" y="10" fill="#cbd5e1" font-family="Segoe UI, Arial, sans-serif" font-size="11">Rule Violation / New Cycle</text>`,
    `  <rect x="440" y="0" width="12" height="12" rx="2" fill="#64748b"/><text x="458" y="10" fill="#cbd5e1" font-family="Segoe UI, Arial, sans-serif" font-size="11">Unchanged Context</text>`,
    `</g>`,
  ];

  const labelOverlays: string[] = [];

  // Draw edges first
  const drawEdge = (
    from: string,
    to: string,
    color: string,
    marker: string,
    dashed: boolean,
    widthPx: number,
    label?: string,
    curveOffset = 0,
  ) => {
    const p1 = posMap.get(from);
    const p2 = posMap.get(to);
    if (!p1 || !p2) return;

    const x1 = p1.x + nodeW;
    const y1 = p1.y + nodeH / 2;
    const x2 = p2.x;
    const y2 = p2.y + nodeH / 2;

    let pathD: string;
    let lx: number;
    let ly: number;

    if (from === to) {
      const cx = p1.x + nodeW / 2;
      const cy = p1.y;
      pathD = `M ${cx - 20} ${cy} C ${cx - 30} ${cy - 44}, ${cx + 30} ${cy - 44}, ${cx + 20} ${cy}`;
      lx = cx;
      ly = cy - 38;
    } else if (x2 >= x1) {
      const mx = (x1 + x2) / 2;
      const cy = (y1 + y2) / 2 + curveOffset;
      pathD = `M ${x1} ${y1} Q ${mx} ${cy}, ${x2} ${y2}`;
      lx = mx;
      ly = (y1 + y2) / 2 + curveOffset * 0.5 - 10;
    } else {
      const sx = p1.x + nodeW / 2;
      const sy = p1.y + nodeH;
      const tx = p2.x + nodeW / 2;
      const ty = p2.y + nodeH;
      const arcY = Math.max(sy, ty) + 58;
      pathD = `M ${sx} ${sy} C ${sx} ${arcY}, ${tx} ${arcY}, ${tx} ${ty}`;
      lx = (sx + tx) / 2;
      ly = arcY - 8;
    }

    const dashAttr = dashed ? ' stroke-dasharray="6 4"' : '';
    svgParts.push(
      `<path d="${pathD}" fill="none" stroke="${color}" stroke-width="${widthPx}"${dashAttr} marker-end="url(#${marker})"/>`,
    );

    if (label) {
      const safeLbl = escapeXml(label.slice(0, 96));
      const boxW = Math.min(580, Math.max(130, safeLbl.length * 6.8 + 26));
      labelOverlays.push(
        `<rect x="${lx - boxW / 2}" y="${ly - 13}" width="${boxW}" height="22" rx="6" fill="#1e293b" stroke="${color}" stroke-width="1.3"/>`,
        `<text x="${lx}" y="${ly + 2}" text-anchor="middle" fill="#f8fafc" font-family="Segoe UI, Arial, sans-serif" font-size="11" font-weight="600">${safeLbl}</text>`,
      );
    }
  };

  for (const e of contextEdges) {
    drawEdge(e.from, e.to, '#64748b', 'arr-ctx', e.isTypeOnly, 1.5);
  }
  for (const e of report.removedEdges) {
    if (!relevantSet.has(e.from) || !relevantSet.has(e.to)) continue;
    const ev = e.evidence[0];
    const lbl = ev ? `- removed (${ev.sourcePath}:${ev.span.startLine})` : '- removed';
    drawEdge(e.from, e.to, '#dc2626', 'arr-rem', true, 2.2, lbl, -36);
  }
  for (const e of report.addedEdges) {
    if (!relevantSet.has(e.from) || !relevantSet.has(e.to)) continue;
    const finding = findingByEdge.get(e.id);
    const ev = e.evidence[0];
    const loc = ev ? `${ev.sourcePath}:${ev.span.startLine}` : '';
    const p1 = posMap.get(e.from);
    const p2 = posMap.get(e.to);
    const spansMultipleCols = p1 && p2 && p2.x - (p1.x + nodeW) > colGap + 10;
    const curveOffset = spansMultipleCols ? 96 : 0;
    if (finding) {
      drawEdge(e.from, e.to, '#e11d48', 'arr-viol', false, 3, `WHY: ${finding.shortWhy} (${loc})`, curveOffset);
    } else {
      drawEdge(e.from, e.to, '#059669', 'arr-add', false, 2.5, `+ added (${loc})`, curveOffset);
    }
  }

  // Draw nodes
  for (const n of nodes) {
    const pos = posMap.get(n)!;
    const isAdded = report.moduleChanges.some((m) => m.id === n && m.change === 'added');
    const isRemoved = report.moduleChanges.some((m) => m.id === n && m.change === 'removed');
    const border = isAdded ? '#10b981' : isRemoved ? '#ef4444' : '#475569';
    const fill = isAdded ? '#064e3b' : isRemoved ? '#450a0a' : '#1e293b';
    const shortName = n.split('/').pop() ?? n;
    svgParts.push(
      `<rect x="${pos.x}" y="${pos.y}" width="${nodeW}" height="${nodeH}" rx="8" fill="${fill}" stroke="${border}" stroke-width="1.8"/>`,
      `<text x="${pos.x + 12}" y="${pos.y + 22}" fill="#f8fafc" font-family="Segoe UI, Arial, sans-serif" font-size="13" font-weight="600">${escapeXml(shortName)}</text>`,
      `<text x="${pos.x + 12}" y="${pos.y + 40}" fill="#94a3b8" font-family="Consolas, monospace" font-size="10">${escapeXml(n.slice(0, 32))}</text>`,
    );
  }

  // Draw edge labels on top of nodes so WHY badges are never clipped
  svgParts.push(...labelOverlays);

  // Findings & Source Evidence footer
  const footerY = headerH + graphH;
  svgParts.push(
    `<rect x="16" y="${footerY}" width="${width - 32}" height="${footerFindingsH}" rx="10" fill="#1e293b" stroke="#334155"/>`,
    `<text x="32" y="${footerY + 24}" fill="#f8fafc" font-family="Segoe UI, Arial, sans-serif" font-size="13" font-weight="700">Rule Explanations &amp; Source Evidence (Report-Only)</text>`,
  );

  if (report.findings.length === 0) {
    svgParts.push(
      `<text x="32" y="${footerY + 48}" fill="#34d399" font-family="Segoe UI, Arial, sans-serif" font-size="12">No rule violations detected between ${escapeXml(baseShort)} and ${escapeXml(headShort)}.</text>`,
    );
  } else {
    report.findings.forEach((f, idx) => {
      const fy = footerY + 48 + idx * 42;
      const refText = f.sourceRefs
        .map((r) => (r.span ? `${r.file}:${r.span.startLine}` : r.file))
        .join(', ');
      svgParts.push(
        `<text x="32" y="${fy}" fill="#fda4af" font-family="Segoe UI, Arial, sans-serif" font-size="12" font-weight="700">[${escapeXml(f.ruleId)}] ${escapeXml(f.shortWhy)}</text>`,
        `<text x="32" y="${fy + 16}" fill="#cbd5e1" font-family="Consolas, monospace" font-size="11">Source: ${escapeXml(refText.slice(0, 130))}</text>`,
      );
    });
  }

  svgParts.push('</svg>');
  return svgParts.join('\n');
}

export function renderDiffPng(report: DiffReport, options: DiffFilterOptions = {}): Buffer {
  const svg = renderDiffSvg(report, options);
  const resvg = new Resvg(svg, {
    fitTo: {
      mode: 'width',
      value: 1400,
    },
  });
  const rendered = resvg.render();
  return rendered.asPng();
}

export function renderStandaloneHtml(
  report: RepoLabReport,
  viewerHtmlTemplate: string,
): string {
  const escapedJson = JSON.stringify(report).replace(/</g, '\\u003c');
  const injection = `<script id="repolab-report" type="application/json">${escapedJson}</script>`;
  if (viewerHtmlTemplate.includes('<!--REPOLAB_REPORT_DATA-->')) {
    return viewerHtmlTemplate.replace('<!--REPOLAB_REPORT_DATA-->', () => injection);
  }
  return viewerHtmlTemplate.replace('</head>', () => `${injection}\n</head>`);
}

function escapeMdCell(text: string): string {
  return text.replace(/[\r\n|]+/g, ' ').replace(/`/g, "'").trim();
}

export function renderJobSummaryMarkdown(report: DiffReport): string {
  const baseShort = report.base.meta.commitId.slice(0, 7);
  const headShort = report.head.meta.commitId.slice(0, 7);
  const polShort = report.policy?.policyRevision
    ? report.policy.policyRevision.slice(0, 7)
    : baseShort;

  const newBlocking = report.findings.filter(
    (f) =>
      f.origin === 'approved_rule' &&
      f.status === 'new' &&
      f.severity === 'blocking' &&
      f.evidence === 'confirmed' &&
      f.disposition !== 'ignored' &&
      f.disposition !== 'baselined',
  );
  const advisoryFindings = report.findings.filter(
    (f) => f.status !== 'resolved' && f.severity === 'advisory',
  );
  const incompleteFindings = report.findings.filter(
    (f) => f.status !== 'resolved' && f.evidence === 'incomplete',
  );
  const baselined = report.findings.filter((f) => f.disposition === 'baselined');
  const ignored = report.findings.filter((f) => f.disposition === 'ignored');

  const statusLabel = !report.policy?.enforce
    ? 'Report-Only'
    : report.policy.exitCode === 2
      ? 'FAILED (Blocking Policy Violation)'
      : report.policy.exitCode === 3
        ? 'FAILED (Strict Incomplete Analysis)'
        : report.policy.exitCode === 1
          ? 'ERROR (Incompatible Baseline / Policy)'
          : report.completeness !== 'complete'
            ? 'PASSED (With Partial Analysis)'
            : 'PASSED';

  const lines: string[] = [
    `## RepoLab Architecture Review — ${statusLabel}`,
    '',
    `- **Repository**: \`${escapeMdCell(report.head.meta.repositoryName)}\``,
    `- **Base commit**: \`${report.base.meta.commitId}\` (\`${escapeMdCell(report.base.meta.refName)}\`)`,
    `- **Head commit**: \`${report.head.meta.commitId}\` (\`${escapeMdCell(report.head.meta.refName)}\`)`,
    `- **Trusted policy revision**: \`${report.policy?.policyRevision ?? report.base.meta.commitId}\` (\`${polShort}\`)`,
    `- **Engine**: \`repolab-core v${report.analyzerVersion}\` | **Completeness**: \`${report.completeness}\``,
    '',
    '| Metric | Count |',
    '| --- | ---: |',
    `| New confirmed blocking violations (unsuppressed) | ${newBlocking.length} |`,
    `| Worth a look (advisory) | ${advisoryFindings.length} |`,
    `| Incomplete evidence findings | ${incompleteFindings.length} |`,
    `| Baselined legacy debt | ${baselined.length} |`,
    `| Ignored (unexpired) | ${ignored.length} |`,
    `| Expired ignores | ${report.stats.expiredIgnoredFindings} |`,
    `| Added / Removed edges | +${report.stats.addedEdges} / -${report.stats.removedEdges} |`,
    '',
  ];

  if (report.policy?.baselineStatus === 'incompatible') {
    lines.push(
      `> **Baseline Error:** ${escapeMdCell(report.policy.baselineNote ?? 'Incompatible baseline file.')}`,
      '',
    );
  }

  if (report.policy && report.policy.proposedPolicyChanges.length > 0) {
    lines.push('### Proposed Policy Edits on Head (Not Applied to Gate)', '');
    for (const ch of report.policy.proposedPolicyChanges) {
      lines.push(`- \`${escapeMdCell(ch.file)}\` (${ch.changeType}): ${escapeMdCell(ch.summary)}`);
    }
    lines.push('');
  }

  if (newBlocking.length > 0) {
    lines.push('### Blocking Violations', '');
    lines.push('| Rule | Severity | Evidence | Reason | Source |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const f of newBlocking) {
      const refs = f.sourceRefs
        .map((r) => (r.span ? `\`${r.file}:${r.span.startLine}\`` : `\`${r.file}\``))
        .join(', ');
      lines.push(
        `| \`${escapeMdCell(f.ruleId)}\` | Blocking | ${f.evidence} | ${escapeMdCell(f.shortWhy)} | ${refs} |`,
      );
    }
    lines.push('');
  }

  if (advisoryFindings.length > 0 || incompleteFindings.length > 0) {
    lines.push('### Advisory & Incomplete Findings', '');
    for (const f of [...advisoryFindings, ...incompleteFindings]) {
      const refs = f.sourceRefs
        .map((r) => (r.span ? `${r.file}:${r.span.startLine}` : r.file))
        .join(', ');
      const sevLabel = f.severity === 'blocking' ? 'Blocking' : 'Worth a look';
      lines.push(
        `- **[\`${escapeMdCell(f.ruleId)}\`]** (${sevLabel}, evidence: \`${f.evidence}\`, disposition: \`${f.disposition}\`): ${escapeMdCell(f.shortWhy)} (\`${escapeMdCell(refs)}\`)`,
      );
    }
    lines.push('');
  }

  if (report.addedEdges.length > 0 || report.removedEdges.length > 0) {
    lines.push('### Scoped Dependency Diff', '', '```mermaid', renderDiffMermaid(report).trimEnd(), '```', '');
  }

  if (report.policy && report.policy.ignoreEvaluations.length > 0) {
    lines.push('### Ignore Entries', '');
    for (const ig of report.policy.ignoreEvaluations) {
      lines.push(
        `- \`${escapeMdCell(ig.id)}\` (\`${escapeMdCell(ig.ruleId)}\`): **${ig.status}**${ig.expires ? ` (expires ${ig.expires})` : ''} — ${escapeMdCell(ig.reason)}`,
      );
    }
    lines.push('');
  }

  if (report.completenessNotes.length > 0) {
    lines.push('### Completeness Notes', '');
    for (const n of report.completenessNotes) {
      lines.push(`- ${escapeMdCell(n)}`);
    }
    lines.push('');
  }

  lines.push(
    '<details>',
    '<summary>Copyable PR Comment Markdown (paste manually if desired)</summary>',
    '',
    '```markdown',
    renderPrCommentMarkdown(report).trimEnd(),
    '```',
    '',
    '</details>',
    '',
    `<sub>Reproduce locally: \`repolab diff ${baseShort} ${headShort} --enforce\`</sub>`,
    '',
  );

  return lines.join('\n');
}

function escapeMarkdownText(text: string): string {
  // Neutralize raw @mentions outside code spans and escape Markdown control chars
  return text
    .replace(/[\r\n]+/g, ' ')
    .replace(/@/g, '@\u200B')
    .replace(/([\\`*_{}\[\]()#+\-!|<>])/g, '\\$1')
    .trim();
}

function formatSafeOwnerCode(owner: string): string {
  // Inside inline backticks GitHub does not trigger @mention notifications
  return `\`${owner.replace(/`/g, "'")}\``;
}

function formatSourceLink(
  file: string,
  line: number | undefined,
  originUrl: string | null | undefined,
  commitId: string,
): string {
  const label = line ? `${file}:${line}` : file;
  if (originUrl && originUrl.includes('github.com')) {
    const cleanBase = originUrl.replace(/\/$/, '');
    const cleanFile = file.replace(/^\/+/, '');
    const anchor = line ? `#L${line}` : '';
    return `[\`${label}\`](${cleanBase}/blob/${commitId}/${cleanFile}${anchor})`;
  }
  return `\`${label}\``;
}

export function renderPrCommentMarkdown(
  report: DiffReport,
  options: { artifactUrl?: string } = {},
): string {
  const baseShort = report.base.meta.commitId.slice(0, 7);
  const headShort = report.head.meta.commitId.slice(0, 7);
  const polShort = report.policy?.policyRevision
    ? report.policy.policyRevision.slice(0, 7)
    : baseShort;
  const originUrl = report.head.meta.originUrl ?? report.base.meta.originUrl;

  const lines: string[] = [
    `### RepoLab Architecture Review (${escapeMarkdownText(report.head.meta.repositoryName)})`,
    '',
    `- **Compared revisions:** \`${baseShort}\` (\`${report.base.meta.refName.replace(/`/g, "'")}\`) → \`${headShort}\` (\`${report.head.meta.refName.replace(/`/g, "'")}\`)`,
    `- **Trusted policy revision:** \`${polShort}\` | **Completeness:** \`${report.completeness}\``,
  ];

  if (options.artifactUrl) {
    lines.push(`- **Report artifact:** [Download RepoLab bundle](${options.artifactUrl})`);
  }
  lines.push('');

  const activeFindings = report.findings.filter(
    (f) => f.status !== 'resolved' && f.disposition !== 'baselined' && f.disposition !== 'ignored',
  );
  if (activeFindings.length > 0) {
    lines.push('#### Rule Findings', '');
    for (const f of activeFindings) {
      const sev = f.severity === 'blocking' ? 'Blocking' : 'Worth a look';
      const refs = f.sourceRefs
        .map((r) => formatSourceLink(r.file, r.span?.startLine, originUrl, report.head.meta.commitId))
        .join(', ');
      lines.push(
        `- **[\`${f.ruleId.replace(/`/g, "'")}\`]** (${sev}, \`${f.evidence}\`): ${escapeMarkdownText(f.shortWhy)} (${refs})`,
      );
    }
    lines.push('');
  } else {
    lines.push('#### Rule Findings', '', '- No new unsuppressed rule violations.', '');
  }

  if (report.addedEdges.length > 0 || report.removedEdges.length > 0) {
    lines.push('#### Changed Dependencies', '');
    for (const e of report.addedEdges.slice(0, 20)) {
      const ev = e.evidence[0];
      const loc = ev
        ? formatSourceLink(ev.sourcePath, ev.span.startLine, originUrl, report.head.meta.commitId)
        : `\`${e.from}\``;
      lines.push(`- **+** \`${e.from}\` → \`${e.to}\` (${loc})`);
    }
    for (const e of report.removedEdges.slice(0, 20)) {
      const ev = e.evidence[0];
      const loc = ev
        ? formatSourceLink(ev.sourcePath, ev.span.startLine, originUrl, report.base.meta.commitId)
        : `\`${e.from}\``;
      lines.push(`- **-** \`${e.from}\` → \`${e.to}\` (removed from ${loc})`);
    }
    lines.push('');
  }

  if (report.ownership && report.ownership.sourceFile) {
    const touchedOwners = new Set<string>();
    for (const mc of report.moduleChanges) {
      const mo = report.ownership.modules[mc.id];
      if (mo) {
        for (const o of mo.declaredOwners) touchedOwners.add(o);
      }
    }
    lines.push(
      `#### Declared Owners (\`${report.ownership.sourceFile}\`, static path match)`,
      '',
      touchedOwners.size > 0
        ? `- Touched modules declare owners: ${Array.from(touchedOwners).sort().map(formatSafeOwnerCode).join(', ')}`
        : '- Touched modules have no matching CODEOWNERS rule (`unmatched`).',
      '',
    );
  }

  if (report.blastRadius) {
    const allHits = report.blastRadius.impacts.flatMap((imp) =>
      imp.impactedEntryPoints.map((hit) => ({ changed: imp.changedModule, hit })),
    );
    lines.push('#### Potential Static Blast Radius', '');
    lines.push(
      `_${escapeMarkdownText(report.blastRadius.label)} · Unresolved: ${report.blastRadius.unresolvedCount}, Dynamic: ${report.blastRadius.dynamicCount}_`,
      '',
    );
    if (allHits.length === 0) {
      lines.push('- No impacted entry points found in static graph.', '');
    } else {
      for (const item of allHits.slice(0, 12)) {
        const epOwners = item.hit.declaredOwners.length > 0
          ? ` (owners: ${item.hit.declaredOwners.map(formatSafeOwnerCode).join(', ')})`
          : '';
        lines.push(
          `- \`${item.hit.entryPoint}\` (${item.hit.snapshot}, distance ${item.hit.distance})${epOwners}: \`${item.hit.witnessPath.join(' → ')}\``,
        );
      }
      lines.push('');
    }
  }

  lines.push(
    `<sub>Generated by RepoLab \`repolab-core v${report.analyzerVersion}\`. Review links before posting; human chooses where to paste.</sub>`,
    '',
  );
  return lines.join('\n');
}
