// A lane spans the first to last recorded event. Only a mark asserts activity.
import { h, moment } from "./charts.js";

const href = (id) => "#/swarms/" + encodeURIComponent(id);
const person = (a) => h("a", { href: href(a.id), title: a.id }, a.name);
const code = (id, text) => h("a", { class: "id", href: "#/map/" + encodeURIComponent(id) }, text ?? id);
const clock = (t) => new Date(t * 1000).toISOString().slice(11, 19);

export function sessionLinks(data, detail) {
  if (data?.repo !== detail.repo) return null;
  const rows = [];
  for (const { session, edits, commits } of data.agents) {
    const file = edits.some((e) => e.path === detail.path);
    const seen = commits.filter((c) => c.nodes.includes(detail.id));
    if (file || seen.length) rows.push(h("li", {}, person(session),
      h("span", { class: "dim" }, " · ", [file && "edited file", seen.length && "saw commit ID"].filter(Boolean).join(" · "))));
  }
  return rows.length ? h("section", {}, h("h3", {}, "Coding sessions"), h("ul", { class: "links" }, rows)) : null;
}

export function observers(data, commit) {
  if (data?.repo !== commit.repo) return null;
  return data.agents.filter((a) => a.commits.some((c) => c.oid.startsWith(commit.oid)))
    .map(({ session }) => h("div", {}, "ID seen by ", person(session)));
}

function timeline(team, selected, focused = false) {
  let first = Math.min(...team.map((a) => a.start)), last = Math.max(...team.map((a) => a.end));
  const events = team.flatMap((a) => [...a.edits, ...a.sends].map((e) => e.time));
  const zoom = events.length && Math.max(...events) - Math.min(...events) < (last - first) * .8;
  if (focused && zoom) {
    const pad = Math.max(1, Math.round((Math.max(...events) - Math.min(...events)) * .05));
    first = Math.max(first, Math.min(...events) - pad);
    last = Math.min(last, Math.max(...events) + pad);
  }
  const x = (time) => 5 + 790 * (Math.min(last, Math.max(first, time)) - first) / Math.max(1, last - first);
  const y = new Map(team.map((a, i) => [a.id, i * 42 + 21]));
  const rows = team.map((a) => h("a", { href: href(a.id), title: a.id,
    "aria-current": a === selected ? "true" : null }, a.parent ? "↳ " : "", a.name));
  const bars = [], marks = [], arrows = [];
  for (const a of team) {
    const cy = y.get(a.id);
    if (a.start <= last && a.end >= first) bars.push(h("rect", { x: x(a.start), y: cy - 6, width: Math.max(2, x(a.end) - x(a.start)),
      height: 12, rx: 4, fill: a === selected ? "#864120" : "var(--line-2)" }));
    for (const edit of a.edits) marks.push(h("rect", { x: x(edit.time) - 1.5, y: cy - 9,
      width: 3, height: 18, fill: "var(--ci)" }));
    for (const send of a.sends) {
      if (!y.has(send.to) || send.to === a.id) continue;
      const tx = x(send.time), ty = y.get(send.to), sign = Math.sign(ty - cy);
      arrows.push(h("path", { d: `M${tx} ${cy} V${ty} m-4 ${-6 * sign} l4 ${6 * sign} 4 ${-6 * sign}`,
        stroke: "var(--dev)", "stroke-width": 1.6, fill: "none",
        opacity: a === selected || send.to === selected.id ? 1 : .25 }));
    }
  }
  const lanes = h("div", { class: "lanes" }, h("div", {}, rows),
    h("svg", { height: team.length * 42, viewBox: `0 0 800 ${team.length * 42}`, preserveAspectRatio: "none",
      role: "img", "aria-label": "Recorded spans, file edits and directed sends" }, bars, arrows, marks),
    zoom ? h("button", { class: "plain", onclick: () => lanes.replaceWith(timeline(team, selected, !focused)) },
      focused ? "Full span" : "Zoom to events") : null,
    h("div", { class: "scale path" }, h("span", {}, moment(first)), h("span", {}, moment(last) + " UTC")));
  return lanes;
}

function inspector(a, all) {
  const paths = new Map();
  for (const e of a.edits) paths.set(e.id, e);
  const messages = [];
  for (const sender of all.values()) {
    for (const s of sender.sends) {
      if (sender === a || s.to === a.id) messages.push({ time: s.time, from: sender, to: all.get(s.to) });
    }
  }
  messages.sort((a, b) => a.time - b.time);
  const parent = a.parent && all.get(a.parent);
  return h("div", { class: "agent-detail" },
    h("h2", {}, a.name, parent ? [" · child of ", person(parent)] : a.parent ? " · parent unavailable" : ""),
    h("p", {}, h("a", { href: onMap(a.id) }, "Show on code map →"), " · ", h("a", { href: "#/sessions/" + encodeURIComponent(a.id) }, "Session map →")),
    h("p", { class: "path" }, a.id, " · ", moment(a.start), " – ", moment(a.end), " UTC"),
    h("div", { class: "agent-columns" },
      h("div", {}, h("h3", {}, `Recorded sends (${messages.length})`),
        messages.map((s) => h("div", {}, h("span", { class: "path" }, clock(s.time) + " "), person(s.from), " → ", person(s.to)))),
      h("div", {}, h("h3", {}, `Edited files (${paths.size})`),
        [...paths.values()].map((e) => h("div", {}, code(e.id, e.path))),
        a.unmapped ? h("p", { class: "dim" }, `${a.unmapped} edits outside the current graph`) : null),
      h("div", {}, h("h3", {}, `Commit IDs in tool output (${a.commits.length})`),
        a.commits.map((c) => h("details", {}, h("summary", {}, c.oid.slice(0, 8), " ", c.subject),
          c.nodes.length ? c.nodes.map((id) => h("div", {}, code(id))) : "No indexed changes")))));
}

