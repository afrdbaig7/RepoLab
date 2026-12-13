import type { DiffReport, RuleFinding, SnapshotGraph } from '../types';

function sanitizeId(raw: string, idx: number): string {
  return `n_${idx}_${raw.replace(/[^a-zA-Z0-9_]/g, '_').slice(0, 32)}`;
}

export function escapeMermaidLabel(text: string): string {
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

export function generateSelectedDiffMermaid(
  report: DiffReport,
  visibleNodeIds: Set<string>,
  showContextEdges: boolean,
): string {
  const baseShort = report.base.meta.commitId.slice(0, 7);
  const headShort = report.head.meta.commitId.slice(0, 7);

  const findingByEdge = new Map<string, RuleFinding>();
  for (const f of report.findings) {
    if (f.edgeId && (f.status === 'new' || f.status === 'existing')) {
      findingByEdge.set(f.edgeId, f);
    }
  }

  const nodes = Array.from(visibleNodeIds).sort();
  const nodeIds = new Map<string, string>();
  nodes.forEach((n, i) => nodeIds.set(n, sanitizeId(n, i)));

  const lines: string[] = [
    `%% RepoLab Diff: ${report.head.meta.repositoryName} (${baseShort}..${headShort})`,
    'flowchart LR',
    `  subgraph Legend["Legend (${escapeMermaidLabel(baseShort)} -> ${escapeMermaidLabel(headShort)})"]`,
    '    direction LR',
    '    L_add["+ Added Edge"]:::addedNode',
    '    L_rem["- Removed Edge"]:::removedNode',
    '    L_viol["! Rule / Cycle Finding"]:::violNode',
    '  end',
  ];

  for (const n of nodes) {
    const id = nodeIds.get(n)!;
    const isAdded = report.moduleChanges.some((m) => m.id === n && m.change === 'added');
    const isRemoved = report.moduleChanges.some((m) => m.id === n && m.change === 'removed');
    const cls = isAdded ? ':::addedNode' : isRemoved ? ':::removedNode' : '';
    lines.push(`  ${id}["${escapeMermaidLabel(n)}"]${cls}`);
  }

  let edgeIdx = 0;
  const addedEdgeIndices: number[] = [];
  const removedEdgeIndices: number[] = [];
  const violationEdgeIndices: number[] = [];

  const addedKeys = new Set(report.addedEdges.map((e) => e.id));
  if (showContextEdges) {
    for (const e of report.head.edges) {
      if (!visibleNodeIds.has(e.from) || !visibleNodeIds.has(e.to) || addedKeys.has(e.id)) continue;
      const f = nodeIds.get(e.from);
      const t = nodeIds.get(e.to);
      if (!f || !t) continue;
      const ev = e.evidence[0];
      const lbl = ev ? `L${ev.span.startLine}` : '';
      lines.push(`  ${f} -->|"${escapeMermaidLabel(lbl)}"| ${t}`);
      edgeIdx++;
    }
  }

  for (const e of report.addedEdges) {
    if (!visibleNodeIds.has(e.from) || !visibleNodeIds.has(e.to)) continue;
    const f = nodeIds.get(e.from);
    const t = nodeIds.get(e.to);
    if (!f || !t) continue;
    const ev = e.evidence[0];
    const loc = ev ? `${ev.sourcePath}:${ev.span.startLine}` : '';
    const finding = findingByEdge.get(e.id);
    const lbl = finding ? `! WHY: ${finding.shortWhy} (${loc})` : `+ added (${loc})`;
    lines.push(`  ${f} ==>|"${escapeMermaidLabel(lbl)}"| ${t}`);
    if (finding) {
      violationEdgeIndices.push(edgeIdx);
    } else {
      addedEdgeIndices.push(edgeIdx);
    }
    edgeIdx++;
  }

  for (const e of report.removedEdges) {
    if (!visibleNodeIds.has(e.from) || !visibleNodeIds.has(e.to)) continue;
    const f = nodeIds.get(e.from);
    const t = nodeIds.get(e.to);
    if (!f || !t) continue;
    const ev = e.evidence[0];
    const loc = ev ? `base L${ev.span.startLine}` : 'removed';
    lines.push(`  ${f} -.->|"${escapeMermaidLabel(`- removed (${loc})`)}"| ${t}`);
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

export function generateFullMapMermaid(snapshot: SnapshotGraph): string {
  const shortCommit = snapshot.meta.commitId.slice(0, 7);
  const lines: string[] = [
    `%% RepoLab Full Map: ${snapshot.meta.repositoryName} @ ${shortCommit}`,
    'flowchart LR',
  ];

  const byGroup = new Map<string, string[]>();
  const nodeIds = new Map<string, string>();
  snapshot.modules.forEach((m, i) => {
    nodeIds.set(m.id, sanitizeId(m.id, i));
    const list = byGroup.get(m.group) ?? [];
    list.push(m.id);
    byGroup.set(m.group, list);
  });

  let gIdx = 0;
  for (const [group, mods] of Array.from(byGroup.entries()).sort(([a], [b]) => a.localeCompare(b))) {
    lines.push(`  subgraph g_${gIdx++}["${escapeMermaidLabel(group)}"]`);
    for (const m of mods) {
      lines.push(`    ${nodeIds.get(m)}["${escapeMermaidLabel(m)}"]`);
    }
    lines.push('  end');
  }

  for (const e of snapshot.edges) {
    const f = nodeIds.get(e.from);
    const t = nodeIds.get(e.to);
    if (!f || !t) continue;
    lines.push(`  ${f} ${e.isTypeOnly ? '-.->' : '-->'} ${t}`);
  }

  return lines.join('\n') + '\n';
}
