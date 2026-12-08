// Components page: draws the connection view, the inventory table and the
// custom-resource table from data/inventory.json, which tools/build_inventory.py
// writes from a run-ai checkout.
(() => {
  'use strict';

  const DATA_URL = 'data/inventory.json';
  const DEFAULT_ID = 'agent';

  // Drawing geometry, in viewBox units.
  const W = 1120;
  const BOX_W = 270, BOX_H = 44, PITCH = 54;
  const CTR_W = 220, CTR_MIN_H = 100, TOP = 58, BOTTOM = 26;
  const LEFT_X = 10, RIGHT_X = W - 10 - BOX_W, CTR_X = (W - CTR_W) / 2;
  const ARROW = 8;

  // How each link type is drawn (see the legend in components.html).
  const STYLE = {
    route: 'api', auth: 'api', http: 'api', webhook: 'api', smtp: 'api',
    db: 'data', nats: 'data',
    resource: 'res', config: 'res',
    check: 'check', reads: 'check',
    metrics: 'met', 'remote-write': 'met',
  };
  const TYPE_TEXT = {
    route: 'route', auth: 'auth check', http: 'HTTP', webhook: 'admission webhook',
    smtp: 'SMTP', db: 'database', nats: 'NATS', resource: 'Kubernetes resource',
    config: 'configuration', check: 'checks', reads: 'reads', metrics: 'metrics',
    'remote-write': 'remote write',
  };
  const SIDE_CLASS = { 'control-plane': 'cp', cluster: 'cl', external: 'ext' };
  const SIDE_TEXT = { 'control-plane': 'control plane', cluster: 'cluster', external: 'outside Run:ai' };

  const SVG_NS = 'http://www.w3.org/2000/svg';
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  let data, byId, groupById, groupOrder, incoming, outgoing, current;

  // ---- small DOM helpers ------------------------------------------------

  function make(ns, tag, attrs, kids) {
    const node = ns ? document.createElementNS(ns, tag) : document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of [].concat(kids ?? [])) {
      if (kid === null || kid === undefined || kid === false) continue;
      node.append(typeof kid === 'string' || typeof kid === 'number' ? String(kid) : kid);
    }
    return node;
  }
  const h = (tag, attrs, kids) => make(null, tag, attrs, kids);
  const s = (tag, attrs, kids) => make(SVG_NS, tag, attrs, kids);

  // Shorten an SVG text element with an ellipsis until it fits max units.
  function fit(text, max) {
    const full = text.textContent;
    if (text.getComputedTextLength() <= max) return;
    let lo = 0, hi = full.length;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      text.textContent = full.slice(0, mid).trimEnd() + '…';
      if (text.getComputedTextLength() <= max) lo = mid; else hi = mid - 1;
    }
    text.textContent = full.slice(0, lo).trimEnd() + '…';
  }

  // ---- links to the code ------------------------------------------------

  function repoUrl(path, line) {
    const last = path.split('/').pop();
    const kind = last.includes('.') ? 'blob' : 'tree';
    return `${data.meta.source}/${kind}/main/${path}${line ? '#L' + line : ''}`;
  }

  function shortPath(path) {
    const parts = path.split('/');
    return parts.length > 3 ? '…/' + parts.slice(-3).join('/') : path;
  }

  function upstreamText(url) {
    try {
      const parts = new URL(url).pathname.split('/').filter(Boolean);
      const repo = parts[1] || parts[0] || url;
      const rest = parts.slice(4);
      return rest.length ? `${repo}: ${rest[rest.length - 1]}` : `${parts[0]}/${repo}`;
    } catch {
      return url;
    }
  }

  function evidenceLinks(link) {
    const out = [];
    for (const ev of link.evidence) {
      if (ev.file) {
        const label = shortPath(ev.file) + (ev.line ? `:${ev.line}` : '');
        out.push(h('a', { href: repoUrl(ev.file, ev.line), title: ev.file + (ev.contains ? ` contains "${ev.contains}"` : '') }, label));
      } else if (ev.url) {
        out.push(h('a', { href: ev.url, title: 'Upstream project; the build does not check this' }, upstreamText(ev.url) + ' (upstream)'));
      }
    }
    return out;
  }

  function originText(link) {
    if (link.origin !== 'extracted') return 'traced by hand';
    const files = link.evidence.filter((ev) => ev.file).map((ev) => ev.file);
    const code = files.some((f) => f.endsWith('.go'));
    const chart = files.some((f) => !f.endsWith('.go'));
    if (code && chart) return 'read from the chart and Go code';
    return code ? 'read from Go code' : 'read from the chart';
  }

  // ---- data -------------------------------------------------------------

  function index(json) {
    data = json;
    byId = new Map(data.components.map((c) => [c.id, c]));
    groupById = new Map(data.groups.map((g) => [g.id, g]));
    groupOrder = new Map(data.groups.map((g, i) => [g.id, i]));
    incoming = new Map(data.components.map((c) => [c.id, []]));
    outgoing = new Map(data.components.map((c) => [c.id, []]));
    for (const link of data.links) {
      outgoing.get(link.from).push(link);
      incoming.get(link.to).push(link);
    }
  }

  function byPlace(a, b) {
    return (groupOrder.get(a.group) - groupOrder.get(b.group)) || a.name.localeCompare(b.name);
  }

  // One entry per neighbour: the component at the other end and every link to it.
  function neighbours(links, end) {
    const seen = new Map();
    for (const link of links) {
      const other = byId.get(link[end]);
      if (!seen.has(other.id)) seen.set(other.id, { node: other, links: [] });
      seen.get(other.id).links.push(link);
    }
    return [...seen.values()].sort((a, b) => byPlace(a.node, b.node));
  }

  // ---- the connection view ----------------------------------------------

  function curve(x1, y1, x2, y2) {
    const dx = (x2 - x1) / 2;
    return `M${x1} ${y1}C${x1 + dx} ${y1} ${x2 - dx} ${y2} ${x2} ${y2}`;
  }

  function arrowhead(x, y, cls) {
    return s('path', { class: cls, d: `M${x} ${y}l${-ARROW} ${-ARROW / 2}v${ARROW}z` });
  }

  function lineClass(group) {
    const crossing = group.links.some((l) => l.crossing);
    const style = STYLE[group.links[0].type] || 'api';
    return { line: `lk lk-${style}${crossing ? ' cross' : ''}`, head: `ah${crossing ? ' cross' : style === 'met' ? ' met' : ''}` };
  }

  function neighbourBox(group, x, y, toFit) {
    const n = group.node;
    const label = group.links.map((l) => l.label).join('; ');
    const text = s('text', { class: 'bs', x: x + 12, y: y + 33 }, label);
    const name = s('text', { class: 'bt', x: x + 12, y: y + 18 }, n.name);
    toFit.push([name, BOX_W - 24], [text, BOX_W - 24]);
    return s('a', { class: 'nb', href: '#c=' + n.id, 'data-id': n.id, 'aria-label': `${n.name}: ${label}` }, [
      s('title', {}, `${n.name}: ${label}`),
      s('rect', { class: `bx ${SIDE_CLASS[n.side]}`, x, y, width: BOX_W, height: BOX_H, rx: 6 }),
      name,
      text,
    ]);
  }

  function drawGraph(id) {
    const graph = document.getElementById('graph');
    const c = byId.get(id);
    const left = neighbours(incoming.get(id), 'from');
    const right = neighbours(outgoing.get(id), 'to');
    const rows = Math.max(left.length, right.length, 1);
    const colH = Math.max(rows * PITCH - (PITCH - BOX_H), CTR_MIN_H);
    const height = TOP + colH + BOTTOM;
    const ctrH = Math.max(CTR_MIN_H, Math.round(colH * 0.45));
    const cy = TOP + colH / 2;
    const ctrTop = cy - ctrH / 2;
    const toFit = [];
    const lines = s('g');
    const boxes = s('g');

    // Where the links meet the centre box: spread along its edge.
    const meet = (i, n) => ctrTop + ctrH * (n === 1 ? 0.5 : 0.18 + 0.64 * (i / (n - 1)));
    const column = (list, x, draw) => {
      const start = TOP + (colH - (list.length * PITCH - (PITCH - BOX_H))) / 2;
      list.forEach((group, i) => {
        const y = start + i * PITCH;
        draw(group, y + BOX_H / 2, meet(i, list.length));
        boxes.append(neighbourBox(group, x, y, toFit));
      });
    };

    column(left, LEFT_X, (group, y, ey) => {
      const cls = lineClass(group);
      lines.append(s('path', { class: cls.line, d: curve(LEFT_X + BOX_W, y, CTR_X - ARROW + 1, ey) }), arrowhead(CTR_X, ey, cls.head));
    });
    column(right, RIGHT_X, (group, y, ey) => {
      const cls = lineClass(group);
      lines.append(s('path', { class: cls.line, d: curve(CTR_X + CTR_W, ey, RIGHT_X - ARROW + 1, y) }), arrowhead(RIGHT_X, y, cls.head));
    });

    const heads = [
      s('text', { class: 'colh', x: LEFT_X, y: TOP - 20 }, left.length ? `Incoming · ${left.length}` : 'Incoming · none traced'),
      s('text', { class: 'colh', x: RIGHT_X + BOX_W, y: TOP - 20, 'text-anchor': 'end' }, right.length ? `Outgoing · ${right.length}` : 'Outgoing · none traced'),
    ];

    const ctrName = s('text', { class: 'ct', x: W / 2, y: cy - 10, 'text-anchor': 'middle' }, c.name);
    const ctrKind = s('text', { class: 'bs', x: W / 2, y: cy + 12, 'text-anchor': 'middle' }, c.kind);
    const ctrWhere = s('text', { class: 'bs', x: W / 2, y: cy + 30, 'text-anchor': 'middle' }, c.namespace ? `namespace ${c.namespace}` : SIDE_TEXT[c.side]);
    toFit.push([ctrName, CTR_W - 20], [ctrKind, CTR_W - 20], [ctrWhere, CTR_W - 20]);
    const centre = s('g', {}, [
      s('rect', { class: `ctr ${SIDE_CLASS[c.side]}`, x: CTR_X, y: ctrTop, width: CTR_W, height: ctrH, rx: 8 }),
      ctrName, ctrKind, ctrWhere,
    ]);

    graph.setAttribute('viewBox', `0 0 ${W} ${height}`);
    graph.setAttribute('aria-label', `${c.name}: ${left.length} incoming and ${right.length} outgoing neighbours. The same links are listed below the drawing.`);
    graph.replaceChildren(...heads, lines, boxes, centre);
    for (const [text, max] of toFit) fit(text, max);
    // On a narrow screen the drawing scrolls sideways: start with the centre in view.
    const frame = graph.parentElement;
    if (frame.scrollWidth > frame.clientWidth) frame.scrollLeft = (frame.scrollWidth - frame.clientWidth) / 2;
  }

  // ---- the detail panel -------------------------------------------------

  function linkItem(link, end) {
    const other = byId.get(link[end]);
    return h('li', {}, [
      h('button', { type: 'button', class: 'nm', 'data-pick': other.id, 'data-scroll': 'view' }, other.name),
      h('span', { class: 'tag' }, TYPE_TEXT[link.type] || link.type),
      link.crossing ? h('span', { class: 'tag o' }, 'crosses cluster ↔ control plane') : null,
      h('span', { class: 'lab' }, link.label),
      h('span', { class: 'ev' }, [originText(link), ': ', ...evidenceLinks(link).flatMap((a, i) => (i ? [', ', a] : [a]))]),
    ]);
  }

  function linkList(title, links, end, empty) {
    const sorted = [...links].sort((a, b) => byPlace(byId.get(a[end]), byId.get(b[end])) || a.type.localeCompare(b.type));
    return h('div', {}, [
      h('h4', {}, `${title} · ${links.length}`),
      links.length ? h('ul', { class: 'links' }, sorted.map((l) => linkItem(l, end))) : h('p', { class: 'meta' }, empty),
    ]);
  }

  function drawDetail(id) {
    const c = byId.get(id);
    const group = groupById.get(c.group);
    const facts = [c.kind, c.namespace && `namespace ${c.namespace}`, c.deployedBy && `deployed by ${c.deployedBy}`,
      group.label.toLowerCase() === SIDE_TEXT[c.side].toLowerCase() ? group.label : `${group.label}, ${SIDE_TEXT[c.side]}`].filter(Boolean);
    let source = null;
    if (c.source) {
      const upstream = /^https?:/.test(c.source);
      source = h('p', { class: 'meta' }, [
        upstream ? 'Upstream: ' : 'Code: ',
        h('a', { href: upstream ? c.source : repoUrl(c.source) }, upstream ? upstreamText(c.source) : c.source),
      ]);
    }
    const lonely = !incoming.get(id).length && !outgoing.get(id).length;
    document.getElementById('detail').replaceChildren(...[
      h('h3', {}, c.name),
      h('p', { class: 'meta' }, facts.join(' · ')),
      h('p', {}, c.summary),
      source,
      lonely ? h('p', { class: 'meta' }, 'No links traced for this component: it talks only to the Kubernetes API, or what it talks to is outside what this inventory follows.') : null,
      h('div', { class: 'two' }, [
        linkList('Incoming', incoming.get(id), 'from', 'Nothing traced reaches it.'),
        linkList('Outgoing', outgoing.get(id), 'to', 'It reaches nothing traced.'),
      ]),
    ].filter(Boolean));
  }

  // ---- choosing a component ---------------------------------------------

  function idFromHash() {
    const m = /^#c=([\w.-]+)$/.exec(location.hash);
    return m && byId.has(m[1]) ? m[1] : null;
  }

  function show(id, { push = false, scroll = false } = {}) {
    if (!byId.has(id)) return;
    const previous = current;
    const graphHadFocus = document.activeElement && document.activeElement.closest && document.activeElement.closest('#graph');
    current = id;
    document.getElementById('pick').value = id;
    drawGraph(id);
    drawDetail(id);
    const hash = '#c=' + id;
    if (location.hash !== hash) history[push ? 'pushState' : 'replaceState'](null, '', hash);
    if (graphHadFocus && previous) {
      const back = document.querySelector(`#graph .nb[data-id="${previous}"]`);
      if (back) back.focus({ preventScroll: true });
    }
    if (scroll) document.getElementById('view').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth' });
  }

  function fillPicker() {
    const pick = document.getElementById('pick');
    for (const g of data.groups) {
      const members = data.components.filter((c) => c.group === g.id).sort(byPlace);
      if (!members.length) continue;
      pick.append(h('optgroup', { label: g.label }, members.map((c) => h('option', { value: c.id }, c.name))));
    }
    pick.addEventListener('change', () => show(pick.value, { push: true }));
  }

  // ---- the inventory table ----------------------------------------------

  function fillInventory() {
    const rows = document.getElementById('rows');
    for (const g of data.groups) {
      const members = data.components.filter((c) => c.group === g.id).sort(byPlace);
      if (!members.length) continue;
      rows.append(h('tr', { class: 'grp', 'data-group': g.id }, h('th', { colspan: 5, scope: 'colgroup' }, [g.label, h('span', {}, ` · ${SIDE_TEXT[g.side]}`)])));
      for (const c of members) {
        const ins = incoming.get(c.id).length, outs = outgoing.get(c.id).length;
        rows.append(h('tr', { 'data-side': c.side, 'data-group': g.id, 'data-text': `${c.name} ${c.id} ${c.summary} ${c.kind} ${c.deployedBy || ''}`.toLowerCase() }, [
          h('td', { 'data-l': 'Component' }, h('a', { href: '#c=' + c.id, 'data-pick': c.id, 'data-scroll': 'view' }, c.name)),
          h('td', { 'data-l': 'What it does' }, c.summary),
          h('td', { 'data-l': 'Runs as' }, [c.kind, c.namespace ? h('span', { class: 'ns' }, c.namespace) : null]),
          h('td', { 'data-l': 'Deployed by' }, c.deployedBy || '–'),
          h('td', { 'data-l': 'Links', class: 'num' }, ins + outs ? `${ins} in · ${outs} out` : 'none traced'),
        ]));
      }
    }
    rows.append(h('tr', { class: 'none', hidden: true }, h('td', { colspan: 5 }, 'No component matches.')));

    const filter = document.getElementById('filter');
    const chips = [...document.querySelectorAll('#inventory [data-side]')].filter((b) => b.tagName === 'BUTTON');
    let side = '';
    const apply = () => {
      const words = filter.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const shown = new Set();
      for (const tr of rows.querySelectorAll('tr[data-text]')) {
        const ok = (!side || tr.dataset.side === side) && words.every((w) => tr.dataset.text.includes(w));
        tr.hidden = !ok;
        if (ok) shown.add(tr.dataset.group);
      }
      for (const tr of rows.querySelectorAll('tr.grp')) tr.hidden = !shown.has(tr.dataset.group);
      rows.querySelector('tr.none').hidden = shown.size > 0;
    };
    filter.addEventListener('input', apply);
    for (const chip of chips) {
      chip.addEventListener('click', () => {
        side = chip.dataset.side;
        for (const other of chips) other.setAttribute('aria-pressed', String(other === chip));
        apply();
      });
    }
  }

  function fillCrds() {
    const rows = document.getElementById('crd-rows');
    const crds = [...data.crds].sort((a, b) => a.group.localeCompare(b.group) || a.kind.localeCompare(b.kind));
    for (const crd of crds) {
      rows.append(h('tr', {}, [
        h('td', { 'data-l': 'Kind' }, crd.kind),
        h('td', { 'data-l': 'API group' }, h('code', {}, crd.group)),
        h('td', { 'data-l': 'Scope' }, crd.scope),
        h('td', { 'data-l': 'In the chart too' }, crd.inChart ? 'yes' : 'no'),
        h('td', { 'data-l': 'Applied from' }, h('a', { href: repoUrl(crd.file) }, shortPath(crd.file))),
      ]));
    }
  }

  function fillCounts() {
    const n = data.meta.counts;
    const text = {
      components: `${n.components} components`,
      links: `${n.links} links`,
      crds: `${n.crds} custom resources`,
      extracted: `${n.extracted} read from the chart and code, ${n.links - n.extracted} traced by hand`,
    };
    for (const node of document.querySelectorAll('[data-count]')) node.textContent = text[node.dataset.count];
  }

  // ---- start ------------------------------------------------------------

  function wire() {
    document.addEventListener('click', (e) => {
      const target = e.target.closest('[data-pick]');
      if (!target || !data) return;
      e.preventDefault();
      show(target.dataset.pick, { push: true, scroll: target.dataset.scroll === 'view' });
    });
    // Neighbour boxes in the drawing are plain links to #c=<id>.
    window.addEventListener('hashchange', () => {
      const id = idFromHash();
      if (id && id !== current) show(id);
    });
    window.addEventListener('popstate', () => {
      const id = idFromHash();
      if (id && id !== current) show(id);
    });
  }

  async function start() {
    const status = document.getElementById('status');
    let json;
    try {
      const res = await fetch(DATA_URL);
      if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
      json = await res.json();
    } catch (err) {
      status.hidden = false;
      status.textContent = `Couldn't load ${DATA_URL} (${err.message}). Opened from disk? Serve the folder instead: make serve.`;
      return;
    }
    index(json);
    fillCounts();
    fillPicker();
    fillInventory();
    fillCrds();
    wire();
    show(idFromHash() || DEFAULT_ID);
    // Labels are cut to fit with the page font; redraw once it has loaded.
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => drawGraph(current));
  }

  start();
})();