export function sessionGroups(data) {
  const all = new Map(data.agents.map(({ session, ...rest }) => [session.id, { ...session, ...rest }]));
  const groups = new Map();
  for (const a of all.values()) {
    let root = a;
    while (all.has(root.parent)) root = all.get(root.parent);
    const team = groups.get(root) ?? [];
    team.push(a);
    groups.set(root, team);
  }
  const teams = [...groups.values()].sort((a, b) => b.length - a.length || b[0].start - a[0].start);
  for (const team of teams) team.sort((a, b) => a.start - b.start || a.id.localeCompare(b.id));
  return { all, teams };
}

export function swarmsPage(page, data, id) {
  page.replaceChildren(h("h1", {}, "Swarms"));
  page.scrollTop = 0;
  if (!data?.agents.length) {
    page.append(h("p", {}, "No sessions loaded. Create a snapshot with cgraph-sessions, then run cgraph serve --sessions <file>."));
    return;
  }
  const { all, teams } = sessionGroups(data);
  const selected = all.get(id) ?? teams[0][0];
  const team = teams.find((t) => t.includes(selected));
  page.append(h("p", { class: "lead" }, `${data.repo} · ${all.size} sessions · ${teams.length} groups · local snapshot`),
    h("div", { class: "teams" }, teams.map((t) => {
      const root = t.find((a) => !all.has(a.parent));
      return h("a", { href: href(root.id), "aria-current": t === team ? "true" : null }, root.name, " · ", t.length);
    })),
    h("p", { class: "dim" }, "Select a lane to follow an agent. Bars span recorded events. ",
      h("b", { class: "edit-key" }, "Orange ticks"), " mark edits. ", h("b", { class: "send-key" }, "Blue arrows"),
      " show sends. Delivery and commit authorship are unknown."),
    data.unresolved ? h("p", { class: "warn" }, `${data.unresolved} sends in this snapshot have unresolved recipients.`) : "",
    timeline(team, selected, true), inspector(selected, all));
}

// Agent annotations share the map's camera and clock, never its heat or graph edges.
const onMap = (id) => "#/agents/" + encodeURIComponent(id);

