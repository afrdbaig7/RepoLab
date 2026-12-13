import React, { useMemo, useState } from 'react';
import { Copy, Download, Play, ShieldAlert } from 'lucide-react';
import type { RepoLabReport, SelectedLocation, SnapshotGraph } from '../types';

interface InsightsPanelProps {
  report: RepoLabReport;
  snapshot: SnapshotGraph;
  onSelectLocation: (loc: SelectedLocation) => void;
}

type SubTab = 'context' | 'toolkit' | 'docs_ai' | 'flagship_whatif';

function downloadTextFile(filename: string, mime: string, text: string): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function escapeXml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeCsv(v: string | number | boolean): string {
  const s = String(v);
  if (s.includes(',') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export const InsightsPanel: React.FC<InsightsPanelProps> = ({
  report,
  snapshot,
  onSelectLocation,
}) => {
  const [subTab, setSubTab] = useState<SubTab>('context');
  const [focusFile, setFocusFile] = useState<string>(snapshot.modules[0]?.id ?? '');
  const [hops, setHops] = useState<number>(1);
  const [tokenBudget, setTokenBudget] = useState<number>(4000);
  const [copiedLabel, setCopiedLabel] = useState<string | null>(null);

  // Connected service AI / Chat state (only used if hosted by Fastify /api/providers/status)
  const [provider, setProvider] = useState<'openai' | 'anthropic' | 'gemini' | 'groq' | 'local'>('openai');
  const [chatQuestion, setChatQuestion] = useState('');
  const [chatAnswer, setChatAnswer] = useState<{ answer?: string; error?: string; citations?: Array<{ file: string; startLine: number }> } | null>(null);

  // CI Test Evidence & What-If state
  const [ciJsonText, setCiJsonText] = useState('');
  const [whatIfFrom, setWhatIfFrom] = useState(snapshot.modules[0]?.id ?? '');
  const [whatIfTo, setWhatIfTo] = useState(snapshot.modules[1]?.id ?? '');
  const [whatIfResult, setWhatIfResult] = useState<string | null>(null);

  const getSource = (fileId: string) =>
    report.sources[`${snapshot.meta.commitId}:${fileId}`] ?? report.sources[fileId] ?? '';

  const copyWithBadge = async (label: string, text: string) => {
    await navigator.clipboard.writeText(text).catch(() => {});
    setCopiedLabel(label);
    setTimeout(() => setCopiedLabel(null), 1600);
  };

  // Client-side deterministic Context Pack Builder (GV6)
  const contextPack = useMemo(() => {
    const modSet = new Set(snapshot.modules.map((m) => m.id));
    const selected = new Set<string>();
    if (focusFile && modSet.has(focusFile)) {
      selected.add(focusFile);
      let frontier = [focusFile];
      for (let d = 0; d < hops; d++) {
        const next: string[] = [];
        for (const cur of frontier) {
          for (const e of snapshot.edges) {
            if (e.from === cur && !selected.has(e.to)) {
              selected.add(e.to);
              next.push(e.to);
            }
            if (e.to === cur && !selected.has(e.from)) {
              selected.add(e.from);
              next.push(e.from);
            }
          }
        }
        frontier = next;
      }
    } else {
      snapshot.modules.slice(0, 5).forEach((m) => selected.add(m.id));
    }

    const ordered = Array.from(selected).sort((a, b) => (a === focusFile ? -1 : b === focusFile ? 1 : a.localeCompare(b)));
    const rels = snapshot.edges.filter((e) => selected.has(e.from) || selected.has(e.to));
    let remainingChars = tokenBudget * 4;
    let truncated = false;
    const parts: string[] = [
      `# RepoLab Context Pack: ${snapshot.meta.repositoryName}`,
      `- Commit: \`${snapshot.meta.commitId}\` | Budget: ${tokenBudget} tokens | Exclusions in snapshot: ${snapshot.excluded.length}`,
      '',
      '## Relationships',
      ...rels.map((r) => `- \`${r.from}\` -> \`${r.to}\` (${r.kinds.join(', ')})`),
      '',
      '## Excerpts',
    ];
    let usedTokens = Math.ceil(parts.join('\n').length / 4);
    const includedFiles: string[] = [];
    const omittedFiles: string[] = [];

    for (const fid of ordered) {
      const src = getSource(fid);
      if (remainingChars <= 64) {
        truncated = true;
        omittedFiles.push(fid);
        parts.push(`\n### \`${fid}\` (omitted — budget reached)`);
        continue;
      }
      includedFiles.push(fid);
      if (src.length <= remainingChars) {
        remainingChars -= src.length;
        usedTokens += Math.ceil(src.length / 4);
        parts.push(`\n### \`${fid}\`\n\`\`\`\n${src}\n\`\`\``);
      } else {
        truncated = true;
        const slice = src.slice(0, remainingChars);
        usedTokens += Math.ceil(slice.length / 4);
        remainingChars = 0;
        parts.push(`\n### \`${fid}\` (truncated)\n\`\`\`\n${slice}\n... [truncated]\n\`\`\``);
      }
    }

    const markdown = parts.join('\n');
    const manifestJson = JSON.stringify(
      {
        schemaVersion: 'repolab.context.v1',
        commitId: snapshot.meta.commitId,
        tokenBudget,
        estimatedTokens: usedTokens,
        truncated,
        selectedFiles: includedFiles,
        omittedFiles,
        totalExcludedInSnapshot: snapshot.excluded.length,
      },
      null,
      2,
    );
    return { markdown, manifestJson, usedTokens, truncated, includedCount: includedFiles.length, omittedCount: omittedFiles.length };
  }, [snapshot, focusFile, hops, tokenBudget, report.sources]);

  // Client-side Toolkit summary (GV8 / GV9)
  const toolkitSummary = useMemo(() => {
    const hubs = [...snapshot.modules]
      .sort((a, b) => b.inDegree + b.outDegree - (a.inDegree + a.outDegree))
      .slice(0, 6);
    const entryPoints = snapshot.modules.filter((m) => m.inDegree === 0 || (m.frameworks && m.frameworks.length > 0));
    const hotspots: Array<{ file: string; line: number; tag: string }> = [];
    for (const m of snapshot.modules) {
      const lines = getSource(m.id).split(/\r?\n/);
      lines.forEach((ln, idx) => {
        if (/\b(?:eval|new\s+Function)\s*\(/.test(ln)) hotspots.push({ file: m.id, line: idx + 1, tag: 'eval_candidate' });
        else if (/\b(?:child_process|execSync|subprocess\.run|os\.system)\b/.test(ln)) hotspots.push({ file: m.id, line: idx + 1, tag: 'shell_exec_candidate' });
      });
    }
    return { hubs, entryPoints, hotspots };
  }, [snapshot, report.sources]);

  const handleDownloadGraphml = () => {
    const lines = [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<graphml xmlns="http://graphml.graphdrawing.org/xmlns">',
      `  <graph id="${escapeXml(snapshot.meta.repositoryName)}" edgedefault="directed">`,
      ...snapshot.modules.map((m) => `    <node id="${escapeXml(m.id)}"/>`),
      ...snapshot.edges.map((e) => `    <edge id="${escapeXml(e.id)}" source="${escapeXml(e.from)}" target="${escapeXml(e.to)}"/>`),
      '  </graph>',
      '</graphml>',
    ];
    downloadTextFile(`${snapshot.meta.repositoryName}.graphml`, 'application/graphml+xml', lines.join('\n'));
  };

  const handleDownloadCsv = () => {
    const nodes = [
      'id,group,language,lineCount,inDegree,outDegree',
      ...snapshot.modules.map((m) => [escapeCsv(m.id), escapeCsv(m.group), escapeCsv(m.language), m.lineCount, m.inDegree, m.outDegree].join(',')),
    ].join('\n');
    const edges = [
      'id,from,to,kinds,isTypeOnly',
      ...snapshot.edges.map((e) => [escapeCsv(e.id), escapeCsv(e.from), escapeCsv(e.to), escapeCsv(e.kinds.join('|')), e.isTypeOnly].join(',')),
    ].join('\n');
    downloadTextFile(`${snapshot.meta.repositoryName}.nodes.csv`, 'text/csv', nodes);
    downloadTextFile(`${snapshot.meta.repositoryName}.edges.csv`, 'text/csv', edges);
  };

  const handleRunChat = async () => {
    if (!chatQuestion.trim()) return;
    setChatAnswer({ answer: 'Querying configured RepoLab service...' });
    try {
      const snapId = new URLSearchParams(window.location.search).get('snapshot');
      if (!snapId) {
        setChatAnswer({
          error: 'Static standalone HTML bundle has no live backend session. Open via `repolab serve` or use CLI `repolab context-pack`.',
        });
        return;
      }
      const res = await fetch(`/api/snapshots/${encodeURIComponent(snapId)}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider, question: chatQuestion }),
      });
      const json = (await res.json()) as { status?: string; answer?: string; errorMessage?: string; citations?: Array<{ file: string; startLine: number }> };
      if (json.status === 'answered') {
        setChatAnswer({ answer: json.answer, citations: json.citations });
      } else {
        setChatAnswer({ error: json.errorMessage ?? `Chat returned status '${json.status ?? res.status}'.` });
      }
    } catch (err) {
      setChatAnswer({ error: (err as Error).message });
    }
  };

  const parsedCiEvidence = useMemo(() => {
    if (!ciJsonText.trim()) return null;
    try {
      const obj = JSON.parse(ciJsonText) as { schemaVersion?: string; commitId?: string; producer?: string; runId?: string; tests?: Array<{ name: string; status: string }> };
      const fresh = obj.commitId === snapshot.meta.commitId;
      return { valid: true, fresh, obj };
    } catch {
      return { valid: false, fresh: false, obj: null };
    }
  }, [ciJsonText, snapshot.meta.commitId]);

  const handleRunWhatIf = () => {
    if (!whatIfFrom || !whatIfTo) return;
    // BFS reachability check if hypothetical edge whatIfFrom -> whatIfTo were added:
    // if whatIfTo can already reach whatIfFrom, adding whatIfFrom -> whatIfTo creates a cycle!
    const q = [whatIfTo];
    const visited = new Set([whatIfTo]);
    let closesCycle = whatIfFrom === whatIfTo;
    while (q.length > 0 && !closesCycle) {
      const cur = q.shift()!;
      for (const e of snapshot.edges) {
        if (e.from === cur) {
          if (e.to === whatIfFrom) {
            closesCycle = true;
            break;
          }
          if (!visited.has(e.to)) {
            visited.add(e.to);
            q.push(e.to);
          }
        }
      }
    }
    setWhatIfResult(
      closesCycle
        ? `Hypothetical graph edit: adding ${whatIfFrom} -> ${whatIfTo} would close a circular dependency cycle!`
        : `Hypothetical graph edit: adding ${whatIfFrom} -> ${whatIfTo} remains acyclic in this snapshot (static graph only; use 'repolab overlay' for full source parsing).`,
    );
  };

  return (
    <div className="diff-list-panel" role="region" aria-label="RepoLab Tools and AI Insights">
      <div className="section-head-row">
        <div className="segmented" role="tablist">
          <button type="button" className={subTab === 'context' ? 'active' : ''} onClick={() => setSubTab('context')}>
            Context Pack (GV6)
          </button>
          <button type="button" className={subTab === 'toolkit' ? 'active' : ''} onClick={() => setSubTab('toolkit')}>
            Graph Toolkit & Exports (GV8–9)
          </button>
          <button type="button" className={subTab === 'docs_ai' ? 'active' : ''} onClick={() => setSubTab('docs_ai')}>
            Docs & Chat (GD3/GV5/GV7)
          </button>
          <button type="button" className={subTab === 'flagship_whatif' ? 'active' : ''} onClick={() => setSubTab('flagship_whatif')}>
            CI Evidence & What-If (v0.9)
          </button>
        </div>
      </div>

      {subTab === 'context' && (
        <div className="card">
          <div className="section-head-row">
            <strong>LLM-Ready Context Pack Builder</strong>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn-secondary" onClick={() => void copyWithBadge('ctx', contextPack.markdown)}>
                <Copy size={12} /> {copiedLabel === 'ctx' ? 'Copied' : 'Copy Markdown'}
              </button>
              <button type="button" className="btn-primary" onClick={() => downloadTextFile('repolab-context-manifest.json', 'application/json', contextPack.manifestJson)}>
                <Download size={12} /> Download Manifest
              </button>
            </div>
          </div>
          <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', marginBottom: 10 }}>
            <label>
              Focus file:{' '}
              <select value={focusFile} onChange={(e) => setFocusFile(e.target.value)}>
                {snapshot.modules.map((m) => (
                  <option key={m.id} value={m.id}>{m.id}</option>
                ))}
              </select>
            </label>
            <label>
              Neighborhood hops:{' '}
              <input type="number" min={0} max={3} value={hops} onChange={(e) => setHops(Number(e.target.value))} style={{ width: 60 }} />
            </label>
            <label>
              Budget (tokens):{' '}
              <input type="number" min={200} max={32000} step={200} value={tokenBudget} onChange={(e) => setTokenBudget(Number(e.target.value))} style={{ width: 90 }} />
            </label>
          </div>
          <p className="muted-sm">
            Estimated: <strong>~{contextPack.usedTokens} / {tokenBudget}</strong> tokens · Included: {contextPack.includedCount} · Omitted: {contextPack.omittedCount} · Snapshot exclusions: {snapshot.excluded.length} {contextPack.truncated ? '(Truncated to budget)' : ''}
          </p>
          <textarea readOnly value={contextPack.markdown} rows={14} className="mono" style={{ width: '100%' }} />
        </div>
      )}

      {subTab === 'toolkit' && (
        <div className="card">
          <div className="section-head-row">
            <strong>Graph Analysis Toolkit & Portable Exports</strong>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn-secondary" onClick={handleDownloadGraphml}><Download size={12} /> GraphML</button>
              <button type="button" className="btn-secondary" onClick={handleDownloadCsv}><Download size={12} /> CSV (Nodes+Edges)</button>
              <button type="button" className="btn-primary" onClick={() => downloadTextFile(`${snapshot.meta.repositoryName}.repolab.json`, 'application/json', JSON.stringify(report, null, 2))}><Download size={12} /> JSON Report</button>
            </div>
          </div>
          <p className="muted-sm">
            Modules: {snapshot.stats.moduleCount} · Edges: {snapshot.stats.edgeCount} · Cycles: {snapshot.stats.cycleGroupCount} · Unresolved/Dynamic: {snapshot.stats.unresolvedCount + snapshot.stats.dynamicCount}
          </p>
          <div className="deps-columns">
            <div>
              <div className="section-label">Entry Points ({toolkitSummary.entryPoints.length})</div>
              {toolkitSummary.entryPoints.map((ep) => (
                <button key={ep.id} type="button" className="link-btn mono" onClick={() => onSelectLocation({ file: ep.id, snapshotSide: 'head', span: null })}>
                  {ep.id} {ep.frameworks?.length ? `[${ep.frameworks.map((f) => f.framework).join(',')}]` : ''}
                </button>
              ))}
              <div className="section-label" style={{ marginTop: 10 }}>High Connectivity Hubs</div>
              {toolkitSummary.hubs.map((h) => (
                <button key={h.id} type="button" className="link-btn mono" onClick={() => onSelectLocation({ file: h.id, snapshotSide: 'head', span: null })}>
                  {h.id} (in:{h.inDegree}, out:{h.outDegree})
                </button>
              ))}
            </div>
            <div>
              <div className="section-label">Heuristic Review Markers ({toolkitSummary.hotspots.length})</div>
              {toolkitSummary.hotspots.length === 0 ? (
                <div className="muted-sm">No dynamic eval/shell markers matched.</div>
              ) : (
                toolkitSummary.hotspots.map((hs, idx) => (
                  <button
                    key={idx}
                    type="button"
                    className="link-btn mono"
                    onClick={() =>
                      onSelectLocation({
                        file: hs.file,
                        snapshotSide: 'head',
                        span: { byteStart: 0, byteEnd: 0, utf16Start: 0, utf16End: 0, startLine: hs.line, startCol: 1, endLine: hs.line, endCol: 1 },
                      })
                    }
                  >
                    <ShieldAlert size={11} /> {hs.file}:{hs.line} [{hs.tag}]
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {subTab === 'docs_ai' && (
        <div className="card">
          <strong>Deterministic Docs & Connected Repo Chat</strong>
          <p className="muted-sm">
            Snapshot <code>{snapshot.meta.commitId.slice(0, 7)}</code> · CLI docs: <code>repolab docs generate .</code> · CLI context: <code>repolab context-pack .</code>
          </p>
          <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
            <select value={provider} onChange={(e) => setProvider(e.target.value as typeof provider)}>
              <option value="openai">OpenAI</option>
              <option value="anthropic">Anthropic</option>
              <option value="gemini">Gemini</option>
              <option value="groq">Groq</option>
              <option value="local">Local (Ollama/OpenAI-compat)</option>
            </select>
            <input
              type="text"
              placeholder="Ask about routes, dependencies, or rules..."
              value={chatQuestion}
              onChange={(e) => setChatQuestion(e.target.value)}
              style={{ flex: 1 }}
            />
            <button type="button" className="btn-primary" onClick={() => void handleRunChat()}>Ask Repo</button>
          </div>
          {chatAnswer?.error && <div className="inspector-finding">{chatAnswer.error}</div>}
          {chatAnswer?.answer && (
            <div>
              <p>{chatAnswer.answer}</p>
              {chatAnswer.citations?.map((c, idx) => (
                <button
                  key={idx}
                  type="button"
                  className="link-btn mono"
                  onClick={() =>
                    onSelectLocation({
                      file: c.file,
                      snapshotSide: 'head',
                      span: { byteStart: 0, byteEnd: 0, utf16Start: 0, utf16End: 0, startLine: c.startLine, startCol: 1, endLine: c.startLine, endCol: 1 },
                    })
                  }
                >
                  Citation: {c.file}:L{c.startLine}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === 'flagship_whatif' && (
        <div className="card">
          <strong>Hypothetical Graph What-If & CI Evidence Importer</strong>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', margin: '8px 0' }}>
            <select value={whatIfFrom} onChange={(e) => setWhatIfFrom(e.target.value)}>
              {snapshot.modules.map((m) => <option key={m.id} value={m.id}>{m.id}</option>)}
            </select>
            <span>→</span>
            <select value={whatIfTo} onChange={(e) => setWhatIfTo(e.target.value)}>
              {snapshot.modules.map((m) => <option key={m.id} value={m.id}>{m.id}</option>)}
            </select>
            <button type="button" className="btn-secondary" onClick={handleRunWhatIf}>
              <Play size={12} /> Check Hypothetical Edge
            </button>
          </div>
          {whatIfResult && <p className="card-why">{whatIfResult}</p>}

          <div className="section-label" style={{ marginTop: 12 }}>Import Sanitized CI Evidence (`repolab.test-evidence.v1`)</div>
          <textarea
            rows={5}
            className="mono"
            placeholder='Paste JSON matching {"schemaVersion":"repolab.test-evidence.v1","commitId":"...","tests":[...]}'
            value={ciJsonText}
            onChange={(e) => setCiJsonText(e.target.value)}
            style={{ width: '100%' }}
          />
          {parsedCiEvidence && (
            <p className="muted-sm">
              {!parsedCiEvidence.valid
                ? 'Invalid JSON input.'
                : parsedCiEvidence.fresh
                  ? `Fresh CI evidence matched commit ${snapshot.meta.commitId.slice(0, 7)} (${parsedCiEvidence.obj?.tests?.length ?? 0} test run(s)).`
                  : `STALE evidence rejected: artifact commit '${parsedCiEvidence.obj?.commitId}' does not match snapshot '${snapshot.meta.commitId}'.`}
            </p>
          )}
        </div>
      )}
    </div>
  );
};
