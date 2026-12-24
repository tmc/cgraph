//! A local snapshot of coding sessions. Only indexed files and commits can
//! cross from tool results into the code graph. Neither implies authorship.

use anyhow::{Result, ensure};
use cgraph_core::graph::NodeKind;
use cgraph_engine::model::Model;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeSet, HashMap, HashSet};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Sessions {
    repo: String,
    agents: Vec<Agent>,
    unresolved: usize,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Agent {
    id: String,
    name: String,
    parent: Option<String>,
    start: i64,
    end: i64,
    sends: Vec<SendEvent>,
    #[serde(default)]
    tools: Vec<Tool>,
    #[serde(default)]
    usage: Vec<Usage>,
    #[serde(skip_serializing)]
    edits: Vec<Edit>,
    #[serde(skip_serializing)]
    seen: Vec<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Shell,
    Delegate,
    Read,
    Edit,
    Search,
    Fetch,
    Send,
    Other,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Tool {
    time: i64,
    kind: Kind,
    failed: Option<bool>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Usage {
    time: i64,
    input: Option<u64>,
    output: Option<u64>,
    write: Option<u64>,
    read: Option<u64>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct SendEvent {
    to: String,
    time: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    path: String,
    time: i64,
}

impl Sessions {
    pub(crate) fn edit_counts(&self, model: &Model) -> HashMap<String, usize> {
        let mut counts = HashMap::new();
        for edit in self.agents.iter().flat_map(|a| &a.edits) {
            *counts.entry(&edit.path).or_insert(0) += 1;
        }
        model
            .graph
            .nodes
            .iter()
            .filter(|n| n.repo == self.repo && n.kind == NodeKind::File)
            .filter_map(|n| counts.get(&n.path).map(|count| (n.id(), *count)))
            .collect()
    }

    pub(crate) fn load(path: &std::path::Path, model: &Model) -> Result<Self> {
        use anyhow::Context;
        let data = std::fs::read(path).with_context(|| format!("reading {}", path.display()))?;
        Self::parse(&data, model)
    }

    pub(crate) fn parse(data: &[u8], model: &Model) -> Result<Self> {
        use anyhow::Context;
        let snapshot: Self = serde_json::from_slice(data).context("reading session snapshot")?;
        snapshot.check(model)?;
        Ok(snapshot)
    }

    fn check(&self, model: &Model) -> Result<()> {
        ensure!(
            model.repos.iter().any(|r| r.repo.name == self.repo),
            "unknown sessions repository"
        );
        let mut ids = HashSet::new();
        for a in &self.agents {
            ensure!(!a.id.is_empty() && ids.insert(&a.id), "empty or duplicate session id");
            ensure!(
                0 <= a.start && a.start <= a.end && a.end < 253402300800,
                "invalid session interval"
            );
            ensure!(
                a.edits
                    .iter()
                    .map(|e| e.time)
                    .chain(a.sends.iter().map(|s| s.time))
                    .chain(a.tools.iter().map(|t| t.time))
                    .chain(a.usage.iter().map(|u| u.time))
                    .all(|t| (a.start..=a.end).contains(&t)),
                "event outside session interval"
            );
        }
        let parents: HashMap<_, _> =
            self.agents.iter().filter_map(|a| a.parent.as_ref().map(|p| (&a.id, p))).collect();
        for a in &self.agents {
            let mut path = HashSet::new();
            let mut id = &a.id;
            while let Some(parent) = parents.get(id) {
                ensure!(path.insert(id), "cycle in session parents");
                id = parent;
            }
            ensure!(a.sends.iter().all(|s| ids.contains(&s.to)), "unknown send recipient");
        }
        Ok(())
    }

    pub(crate) fn view(&self, model: &Model) -> serde_json::Value {
        let Some((ri, repo)) =
            model.repos.iter().enumerate().find(|(_, r)| r.repo.name == self.repo)
        else {
            return serde_json::Value::Null;
        };
        let files: HashMap<_, _> = model
            .graph
            .nodes
            .iter()
            .filter(|n| n.repo == self.repo && n.kind == NodeKind::File)
            .map(|n| (&n.path, n.id()))
            .collect();
        let seen: HashSet<_> = self.agents.iter().flat_map(|a| &a.seen).collect();
        let mut commits = HashMap::new();
        for (i, c) in repo.commits.iter().enumerate() {
            let oid = c.oid.to_string();
            if seen.contains(&oid) {
                commits.insert(i, (oid, &c.subject, BTreeSet::new()));
            }
        }
        for e in &model.events {
            if e.repo as usize == ri
                && let Some((_, _, nodes)) = commits.get_mut(&(e.commit as usize))
            {
                nodes.insert(model.graph.node(e.node).id());
            }
        }
        let by_oid: HashMap<_, _> = commits
            .values()
            .map(|(oid, subject, nodes)| {
                (oid, serde_json::json!({"oid": oid, "subject": subject, "nodes": nodes}))
            })
            .collect();
        let agents: Vec<_> = self
            .agents
            .iter()
            .map(|a| {
                let edits: Vec<_> = a
                    .edits
                    .iter()
                    .filter_map(|e| {
                        let id = files.get(&e.path)?;
                        Some(serde_json::json!({"id": id, "path": e.path, "time": e.time}))
                    })
                    .collect();
                let observations: Vec<_> =
                    a.seen.iter().filter_map(|oid| by_oid.get(oid)).collect();
                serde_json::json!({"session": a, "unmapped": a.edits.len() - edits.len(),
                "edits": edits, "commits": observations})
            })
            .collect();
        serde_json::json!({"repo": self.repo, "unresolved": self.unresolved, "agents": agents})
    }
}
