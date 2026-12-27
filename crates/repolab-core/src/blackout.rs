//! Hypothetical file outages. An observed file is affected exactly when it
//! reaches the single origin through a chain of modeled, non-type imports.
use crate::{GraphEdge, RelationKind, SnapshotGraph, SourceSpan};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "mode", rename_all = "camelCase", deny_unknown_fields)]
pub enum BlackoutRequest {
    Simulate {
        origin: Option<String>,
        shield: Option<String>,
    },
    Solve {
        affected: Vec<String>,
        #[serde(default)]
        clear: Vec<String>,
        inspect: Option<String>,
    },
    Drill {
        seed: u32,
        #[serde(default)]
        probes: Vec<String>,
        guess: Option<String>,
        #[serde(default)]
        reveal: bool,
    },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WaveNode {
    pub file: String,
    pub hop: usize,
    pub entry: bool,
    pub via: Option<String>,
    pub span: Option<SourceSpan>,
    pub kind: Option<RelationKind>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Simulation {
    pub origin: String,
    pub shield: Option<String>,
    pub saved: Vec<String>,
    pub wave: Vec<WaveNode>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Fallback {
    pub file: String,
    pub saved_entries: usize,
    pub saved_files: usize,
    pub span: Option<SourceSpan>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Probe {
    pub file: String,
    pub if_affected: usize,
    pub if_clear: usize,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnosis {
    pub affected: Vec<String>,
    pub clear: Vec<String>,
    pub candidates: Vec<String>,
    pub next_probe: Option<Probe>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlackoutReport {
    pub schema_version: &'static str,
    pub commit_id: String,
    pub content_identity: Option<String>,
    pub analyzer_version: String,
    pub config_fingerprint: String,
    pub incomplete: bool,
    pub simulation: Option<Simulation>,
    pub fallbacks: Vec<Fallback>,
    pub diagnosis: Option<Diagnosis>,
    pub verdict: Option<&'static str>,
}

struct Model<'a> {
    files: Vec<&'a str>,
    indices: BTreeMap<&'a str, usize>,
    imports: Vec<Vec<usize>>,
    consumers: Vec<Vec<usize>>,
    edges: BTreeMap<(usize, usize), &'a GraphEdge>,
    entry: Vec<bool>,
}

struct Walk {
    parent: Vec<Option<usize>>,
    distance: Vec<usize>,
    order: Vec<usize>,
}

// A node is queued once. Sorted neighbors break ties between shortest witnesses.
fn walk(adjacency: &[Vec<usize>], origin: usize, skip: Option<usize>) -> Walk {
    let mut parent = vec![None; adjacency.len()];
    let mut distance = vec![0; adjacency.len()];
    let mut order = Vec::new();
    let mut queue = VecDeque::from([origin]);
    parent[origin] = Some(origin);
    while let Some(id) = queue.pop_front() {
        order.push(id);
        for &next in &adjacency[id] {
            if Some(next) != skip && parent[next].is_none() {
                parent[next] = Some(id);
                distance[next] = distance[id] + 1;
                queue.push_back(next);
            }
        }
    }
    Walk {
        parent,
        distance,
        order,
    }
}

impl<'a> Model<'a> {
    fn new(snapshot: &'a SnapshotGraph) -> Result<Self, String> {
        let n = snapshot.modules.len();
        if n == 0 || n > 2000 || snapshot.edges.len() > 20000 {
            return Err(
                "Blackout needs 1 to 2,000 analyzed files and at most 20,000 dependencies.".into(),
            );
        }
        let mut files: Vec<_> = snapshot.modules.iter().map(|m| m.id.as_str()).collect();
        files.sort_unstable();
        let indices: BTreeMap<_, _> = files
            .iter()
            .enumerate()
            .map(|(i, &file)| (file, i))
            .collect();
        let mut imports = vec![Vec::new(); n];
        let mut consumers = vec![Vec::new(); n];
        let mut edges = BTreeMap::new();
        for edge in snapshot
            .edges
            .iter()
            .filter(|e| !e.is_type_only && e.from != e.to)
        {
            let (Some(&from), Some(&to)) = (
                indices.get(edge.from.as_str()),
                indices.get(edge.to.as_str()),
            ) else {
                return Err("An import references a file outside this snapshot.".into());
            };
            imports[from].push(to);
            consumers[to].push(from);
            edges.insert((from, to), edge);
        }
        for adjacent in imports.iter_mut().chain(consumers.iter_mut()) {
            adjacent.sort_unstable();
            adjacent.dedup();
        }
        let mut entry: Vec<_> = consumers.iter().map(Vec::is_empty).collect();
        for module in &snapshot.modules {
            if module
                .frameworks
                .iter()
                .any(|f| f.kind.contains("route") || f.kind.contains("page"))
            {
                entry[indices[module.id.as_str()]] = true;
            }
        }
        Ok(Self {
            files,
            indices,
            imports,
            consumers,
            edges,
            entry,
        })
    }

    fn id(&self, file: &str) -> Result<usize, String> {
        self.indices
            .get(file)
            .copied()
            .ok_or_else(|| "Choose an analyzed file in this snapshot.".into())
    }

    fn ids(&self, files: &[String]) -> Result<Vec<usize>, String> {
        let mut seen = BTreeSet::new();
        files
            .iter()
            .map(|file| {
                let id = self.id(file)?;
                if seen.insert(id) {
                    Ok(id)
                } else {
                    Err("Duplicate observation.".into())
                }
            })
            .collect()
    }

    fn simulate(&self, origin: usize, shield: Option<usize>) -> Result<Simulation, String> {
        let baseline = walk(&self.consumers, origin, None);
        let mut saved = Vec::new();
        let result = if let Some(stop) = shield {
            if origin == stop || baseline.parent[stop].is_none() {
                return Err("Shield a consumer reached by the original blackout.".into());
            }
            // Recompute reachability, since a second import path can bypass a shield.
            let rerouted = walk(&self.consumers, origin, shield);
            saved = baseline
                .order
                .iter()
                .filter(|&&id| rerouted.parent[id].is_none())
                .map(|&id| self.files[id].into())
                .collect();
            rerouted
        } else {
            baseline
        };
        let wave = result
            .order
            .iter()
            .map(|&id| {
                let via = result.parent[id].filter(|&parent| parent != id);
                let evidence = via.and_then(|parent| {
                    self.edges[&(id, parent)]
                        .evidence
                        .iter()
                        .filter(|ev| !ev.is_type_only)
                        .min_by_key(|ev| ev.span)
                });
                WaveNode {
                    file: self.files[id].into(),
                    hop: result.distance[id],
                    entry: self.entry[id],
                    via: via.map(|parent| self.files[parent].into()),
                    span: evidence.map(|ev| ev.span),
                    kind: evidence.map(|ev| ev.kind),
                }
            })
            .collect();
        Ok(Simulation {
            origin: self.files[origin].into(),
            shield: shield.map(|i| self.files[i].into()),
            saved,
            wave,
        })
    }

    fn rank_fallbacks(&self, origin: usize) -> Vec<Fallback> {
        let baseline = walk(&self.consumers, origin, None);
        let entries = baseline.order.iter().filter(|&&id| self.entry[id]).count();
        // Each proposal is evaluated independently against the unprotected graph.
        // Counting descendants in the displayed tree would miss bypass paths.
        let mut options: Vec<_> = baseline
            .order
            .iter()
            .skip(1)
            .map(|&id| {
                let after = walk(&self.consumers, origin, Some(id));
                let via = baseline.parent[id].unwrap();
                Fallback {
                    file: self.files[id].into(),
                    saved_entries: entries - after.order.iter().filter(|&&i| self.entry[i]).count(),
                    saved_files: baseline.order.len() - after.order.len(),
                    span: self.edges[&(id, via)]
                        .evidence
                        .iter()
                        .filter(|ev| !ev.is_type_only)
                        .map(|ev| ev.span)
                        .min(),
                }
            })
            .collect();
        options.sort_by(|a, b| {
            b.saved_entries
                .cmp(&a.saved_entries)
                .then(b.saved_files.cmp(&a.saved_files))
                .then(a.file.cmp(&b.file))
        });
        options.truncate(3);
        options
    }

    fn diagnose(&self, affected: &[usize], clear: &[usize]) -> Diagnosis {
        // Every affected file must reach the origin. No clear file can reach it.
        let n = self.files.len();
        let mut possible = vec![true; n];
        for (&test, expected) in affected
            .iter()
            .map(|i| (i, true))
            .chain(clear.iter().map(|i| (i, false)))
        {
            let reach = walk(&self.imports, test, None);
            for (p, parent) in possible.iter_mut().zip(reach.parent) {
                *p &= parent.is_some() == expected;
            }
        }
        let candidates: Vec<_> = (0..n).filter(|&id| possible[id]).collect();
        let count = candidates.len();
        let mut hits = vec![0; n];
        if count > 1 {
            for &candidate in &candidates {
                for id in walk(&self.consumers, candidate, None).order {
                    hits[id] += 1;
                }
            }
        }
        // Minimize the worst remaining candidate count. A tie prefers the
        // lexicographically first file. Cycles can make a split impossible.
        let next_probe = (0..n)
            .filter(|&i| hits[i] > 0 && hits[i] < count)
            .min_by_key(|&i| (hits[i].max(count - hits[i]), i))
            .map(|i| Probe {
                file: self.files[i].into(),
                if_affected: hits[i],
                if_clear: count - hits[i],
            });
        Diagnosis {
            affected: affected.iter().map(|&i| self.files[i].into()).collect(),
            clear: clear.iter().map(|&i| self.files[i].into()).collect(),
            candidates: candidates.iter().map(|&i| self.files[i].into()).collect(),
            next_probe,
        }
    }

    fn challenge(&self, seed: u32) -> Result<(usize, Walk, Vec<usize>), String> {
        let origins: Vec<_> = (0..self.files.len())
            .filter(|&i| !self.consumers[i].is_empty())
            .collect();
        if origins.is_empty() {
            return Err("A mystery needs at least one import between different files. Try Simulate instead.".into());
        }
        let origin = origins[seed as usize % origins.len()];
        let impact = walk(&self.consumers, origin, None);
        let mut clues: Vec<_> = impact
            .order
            .iter()
            .copied()
            .filter(|&i| self.entry[i] && i != origin)
            .collect();
        clues.truncate(2);
        if clues.is_empty() {
            clues.push(*impact.order.last().unwrap());
        }
        if clues.len() == 2 {
            let a = walk(&self.imports, clues[0], None);
            let b = walk(&self.imports, clues[1], None);
            if a.order.iter().filter(|&&i| b.parent[i].is_some()).count() < 2 {
                clues.pop();
            }
        }
        Ok((origin, impact, clues))
    }
}

pub fn evaluate_blackout(
    snapshot: &SnapshotGraph,
    request: BlackoutRequest,
) -> Result<BlackoutReport, String> {
    let model = Model::new(snapshot)?;
    let mut report = BlackoutReport {
        schema_version: "repolab.blackout.v1",
        commit_id: snapshot.meta.commit_id.clone(),
        content_identity: snapshot
            .meta
            .provenance
            .as_ref()
            .map(|p| p.content_identity.clone()),
        config_fingerprint: snapshot.meta.config_fingerprint.clone(),
        analyzer_version: snapshot.meta.analyzer_version.clone(),
        incomplete: snapshot.meta.completeness != "complete"
            || !snapshot.unresolved.is_empty()
            || snapshot.modules.iter().any(|m| m.partial_parse),
        simulation: None,
        fallbacks: vec![],
        diagnosis: None,
        verdict: None,
    };
    match request {
        BlackoutRequest::Simulate { origin, shield } => {
            let id = match origin {
                Some(file) => model.id(&file)?,
                None => (0..model.files.len())
                    .max_by_key(|&i| (model.consumers[i].len(), std::cmp::Reverse(i)))
                    .unwrap(),
            };
            let stop = shield.as_deref().map(|file| model.id(file)).transpose()?;
            report.simulation = Some(model.simulate(id, stop)?);
            report.fallbacks = model.rank_fallbacks(id);
        }
        BlackoutRequest::Solve {
            affected,
            clear,
            inspect,
        } => {
            if affected.is_empty() || affected.len() + clear.len() > 64 {
                return Err(
                    "Mark at least one affected file and use at most 64 observations.".into(),
                );
            }
            let affected = model.ids(&affected)?;
            let clear = model.ids(&clear)?;
            if affected.iter().any(|i| clear.contains(i)) {
                return Err("A file cannot be both affected and clear.".into());
            }
            let diagnosis = model.diagnose(&affected, &clear);
            if let Some(file) = inspect.as_ref().or(diagnosis.candidates.first()) {
                if !diagnosis.candidates.contains(file) {
                    return Err("Inspect one of the remaining candidates.".into());
                }
                report.simulation = Some(model.simulate(model.id(file)?, None)?);
            }
            report.diagnosis = Some(diagnosis);
        }
        BlackoutRequest::Drill {
            seed,
            probes,
            guess,
            reveal,
        } => {
            if probes.len() > 64 {
                return Err("Use at most 64 probes per mystery.".into());
            }
            let (origin, impact, mut affected) = model.challenge(seed)?;
            let mut clear = vec![];
            for probe in model.ids(&probes)? {
                if affected.contains(&probe) {
                    return Err("This file is already a clue.".into());
                }
                if impact.parent[probe].is_some() {
                    affected.push(probe);
                } else {
                    clear.push(probe);
                }
            }
            let diagnosis = model.diagnose(&affected, &clear);
            let verdict = if reveal {
                "revealed"
            } else if let Some(file) = guess {
                let id = model.id(&file)?;
                if !diagnosis.candidates.contains(&file) {
                    return Err("Guess one of the remaining candidates.".into());
                }
                if id == origin {
                    "solved"
                } else if impact.parent[id].is_some()
                    && walk(&model.consumers, id, None).parent[origin].is_some()
                {
                    "equivalent"
                } else {
                    "miss"
                }
            } else {
                "open"
            };
            if matches!(verdict, "solved" | "revealed" | "equivalent") {
                report.simulation = Some(model.simulate(origin, None)?);
            }
            report.diagnosis = Some(diagnosis);
            report.verdict = Some(verdict);
        }
    }
    Ok(report)
}
