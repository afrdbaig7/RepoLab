use crate::types::{CycleGroup, CycleStep, GraphEdge};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

pub fn detect_cycles(
    modules: &[String],
    edges: &[GraphEdge],
    include_type_only: bool,
    new_edges: Option<&BTreeSet<(String, String)>>,
) -> Vec<CycleGroup> {
    let mut sorted_modules: Vec<String> = modules.to_vec();
    sorted_modules.sort();
    sorted_modules.dedup();

    let n = sorted_modules.len();
    if n == 0 {
        return Vec::new();
    }

    let id_to_idx: BTreeMap<&str, usize> = sorted_modules
        .iter()
        .enumerate()
        .map(|(i, id)| (id.as_str(), i))
        .collect();

    let mut adj: Vec<BTreeSet<usize>> = vec![BTreeSet::new(); n];
    let mut edge_lookup: BTreeMap<(String, String), &GraphEdge> = BTreeMap::new();

    for edge in edges {
        if !include_type_only && edge.is_type_only {
            continue;
        }
        if let (Some(&u), Some(&v)) = (
            id_to_idx.get(edge.from.as_str()),
            id_to_idx.get(edge.to.as_str()),
        ) {
            adj[u].insert(v);
            edge_lookup
                .entry((edge.from.clone(), edge.to.clone()))
                .or_insert(edge);
        }
    }

    // Tarjan's strongly connected components algorithm.
    struct Tarjan<'a> {
        adj: &'a [BTreeSet<usize>],
        index: usize,
        indices: Vec<Option<usize>>,
        lowlink: Vec<usize>,
        on_stack: Vec<bool>,
        stack: Vec<usize>,
        sccs: Vec<Vec<usize>>,
    }

    impl<'a> Tarjan<'a> {
        fn strongconnect(&mut self, v: usize) {
            self.indices[v] = Some(self.index);
            self.lowlink[v] = self.index;
            self.index += 1;
            self.stack.push(v);
            self.on_stack[v] = true;

            for &w in &self.adj[v] {
                if self.indices[w].is_none() {
                    self.strongconnect(w);
                    if self.lowlink[w] < self.lowlink[v] {
                        self.lowlink[v] = self.lowlink[w];
                    }
                } else if self.on_stack[w] {
                    if let Some(w_idx) = self.indices[w] {
                        if w_idx < self.lowlink[v] {
                            self.lowlink[v] = w_idx;
                        }
                    }
                }
            }

            if Some(self.lowlink[v]) == self.indices[v] {
                let mut component = Vec::new();
                while let Some(w) = self.stack.pop() {
                    self.on_stack[w] = false;
                    component.push(w);
                    if w == v {
                        break;
                    }
                }
                self.sccs.push(component);
            }
        }
    }

    let mut tarjan = Tarjan {
        adj: &adj,
        index: 0,
        indices: vec![None; n],
        lowlink: vec![0; n],
        on_stack: vec![false; n],
        stack: Vec::new(),
        sccs: Vec::new(),
    };

    for v in 0..n {
        if tarjan.indices[v].is_none() {
            tarjan.strongconnect(v);
        }
    }

    let mut groups = Vec::new();

    for comp in tarjan.sccs {
        let is_cyclic = comp.len() > 1 || (comp.len() == 1 && adj[comp[0]].contains(&comp[0]));
        if !is_cyclic {
            continue;
        }

        let comp_set: BTreeSet<usize> = comp.iter().copied().collect();
        let mut members: Vec<String> = comp.iter().map(|&i| sorted_modules[i].clone()).collect();
        members.sort();

        let is_self_loop = members.len() == 1;
        let witness_indices = find_cycle_witness(
            &comp_set,
            &adj,
            &sorted_modules,
            new_edges,
        );

        let witness_path: Vec<String> = witness_indices
            .iter()
            .map(|&idx| sorted_modules[idx].clone())
            .collect();

        let mut witness_steps = Vec::new();
        for pair in witness_path.windows(2) {
            let from = pair[0].clone();
            let to = pair[1].clone();
            let is_new_edge = new_edges
                .map(|ne| ne.contains(&(from.clone(), to.clone())))
                .unwrap_or(false);
            let edge_opt = edge_lookup.get(&(from.clone(), to.clone())).copied();
            let first_ev = edge_opt.and_then(|e| e.evidence.first());
            witness_steps.push(CycleStep {
                from,
                to,
                is_new_edge,
                span: first_ev.map(|ev| ev.span),
                specifier: first_ev.map(|ev| ev.specifier.clone()),
            });
        }

        let id = format!("cycle:{}", members.join("|"));
        groups.push(CycleGroup {
            id,
            members,
            is_self_loop,
            witness_path,
            witness_steps,
        });
    }

    groups.sort_by(|a, b| a.members.cmp(&b.members));
    groups
}

fn find_cycle_witness(
    comp: &BTreeSet<usize>,
    adj: &[BTreeSet<usize>],
    sorted_modules: &[String],
    new_edges: Option<&BTreeSet<(String, String)>>,
) -> Vec<usize> {
    if comp.len() == 1 {
        let u = *comp.iter().next().expect("non-empty SCC");
        return vec![u, u];
    }

    // Prefer a witness containing a new edge when available.
    if let Some(ne) = new_edges {
        for &u in comp {
            for &v in &adj[u] {
                if !comp.contains(&v) {
                    continue;
                }
                if ne.contains(&(sorted_modules[u].clone(), sorted_modules[v].clone())) {
                    if u == v {
                        return vec![u, u];
                    }
                    if let Some(path_v_to_u) = bfs_shortest_path(v, u, comp, adj) {
                        let mut witness = Vec::with_capacity(path_v_to_u.len() + 1);
                        witness.push(u);
                        witness.extend(path_v_to_u);
                        return witness;
                    }
                }
            }
        }
    }

    // Fallback: shortest deterministic cycle from the lexicographically smallest member.
    let start = *comp.iter().next().expect("non-empty SCC");
    let mut best: Option<Vec<usize>> = None;
    for &next in &adj[start] {
        if !comp.contains(&next) {
            continue;
        }
        if next == start {
            return vec![start, start];
        }
        if let Some(path) = bfs_shortest_path(next, start, comp, adj) {
            let mut candidate = Vec::with_capacity(path.len() + 1);
            candidate.push(start);
            candidate.extend(path);
            let better = best
                .as_ref()
                .map(|b| candidate.len() < b.len() || (candidate.len() == b.len() && candidate < *b))
                .unwrap_or(true);
            if better {
                best = Some(candidate);
            }
        }
    }

    best.unwrap_or_else(|| vec![start])
}

fn bfs_shortest_path(
    start: usize,
    target: usize,
    comp: &BTreeSet<usize>,
    adj: &[BTreeSet<usize>],
) -> Option<Vec<usize>> {
    let mut queue = VecDeque::new();
    let mut parent: BTreeMap<usize, usize> = BTreeMap::new();
    let mut visited = BTreeSet::new();

    queue.push_back(start);
    visited.insert(start);

    while let Some(curr) = queue.pop_front() {
        if curr == target {
            let mut path = vec![target];
            let mut cur = target;
            while let Some(&p) = parent.get(&cur) {
                path.push(p);
                if p == start {
                    break;
                }
                cur = p;
            }
            path.reverse();
            return Some(path);
        }

        for &nxt in &adj[curr] {
            if comp.contains(&nxt) && visited.insert(nxt) {
                parent.insert(nxt, curr);
                queue.push_back(nxt);
            }
        }
    }

    None
}
