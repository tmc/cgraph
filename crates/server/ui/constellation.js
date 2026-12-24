// Session time is independent of Git time. Keep places stable through replay,
// and count only evidence observed at or before the cursor.
import { count, h, moment } from "./charts.js";
import { sessionGroups } from "./sessions.js";

const link = (id) => "#/sessions/" + encodeURIComponent(id);
const label = (a) => a.name.replace(/^Claude ([0-9a-f]{8})$/, "CC $1");
const clock = (t) => new Date(t * 1000).toISOString().slice(11, 19);
const green = "#6cdec2", blue = "#75b8ff", amber = "#ffc36c";
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 });
const number = (n) => n == null ? "—" : count(n);

function observed(a, at) {
  const before = (e) => e.time <= at;
  const tools = (a.tools ?? []).filter(before);
  const tokens = {};
  for (const u of a.usage ?? []) {
    if (!before(u)) continue;
    for (const k of ["input", "output", "write", "read"]) {
      if (u[k] != null) tokens[k] = (tokens[k] ?? 0) + u[k];
    }
  }
  const fresh = [tokens.input, tokens.output, tokens.write].filter((n) => n != null);
  return { ...a, tools, tokens, effort: fresh.length ? fresh.reduce((x, y) => x + y) : null,
    errors: tools.filter((t) => t.failed), sends: a.sends.filter(before), edits: a.edits.filter(before) };
}

// One line per directed pair. Opposing paths bend to opposite sides.
function wire(from, to, n) {
  const dx = to.x - from.x, dy = to.y - from.y, length = Math.hypot(dx, dy);
  const x = dx / length, y = dy / length;
  const mx = (from.x + to.x) / 2 - y * 44, my = (from.y + to.y) / 2 + x * 44;
  const angle = Math.atan2(to.y - my, to.x - mx);
  const tx = to.x - (to.r + 6) * Math.cos(angle), ty = to.y - (to.r + 6) * Math.sin(angle);
  return h("g", { class: "wire" },
    h("path", { d: `M${from.x} ${from.y} Q${mx} ${my} ${tx} ${ty}`, stroke: blue,
      "stroke-width": Math.min(4, 1 + Math.log2(n)), fill: "none" }),
    h("path", { d: "M0 0 L-10 -5 L-10 5 Z", fill: blue, transform: `translate(${tx} ${ty}) rotate(${angle * 180 / Math.PI})` }));
}

function network(team, rows, selected) {
  const byID = new Map(rows.map((a) => [a.id, a]));
  const root = team[0];
  const peak = Math.max(1, ...rows.map((a) => a.effort ?? 0));
  const graph = h("svg", { viewBox: "0 0 660 490", role: "group", "aria-label": "Session relationships" });
  for (const radius of [84, 170]) graph.append(h("circle", { cx: 330, cy: 236, r: radius,
    fill: "none", stroke: "#37312d", "stroke-dasharray": "3 6" }));
  const points = new Map();
  team.forEach((node, i) => {
    const a = byID.get(node.id);
    if (!a) return;
    const angle = (i - 1) * 2 * Math.PI / Math.max(1, team.length - 1) - Math.PI / 2;
    const x = 330 + (i ? 220 * Math.cos(angle) : 0), y = 236 + (i ? 170 * Math.sin(angle) : 0);
    const r = Math.sqrt(14 ** 2 + 960 * (a.effort ?? 0) / peak);
    points.set(a.id, { x, y, r, a });
  });
  const traffic = new Map();
  for (const p of points.values()) {
    const parent = points.get(p.a.parent);
    if (parent) graph.append(h("line", { x1: p.x, y1: p.y, x2: parent.x, y2: parent.y,
      stroke: "#958978", "stroke-width": 1.5, "stroke-dasharray": "5 5" }));
    const sends = new Map();
    for (const s of p.a.sends) sends.set(s.to, (sends.get(s.to) ?? 0) + 1);
    traffic.set(p, sends);
  }
  for (const [p, sends] of traffic) for (const [id, n] of sends) {
    const to = points.get(id);
    if (to && to !== p) graph.append(wire(p, to, n));
  }
  for (const { x, y, r, a } of points.values()) {
    const color = a.id === root.id ? amber : green;
    const chosen = a.id === selected;
    const caption = a.effort == null ? "usage unknown" : compact.format(a.effort) + " tokens";
    const title = label(a);
    const g = h("g", { class: "orb", role: "link", tabindex: "0", "aria-label": a.name,
      "aria-current": chosen ? "true" : null, transform: `translate(${x} ${y})`,
      onclick: () => { location.hash = link(a.id); },
      onkeydown: (e) => { if (e.key === "Enter") location.hash = link(a.id); } },
      h("circle", { r: r + 5, fill: "#181513", stroke: chosen ? "#fff" : "transparent", "stroke-width": 2 }),
      h("circle", { r, fill: color, "fill-opacity": .19, stroke: color, "stroke-width": 2 }),
      h("circle", { r: 5, fill: color }),
      a.errors.length ? h("circle", { cx: r * .75, cy: -r * .75, r: 5, fill: "#ff836d", stroke: "#181513" }) : null,
      h("text", { y: r + 21, fill: "#fff" }, title.length > 19 ? title.slice(0, 17) + "…" : title),
      h("text", { y: r + 37, fill: color, class: "mass" }, caption));
    graph.append(g);
  }
  return graph;
}