export function agentLayer(view, data, selected, panel) {
  const layer = document.getElementById("agent-layer");
  layer.replaceChildren();
  view.drawAgents = null;
  view.dirty = true;
  if (!data) return;

  const agents = new Map();
  for (const { session, edits } of data.agents) {
    const badge = h("a", { href: onMap(session.id), title: session.name,
      "aria-current": session.id === selected ? "true" : null, hidden: true }, session.name.replace(/^Claude ([a-f0-9]{8})$/, "CC $1"));
    layer.append(badge);
    agents.set(session.id, { ...session, edits, badge });
  }
  const active = agents.get(selected);
  let hover;
  for (const a of agents.values()) {
    a.badge.onpointerenter = () => { hover = a; view.dirty = true; };
    a.badge.onpointerleave = () => { hover = null; view.dirty = true; };
  }

  let lastTime, lastVisible;
  view.drawAgents = (c, taken) => {
    const time = view.time >= view.map.latest ? Infinity : view.time;
    const { x, y, scale } = view.camera;
    const top = document.getElementById("controls").offsetHeight + 24;
    const bottom = view.height - (view.width < 500 ? 76 : 103);
    const links = [];
    for (const a of agents.values()) {
      a.points = new Map();
      a.peers = new Set();
      a.pos = null;
      for (const e of a.edits) {
        if (e.time > time) continue;
        const i = view.index.get(e.id);
        if (i == null || !view.kind[i] || !view.shown(i)) continue;
        const px = x + view.x[i] * scale, py = y + view.y[i] * scale;
        if (px >= 0 && px <= view.width && py >= top && py <= bottom) a.points.set(i, [px, py]);
      }
    }
    for (const a of agents.values()) {
      const recipients = new Set();
      for (const s of a.sends) {
        const b = agents.get(s.to);
        if (!b || b === a || s.time > time || recipients.has(b)) continue;
        recipients.add(b);
        a.peers.add(b);
        b.peers.add(a);
        links.push([a, b]);
      }
    }

    // Place editors around their files first. A coordinator can then sit beside
    // its correspondents without claiming an edit of its own.
    const occupied = [];
    function place(a, anchors) {
      const cx = anchors.reduce((n, p) => n + p[0], 0) / anchors.length;
      const cy = anchors.reduce((n, p) => n + p[1], 0) / anchors.length;
      // Start just outside the cluster, leaving its code visible in the middle.
      const outward = Math.atan2(cy - (top + bottom) / 2, cx - view.width / 2);
      const reach = Math.min(160, view.width * .15);
      for (let k = 0; k < 80; k++) {
        const angle = outward + k * 2.4, r = reach + 16 * Math.sqrt(k);
        const px = Math.round(Math.max(64, Math.min(view.width - 64, cx + r * Math.cos(angle))));
        const py = Math.round(cy + r * Math.sin(angle));
        if (py < top + 14 || py > bottom - 14 || occupied.some(([x, y]) => Math.abs(px - x) < 124 && Math.abs(py - y) < 32)) continue;
        if (anchors.some(([x, y]) => Math.abs(px - x) < 62 && Math.abs(py - y) < 20)) continue;
        a.pos = [px, py];
        occupied.push(a.pos);
        taken.push([px - 59, py - 14, 118, 28]);
        a.badge.style.transform = `translate(${px - 59}px,${py - 14}px)`;
        break;
      }
    }
    const order = [...agents.values()];
    if (active) order.sort((a, b) => Number(b === active) - Number(a === active));
    for (const a of order) if (a.points.size) place(a, [...a.points.values()]);
    // Walk out from the editors so a worker who spoke only to the lead
    // can appear even when its log came before the lead's.
    const queue = order.filter((a) => a.pos);
    for (const a of queue) for (const b of a.peers) {
      if (b.pos || b.points.size || b.start > time) continue;
      place(b, [...b.peers].map((p) => p.pos).filter(Boolean));
      if (b.pos) queue.push(b);
    }
    const focus = hover?.pos ? hover : active;
    c.save();
    for (const a of order) {
      a.badge.hidden = !a.pos;
      if (!a.pos) continue;
      const bright = !focus || focus === a;
      a.badge.classList.toggle("faint", !bright && !a.peers.has(focus));
      c.strokeStyle = "#65e2c2";
      c.globalAlpha = bright ? .78 : .13;
      c.lineWidth = focus === a ? 2 : 1.25;
      for (const [i, [px, py]] of a.points) {
        c.beginPath();
        c.moveTo(...a.pos);
        c.lineTo(px, py);
        c.stroke();
        c.beginPath();
        c.arc(px, py, Math.max(4, view.radius[i] * scale + 2), 0, 2 * Math.PI);
        c.stroke();
      }
    }
    c.strokeStyle = "#76baff";
    c.lineWidth = 1.6;
    c.setLineDash([4, 4]);
    for (const [a, b] of links) {
      if (!a.pos || !b.pos) continue;
      c.globalAlpha = !focus || focus === a || focus === b ? .9 : .15;
      c.beginPath();
      c.moveTo(...a.pos);
      c.lineTo(...b.pos);
      c.stroke();
    }
    c.restore();
    if (panel && (time !== lastTime || !!active?.pos !== lastVisible)) {
      lastVisible = !!active?.pos;
      lastTime = time;
      agentPanel(panel, order, active, time);
    }
  };
}

function agentPanel(panel, agents, active, time) {
  const list = agents.filter((a) => a.start <= time);
  const files = new Map();
  for (const e of active?.edits ?? []) if (e.time <= time) files.set(e.id, e.path);
  panel.replaceChildren(h("h2", {}, "Coding agents"),
    h("p", { class: "dim" }, "Select an agent to highlight connections. Positions follow visible files and teammates."),
    h("p", {}, h("span", { class: "edit-link" }, "━━ File edit"), " · ", h("span", { class: "send-link" }, "┄┄ Recorded send")),
    h("p", { class: "dim" }, time === Infinity ? "Session snapshot" : "Through " + moment(time) + " UTC"),
    ...(list.includes(active) ? [h("div", { class: "agent-focus" }, h("h2", {}, active.name),
      h("a", { href: href(active.id) }, "Open swarm timeline →"), " · ",
      h("a", { href: "#/sessions/" + encodeURIComponent(active.id) }, "Session map →"),
      active.pos ? null : h("p", { class: "dim" }, "No visible link at this time and zoom."))] : []),
    h("ul", { class: "agent-list" }, list.map((a) => h("li", {},
      h("a", { href: onMap(a.id), "aria-current": a === active ? "true" : null }, a.name,
        h("span", {}, countFiles(a, time)))))),
    ...(!list.length ? [h("p", {}, "No sessions yet.")] : []),
    ...(list.includes(active) ? [h("section", {},
      h("h3", {}, "Edited files"), files.size ? [...files].map(([id, path]) => h("div", {}, code(id, path))) : "No indexed edits.")] : []));
}

function countFiles(a, time) {
  const n = new Set(a.edits.filter((e) => e.time <= time).map((e) => e.id)).size;
  return n === 1 ? "1 file" : n + " files";
}
