// This module follows graph.js in the generated document. No host globals.
const $ = id => document.getElementById(id);
const { map, coverage, edits, layout } = JSON.parse($("data").textContent);
const options = new URLSearchParams(location.search || location.hash.slice(1));
const layer = $("layer"), search = $("search"), matches = $("matches");
const groups = [null];
for (const c of coverage?.captures ?? []) {
  let group = groups.find(g => g && g[0].seed === c.seed && g[0].test === c.test && g[0].package === c.package);
  if (!group) {
    groups.push(group = []);
    layer.add(new Option(c.seed ? c.test + " / " + c.seed : "Suite coverage"));
  }
  group.push(c);
}
const edited = edits && Object.keys(edits);
if (edited) layer.add(new Option("Session edits"));
layer.hidden = layer.length === 1;
const seed = options.get("seed");
const initial = seed && groups.findIndex(g => g && g[0].seed === seed);
layer.selectedIndex = initial > 0 ? initial : edited ? groups.length : coverage ? 1 : 0;

let view, selected;
function caption(id) {
  const node = map.nodes.find(n => n.id === id);
  if (!node) return "";
  const parts = [node.kind, node.dependents + " dependents"];
  if (edits && node.kind === "file") parts.push((edits[id] ?? 0) + (edits[id] === 1 ? " recorded edit" : " recorded edits"));
  for (const c of groups[layer.selectedIndex] ?? []) {
    const row = c.nodes[id];
    if (row) parts.push(c.collector + " " + row.hit + "/" + row.total + " " + c.unit);
  }
  return parts.join(" · ");
}

function describe() {
  const detail = $("detail");
  const name = document.createElement("b");
  name.textContent = selected ?? (map.nodes.length + " nodes · " + map.edges.length + " connections");
  const summary = document.createElement("span");
  const group = groups[layer.selectedIndex];
  summary.textContent = selected ? caption(selected) :
    group ? "Rings show full (green), partial (amber) or zero (red) coverage." :
    group === null ? "Brighter nodes changed more recently or more often." :
    edited.length + (edited.length === 1 ? " file" : " files") + " with recorded edits · blue rings scale with edit count";
  detail.replaceChildren(name, summary);
  if (map.omitted) detail.append(map.omitted + " nodes rolled up");
  $("focus").hidden = !selected || !view;
  $("focus").textContent = view?.isolated ? "Unfocus" : "Focus";
}

function select(id) {
  selected = id;
  search.value = "";
  matches.hidden = true;
  if (view) {
    const node = map.nodes[view.index.get(id)];
    if (node?.muted && !view.kind[view.index.get(id)]) view.setShow("other", true);
    view.select(id);
  }
  describe();
}

function changeLayer() {
  const group = groups[layer.selectedIndex];
  if (view) {
    view.setCoverage(coverage, group?.[0]);
    if (group === undefined) {
      const points = edited.map(id => [view.index.get(id), edits[id]]);
      view.drawCoverage = ctx => {
        const { x, y, scale } = view.camera;
        ctx.save();
        ctx.strokeStyle = "#70bcff";
        for (const [i, count] of points) {
          if (!view.kind[i] || !view.shown(i)) continue;
          ctx.lineWidth = Math.min(7, 1 + Math.log2(1 + count));
          ctx.beginPath();
          ctx.arc(x + view.x[i] * scale, y + view.y[i] * scale, Math.max(5, view.radius[i] * scale + 4), 0, 2 * Math.PI);
          ctx.stroke();
        }
        ctx.restore();
      };
    }
  }
  describe();
}

function find() {
  const q = search.value.trim().toLowerCase();
  matches.hidden = !q && !!view;
  const hits = map.nodes.filter(n => n.kind !== "external" && n.id.toLowerCase().includes(q))
    .sort((a, b) => Number(b.name.toLowerCase() === q) - Number(a.name.toLowerCase() === q) || a.id.length - b.id.length);
  matches.replaceChildren(...hits.slice(0, 40).map(n => {
    const button = document.createElement("button");
    button.textContent = n.id;
    button.onclick = () => select(n.id);
    return button;
  }));
  if (!hits.length) matches.textContent = "No matches";
}

try {
  const layoutURL = URL.createObjectURL(new Blob([layout], { type: "text/javascript" }));
  view = new GraphView($("gl"), $("labels"), {
    layoutURL, onSelect: select,
    onHover(i) {
      $("hover").hidden = i < 0;
      if (i >= 0) $("hover").textContent = map.nodes[i].id + " · " + caption(map.nodes[i].id);
    },
  });
  view.setMap(map, coverage);
  if (edited?.some(id => !view.kind[view.index.get(id)])) view.setShow("other", true);
} catch (error) {
  view = null;
  $("fit").hidden = true;
  search.placeholder = "Search without WebGL";
  find();
}
layer.onchange = changeLayer;
$("fit").onclick = () => { select(null); view.fit(); };
$("focus").onclick = () => { view.setIsolated(!view.isolated); describe(); };
search.oninput = search.onfocus = find;
search.onkeydown = event => {
  if (event.key === "Enter") matches.querySelector("button")?.click();
  if (event.key === "Escape") { search.value = ""; find(); }
};
changeLayer();
const start = options.get("node");
if (start && map.nodes.some(n => n.id === start)) select(start);