function inspect(a, rows, all) {
  if (!a) return h("p", { class: "dim" }, "This session has no record yet at the selected time.");
  const counts = new Map(), peers = new Map(), files = new Map();
  for (const t of a.tools) counts.set(t.kind, (counts.get(t.kind) ?? 0) + 1);
  for (const e of a.edits) files.set(e.id, e.path);
  for (const sender of rows) for (const s of sender.sends) {
    if (sender !== a && s.to !== a.id) continue;
    const other = sender === a ? s.to : sender.id;
    const pair = peers.get(other) ?? [0, 0];
    pair[sender === a ? 0 : 1]++;
    peers.set(other, pair);
  }
  const total = a.tools.length;
  const token = (key, title) => h("div", {}, title, h("b", {}, number(a.tokens[key])));
  return h("div", {},
    h("h2", {}, a.name),
    h("p", { class: "path" }, a.id.split("/")[0], " · ", moment(a.start), " UTC"),
    h("div", { class: "destinations" },
      h("a", { href: "#/agents/" + encodeURIComponent(a.id) }, "Code map ↗"),
      h("a", { href: "#/swarms/" + encodeURIComponent(a.id) }, "Swarm timeline ↗")),
    a.parent ? h("p", {}, "Parent · ", all.has(a.parent) ? h("a", { href: link(a.parent) }, all.get(a.parent).name) : "not in snapshot") : null,
    h("h3", {}, "Token usage"),
    h("div", { class: "token-grid" }, token("input", "Input"), token("output", "Output"), token("write", "Cache writes"), token("read", "Cache reads")),
    h("h3", {}, `Tool results · ${total}`),
    [...counts].sort((a,b) => b[1] - a[1]).map(([kind, n]) => h("div", { class: "tool-row" },
      kind, h("i", { style: { width: (100 * n / total) + "%" } }), h("b", {}, count(n)))),
    a.errors.length ? h("details", { class: "faults" }, h("summary", {}, `${a.errors.length} reported tool errors`),
      a.errors.map((t) => h("div", {}, moment(t.time), " · ", t.kind))) : null,
    peers.size ? h("h3", {}, "Recorded sends") : null,
    [...peers].map(([id, [out, incoming]]) => h("div", { class: "peer-row" },
      h("a", { href: link(id) }, all.get(id).name), h("span", {}, `${out} out · ${incoming} in`))),
    files.size ? h("h3", {}, `Edited files · ${files.size}`) : null,
    [...files].map(([id, path]) => h("div", {}, h("a", { class: "id", href: "#/map/" + encodeURIComponent(id) }, path))),
    h("details", {}, h("summary", {}, "Session identity"), h("span", { class: "path" }, a.id)));
}

