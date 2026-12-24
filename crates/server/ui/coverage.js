import { h } from "./charts.js";

let selected = 0, rings = true;
const label = c => c.collector + " · " + (c.seed ? c.test + " / " + c.seed : "suite");
const score = (c, row) => row?.total ? row.hit + "/" + row.total + " " + c.unit : "Unmeasured";
const missed = row => row?.missed.length ? "Missed starts · " + row.missed.slice(0, 12).join(", ") + (row.missed.length > 12 ? " …" : "") : "";

export function coveragePage(page, data, id) {
  page.replaceChildren(h("h1", {}, "Coverage"));
  if (!data || data.stale) {
    page.append(h("p", { class: "warn" }, data ? "Index changed. Capture coverage again." : "No coverage loaded."));
    return;
  }
  if (id && data.captures[id] && Number.isInteger(+id)) selected = +id;
  const c = data.captures[selected];
  const changed = new Set(data.changed);
  const cards = data.captures.map((item, i) => h("a", { href: "#/coverage/" + i, "aria-current": item === c ? "true" : null },
    label(item), h("strong", {}, item.missing ? "Missing capture" : score(item, item)),
    item.total ? h("progress", { value: item.hit, max: item.total }) : null));
  page.append(h("p", { class: "path" }, data.repo + " · " + data.revision.slice(0, 12) + " · indexed files only"),
    h("div", { class: "captures" }, cards));
  if (c.missing) return;
  const links = data.links.filter(edge => edge.seed === c.seed);
  if (links.length) {
    const file = path => h("a", { class: "id", href: "#/map/" + encodeURIComponent(data.repo + ":" + path) }, path);
    page.append(h("details", { open: !!c.seed },
      h("summary", {}, c.seed ? "Observed handoffs · " + c.seed : "Static imports"),
      links.map(edge => h("p", {}, file(edge.from), " → " + edge.kind + " → ", file(edge.to)))));
  }
  const rows = h("ul", { class: "covrows" });
  const query = h("input", { type: "search", placeholder: "Filter path or symbol", oninput: render });
  const changes = h("input", { type: "checkbox", onchange: render });
  const gaps = h("input", { type: "checkbox", onchange: render });
  const overlay = h("input", { type: "checkbox", checked: rings, onchange: () => { rings = overlay.checked; } });
  const entries = Object.entries(c.nodes).sort(([a, x], [b, y]) => x.hit / x.total - y.hit / y.total || a.localeCompare(b));
  function render() {
    const filter = query.value.toLowerCase();
    const items = entries.filter(([key, row]) => (!changes.checked || changed.has(key)) &&
      (!gaps.checked || (key.includes("::") && row.hit < row.total)) && key.toLowerCase().includes(filter));
    rows.replaceChildren(...items.map(([key, row]) => h("li", {},
      h("a", { class: "id", href: "#/map/" + encodeURIComponent(key) }, key.slice(data.repo.length + 1)),
      h("span", { class: row.hit < row.total ? "warn" : "" }, score(c, row)),
      h("small", { class: "dim" }, [changed.has(key) && "Changed", missed(row)].filter(Boolean).join(" · ")))));
    if (!items.length) rows.append(h("li", {}, "No matching measurements."));
  }
  page.append(h("p", { class: "dim" }, c.unmapped + " unmapped files · Map rings show full (green), partial (amber) or zero (red) coverage."),
    h("div", { class: "covfilters" }, query, h("label", {}, changes, " Changed at tip"), h("label", {}, gaps, " Symbol gaps"), h("label", {}, overlay, " Map rings")), rows);
  render();
}

export function missedStarts(data, id) {
  return new Set(data?.captures[selected]?.nodes[id]?.missed);
}

export function coverageDetail(data, id) {
  if (!data || data.stale) return null;
  const c = data.captures[selected], row = c.nodes[id];
  return h("section", {}, h("h3", {}, h("a", { href: "#/coverage/" + selected }, label(c))),
    h("p", {}, score(c, row)), h("p", { class: "warn" }, missed(row)),
    data.captures.map((other, i) => other !== c && other.seed && other.nodes[id]?.hit ?
      h("p", {}, h("a", { href: "#/coverage/" + i }, label(other))) : null));
}

export function coverageLayer(view, data) {
  view.drawCoverage = null;
  if (!rings || !data || data.stale) return;
  const active = data.captures[selected];
  const peers = data.captures.filter(c => c.seed === active.seed && c.test === active.test && c.package === active.package);
  const points = peers.flatMap(c => Object.entries(c.nodes).map(([key, row]) => [view.index.get(key), row]));
  const links = data.links.filter(edge => edge.seed === active.seed).map(edge => ({
    a: view.index.get(data.repo + ":" + edge.from), b: view.index.get(data.repo + ":" + edge.to), kind: edge.kind,
  }));
  view.drawCoverage = ctx => {
    const { x, y, scale } = view.camera;
    ctx.save();
    ctx.lineWidth = 2;
    for (const { a, b, kind } of links) {
      if (!view.kind[a] || !view.kind[b] || !view.shown(a) || !view.shown(b)) continue;
      ctx.strokeStyle = kind === "import" ? "#a9b4c680" : kind === "http" ? "#71cfff" : "#b5fa73";
      ctx.setLineDash(kind === "import" ? [3, 4] : []);
      ctx.beginPath();
      ctx.moveTo(x + view.x[a] * scale, y + view.y[a] * scale);
      ctx.lineTo(x + view.x[b] * scale, y + view.y[b] * scale);
      ctx.stroke();
    }
    ctx.setLineDash([]);
    for (const [i, row] of points) {
      if (!view.kind[i] || !view.shown(i)) continue;
      ctx.strokeStyle = row.hit === row.total ? "#68d6aa" : row.hit ? "#ffc24d" : "#ff786a";
      ctx.beginPath();
      ctx.arc(x + view.x[i] * scale, y + view.y[i] * scale, Math.max(4, view.radius[i] * scale + 3), 0, 2 * Math.PI);
      ctx.stroke();
    }
    ctx.restore();
  };
}
