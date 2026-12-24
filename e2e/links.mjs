// Bind the observed handoffs to the revision and measured endpoints.
// Keep these separate from JavaScript imports and cgraph's static calls.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [dir, ...files] = process.argv.slice(2);
const read = file => JSON.parse(readFileSync(file));
const projection = join(dir, "coverage.json");
const data = read(projection);
const traces = files.map(read);
assert.deepEqual(traces.map(t => t.seed).sort(), ["codex-0", "replay-0"]);
assert.equal(data.captures.length, 9);
data.links = traces[0].imports.slice();
for (const trace of traces) {
  const { seed } = trace;
  assert.equal(trace.revision, data.revision);
  assert.equal(trace.status, 200);
  assert.deepEqual(trace.imports, traces[0].imports);
  const captures = data.captures.filter(c => c.seed === seed);
  assert.deepEqual(captures.map(c => c.collector).sort(), ["go", "js", "rust"]);
  for (const c of captures) {
    const suite = data.captures.find(s => !s.seed && s.collector === c.collector);
    assert.equal(c.build, suite.build);
    assert.equal(c.test, seed === "codex-0" ? "FuzzCodex" : "FuzzReplay");
    assert.ok(!c.missing && Object.values(c.files).some(rows => rows.some(row => row[3])));
  }
  function measured(file, fragment) {
    const lines = readFileSync(new URL("../" + file, import.meta.url), "utf8").split("\n");
    const line = lines.findIndex(text => text.includes(fragment)) + 1;
    const rows = captures.find(c => c.files[file]).files[file];
    assert.ok(line && rows.some(([a, b, , hit]) => hit && a <= line && line <= b), seed + " missed " + fragment);
    return file;
  }
  const producer = measured("tools/cgraph-sessions/main.go", "json.NewEncoder(os.Stdout)");
  const loader = measured("crates/server/src/sessions.rs", "std::fs::read(path)");
  const handler = measured("crates/server/src/api.rs", "let snapshot = app.sessions.read()");
  const client = measured("crates/server/ui/api.js", 'get("api/sessions")');
  measured("crates/server/ui/sessions.js", "const { all, teams } = sessionGroups");
  data.links.push({ kind: "snapshot", seed, from: producer, to: loader },
    { kind: "http", seed, from: client, to: handler });
}
writeFileSync(join(dir, "traces.json"), JSON.stringify(traces));
writeFileSync(projection, JSON.stringify(data));
