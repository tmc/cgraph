//! A local projection of a fuzztape run. The browser never receives raw
//! reports, tokens, unindexed file names or paths to coverage data.
use anyhow::{Context, Result, ensure};
use cgraph_core::graph::NodeKind;
use cgraph_engine::model::Model;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};
use std::path::Path;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Coverage {
    v: u32,
    repo: String,
    revision: String,
    captures: Vec<Capture>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Capture {
    collector: String,
    build: String,
    scope: String,
    unit: String,
    seed: Option<String>,
    test: Option<String>,
    package: Option<String>,
    missing: bool,
    // Inclusive start and end lines, weight, covered weight.
    files: BTreeMap<String, Vec<[u32; 4]>>,
}

#[derive(Default, serde::Serialize)]
struct Counts {
    hit: u64,
    total: u64,
    missed: std::collections::BTreeSet<u32>,
}

impl Counts {
    fn add(&mut self, [line, _, weight, hit]: [u32; 4]) {
        self.total += u64::from(weight);
        self.hit += u64::from(hit);
        if hit < weight {
            self.missed.insert(line);
        }
    }
}

impl Coverage {
    pub(crate) fn load(dir: &Path, model: &Model) -> Result<Self> {
        let path = dir.join("coverage.json");
        let raw = std::fs::read(&path).with_context(|| format!("reading {}", path.display()))?;
        let data: Self = serde_json::from_slice(&raw).context("reading coverage projection")?;
        ensure!(data.v == 1 && !data.captures.is_empty(), "invalid coverage projection");
        ensure!(data.matches(model), "coverage revision must match the indexed repository trunk");
        let mut ids = HashSet::new();
        let mut units = BTreeMap::new();
        for c in &data.captures {
            ensure!(
                !c.collector.is_empty()
                    && !c.build.is_empty()
                    && matches!(c.unit.as_str(), "lines" | "blocks" | "statements"),
                "invalid coverage identity"
            );
            ensure!(
                matches!(c.scope.as_str(), "run" | "replay")
                    && (c.scope == "replay") == c.seed.is_some()
                    && c.seed.as_ref().is_none_or(|s| !s.is_empty()),
                "invalid capture scope"
            );
            let previous = units.insert((&c.collector, &c.build), &c.unit);
            ensure!(previous.is_none_or(|u| u == &c.unit), "inconsistent coverage unit");
            ensure!(ids.insert((&c.collector, &c.build, &c.seed)), "duplicate coverage capture");
            ensure!(c.files.is_empty() == c.missing, "invalid coverage availability");
            for spans in c.files.values() {
                ensure!(
                    !spans.is_empty()
                        && spans.iter().all(|&[start, end, n, hit]| start > 0
                            && start <= end
                            && hit <= n
                            && n > 0
                            && (c.unit != "lines" || start == end && n == 1)),
                    "invalid coverage span"
                );
            }
        }
        Ok(data)
    }

    fn matches(&self, model: &Model) -> bool {
        model.repos.iter().any(|r| {
            r.repo.name == self.repo
                && r.repo.trunk.is_some_and(|oid| oid.to_string() == self.revision)
        })
    }

    pub(crate) fn view(&self, model: &Model) -> Value {
        if !self.matches(model) {
            return json!({"repo":self.repo,"revision":self.revision,"stale":true,"captures":[]});
        }
        let files: BTreeMap<_, _> = model
            .graph
            .nodes
            .iter()
            .filter(|n| n.repo == self.repo && n.kind == NodeKind::File)
            .map(|n| (&n.path, n.id()))
            .collect();
        let mut symbols = BTreeMap::new();
        for n in &model.graph.nodes {
            if n.repo == self.repo && !n.qual.is_empty() {
                symbols.entry(&n.path).or_insert_with(Vec::new).push(n);
            }
        }
        let changed: std::collections::BTreeSet<_> = model
            .events
            .iter()
            .filter(|e| {
                let r = &model.repos[e.repo as usize];
                r.repo.name == self.repo && !e.gone && Some(e.commit) == r.trunk()
            })
            .map(|e| model.graph.node(e.node).id())
            .collect();
        let captures: Vec<_> = self
            .captures
            .iter()
            .map(|c| {
                let mut rows = BTreeMap::<String, Counts>::new();
                let mut unmapped = 0;
                let (mut total, mut hit) = (0u64, 0u64);
                for (path, spans) in &c.files {
                    let Some(id) = files.get(path) else {
                        unmapped += 1;
                        continue;
                    };
                    for &span in spans {
                        total += u64::from(span[2]);
                        hit += u64::from(span[3]);
                        rows.entry(id.clone()).or_default().add(span);
                        // Credit a block to a symbol only if the entire block fits.
                        if let Some(n) = symbols
                            .get(path)
                            .into_iter()
                            .flatten()
                            .filter(|n| n.start <= span[0] && span[1] <= n.end)
                            .min_by_key(|n| n.end - n.start)
                        {
                            rows.entry(n.id()).or_default().add(span);
                        }
                    }
                }
                json!({"collector":c.collector,"build":c.build,"scope":c.scope,"seed":c.seed,
                "test":c.test,"package":c.package,"unit":c.unit,"missing":c.missing,
                "unmapped":unmapped,"hit":hit,"total":total,"nodes":rows})
            })
            .collect();
        json!({"repo":self.repo,"revision":self.revision,"changed":changed,"captures":captures})
    }
}
