// Exercise one real collector snapshot in a fresh server and browser.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse } from "@babel/parser";
import { chromium } from "playwright";
import { track } from "./coverage.mjs";

const [binary, dir, seed, revision] = process.argv.slice(2);
const expected = {
  "codex-0": { id: "codex/child", edits: [], tools: 1 },
  "replay-0": { id: "claude/s", edits: ["b.go"], tools: 3 },
}[seed];
assert.ok(expected && /^[a-f0-9]{40}$/.test(revision));
const snapshot = resolve(dir, "sessions.json");
const bytes = readFileSync(snapshot);
const input = JSON.parse(bytes);
assert.equal(input.repo, "shop");
assert.equal(input.agents.length, 1);
const [agent] = input.agents;
assert.equal(agent.id, expected.id);
assert.deepEqual(agent.edits.map(e => e.path), expected.edits);
assert.equal(agent.tools.length, expected.tools);

const repo = resolve(dir, "shop");
mkdirSync(repo);
const git = (...args) => execFileSync("git", ["-C", repo, ...args], {
  env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "Test", GIT_COMMITTER_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.org", GIT_COMMITTER_EMAIL: "test@example.org" },
});
git("init", "-qb", "main");
writeFileSync(join(repo, "b.go"), "package shop\nfunc Price() int { return 1 }\n");
git("add", "b.go");
git("commit", "-qm", "Open shop");

const server = spawn(binary, ["-C", repo, "serve", "--sessions", snapshot, "--no-watch", "--port", "0"],
  { stdio: ["ignore", "pipe", "inherit"] });
const exited = new Promise(resolve => server.once("exit", resolve));
let browser, receipt;
try {
  const base = await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error("server start timed out")), 30000);
    timeout.unref();
    server.on("error", reject);
    server.once("exit", code => reject(Error("server exited: " + code)));
    server.stdout.on("data", data => {
      const url = /http:\/\/127\.0\.0\.1:\d+/.exec(data);
      if (url) { clearTimeout(timeout); resolve(url[0]); }
    });
  });
  browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await track(page);
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url() === base + "/api/sessions"),
    page.goto(base + "/#/swarms"),
  ]);
  assert.equal(response.request().method(), "GET");
  assert.equal(response.status(), 200);
  const wire = await response.body();
  const body = JSON.parse(wire);
  assert.equal(body.repo, input.repo);
  assert.equal(body.agents.length, 1);
  const [row] = body.agents;
  assert.equal(row.session.id, agent.id);
  assert.deepEqual(row.session.tools, agent.tools);
  assert.deepEqual(row.edits.map(e => e.path), expected.edits);
  assert.equal(row.unmapped, 0);
  const panel = page.locator(".agent-detail");
  await panel.getByText("Edited files (" + expected.edits.length + ")", { exact: true }).waitFor();
  assert.ok((await panel.locator(".path").first().innerText()).startsWith(agent.id + " · "));
  assert.deepEqual(await panel.locator("a.id").allTextContents(), expected.edits);
  assert.deepEqual(errors, []);
  await page.close();
  const js = JSON.parse(readFileSync(process.env.JS_REPORT));
  const imports = [], functions = [];
  for (const [file, data] of Object.entries(js)) {
    const ast = parse(readFileSync(new URL("../" + file, import.meta.url), "utf8"), { sourceType: "module" });
    for (const stmt of ast.program.body) {
      if (stmt.type !== "ImportDeclaration") continue;
      const to = new URL(stmt.source.value, "https://example.org/" + file).pathname.slice(1);
      if (js[to]) imports.push({ kind: "import", from: file, to });
    }
    for (const [id, fn] of Object.entries(data.fnMap)) {
      if (!fn.name.startsWith("(anonymous") && data.f[id]) {
        functions.push({ file, name: fn.name, line: fn.decl.start.line, calls: data.f[id] });
      }
    }
  }
  for (const [module, name] of [["api", "get"], ["sessions", "swarmsPage"], ["sessions", "inspector"]]) {
    assert.ok(functions.some(f => f.file.endsWith("/" + module + ".js") && f.name === name), name);
  }
  const digest = data => createHash("sha256").update(data).digest("hex");
  receipt = { revision, seed, snapshot: digest(bytes), response: digest(wire),
    agent: agent.id, edits: expected.edits, tools: agent.tools.length, status: response.status(), imports, functions };
} finally {
  server.kill("SIGINT"); // Let the instrumented server flush its LLVM profile.
  const timeout = setTimeout(() => server.kill("SIGKILL"), 10000);
  await browser?.close();
  const code = await exited;
  clearTimeout(timeout);
  assert.equal(code, 0, "server did not shut down cleanly");
}
writeFileSync(join(dir, "receipt.json"), JSON.stringify(receipt));
console.log(seed, receipt.agent, "GET /api/sessions", receipt.status, "rendered edits", receipt.edits);
