from __future__ import annotations

import csv
import html as html_lib
import json
import os
import re
import shutil
import subprocess
from collections import deque
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple
from xml.sax.saxutils import escape as xml_escape


def _resolve_default_cli() -> List[str]:
    env_cli = os.environ.get("REPOLAB_CLI_JS")
    if env_cli and Path(env_cli).exists():
        return [shutil.which("node") or "node", env_cli]
    # Look up monorepo dist/cli.js relative to packages/repolab-py/repolab/client.py
    monorepo_cli = Path(__file__).resolve().parents[2] / "repolab" / "dist" / "cli.js"
    if monorepo_cli.exists():
        return [shutil.which("node") or "node", str(monorepo_cli)]
    exe = shutil.which("repolab")
    if exe:
        return [exe]
    raise RuntimeError(
        "RepoLab CLI not found. Set REPOLAB_CLI_JS or install the 'repolab' npm CLI."
    )


class GraphGenerator:
    """Python wrapper around the RepoLab analyzer & versioned snapshot schema."""

    def __init__(self, report: Dict[str, Any], cli_cmd: Optional[List[str]] = None) -> None:
        self.report = report
        self._cli_cmd = cli_cmd
        self.snapshot: Dict[str, Any] = (
            report["snapshot"] if report.get("mode") == "open" else report["head"]
        )
        self.sources: Dict[str, str] = report.get("sources", {})

    @classmethod
    def from_source(
        cls,
        source: str,
        ref: str = "HEAD",
        file_extensions: Optional[Sequence[str]] = None,
        max_files: Optional[int] = None,
        ignore_patterns: Optional[Sequence[str]] = None,
        cli_command: Optional[Sequence[str]] = None,
    ) -> "GraphGenerator":
        cmd = list(cli_command) if cli_command else _resolve_default_cli()
        proc = subprocess.run(
            [*cmd, "analyze-json", source, "--ref", ref],
            capture_output=True,
            text=True,
            encoding="utf-8",
            check=False,
        )
        if proc.returncode != 0:
            raise RuntimeError(
                f"repolab analyze-json failed (exit {proc.returncode}): {proc.stderr.strip()}"
            )
        report = json.loads(proc.stdout)
        snap = report["snapshot"] if report.get("mode") == "open" else report["head"]

        # Optional Python SDK view filtering (keeps underlying engine schema intact)
        if file_extensions or ignore_patterns or max_files is not None:
            exts = tuple(e.lower() for e in (file_extensions or ()))
            ignores = list(ignore_patterns or ())
            kept_modules = []
            for mod in snap.get("modules", []):
                mid = mod["id"]
                if exts and not any(mid.lower().endswith(ext) for ext in exts):
                    continue
                if any(pat in mid for pat in ignores):
                    continue
                kept_modules.append(mod)
            if max_files is not None:
                kept_modules = kept_modules[: max(0, int(max_files))]
            kept_ids = {m["id"] for m in kept_modules}
            snap["modules"] = kept_modules
            snap["edges"] = [
                e for e in snap.get("edges", []) if e["from"] in kept_ids and e["to"] in kept_ids
            ]

        return cls(report, cli_cmd=cmd)

    def toolkit(self) -> "GraphSearchTool":
        return GraphSearchTool(self)

    def to_json(self) -> str:
        return json.dumps(self.report, indent=2)

    def save_json(self, out_path: str) -> Path:
        p = Path(out_path)
        p.write_text(self.to_json(), encoding="utf-8")
        return p

    def to_graphml(self) -> str:
        lines = [
            '<?xml version="1.0" encoding="UTF-8"?>',
            '<graphml xmlns="http://graphml.graphdrawing.org/xmlns">',
            '  <key id="d_lang" for="node" attr.name="language" attr.type="string"/>',
            '  <key id="d_group" for="node" attr.name="group" attr.type="string"/>',
            '  <key id="d_lines" for="node" attr.name="lineCount" attr.type="int"/>',
            '  <key id="d_kinds" for="edge" attr.name="kinds" attr.type="string"/>',
            f'  <graph id="{xml_escape(str(self.snapshot["meta"]["repositoryName"]))}" edgedefault="directed">',
        ]
        for mod in self.snapshot.get("modules", []):
            lines.append(f'    <node id="{xml_escape(mod["id"])}">')
            lines.append(f'      <data key="d_lang">{xml_escape(mod["language"])}</data>')
            lines.append(f'      <data key="d_group">{xml_escape(mod["group"])}</data>')
            lines.append(f'      <data key="d_lines">{int(mod.get("lineCount", 0))}</data>')
            lines.append("    </node>")
        for edge in self.snapshot.get("edges", []):
            lines.append(
                f'    <edge id="{xml_escape(edge["id"])}" source="{xml_escape(edge["from"])}" target="{xml_escape(edge["to"])}">'
            )
            lines.append(
                f'      <data key="d_kinds">{xml_escape(",".join(edge.get("kinds", [])))}</data>'
            )
            lines.append("    </edge>")
        lines.append("  </graph>")
        lines.append("</graphml>")
        return "\n".join(lines) + "\n"

    def save_graphml(self, out_path: str) -> Path:
        p = Path(out_path)
        p.write_text(self.to_graphml(), encoding="utf-8")
        return p

    def save_csv(self, prefix_path: str) -> Tuple[Path, Path]:
        base = re.sub(r"\.csv$", "", prefix_path, flags=re.IGNORECASE)
        nodes_p = Path(f"{base}.nodes.csv")
        edges_p = Path(f"{base}.edges.csv")

        with nodes_p.open("w", newline="", encoding="utf-8") as fh:
            w = csv.writer(fh)
            w.writerow(["id", "group", "language", "lineCount", "inDegree", "outDegree", "contentHash"])
            for m in self.snapshot.get("modules", []):
                w.writerow([
                    m["id"],
                    m["group"],
                    m["language"],
                    m.get("lineCount", 0),
                    m.get("inDegree", 0),
                    m.get("outDegree", 0),
                    m.get("contentHash", ""),
                ])

        with edges_p.open("w", newline="", encoding="utf-8") as fh:
            w = csv.writer(fh)
            w.writerow(["id", "from", "to", "kinds", "isTypeOnly", "resolutionState"])
            for e in self.snapshot.get("edges", []):
                w.writerow([
                    e["id"],
                    e["from"],
                    e["to"],
                    "|".join(e.get("kinds", [])),
                    bool(e.get("isTypeOnly", False)),
                    e.get("resolutionState", ""),
                ])

        return nodes_p, edges_p

    def visualize(self, out_html: Optional[str] = None) -> str:
        """Return interactive self-contained HTML explorer (via RepoLab engine bundle if available)."""
        repo = self.snapshot["meta"]["repositoryName"]
        mods = self.snapshot.get("modules", [])
        edges = self.snapshot.get("edges", [])
        payload_json = html_lib.escape(json.dumps(self.report))
        summary = (
            f"<!doctype html><html><head><meta charset='utf-8'/>"
            f"<title>RepoLab Graph: {html_lib.escape(repo)}</title></head>"
            f"<body style='font-family:system-ui;background:#0b1120;color:#e2e8f0;padding:16px'>"
            f"<h2>{html_lib.escape(repo)} ({len(mods)} modules, {len(edges)} edges)</h2>"
            f"<pre id='repolab-summary'>{html_lib.escape(json.dumps(self.snapshot.get('stats', {}), indent=2))}</pre>"
            f"<script id='repolab-report' type='application/json'>{payload_json}</script>"
            f"</body></html>"
        )
        # Prefer full single-file viewer HTML if viewer-dist is present beside CLI.
        if self._cli_cmd and len(self._cli_cmd) >= 2 and self._cli_cmd[1].endswith("cli.js"):
            viewer_html = Path(self._cli_cmd[1]).resolve().parents[1] / "viewer-dist" / "index.html"
            if viewer_html.exists():
                tpl = viewer_html.read_text(encoding="utf-8")
                safe_json = json.dumps(self.report).replace("<", "\\u003c")
                inj = f'<script id="repolab-report" type="application/json">{safe_json}</script>'
                if "<!--REPOLAB_REPORT_DATA-->" in tpl:
                    summary = tpl.replace("<!--REPOLAB_REPORT_DATA-->", inj)
                else:
                    summary = tpl.replace("</head>", f"{inj}\n</head>")
        if out_html:
            Path(out_html).write_text(summary, encoding="utf-8")
        return summary

    def _repr_html_(self) -> str:
        """Jupyter notebook rich HTML representation."""
        return (
            f"<div><strong>RepoLab Snapshot</strong>: {html_lib.escape(self.snapshot['meta']['repositoryName'])} "
            f"({len(self.snapshot.get('modules', []))} modules, {len(self.snapshot.get('edges', []))} edges)</div>"
        )

    def to_networkx(self):
        """Convert snapshot graph into a networkx.DiGraph (requires optional 'networkx')."""
        try:
            import networkx as nx  # type: ignore
        except ImportError as exc:
            raise ImportError(
                "Optional dependency 'networkx' is required for to_networkx(). Install via `pip install repolab-sdk[networkx]`."
            ) from exc

        g = nx.DiGraph(
            repository=self.snapshot["meta"]["repositoryName"],
            commit_id=self.snapshot["meta"]["commitId"],
        )
        for mod in self.snapshot.get("modules", []):
            g.add_node(
                mod["id"],
                language=mod["language"],
                group=mod["group"],
                line_count=mod.get("lineCount", 0),
                in_degree=mod.get("inDegree", 0),
                out_degree=mod.get("outDegree", 0),
            )
        for edge in self.snapshot.get("edges", []):
            g.add_edge(
                edge["from"],
                edge["to"],
                kinds=edge.get("kinds", []),
                is_type_only=bool(edge.get("isTypeOnly", False)),
            )
        return g


