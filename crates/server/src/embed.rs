//! A single, offline map. Only the map and explicitly requested projections
//! cross the boundary. No repository paths, scripts or labels become markup.
use crate::{api::MAP_NODES, coverage::Coverage, sessions::Sessions};
use anyhow::Result;
use cgraph_engine::model::Model;
use serde_json::json;
use std::path::Path;

/// Render a standalone map. The optional session snapshot contributes only
/// counts of edits to indexed files. Coverage must match the indexed trunk.
pub fn embed(model: &Model, coverage: Option<&Path>, edits: Option<&[u8]>) -> Result<String> {
    let coverage = coverage
        .map(|path| Coverage::load(path, model).map(|data| data.view(model)))
        .transpose()?;
    let edits = edits
        .map(|bytes| Sessions::parse(bytes, model).map(|s| s.edit_counts(model)))
        .transpose()?;
    let data = json!({
        "map": model.map(MAP_NODES),
        "coverage": coverage,
        "edits": edits,
        "layout": include_str!("../ui/layout.js"),
    });
    // HTML parses a script end tag even inside an application/json string.
    let escaped = data.to_string().replace('<', "\\u003c");
    Ok(format!(
        "{}\n<script type=\"application/json\" id=\"data\">{escaped}</script>\n<script type=\"module\">\n{}\n{}\n</script>\n",
        include_str!("../ui/embed/index.html"),
        include_str!("../ui/graph.js"),
        include_str!("../ui/embed/map.js"),
    ))
}
