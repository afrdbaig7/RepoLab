import { Graph } from 'dagre-d3-es/src/graphlib/graph.js';
import { layout } from 'dagre-d3-es/src/dagre/layout.js';
import type { AiDiagramResult } from './ai-features.js';

function label(text: string, limit: number): string {
  const clean = text.replace(/[\x00-\x1f]/g, ' ');
  const clipped = clean.length > limit ? clean.slice(0, limit - 1) + '…' : clean;
  return clipped.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

interface Point {
  x: number;
  y: number;
}

// Use numeric graph IDs. Neither filenames nor model output become markup or graph keys.
export function drawDiagram({ components, connections }: AiDiagramResult) {
  const graph = new Graph();
  const ids = new Map(components.map((component, i) => [component.id, String(i)]));
  const w = 228;
  const h = 72;
  graph.setGraph({ rankdir: 'TB', ranksep: 56, nodesep: 30, marginx: 28, marginy: 28 });
  for (const id of ids.values()) graph.setNode(id, { width: w, height: h });
  // Keep disconnected groups readable instead of producing a single very long row.
  const connected = new Set<string>();
  for (const edge of connections.slice(0, 72)) {
    const from = ids.get(edge.from)!;
    const to = ids.get(edge.to)!;
    if (from === to) continue;
    graph.setEdge(from, to, { width: 90, height: 18, labelpos: 'c', edge });
    connected.add(from);
    connected.add(to);
  }
  const isolated = [...ids.values()].filter((id) => !connected.has(id));
  isolated.forEach((id, i) => {
    if (i >= 3) graph.setEdge(isolated[i - 3], id, { width: 0, height: 0 });
  });
  if (components.length) layout(graph, {});
  const width = Math.ceil(graph.graph()?.width || 360);
  const height = Math.ceil(graph.graph()?.height || 120);
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Segoe UI, sans-serif">`,
    '<defs><marker id="arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto"><path fill="#749895" d="M0 0 L7 3.5 L0 7Z"/></marker></defs>',
    '<rect width="100%" height="100%" fill="#0b151b"/>',
  ];
  const labels: string[] = [];
  for (const ref of graph.edges()) {
    const { edge, points, x, y } = graph.edge(ref);
    if (!edge) continue;
    const path = points.map((p: Point) => p.x + ',' + p.y).join(' ');
    parts.push(
      `<polyline points="${path}" stroke="#749895" stroke-width="1.6" fill="none" marker-end="url(#arrow)" ${edge.isTypeOnly ? 'stroke-dasharray="5 4"' : ''}/>`,
    );
    labels.push(
      `<rect x="${x - 46}" y="${y - 10}" width="92" height="20" rx="5" fill="#0b151b"/><text x="${x}" y="${y + 4}" fill="#b0c9c7" font-size="12" text-anchor="middle">${label(edge.label, 14)}</text>`,
    );
  }
  parts.push(...labels);
  const boxes = components.map((c, i) => {
    const node = graph.node(String(i));
    const x = node.x - w / 2;
    const y = node.y - h / 2;
    const accent = ['#69e2bd', '#95bcff', '#eabc81', '#c2a5ff'][i % 4];
    parts.push(
      `<g transform="translate(${x} ${y})">`,
      `<rect width="${w}" height="${h}" rx="11" fill="#14232d" stroke="#37515d"/>`,
      `<rect width="4" height="34" x="0" y="19" rx="2" fill="${accent}"/>`,
      `<text x="17" y="29" font-size="15" font-weight="600" fill="#f1f7fb">${label(c.label, 23)}</text>`,
      `<text x="17" y="51" font-size="12" fill="${accent}">${c.files.length} file${c.files.length === 1 ? '' : 's'} · ${label(c.layer === c.label ? c.description : c.layer, 20)}</text></g>`,
    );
    return { x, y, w, h };
  });
  return {
    svg: parts.join('') + '</svg>',
    width,
    height,
    boxes,
    omittedEdges: Math.max(0, connections.length - 72),
  };
}
