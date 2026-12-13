import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path
import subprocess

from repolab import GraphGenerator, GraphSearchTool


class TestRepoLabPythonSdk(unittest.TestCase):
    def test_from_source_exports_and_all_21_toolkit_methods(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            repo = Path(tmp) / "repo"
            (repo / "src").mkdir(parents=True)
            (repo / "tests").mkdir(parents=True)
            (repo / "src" / "entry.ts").write_text(
                "import { svc } from './svc';\nexport function main() { return svc(); }\n",
                encoding="utf-8",
            )
            (repo / "src" / "svc.ts").write_text(
                "import { db } from './db';\nexport function svc() { return db(); }\n",
                encoding="utf-8",
            )
            (repo / "src" / "db.ts").write_text(
                "export function db() { return eval('1+1'); }\n",
                encoding="utf-8",
            )
            (repo / "src" / "orphan.py").write_text("x = 1\n", encoding="utf-8")
            (repo / "tests" / "svc.test.ts").write_text(
                "import { svc } from '../src/svc';\nvoid svc;\n",
                encoding="utf-8",
            )
            subprocess.run(["git", "init"], cwd=repo, check=True, stdout=subprocess.DEVNULL)
            subprocess.run(["git", "config", "user.email", "t@repolab.dev"], cwd=repo, check=True)
            subprocess.run(["git", "config", "user.name", "Test"], cwd=repo, check=True)
            subprocess.run(["git", "add", "."], cwd=repo, check=True)
            subprocess.run(["git", "commit", "-m", "init"], cwd=repo, check=True, stdout=subprocess.DEVNULL)

            gen = GraphGenerator.from_source(str(repo))
            tool = GraphSearchTool(gen)

            # Verify portable exports
            json_path = gen.save_json(str(Path(tmp) / "report.json"))
            gml_path = gen.save_graphml(str(Path(tmp) / "graph.graphml"))
            nodes_p, edges_p = gen.save_csv(str(Path(tmp) / "graph"))
            html_out = gen.visualize(str(Path(tmp) / "graph.html"))
            self.assertTrue(json_path.exists())
            self.assertTrue(nodes_p.exists() and edges_p.exists())
            self.assertIn("repolab-report", html_out)
            root = ET.fromstring(gml_path.read_text(encoding="utf-8"))
            self.assertTrue(root.tag.endswith("graphml"))
            self.assertIn("RepoLab Snapshot", gen._repr_html_())
            nx_graph = gen.to_networkx()
            self.assertEqual(nx_graph.number_of_nodes(), 5)
            self.assertTrue(nx_graph.has_edge("src/entry.ts", "src/svc.ts"))

            # Exercise all 21 GV9 methods
            self.assertGreaterEqual(len(tool.fuzzy_search("svc")), 1)
            self.assertGreaterEqual(len(tool.filter_by_category(language="python")), 1)
            self.assertGreaterEqual(len(tool.find_by_relationship(kind="import")), 1)
            self.assertIn("src/svc.ts", tool.get_neighbors("src/entry.ts")["outbound"])
            self.assertEqual(tool.find_paths("src/entry.ts", "src/db.ts"), [["src/entry.ts", "src/svc.ts", "src/db.ts"]])
            self.assertIn("src/db.ts", tool.get_connected_component("src/entry.ts"))
            self.assertEqual(tool.find_data_flow("src/entry.ts", "src/db.ts")["completeness"], "complete")
            self.assertGreaterEqual(len(tool.get_dependency_layers()), 2)
            self.assertGreaterEqual(len(tool.get_high_connectivity_nodes()), 1)
            self.assertIsInstance(tool.find_anti_patterns(), list)
            self.assertEqual(tool.find_circular_dependencies(), [])
            self.assertTrue(any(f["file"] == "src/orphan.py" for f in tool.find_unused_code()))
            self.assertIsInstance(tool.find_interface_violations(), list)
            self.assertIsInstance(tool.find_similar_structures(), list)
            self.assertTrue(any(f["category"] == "security_hotspot:dynamic_code_eval" for f in tool.find_security_hotspots()))
            self.assertTrue(any(f["evidenceKind"] == "coverage_file" for f in tool.find_test_coverage_gaps({"src/entry.ts": [1]})))
            self.assertIsInstance(tool.find_external_dependencies(), list)
            self.assertTrue(any(ep["id"] == "src/entry.ts" for ep in tool.find_entry_points()))
            self.assertEqual(len(tool.combine_subgraphs("sg", [["src/entry.ts"], ["src/db.ts"]])["modules"]), 2)
            self.assertIn("handle" if False else "src/entry.ts", tool.build_llm_context(["src/entry.ts"]))
            self.assertEqual(tool.get_statistics()["moduleCount"], 5)


if __name__ == "__main__":
    unittest.main()
