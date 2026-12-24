# cgraph

See where a codebase is alive.

cgraph reads git history, works out which functions and types each commit really changed, and maps
them as one graph you can watch, replay and question.

![The map of four Python projects, two of them being worked on](assets/map.jpg)

<sub>Flask, Werkzeug, Jinja and Click fused into one graph, with history rebuilt from their
published releases.</sub>

```sh
brew install --cask fraser-isbester/tap/cgraph
cd your-repository
cgraph hot       # what is being worked on
cgraph serve     # the same, as a live map
```

Or connect it to a coding agent over MCP:

```sh
claude mcp add cgraph -- cgraph mcp
```

- **Structure, not lines.** Reformatting, comments, renames and moves carry no heat.
- **Only git.** No forge API, tokens or network. Squashes and reverts are recognised by content.
- **Trunk and everything else.** See work in flight, and branches about to collide.
- **Many repositories, one graph.** Imports become edges across repository boundaries.
- **For agents too.** `cgraph mcp` answers over the Model Context Protocol.
- **Checked.** An incremental index equals a full rebuild, and `cgraph verify` checks yours.

Python, Go and Rust are read down to functions and types. Other files count as whole files.

[Design and proofs](docs/design.md) · [Contributing](CONTRIBUTING.md) ·
[Changelog](CHANGELOG.md)

MIT licensed.

## Embed a map

    cgraph embed map.html

Open the file directly, or serve it with the parent page.

```html
<iframe src="map.html" title="Code map" width="100%" height="560"
        loading="lazy" sandbox="allow-scripts"></iframe>
```

The file contains the interactive map, its layout worker and data. It
needs no API or build step. Search works without WebGL. Use a new output
path or omit it for stdout. A relative path follows `-C`.

    cgraph embed --coverage /path/to/run > map.html
    ccobserve -replay /path/to/selected.jsonl |
        cgraph-sessions -observe -repo shop -root "$PWD" |
        cgraph embed --edits - > edits.html

Use the indexed repository name for `-repo`. Pass `--edits snapshot.json`
to reuse a saved snapshot. The layer counts recorded edits per indexed
file, without copying agents, tools, or transcript content. It can be
combined with a matching coverage run. Use query parameters such as
`map.html?seed=replay-0&node=shop%3Alib.py` to open at a seed and node.
For blob URLs, use the same parameters after `#` instead of `?`.

Review before sharing. Map data includes repository and symbol names,
file paths, dependencies and activity times. Coverage adds test and seed
labels, measurements and links. The live server still disallows framing.

## Coding sessions and swarms

Join local agent logs to the live map with the optional Go 1.25+ collector.
Build both commands from this checkout. Pass the indexed repository name, its
checkout, and only the Claude Code project directory or Codex rollouts you want.

```sh
cargo build --locked -p cgraph
(cd tools/cgraph-sessions && go install .)
dir=$(mktemp -d)
cgraph-sessions -repo shop -root /work/shop -root /work/shop-feature \
    /path/to/claude-project /path/to/rollout.jsonl >"$dir/shop.json"
target/debug/cgraph -C /work/shop serve --sessions "$dir/shop.json"
```

Repeat `--root` for worktrees, including ones since removed. Each root must belong
to the same repository. A directory includes all its JSONL files. The collector
trusts that selection. Keep the snapshot private. It contains session IDs, agent
names, times, tool categories and outcomes, token counts, relative edit paths,
send endpoints and candidate Git object IDs.
It omits prompts, message bodies, commands and file contents. The server reads
it at startup, accepts only loopback with no extra hosts, and excludes sessions
from static exports. It reloads changes unless started with `--no-watch` or
`--frozen`.

For continuous updates, run the collector with `-watch "$dir/shop.json"`
before the input paths and omit the output redirection. Leave it running
in another terminal. See [cgraph-sessions](tools/cgraph-sessions) for live
`ccobserve` streams and their coverage limits.

On **Map**, turn on **Agents**. Select a badge to highlight edited files
(solid green) and teammates connected by recorded sends (dashed blue).
The side panel lists sessions even when they have no visible connection.
Replay shows edits and sends through the selected time. Agents leave the
code layout, heat and dependency counts unchanged.

Open **Sessions** to replay tool activity, failures and token usage on the
session clock. Select an agent and follow **Swarm timeline** to its group.

On **Swarms**, select an agent to see its sends, edited files
and commit IDs. Follow a file or expand a commit to return to the code map.
**Coding sessions** in the inspector links back to the agents.

- Claude Code uses session and worker IDs, successful Edit, MultiEdit and Write
  tool results, and SendMessage results with a unique recipient in that session.
  A send does not establish delivery. Unresolved recipients are counted separately.
- Codex uses thread parent metadata and native patch and command completion
  events. Rollouts without these events may show only the session span.
- Edits match current files by relative path. They do not establish which
  function changed. A full commit ID in tool output links to indexed changes
  without attributing authorship. Shell edits and abbreviated IDs are omitted.

## Local coverage

Use a run directory produced by fuzztape-cover for the indexed repository
name and exact trunk commit. To inspect a branch, use a separate index.

    cgraph --db review.db index --trunk "$(git branch --show-current)"
    cgraph --db review.db --frozen serve --coverage /path/to/run

Coverage shows indexed totals per collector. Select a full run or isolated
seed, filter by changes in the tip commit and symbol gaps, then follow a
file or symbol to the map. Rings show full, partial and zero coverage.
Unmeasured nodes have no ring. Counts on files include all mapped spans.
Symbols receive only the spans they fully contain, choosing the innermost
match. Languages without a parser have file totals only. Missed numbers
are span start lines. A multi-statement Go block can have one start line.

The server reads coverage.json once, requires loopback without extra hosts
and hides stale counts after the indexed trunk moves. Static exports omit
coverage data. For browser statement coverage set JS_REPORT to an absolute
output filename when running the e2e smoke test. Only completed layout
workers report their counters.

The polyglot coverage example in fuzztape-examples also runs each seed
through the collector, the Rust sessions endpoint and a fresh browser.
The revision and seed identify the three captures. Select a seed to see
its observed snapshot and HTTP handoffs. Map rings combine collectors for
that input while file counts keep their native units. Static JavaScript
imports appear on the suite view. A handoff records a checked boundary,
not an attribution of every covered line to a particular request.
