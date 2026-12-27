import type { AiDiagramResult } from '../../../repolab/src/ai-features';
import type { drawDiagram } from '../../../repolab/src/diagram';

export interface Video {
  id: string;
  captionsUrl: string;
  landscapeUrl?: string;
  verticalUrl?: string;
  durationSec: number;
  snapshotId?: string;
  commitId?: string;
  errorMessage?: string;
}
export interface Studio {
  page: 'home' | 'browse' | 'videos' | 'mcp' | 'workspace';
  allowLocal?: boolean;
  videos?: Video[];
  titles?: string[];
  slug?: string;
  id?: string;
  owner?: string;
  repo?: string;
  visibility?: 'public' | 'private';
}
export interface Snapshot {
  language?: string;
  stars?: number;
  id: string;
  name: string;
  owner?: string;
  repo?: string;
  visibility: 'public' | 'private';
  commit_id: string;
  ref_name: string;
  created_at: string;
}

export const studio: Studio | null = JSON.parse(
  document.getElementById('studio-data')?.textContent || 'null',
);
export const endpoint = '/api/snapshots/' + studio?.id + '/';
export type Diagram = AiDiagramResult & { drawing: ReturnType<typeof drawDiagram> };

export async function request<T>(url: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, {
    method: body === undefined ? 'GET' : 'POST',
    ...(body instanceof FormData
      ? { body }
      : body === undefined
        ? {}
        : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    signal,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error ?? data.message ?? res.statusText);
  return data as T;
}

export async function streamDiagram(
  body: object,
  signal: AbortSignal,
  update: (s: string) => void,
): Promise<Diagram> {
  const response = await fetch(endpoint + 'ai-diagram', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, stream: true }),
    signal,
  });
  if (!response.ok || !response.body) throw new Error('Diagram request failed (' + response.status + ').');
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let pending = '';
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) throw new Error('The stream closed before the diagram was ready.');
    const events = (pending + value).split('\n\n');
    pending = events.pop()!;
    for (const event of events) {
      const [name, line] = event.split('\n');
      if (!line?.startsWith('data: ')) continue;
      const data = JSON.parse(line.slice(6));
      if (name === 'event: done') return data;
      text += data.chunk;
      // Show only the explanation from the streamed JSON, never raw model markup.
      const match = /"explanation"\s*:\s*"((?:[^"\\]|\\.)*)/.exec(text);
      if (match) {
        try {
          update(JSON.parse('"' + match[1] + '"'));
        } catch {
          /* incomplete Unicode escape */
        }
      }
    }
  }
}

export function save(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const link = document.createElement('a');
  link.download = name;
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
