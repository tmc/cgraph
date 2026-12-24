# cgraph-sessions

Build a private snapshot for `cgraph serve --sessions`. The collector uses
[tmc/cc](https://github.com/tmc/cc) to decode Claude content blocks and
tool paths. It reads Codex completion events directly so proposed patches
and inherited conversation history do not count as new edits.

## Selected logs

From this directory with Go 1.25 or later, run `go install .`. Put the Go
binary directory on PATH. Select one repository per snapshot.

```sh
dir=$(mktemp -d)
echo "$dir/shop.json"
cgraph-sessions -repo shop -root /work/shop -root /work/shop-feature \
    -watch "$dir/shop.json" /path/to/claude-project /path/to/rollout.jsonl
```

Once the file exists, pass the printed path to `cgraph -C /work/shop serve
--sessions PATH` in another terminal. Use the build from this checkout.
Stop the collector with Ctrl-C. Remove the snapshot when finished.

Without `-watch`, the collector prints one snapshot to stdout. With it, the
collector checks file sizes and modification times every three seconds,
rereads the selection on change, and atomically replaces the output with a
mode 0600 file. A read or parse error keeps the previous snapshot.

Select only trusted logs for this repository. Directories include all regular
JSONL files recursively. Roots scope edit paths, including historical worktrees.
They do not filter which sessions appear. Tool results must match calls within
the same file and agent. Missing counters and unknown outcomes remain unknown.
Commit IDs in shell output indicate visibility only.

## Live ccobserve events

For a session-level feed without rescanning history, install the observer from
the same revision and pipe events directly. Use a separate output file.

```sh
go install github.com/tmc/cc/cmd/ccobserve@v0.0.0-20261224022438-80fec72d40bc
ccobserve /path/to/claude-project /path/to/rollout.jsonl |
    cgraph-sessions -observe -repo shop -root /work/shop -watch "$dir/live.json"
```

The pipe carries private prompts, arguments and results. Keep it local.
Only events with a recorded working directory under a selected root count.
The observer follows new activity by default. Add `-replay` to ccobserve
and omit `-watch` to produce one snapshot of recorded events on stdout.

Each stream starts a new snapshot. The feed reports session spans, completed
tools, explicit successful edit paths and candidate commit IDs. Worker IDs,
recipient mappings, token counts and native Codex patch changes are absent
from the event format. Use selected logs for those details. The collector
never opens paths supplied as transcript metadata by the stream.

## Generated tests

The separate `verify` module uses Go 1.26 for fuzztape and fuzztape-ext.
Run these commands from `tools/cgraph-sessions`.

```sh
go test ./...
cd verify
go test -count=1 -v ./...
go test -run '^$' -fuzz '^FuzzReplay$' -fuzztime=100x -parallel=2
go test -run '^$' -fuzz '^FuzzCodex$' -fuzztime=100x -parallel=2
```

The tests build local binaries in temporary directories and use synthetic
logs. Replay compares native Claude results with the same calls passed
through the pinned `ccobserve -replay` command. An independent model checks
the common fields. A negative control drops a tool result and requires a
mismatch. The Codex machine checks each rollout prefix against expected
token increments, patch outcomes and parent metadata.

Use `-count=1` after changing the collector because it runs as a child
process. Reproduce a generated run with the seed printed by the test,
for example `go test -run '^TestCodex$' -count=1 -fuzztape.seed=42`.
Go fuzz coverage measures the driver. The subprocess outputs determine
whether the checks pass.

To measure the collector called by the verification tests, set
CGRAPH_COVER_DIR to a fresh absolute directory before running go test in
verify. Each collector process writes native Go counters there. Use a
separate directory for each isolated seed.