class GraphSearchTool:
    """21-method static graph analysis toolkit matching GV9 parity."""

    def __init__(self, source: GraphGenerator | Dict[str, Any]) -> None:
        if isinstance(source, GraphGenerator):
            self.report = source.report
            self.snapshot = source.snapshot
            self.sources = source.sources
        else:
            self.report = source
            self.snapshot = source["snapshot"] if source.get("mode") == "open" else source["head"]
            self.sources = source.get("sources", {})

    def _source_text(self, file_path: str) -> str:
        cid = self.snapshot["meta"]["commitId"]
        return self.sources.get(f"{cid}:{file_path}") or self.sources.get(file_path, "")

    @staticmethod
    def _fuzzy_score(haystack: str, needle: str) -> int:
        h, n = haystack.lower(), needle.lower().strip()
        if not n:
            return 1
        if h == n:
            return 100
        if n in h:
            return 75 - min(20, h.index(n))
        hi = ni = streak = best = 0
        while hi < len(h) and ni < len(n):
            if h[hi] == n[ni]:
                ni += 1
                streak += 1
                best = max(best, streak)
            else:
                streak = 0
            hi += 1
        return 30 + best * 4 - min(15, len(h) - len(n)) if ni == len(n) else 0

    def fuzzy_search(self, query: str, limit: int = 20) -> List[Dict[str, Any]]:
        results = []
        for m in self.snapshot.get("modules", []):
            score = self._fuzzy_score(m["id"], query)
            matched = []
            for exp in m.get("exports", []):
                s = self._fuzzy_score(exp["name"], query)
                if s > 0:
                    matched.append(exp["name"])
                    score = max(score, s)
            if score > 0:
                results.append({"module": m, "score": score, "matchedSymbols": matched})
        results.sort(key=lambda r: (-r["score"], r["module"]["id"]))
        return results[: max(1, limit)]

    def filter_by_category(
        self,
        language: Optional[str] = None,
        group: Optional[str] = None,
        framework: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        out = []
        for m in self.snapshot.get("modules", []):
            if language and m.get("language") != language:
                continue
            if group and m.get("group") != group:
                continue
            if framework and not any(
                f.get("framework", "").lower() == framework.lower() for f in m.get("frameworks", [])
            ):
                continue
            out.append(m)
        return out

    def find_by_relationship(
        self, kind: Optional[str] = None, is_type_only: Optional[bool] = None
    ) -> List[Dict[str, Any]]:
        return [
            e
            for e in self.snapshot.get("edges", [])
            if (kind is None or kind in e.get("kinds", []))
            and (is_type_only is None or bool(e.get("isTypeOnly", False)) == is_type_only)
        ]

    def get_neighbors(self, node_id: str, direction: str = "both") -> Dict[str, List[str]]:
        inbound, outbound = set(), set()
        for e in self.snapshot.get("edges", []):
            if direction in ("outbound", "both") and e["from"] == node_id:
                outbound.add(e["to"])
            if direction in ("inbound", "both") and e["to"] == node_id:
                inbound.add(e["from"])
        return {"inbound": sorted(inbound), "outbound": sorted(outbound)}

    def find_paths(self, from_id: str, to_id: str, max_depth: int = 6, max_paths: int = 10) -> List[List[str]]:
        adj: Dict[str, List[str]] = {}
        for e in self.snapshot.get("edges", []):
            adj.setdefault(e["from"], []).append(e["to"])
        paths: List[List[str]] = []
        q: deque[List[str]] = deque([[from_id]])
        while q and len(paths) < max_paths:
            cur = q.popleft()
            tail = cur[-1]
            if tail == to_id and len(cur) > 1:
                paths.append(cur)
                continue
            if len(cur) - 1 >= max_depth:
                continue
            for nxt in sorted(adj.get(tail, [])):
                if nxt not in cur:
                    q.append([*cur, nxt])
        return paths

    def get_connected_component(self, node_id: str, directed: bool = False) -> List[str]:
        mods = {m["id"] for m in self.snapshot.get("modules", [])}
        if node_id not in mods:
            return []
        visited = {node_id}
        q = deque([node_id])
        while q:
            cur = q.popleft()
            for e in self.snapshot.get("edges", []):
                if e["from"] == cur and e["to"] not in visited:
                    visited.add(e["to"])
                    q.append(e["to"])
                if not directed and e["to"] == cur and e["from"] not in visited:
                    visited.add(e["from"])
                    q.append(e["from"])
        return sorted(visited)

    def find_data_flow(self, from_file: str, to_file: str, symbol: Optional[str] = None) -> Dict[str, Any]:
        paths = self.find_paths(from_file, to_file)
        unresolved = [u for u in self.snapshot.get("unresolved", []) if u["from"] == from_file]
        completeness = "incomplete" if (unresolved or not paths) else "complete"
        return {
            "fromFile": from_file,
            "toFile": to_file,
            "symbol": symbol,
            "completeness": completeness,
            "paths": paths,
        }

    def get_dependency_layers(self) -> List[Dict[str, Any]]:
        remaining = {m["id"] for m in self.snapshot.get("modules", [])}
        out_map: Dict[str, List[str]] = {mid: [] for mid in remaining}
        for e in self.snapshot.get("edges", []):
            if e["from"] != e["to"] and e["from"] in out_map and e["to"] in remaining:
                out_map[e["from"]].append(e["to"])
        layers = []
        idx = 0
        while remaining:
            ready = sorted([m for m in remaining if all(d not in remaining for d in out_map[m])])
            if not ready:
                layers.append({"layer": idx, "modules": sorted(remaining), "hasCycle": True})
                break
            layers.append({"layer": idx, "modules": ready, "hasCycle": False})
            remaining -= set(ready)
            idx += 1
        return layers

    def get_high_connectivity_nodes(self, limit: int = 10) -> List[Dict[str, Any]]:
        nodes = [
            {
                "id": m["id"],
                "inDegree": m.get("inDegree", 0),
                "outDegree": m.get("outDegree", 0),
                "totalDegree": m.get("inDegree", 0) + m.get("outDegree", 0),
            }
            for m in self.snapshot.get("modules", [])
        ]
        nodes.sort(key=lambda x: (-x["totalDegree"], x["id"]))
        return nodes[: max(1, limit)]

    def find_anti_patterns(self, fan_out_threshold: int = 8) -> List[Dict[str, Any]]:
        out = []
        for m in self.snapshot.get("modules", []):
            if m.get("outDegree", 0) >= fan_out_threshold:
                out.append({
                    "category": "excessive_fan_out",
                    "file": m["id"],
                    "evidenceKind": "heuristic",
                    "rationale": f"Module imports {m['outDegree']} modules.",
                })
        for cyc in self.snapshot.get("cycles", []):
            out.append({
                "category": "circular_dependency",
                "file": cyc["members"][0],
                "evidenceKind": "static_graph",
                "rationale": f"Cycle: {' -> '.join(cyc.get('witnessPath', []))}",
            })
        return out

    def find_circular_dependencies(self) -> List[Dict[str, Any]]:
        return list(self.snapshot.get("cycles", []))

    def find_unused_code(self) -> List[Dict[str, Any]]:
        out = []
        for m in self.snapshot.get("modules", []):
            if m.get("inDegree", 0) == 0 and m.get("outDegree", 0) == 0 and not m.get("frameworks"):
                out.append({
                    "category": "possibly_unused_module",
                    "file": m["id"],
                    "evidenceKind": "heuristic",
                    "rationale": "Zero inbound/outbound static edges and no framework signal.",
                })
        return out

    def find_interface_violations(self) -> List[Dict[str, Any]]:
        return [
            {
                "category": "unresolved_import_boundary",
                "file": u["from"],
                "line": u["span"]["startLine"],
                "evidenceKind": "incomplete",
                "rationale": u.get("note") or f"Unresolved import ({u.get('status')}).",
            }
            for u in self.snapshot.get("unresolved", [])
        ]

    def find_similar_structures(self, min_jaccard: float = 0.5) -> List[Dict[str, Any]]:
        deps: Dict[str, set[str]] = {m["id"]: set() for m in self.snapshot.get("modules", [])}
        for e in self.snapshot.get("edges", []):
            deps.setdefault(e["from"], set()).add(e["to"])
        ids = sorted(deps.keys())
        res = []
        for i in range(len(ids)):
            a = deps[ids[i]]
            if not a:
                continue
            for j in range(i + 1, len(ids)):
                b = deps[ids[j]]
                if not b:
                    continue
                sim = len(a & b) / len(a | b)
                if sim >= min_jaccard:
                    res.append({"moduleA": ids[i], "moduleB": ids[j], "similarity": round(sim, 3)})
        return res

    def find_security_hotspots(self) -> List[Dict[str, Any]]:
        pats = [
            ("dynamic_code_eval", re.compile(r"\b(?:eval|new\s+Function)\s*\(")),
            ("shell_exec_sink", re.compile(r"\b(?:child_process|execSync|subprocess\.run|os\.system)\b")),
            ("unsafe_deserialization", re.compile(r"\b(?:pickle\.loads|yaml\.load\()\b")),
        ]
        out = []
        for m in self.snapshot.get("modules", []):
            for ln, line in enumerate(self._source_text(m["id"]).splitlines(), start=1):
                for pid, rx in pats:
                    if rx.search(line):
                        out.append({
                            "category": f"security_hotspot:{pid}",
                            "file": m["id"],
                            "line": ln,
                            "evidenceKind": "heuristic",
                            "rationale": "Static pattern candidate for defensive manual review.",
                        })
        return out

    def find_test_coverage_gaps(self, covered_files: Optional[Dict[str, List[int]]] = None) -> List[Dict[str, Any]]:
        test_mods = {
            m["id"]
            for m in self.snapshot.get("modules", [])
            if re.search(r"(?:^|/)(?:test|tests|__tests__|spec)/|\.(?:test|spec)\.", m["id"], re.I)
        }
        tested_heuristic = {
            e["to"] for e in self.snapshot.get("edges", []) if e["from"] in test_mods
        }
        out = []
        for m in self.snapshot.get("modules", []):
            if m["id"] in test_mods:
                continue
            if covered_files is not None:
                if not covered_files.get(m["id"]):
                    out.append({
                        "category": "untested_module",
                        "file": m["id"],
                        "evidenceKind": "coverage_file",
                        "rationale": "Zero covered lines in attached coverage data.",
                    })
            elif m["id"] not in tested_heuristic:
                out.append({
                    "category": "potential_test_gap",
                    "file": m["id"],
                    "evidenceKind": "heuristic",
                    "rationale": "No coverage file attached; no test file imports this module.",
                })
        return out

    def find_external_dependencies(self) -> List[Dict[str, Any]]:
        return list(self.snapshot.get("externals", []))

    def find_entry_points(self) -> List[Dict[str, Any]]:
        return [
            {"id": m["id"], "frameworks": m.get("frameworks", []), "outDegree": m.get("outDegree", 0)}
            for m in self.snapshot.get("modules", [])
            if m.get("inDegree", 0) == 0 or m.get("frameworks")
        ]

    def combine_subgraphs(self, name: str, node_groups: Sequence[Sequence[str]]) -> Dict[str, Any]:
        nodes = {nid for grp in node_groups for nid in grp}
        return {
            "name": name,
            "modules": [m for m in self.snapshot.get("modules", []) if m["id"] in nodes],
            "edges": [
                e for e in self.snapshot.get("edges", []) if e["from"] in nodes and e["to"] in nodes
            ],
        }

    def build_llm_context(self, files: Optional[Sequence[str]] = None) -> str:
        chosen = list(files) if files else [m["id"] for m in self.snapshot.get("modules", [])[:5]]
        parts = [f"# Context: {self.snapshot['meta']['repositoryName']} ({self.snapshot['meta']['commitId']})"]
        for fp in chosen:
            txt = self._source_text(fp)
            if txt:
                parts.append(f"\n## {fp}\n```\n{txt}\n```")
        return "\n".join(parts) + "\n"

    def get_statistics(self) -> Dict[str, Any]:
        return dict(self.snapshot.get("stats", {}))