let cursor = null, groupID;
export function sessionMap(page, data, id) {
  if (!data?.agents.length) {
    page.replaceChildren(h("h1", {}, "Session map"), h("p", {}, "No session records loaded."));
    return;
  }
  const { all, teams } = sessionGroups(data);
  const team = teams.find((t) => t.some((a) => a.id === id)) ?? teams[0];
  const root = team.find((a) => !all.has(a.parent));
  const selected = all.get(id) ?? root;
  if (groupID !== root.id) cursor = null;
  groupID = root.id;
  const members = [root, ...team.filter((a) => a !== root)];
  const times = [...new Set(team.flatMap((a) => [a.start, a.end, ...[...a.sends, ...a.edits,
    ...(a.tools ?? []), ...(a.usage ?? [])].map((e) => e.time)]))].sort((a,b) => a-b);
  const stage = h("div", { class: "constellation" }), side = h("div", { class: "session-info" });
  const totals = h("div", { class: "session-totals" }), stamp = h("output", { class: "path" });
  const slider = h("input", { type: "range", min: 0, max: times.length - 1, step: 1, "aria-label": "Session time" });
  const play = h("button", {}, "Replay");
  let timer;
  const stop = () => { clearInterval(timer); timer = null; play.textContent = "Replay"; };
  function draw(index) {
    const at = times[index];
    cursor = index === times.length - 1 ? null : at;
    slider.value = index;
    stamp.textContent = moment(at).slice(0, 10) + " · " + clock(at) + " UTC";
    const rows = members.filter((a) => a.start <= at).map((a) => observed(a, at));
    const sum = (f) => rows.reduce((n, a) => n + f(a), 0);
    const metric = (n, name) => h("span", {}, h("b", {}, count(n)), " ", name);
    totals.replaceChildren(metric(rows.length, "sessions"), metric(sum((a) => a.sends.length), "sends"),
      metric(sum((a) => a.tools.length), "tool results"), metric(sum((a) => a.errors.length), "errors"));
    stage.replaceChildren(network(members, rows, selected.id));
    side.replaceChildren(inspect(rows.find((a) => a.id === selected.id), rows, all));
  }
  slider.oninput = () => { stop(); draw(+slider.value); };
  play.onclick = () => {
    if (timer) return stop();
    if (+slider.value === times.length - 1) draw(0);
    play.textContent = "Pause";
    timer = setInterval(() => {
      if (!play.isConnected) return stop();
      const next = Math.min(times.length - 1, +slider.value + Math.ceil(times.length / 180));
      draw(next);
      if (next === times.length - 1) stop();
    }, 100);
  };
  const groups = teams.map((t) => {
    const lead = t.find((a) => !all.has(a.parent));
    return h("a", { href: link(lead.id), "aria-current": t === team ? "true" : null }, label(lead), " · ", t.length);
  });
  const picker = h("select", { "aria-label": "Inspect session", onchange: (e) => { location.hash = link(e.target.value); } },
    members.map((a) => h("option", { value: a.id, selected: selected === a }, a.name)));
  page.replaceChildren(h("div", { class: "session-title" }, h("h1", {}, "Session map"), picker),
    h("div", { class: "teams" }, groups),
    h("div", { class: "session-grid" },
      h("div", { class: "session-stage" }, totals, stage,
        h("div", { class: "session-clock" }, play, slider, stamp),
        h("div", { class: "session-key" }, h("span", {}, "┄ Parent"), h("span", { class: "send-link" }, "→ Send"),
          h("span", { class: "faults" }, "● Tool error")),
        h("p", { class: "dim" }, "Size reflects reported input, output and cache writes per session. Cache reads are separate. A dash means unreported. Replay advances by recorded events.")),
      side));
  draw(cursor == null ? times.length - 1 : Math.max(0, times.findLastIndex((t) => t <= cursor)));
}
