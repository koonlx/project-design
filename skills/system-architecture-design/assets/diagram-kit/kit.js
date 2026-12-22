/* diagram kit · JSON 명세를 SVG 지도·순서도·ERD로 그린다.
 * 좌표를 손으로 찍지 않는다. 격자 배치 → 포트 분산 → 직교 경로 탐색 → 라벨 자리 찾기 → 겹침 검사 순서로 계산한다.
 * 명세 형식: references/spec-format.md · 시각 규칙: references/visual-system.md
 */
(() => {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg';
  const spec = JSON.parse(document.getElementById('dk-spec').textContent);
  const params = new URLSearchParams(location.search);
  // 테마는 다크 한 가지다(시스템 설정과 무관). theme 매개변수는 받지 않는다.

  // ───────────── 글자 재기 ─────────────
  const rootStyle = getComputedStyle(document.documentElement);
  const FONT = rootStyle.getPropertyValue('--font').trim() || 'sans-serif';
  const MONO = rootStyle.getPropertyValue('--mono').trim() || 'monospace';
  const cv = document.createElement('canvas').getContext('2d');
  const TXT = {
    title: [13.5, 600], sub: [11.5, 400], edge: [11.5, 500], group: [12.5, 600], badge: [10.5, 600], mono: [11.5, 400, true], proto: [10.5, 650, true],
  };
  function tw(text, style) {
    const [size, weight, mono] = TXT[style];
    cv.font = `${weight} ${size}px ${mono ? MONO : FONT}`;
    return Math.ceil(cv.measureText(String(text ?? '')).width);
  }
  const ceil8 = (v) => Math.ceil(v / 8) * 8;

  // ───────────── SVG 도움 ─────────────
  function el(tag, attrs = {}, parent) {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v);
    if (parent) parent.appendChild(n);
    return n;
  }
  function text(parent, x, y, str, cls, anchor = 'middle', extra = {}) {
    const t = el('text', { x, y, class: cls, 'text-anchor': anchor, ...extra }, parent);
    t.textContent = str;
    return t;
  }
  const r1 = (v) => Math.round(v * 10) / 10;

  // ───────────── 기하 ─────────────
  const inter = (a, b, m = 0) => a.x < b.x + b.w + m && b.x < a.x + a.w + m && a.y < b.y + b.h + m && b.y < a.y + a.h + m;
  const contains = (o, i) => i.x >= o.x - 0.5 && i.y >= o.y - 0.5 && i.x + i.w <= o.x + o.w + 0.5 && i.y + i.h <= o.y + o.h + 0.5;
  function segHitsRect(a, b, r, shrink = 1) {
    const R = { x: r.x + shrink, y: r.y + shrink, w: r.w - 2 * shrink, h: r.h - 2 * shrink };
    if (a.y === b.y) {
      const x1 = Math.min(a.x, b.x), x2 = Math.max(a.x, b.x);
      return a.y > R.y && a.y < R.y + R.h && x2 > R.x && x1 < R.x + R.w;
    }
    const y1 = Math.min(a.y, b.y), y2 = Math.max(a.y, b.y);
    return a.x > R.x && a.x < R.x + R.w && y2 > R.y && y1 < R.y + R.h;
  }
  function segsCross(a, b, c, d) {
    const h1 = a.y === b.y, h2 = c.y === d.y;
    if (h1 === h2) return false;
    const [H1, H2, V1, V2] = h1 ? [a, b, c, d] : [c, d, a, b];
    const x = V1.x, y = H1.y;
    const inH = x > Math.min(H1.x, H2.x) + 0.5 && x < Math.max(H1.x, H2.x) - 0.5;
    const inV = y > Math.min(V1.y, V2.y) + 0.5 && y < Math.max(V1.y, V2.y) - 0.5;
    return inH && inV;
  }
  function segsOverlap(a, b, c, d) {
    if (a.y === b.y && c.y === d.y && Math.abs(a.y - c.y) < 3) {
      return Math.min(Math.max(a.x, b.x), Math.max(c.x, d.x)) - Math.max(Math.min(a.x, b.x), Math.min(c.x, d.x)) > 2;
    }
    if (a.x === b.x && c.x === d.x && Math.abs(a.x - c.x) < 3) {
      return Math.min(Math.max(a.y, b.y), Math.max(c.y, d.y)) - Math.max(Math.min(a.y, b.y), Math.min(c.y, d.y)) > 2;
    }
    return false;
  }
  function simplify(pts) {
    const out = [];
    for (const p of pts) {
      const q = { x: r1(p.x), y: r1(p.y) };
      const last = out[out.length - 1];
      if (last && last.x === q.x && last.y === q.y) continue;
      out.push(q);
    }
    for (let i = out.length - 2; i > 0; i--) {
      const a = out[i - 1], b = out[i], c = out[i + 1];
      if ((a.x === b.x && b.x === c.x) || (a.y === b.y && b.y === c.y)) out.splice(i, 1);
    }
    return out;
  }
  function pathD(pts, radius = 6) {
    let d = `M${pts[0].x},${pts[0].y}`;
    for (let i = 1; i < pts.length - 1; i++) {
      const a = pts[i - 1], b = pts[i], c = pts[i + 1];
      const l1 = Math.hypot(b.x - a.x, b.y - a.y), l2 = Math.hypot(c.x - b.x, c.y - b.y);
      const r = Math.min(radius, l1 / 2, l2 / 2);
      const p1 = { x: b.x + ((a.x - b.x) / l1) * r, y: b.y + ((a.y - b.y) / l1) * r };
      const p2 = { x: b.x + ((c.x - b.x) / l2) * r, y: b.y + ((c.y - b.y) / l2) * r };
      d += ` L${r1(p1.x)},${r1(p1.y)} Q${b.x},${b.y} ${r1(p2.x)},${r1(p2.y)}`;
    }
    const l = pts[pts.length - 1];
    return d + ` L${l.x},${l.y}`;
  }
  const DIR = { left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 } };

  // ───────────── 표식(화살촉·까마귀발) ─────────────
  function markerFactory(svg, vid) {
    const defs = el('defs', {}, svg);
    const made = new Set();
    return (shape, tone) => {
      const id = `${vid}-m-${shape}-${tone}`;
      if (!made.has(id)) {
        made.add(id);
        const m = el('marker', { id, viewBox: '0 0 10 10', markerWidth: 9, markerHeight: 9, refX: shape === 'fill' ? 9.2 : 8.6, refY: 5, orient: 'auto-start-reverse', markerUnits: 'userSpaceOnUse' }, defs);
        const fillCls = tone === 'soft' ? 'm-soft' : tone === 'danger' ? 'm-danger' : tone === 'accent' ? 'm-accent' : 'm-fill';
        if (shape === 'fill') el('path', { d: 'M0.6,1.2 L9.4,5 L0.6,8.8 Z', class: fillCls }, m);
        else el('path', { d: 'M1.5,1.5 L8.5,5 L1.5,8.5', class: 'm-open', style: `stroke:var(${tone === 'soft' ? '--edge-soft' : tone === 'danger' ? '--danger' : tone === 'accent' ? '--accent' : '--edge'})` }, m);
      }
      return `url(#${id})`;
    };
  }
  function edgeLook(style, tone) {
    const cls = ['e-line'];
    if (style === 'async') cls.push('e-async');
    if (style === 'return') cls.push('e-return');
    if (style === 'dep') cls.push('e-dep');
    if (style === 'ref') cls.push('e-ref');
    if (tone === 'danger') cls.push('e-danger');
    if (tone === 'accent') cls.push('e-accent');
    const shape = style === 'call' || style === 'fk' || style === 'ref' ? 'fill' : 'open';
    const mtone = tone || (style === 'return' || style === 'dep' ? 'soft' : 'base');
    return { cls: cls.join(' '), shape, mtone };
  }

  // ───────────── 노드 크기 ─────────────
  const NODE_MIN_W = 136;
  const DRILL_SHEET = 6; // 들어갈 수 있는 카드 아래로 비치는 뒷장 높이. 노드 상자 안에 포함해 선·검사가 그대로 맞는다
  function sizeNode(n) {
    if (n.kind === 'table') {
      const colW = Math.max(0, ...n.columns.map((c) => tw(c[0], 'mono') + tw(c[1] || '', 'mono') + 64));
      n.w = n.w || ceil8(Math.max(200, tw(n.label, 'title') + 56, colW));
      n.h = 32 + n.columns.length * 24 + 4;
      return;
    }
    const textW = Math.max(tw(n.label, 'title'), n.sub ? tw(n.sub, 'sub') : 0);
    n.w = n.w || Math.max(NODE_MIN_W, ceil8(textW + 64 + (n.drill ? 36 : 0)));
    n.h = (n.h || (n.sub ? 56 : 44)) + (n.drill ? DRILL_SHEET : 0);
  }

  // ───────────── 그래프 배치 ─────────────
  function layoutGraph(view) {
    const L = Object.assign({ colGap: 104, rowGap: 80, pad: 28, groupPad: 20, groupTop: 40 }, view.layout || {});
    const nodes = (view.nodes || []).map((n) => ({ ...n }));
    const groups = (view.groups || []).map((g) => ({ ...g }));
    const byId = new Map();
    nodes.forEach((n) => { sizeNode(n); byId.set(n.id, n); });
    groups.forEach((g) => byId.set(g.id, g));

    const nCols = Math.max(0, ...nodes.map((n) => n.col)) + 1;
    const nRows = Math.max(0, ...nodes.map((n) => n.row)) + 1;
    const colW = Array(nCols).fill(0), rowH = Array(nRows).fill(0);
    nodes.forEach((n) => { colW[n.col] = Math.max(colW[n.col], n.w); rowH[n.row] = Math.max(rowH[n.row], n.h); });
    // 이웃 칸을 가로로 잇는 선의 라벨이 들어갈 만큼 간격을 넓힌다
    // 이웃 칸 사이 선들의 알약이 엇갈려 앉을 만큼 간격을 넓힌다(같은 두 노드를 오가는 선은 알약 폭을 더한다)
    const autoGap = {}, autoRow = {};
    const pairW = new Map(), pairH = new Map();
    for (const e of view.edges || []) {
      const a = byId.get(e.from), b = byId.get(e.to);
      if (!a || !b || a.col == null || b.col == null || (!e.label && !e.protocol)) continue;
      const pw = (e.protocol ? tw(e.protocol, 'proto') + 14 : 0) + (e.label ? tw(e.label, 'edge') + 16 : 0);
      const key = [a.id, b.id].sort().join('|');
      if (Math.abs(a.col - b.col) === 1 && a.row === b.row) {
        const cur = pairW.get(key) || { c: Math.min(a.col, b.col), w: 0, cross: a.group !== b.group };
        cur.w += pw + 12; pairW.set(key, cur);
      } else if (Math.abs(a.col - b.col) === 1) {
        // 줄이 다른 이웃 칸: 꺾인 뒤 마지막 가로 구간에 알약 하나가 앉을 폭
        const c = Math.min(a.col, b.col);
        autoGap[c] = Math.max(autoGap[c] || 0, pw + 64 + (a.group !== b.group ? 2 * L.groupPad : 0));
      }
      if (Math.abs(a.row - b.row) === 1 && a.col === b.col) {
        const cur = pairH.get(key) || { r: Math.min(a.row, b.row), n: 0, cross: a.group !== b.group };
        cur.n += 1; pairH.set(key, cur);
      }
    }
    for (const v of pairW.values()) autoGap[v.c] = Math.max(autoGap[v.c] || 0, v.w + 44 + (v.cross ? 2 * L.groupPad : 0));
    for (const v of pairH.values()) if (v.n > 1) autoRow[v.r] = Math.max(autoRow[v.r] || 0, v.n * 32 + 56 + (v.cross ? L.groupPad + L.groupTop : 0));
    const gapAfterCol = (c) => Math.max(L.colGaps && L.colGaps[c] != null ? L.colGaps[c] : L.colGap, autoGap[c] || 0);
    const gapAfterRow = (r) => Math.max(L.rowGaps && L.rowGaps[r] != null ? L.rowGaps[r] : L.rowGap, autoRow[r] || 0);
    const colX = [], rowY = [];
    let acc = 0;
    for (let c = 0; c < nCols; c++) { colX[c] = acc; acc += colW[c] + gapAfterCol(c); }
    acc = 0;
    for (let r = 0; r < nRows; r++) { rowY[r] = acc; acc += rowH[r] + gapAfterRow(r); }
    // pack: 'columns'면 칸마다 위에서부터 차곡차곡 쌓는다(키가 크게 다른 표가 많은 ERD용).
    // 격자 줄을 공유하지 않으므로 키 큰 표 하나 때문에 다른 칸에 빈 땅이 생기지 않는다.
    const packed = L.pack === 'columns';
    if (packed) {
      const byCol = new Map();
      nodes.forEach((n) => { if (!byCol.has(n.col)) byCol.set(n.col, []); byCol.get(n.col).push(n); });
      for (const list of byCol.values()) {
        list.sort((a, b) => a.row - b.row);
        let yy = 0;
        for (const n of list) { n.y = yy + (n.dy || 0); yy += n.h + L.rowGap; }
      }
    }
    nodes.forEach((n) => {
      n.x = colX[n.col] + (colW[n.col] - n.w) / 2 + (n.dx || 0);
      if (packed) return;
      const align = n.align || 'center';
      n.y = rowY[n.row] + (align === 'top' ? 0 : align === 'bottom' ? rowH[n.row] - n.h : (rowH[n.row] - n.h) / 2) + (n.dy || 0);
    });
    // 격자 좌표 → 픽셀(정수는 칸 가운데, .5는 칸 사이 통로 가운데)
    const gx = (c) => {
      const i = Math.floor(c), f = c - i;
      if (f === 0) return colX[i] + colW[i] / 2;
      const end = colX[Math.min(i, nCols - 1)] + (colW[Math.min(i, nCols - 1)] || 0);
      return i < 0 ? colX[0] - L.colGap / 2 : i >= nCols - 1 ? end + L.colGap / 2 : end + gapAfterCol(i) / 2;
    };
    const gy = (r) => {
      const i = Math.floor(r), f = r - i;
      if (f === 0) return rowY[i] + rowH[i] / 2;
      const end = rowY[Math.min(i, nRows - 1)] + (rowH[Math.min(i, nRows - 1)] || 0);
      return i < 0 ? rowY[0] - L.rowGap / 2 : i >= nRows - 1 ? end + L.rowGap / 2 : end + gapAfterRow(i) / 2;
    };

    // 그룹 상자: 안쪽부터 구성원 상자를 감싼다
    const depth = (g) => { let d = 0, p = g.parent; while (p) { d++; p = byId.get(p)?.parent; } return d; };
    groups.sort((a, b) => depth(b) - depth(a));
    for (const g of groups) {
      const members = [...nodes.filter((n) => n.group === g.id), ...groups.filter((c) => c.parent === g.id)];
      if (!members.length) throw new Error(`그룹 ${g.id}에 구성원이 없습니다`);
      const x1 = Math.min(...members.map((m) => m.x)) - L.groupPad;
      const y1 = Math.min(...members.map((m) => m.y)) - L.groupTop;
      const x2 = Math.max(...members.map((m) => m.x + m.w)) + L.groupPad;
      const y2 = Math.max(...members.map((m) => m.y + m.h)) + L.groupPad;
      const titleW = tw(g.label, 'group') + (g.badge ? tw(g.badge, 'badge') + 22 : 0) + 56 + (g.drill ? 64 : 0);
      g.x = x1; g.y = y1; g.w = Math.max(x2 - x1, titleW); g.h = y2 - y1;
      g.titleBox = { x: g.x + 12, y: g.y + 8, w: titleW - 24, h: 24 };
    }

    // 전체를 여백 안으로 옮긴다
    const all = [...nodes, ...groups];
    const minX = Math.min(...all.map((b) => b.x)), minY = Math.min(...all.map((b) => b.y));
    const dx = L.pad - minX, dy = L.pad - minY;
    for (const b of all) { b.x += dx; b.y += dy; if (b.titleBox) { b.titleBox.x += dx; b.titleBox.y += dy; } }
    const W = Math.max(...all.map((b) => b.x + b.w)) + L.pad;
    const H = Math.max(...all.map((b) => b.y + b.h)) + L.pad;
    const toPx = (p) => ({ x: gx(p[0]) + dx, y: gy(p[1]) + dy });
    const channelsX = [], channelsY = [];
    for (let c = -1; c < nCols; c++) channelsX.push(gx(c + 0.5) + dx);
    if (packed) {
      // 쌓은 칸에서는 노드 사이 빈 틈의 가운데를 가로 통로로 쓴다
      const ys = new Set();
      const byCol = new Map();
      nodes.forEach((n) => { if (!byCol.has(n.col)) byCol.set(n.col, []); byCol.get(n.col).push(n); });
      for (const list of byCol.values()) {
        list.sort((a, b) => a.y - b.y);
        ys.add(list[0].y - L.rowGap / 2);
        list.forEach((n, i) => ys.add(i < list.length - 1 ? (n.y + n.h + list[i + 1].y) / 2 : n.y + n.h + L.rowGap / 2));
      }
      channelsY.push(...[...ys].map((v) => Math.round(v)));
    } else for (let r = -1; r < nRows; r++) channelsY.push(gy(r + 0.5) + dy);
    return { nodes, groups, byId, W, H, toPx, channelsX, channelsY, L };
  }

  // ───────────── 선 경로 ─────────────
  function routeEdges(view, G) {
    const edges = (view.edges || []).map((e, i) => ({ ...e, i }));
    const boxes = [...G.nodes];
    const isGroup = (b) => b.titleBox !== undefined;
    for (const e of edges) {
      e.a = G.byId.get(e.from); e.b = G.byId.get(e.to);
      if (!e.a || !e.b) throw new Error(`선 ${e.from} → ${e.to}: 없는 대상`);
      e.style = e.style || (view.type === 'erd' ? (e.enforced === false ? 'ref' : 'fk') : 'call');
      e.fs = e.fromSide; e.ts = e.toSide;
    }
    // 면 고르기: 가능한 면 조합마다 가운데 포트로 경로를 그려 보고 가장 싼 조합을 쓴다
    const OPP = { left: 'right', right: 'left', top: 'bottom', bottom: 'top' };
    const sideUse = new Map();
    const STUB0 = view.type === 'erd' ? 28 : 18;
    const decided = [];
    for (const e of edges) {
      const a = e.a, b = e.b;
      let pairs;
      if (e.fs && e.ts) pairs = [[e.fs, e.ts]];
      else {
        const hGap = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w));
        const vGap = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h));
        const sx = a.x + a.w / 2 < b.x + b.w / 2 ? 'right' : 'left';
        const sy = a.y + a.h / 2 < b.y + b.h / 2 ? 'bottom' : 'top';
        if (view.type === 'erd') pairs = Math.abs(a.x - b.x) < 4 ? [['left', 'left'], ['right', 'right']] : [[sx, OPP[sx]]];
        else {
          pairs = [];
          if (hGap > 0) pairs.push([sx, OPP[sx]]);
          if (vGap > 0) pairs.push([sy, OPP[sy]]);
          if (hGap > 0 && vGap > 0) pairs.push([sx, OPP[sy]], [sy, OPP[sx]]);
          if (!pairs.length) pairs.push([sx, OPP[sx]], [sy, OPP[sy]]);
          if (e.fs) pairs = pairs.filter((q) => q[0] === e.fs);
          if (e.ts) pairs = pairs.filter((q) => q[1] === e.ts);
          if (!pairs.length) pairs = [[e.fs || sx, e.ts || OPP[sx]]];
        }
      }
      let best = pairs[0], bestCost = Infinity;
      pairs.forEach(([fs, ts], k) => {
        const p0 = port(a, fs, 0.5, null), p1 = port(b, ts, 0.5, null);
        const r = bestRoute(e, fs, ts, p0, p1, STUB0, G, boxes, decided);
        const busy = (sideUse.get(`${a.id}:${fs}`) || 0) + (sideUse.get(`${b.id}:${ts}`) || 0);
        const cost = r.cost + busy * 40 + k * 2;
        if (cost < bestCost) { bestCost = cost; best = [fs, ts]; }
      });
      [e.fs, e.ts] = best;
      sideUse.set(`${a.id}:${e.fs}`, (sideUse.get(`${a.id}:${e.fs}`) || 0) + 1);
      sideUse.set(`${b.id}:${e.ts}`, (sideUse.get(`${b.id}:${e.ts}`) || 0) + 1);
      decided.push({ ...e, pts: bestRoute(e, e.fs, e.ts, port(a, e.fs, 0.5, null), port(b, e.ts, 0.5, null), STUB0, G, boxes, decided).pts });
    }
    // 포트: 같은 면의 선을 고르게 나눈다(ERD는 행 높이에 고정)
    const sideSlots = new Map();
    const pushSlot = (node, side, e, end) => {
      const k = `${node.id}:${side}`;
      if (!sideSlots.has(k)) sideSlots.set(k, []);
      sideSlots.get(k).push({ e, end });
    };
    for (const e of edges) { pushSlot(e.a, e.fs, e, 'from'); pushSlot(e.b, e.ts, e, 'to'); }
    const center = (b) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
    for (const [k, list] of sideSlots) {
      const side = k.split(':').pop();
      const horizontalSide = side === 'top' || side === 'bottom';
      list.sort((p, q) => {
        const op = center(p.end === 'from' ? p.e.b : p.e.a), oq = center(q.end === 'from' ? q.e.b : q.e.a);
        return (horizontalSide ? op.x - oq.x : op.y - oq.y) || p.e.i - q.e.i;
      });
      list.forEach((s, idx) => { s.e[s.end === 'from' ? 'ft' : 'tt'] = (idx + 1) / (list.length + 1); });
    }
    function port(b, side, t, rowIdx) {
      if (rowIdx != null && (side === 'left' || side === 'right')) {
        return { x: side === 'left' ? b.x : b.x + b.w, y: b.y + 32 + rowIdx * 24 + 12 };
      }
      if (side === 'left') return { x: b.x, y: b.y + b.h * t };
      if (side === 'right') return { x: b.x + b.w, y: b.y + b.h * t };
      if (side === 'top') return { x: b.x + b.w * t, y: b.y };
      return { x: b.x + b.w * t, y: b.y + b.h };
    }

    const routed = [];
    const STUB = view.type === 'erd' ? 28 : 18;
    for (const e of edges) {
      const fromRow = e.fromColumn != null ? e.a.columns.findIndex((c) => c[0] === e.fromColumn) : null;
      const toRow = e.toColumn != null ? e.b.columns.findIndex((c) => c[0] === e.toColumn) : null;
      const p0 = port(e.a, e.fs, e.fromT ?? e.ft, fromRow >= 0 ? fromRow : null);
      const p1 = port(e.b, e.ts, e.toT ?? e.tt, toRow >= 0 ? toRow : null);
      e.pts = bestRoute(e, e.fs, e.ts, p0, p1, STUB, G, boxes, routed).pts;
      routed.push(e);
    }
    straighten(edges, boxes);
    separateLanes(edges);
    edges.forEach((e) => { e.pts = simplify(e.pts); });
    return edges;
  }
  function bestRoute(e, fs, ts, p0, p1, STUB, G, boxes, routed) {
    const d0 = DIR[fs], d1 = DIR[ts];
    const s0 = { x: p0.x + d0.x * STUB, y: p0.y + d0.y * STUB };
    const s1 = { x: p1.x + d1.x * STUB, y: p1.y + d1.y * STUB };
    const candidates = [];
    if (e.via) {
      const pts = [p0, s0];
      for (const v of [...e.via.map(G.toPx), s1]) {
        const last = pts[pts.length - 1], prev = pts[pts.length - 2];
        const lastHoriz = prev && prev.y === last.y;
        if (last.x !== v.x && last.y !== v.y) pts.push(lastHoriz ? { x: last.x, y: v.y } : { x: v.x, y: last.y });
        pts.push(v);
      }
      pts.push(p1);
      candidates.push(simplify(pts));
    } else {
      const xs = new Set([...G.channelsX, (s0.x + s1.x) / 2, s0.x, s1.x]);
      const ys = new Set([...G.channelsY, (s0.y + s1.y) / 2, s0.y, s1.y]);
      candidates.push(simplify([p0, s0, { x: s1.x, y: s0.y }, s1, p1]));
      candidates.push(simplify([p0, s0, { x: s0.x, y: s1.y }, s1, p1]));
      for (const x of xs) candidates.push(simplify([p0, s0, { x, y: s0.y }, { x, y: s1.y }, s1, p1]));
      for (const y of ys) candidates.push(simplify([p0, s0, { x: s0.x, y }, { x: s1.x, y }, s1, p1]));
      for (const x of G.channelsX) for (const y of G.channelsY) {
        candidates.push(simplify([p0, s0, { x: s0.x, y }, { x, y }, { x, y: s1.y }, s1, p1]));
        candidates.push(simplify([p0, s0, { x, y: s0.y }, { x, y }, { x: s1.x, y }, s1, p1]));
      }
    }
    let best = null, bestCost = Infinity;
    for (const pts of candidates) {
      if (pts.length < 2 || !isOrthogonal(pts) || !entersFromOutside(pts, fs, ts)) continue;
      const cost = routeCost(pts, { ...e, a: e.a, b: e.b }, boxes, G.groups, routed, G);
      if (cost < bestCost) { bestCost = cost; best = pts; }
    }
    return { pts: best || [p0, p1], cost: bestCost };
  }
  // 첫 구간은 출발 면에서 바깥으로 나가고, 마지막 구간은 도착 면 바깥에서 들어와야 한다.
  // (같은 직선 위의 점을 합치면 '되돌아감'이 사라져 선이 자기 노드를 관통할 수 있다)
  function entersFromOutside(pts, fs, ts) {
    const out = (p, q, side) => (side === 'right' ? q.x > p.x : side === 'left' ? q.x < p.x : side === 'bottom' ? q.y > p.y : q.y < p.y);
    return out(pts[0], pts[1], fs) && out(pts[pts.length - 1], pts[pts.length - 2], ts);
  }
  function isOrthogonal(pts) {
    for (let i = 1; i < pts.length; i++) if (pts[i].x !== pts[i - 1].x && pts[i].y !== pts[i - 1].y) return false;
    // 되돌아가는(180°) 꺾임 금지
    for (let i = 1; i < pts.length - 1; i++) {
      const a = pts[i - 1], b = pts[i], c = pts[i + 1];
      const d1 = { x: Math.sign(b.x - a.x), y: Math.sign(b.y - a.y) }, d2 = { x: Math.sign(c.x - b.x), y: Math.sign(c.y - b.y) };
      if (d1.x === -d2.x && d1.y === -d2.y) return false;
    }
    return true;
  }
  function routeCost(pts, e, boxes, groups, routed, G) {
    let cost = 0;
    // 안쪽 꺾임은 칸 사이 통로 가운데에 둔다(제멋대로 꺾인 계단 방지)
    for (let i = 1; i < pts.length - 2; i++) {
      const a = pts[i], b = pts[i + 1];
      const onChannel = a.x === b.x ? G.channelsX.some((x) => Math.abs(x - a.x) < 1) : G.channelsY.some((y) => Math.abs(y - a.y) < 1);
      if (!onChannel) cost += 8;
    }
    const last = pts.length - 2;
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1];
      for (const n of boxes) {
        const own = n === e.a || n === e.b;
        if (own && (i === 0 || i === last)) continue;
        if (segHitsRect(a, b, n, own ? 0.5 : -6)) cost += 10000;
      }
      for (const g of groups) {
        if (segHitsRect(a, b, g.titleBox, -2)) cost += 4000;
        // 그룹 경계를 따라 달리는 선은 경계와 헷갈린다
        const onEdge = (a.y === b.y && (Math.abs(a.y - g.y) < 6 || Math.abs(a.y - g.y - g.h) < 6) && Math.max(a.x, b.x) > g.x && Math.min(a.x, b.x) < g.x + g.w)
          || (a.x === b.x && (Math.abs(a.x - g.x) < 6 || Math.abs(a.x - g.x - g.w) < 6) && Math.max(a.y, b.y) > g.y && Math.min(a.y, b.y) < g.y + g.h);
        if (onEdge) cost += 600;
      }
      for (const o of routed) {
        for (let j = 0; j < o.pts.length - 1; j++) {
          if (segsCross(a, b, o.pts[j], o.pts[j + 1])) cost += 120;
          if (segsOverlap(a, b, o.pts[j], o.pts[j + 1])) cost += 300;
        }
      }
      cost += Math.abs(b.x - a.x) + Math.abs(b.y - a.y);
    }
    cost += (pts.length - 2) * 40;
    return cost;
  }
  // 양 끝 포트의 높이가 조금 달라 생긴 작은 계단을 편다
  function straighten(edges, boxes) {
    const ports = [];
    edges.forEach((e) => { ports.push({ e, end: 0, node: e.a, side: e.fs }); ports.push({ e, end: 1, node: e.b, side: e.ts }); });
    const pt = (p) => (p.end === 0 ? p.e.pts[0] : p.e.pts[p.e.pts.length - 1]);
    for (const e of edges) {
      if (e.via || e.pts.length < 3) continue;
      const horiz = (e.fs === 'left' || e.fs === 'right') && (e.ts === 'left' || e.ts === 'right') && e.fs !== e.ts;
      const vert = (e.fs === 'top' || e.fs === 'bottom') && (e.ts === 'top' || e.ts === 'bottom') && e.fs !== e.ts;
      if (!horiz && !vert) continue;
      const p0 = e.pts[0], p1 = e.pts[e.pts.length - 1];
      const ax = horiz ? 'y' : 'x';
      if (Math.abs(p0[ax] - p1[ax]) > 28 || p0[ax] === p1[ax]) continue;
      const tryMove = (end, value) => {
        const node = end === 0 ? e.a : e.b, side = end === 0 ? e.fs : e.ts;
        if (node.kind === 'table') return false;
        const lo = (horiz ? node.y : node.x) + 10, hi = (horiz ? node.y + node.h : node.x + node.w) - 10;
        if (value < lo || value > hi) return false;
        const clash = ports.some((q) => q.e !== e && q.node === node && q.side === side && Math.abs(pt(q)[ax] - value) < 12);
        if (clash) return false;
        const np0 = end === 0 ? { ...p0, [ax]: value } : p0, np1 = end === 1 ? { ...p1, [ax]: value } : p1;
        if (boxes.some((n) => n !== e.a && n !== e.b && segHitsRect(np0, np1, n, -6))) return false;
        e.pts = [np0, np1];
        return true;
      };
      tryMove(1, p0[ax]) || tryMove(0, p1[ax]);
    }
  }
  function separateLanes(edges) {
    const canShift = (e, i, axis) => {
      const n = e.pts.length;
      if (i === 0 || i === n - 1) return false;
      if (i === 1) return axis === 'x' ? e.pts[0].y === e.pts[1].y : e.pts[0].x === e.pts[1].x;
      if (i === n - 2) return axis === 'x' ? e.pts[n - 1].y === e.pts[n - 2].y : e.pts[n - 1].x === e.pts[n - 2].x;
      return true;
    };
    for (let pass = 0; pass < 3; pass++) {
      for (let p = 0; p < edges.length; p++) for (let q = p + 1; q < edges.length; q++) {
        const A = edges[p], B = edges[q];
        for (let i = 0; i < A.pts.length - 1; i++) for (let j = 0; j < B.pts.length - 1; j++) {
          const a = A.pts[i], b = A.pts[i + 1], c = B.pts[j], d = B.pts[j + 1];
          if (!segsOverlap(a, b, c, d)) continue;
          const axis = a.x === b.x ? 'x' : 'y';
          if (canShift(B, j, axis) && canShift(B, j + 1, axis)) { c[axis] += 10; d[axis] += 10; }
          else if (canShift(A, i, axis) && canShift(A, i + 1, axis)) { a[axis] -= 10; b[axis] -= 10; }
        }
      }
    }
  }

  // ───────────── 선 알약(프로토콜 | 라벨) ─────────────
  // 알약은 선 위에 얹는다. 선이 알약 뒤로 지나가므로 라벨이 어느 선의 것인지 헷갈리지 않는다.
  function pillSize(e) {
    const protoW = e.protocol ? tw(e.protocol, 'proto') + 14 : 0;
    const labelW = e.label ? tw(e.label, 'edge') + 16 : 0;
    return { w: protoW + labelW, h: 20, protoW };
  }
  function placePills(edges, G, extraObstacles = []) {
    const placed = [];
    const segs = edges.flatMap((e) => e.pts.slice(0, -1).map((p, i) => ({ e, a: p, b: e.pts[i + 1] })));
    // 같은 두 노드를 오가는 선은 알약을 엇갈려 둔다(각 선의 진행 방향 기준 앞쪽 1/3)
    const pairs = new Map();
    edges.forEach((e) => { const k = [e.from, e.to].sort().join('|'); pairs.set(k, (pairs.get(k) || []).concat(e)); });
    for (const e of edges) {
      if (!e.label && !e.protocol) continue;
      const mates = pairs.get([e.from, e.to].sort().join('|'));
      const tPref = mates.length > 1 ? 0.3 : 0.5;
      const { w, h, protoW } = pillSize(e);
      const cands = [];
      e.pts.slice(0, -1).forEach((a, i) => {
        const b = e.pts[i + 1];
        const horiz = a.y === b.y;
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        const need = horiz ? w + 20 : h + 20;
        const tooShort = len < need ? 400 : 0;
        for (const t of [0.5, 0.38, 0.62, 0.3, 0.7, 0.22, 0.78]) {
          const mx = a.x + (b.x - a.x) * t, my = a.y + (b.y - a.y) * t;
          const pref = tooShort + Math.abs(t - tPref) * 24 - Math.min(len, 240) / 30 + (horiz ? 0 : 6);
          cands.push({ x: mx - w / 2, y: my - h / 2, w, h, protoW, pref });
        }
      });
      const end = e.pts[e.pts.length - 1];
      let best = null, bestScore = Infinity;
      for (const c of cands) {
        let sc = c.pref;
        for (const n of G.nodes) if (inter(c, n, 4)) sc += 1000;
        for (const g of G.groups) if (inter(c, g.titleBox, 3)) sc += 1000;
        for (const o of extraObstacles) if (inter(c, o, 2)) sc += 1000;
        for (const l of placed) if (inter(c, l, 4)) sc += 1000;
        for (const sg of segs) if (sg.e !== e && segHitsRect(sg.a, sg.b, c, -3)) sc += 80;
        if (inter(c, { x: end.x - 12, y: end.y - 12, w: 24, h: 24 }, 0)) sc += 300;
        if (c.x < 2 || c.y < 2 || c.x + c.w > G.W - 2 || c.y + c.h > G.H - 2) sc += 500;
        if (sc < bestScore) { bestScore = sc; best = c; }
      }
      e.labelBox = best;
      placed.push(best);
    }
  }

  // ───────────── 아이콘 ─────────────
  // 14×14 칸 안의 선 아이콘. 노드의 종류는 상자 모양이 아니라 아이콘 타일로 구분한다.
  const GLYPH = {
    process: 'M7 1.4 12.6 4.4V9.8L7 12.8 1.4 9.8V4.4Z M1.4 4.4 7 7.4 12.6 4.4 M7 7.4V12.8',
    store: 'M1.8 3.4C1.8 1.4 12.2 1.4 12.2 3.4S1.8 5.4 1.8 3.4Z M1.8 3.4V10.6C1.8 12.6 12.2 12.6 12.2 10.6V3.4 M1.8 7C1.8 9 12.2 9 12.2 7',
    queue: 'M2 2.2H12V5H2Z M2 6.2H12V9H2Z M2 10.2H12',
    doc: 'M3 1.4H8.8L11.4 4V12.6H3Z M8.8 1.4V4H11.4 M5 7H9.4 M5 9.6H9.4',
    external: 'M7 1.4A5.6 5.6 0 1 0 7.01 1.4Z M1.4 7H12.6 M7 1.4C4.4 4 4.4 10 7 12.6 9.6 10 9.6 4 7 1.4',
    actor: 'M7 1.6A2.6 2.6 0 1 0 7.01 1.6Z M2.2 12.6C2.2 9.2 4.4 7.8 7 7.8S11.8 9.2 11.8 12.6',
    table: 'M1.4 2.2H12.6V11.8H1.4Z M1.4 5.4H12.6 M5.4 5.4V11.8',
    key: 'M4.2 4.6A2.4 2.4 0 1 0 4.21 4.6Z M6.4 6.6H12 M10.2 6.6V8.6 M12 6.6V8.2',
    link: 'M5.6 8.4 8.4 5.6 M6.2 4.4 7.4 3.2A2.2 2.2 0 0 1 10.8 6.6L9.6 7.8 M7.8 9.6 6.6 10.8A2.2 2.2 0 0 1 3.2 7.4L4.4 6.2',
    chevron: 'M5.4 3.6 8.8 7 5.4 10.4',
  };
  const KIND_COLOR = { process: '--k-process', store: '--k-store', queue: '--k-queue', doc: '--k-doc', external: '--k-external', actor: '--k-actor', table: '--k-store' };
  function glyph(parent, name, x, y, color, size = 14) {
    const g = el('g', { transform: `translate(${x},${y}) scale(${size / 14})` }, parent);
    el('path', { d: GLYPH[name], class: 'glyph', style: `stroke:var(${color})` }, g);
    return g;
  }
  function tile(parent, x, y, kind, size = 26) {
    const color = KIND_COLOR[kind] || '--k-process';
    el('rect', { x, y, width: size, height: size, rx: 7, style: `fill:color-mix(in srgb, var(${color}) 13%, var(--surface))` }, parent);
    glyph(parent, kind in GLYPH ? kind : 'process', x + (size - 14) / 2, y + (size - 14) / 2, color);
  }

  // ───────────── 그래프 그리기 ─────────────
  function svgDefs(svg, vid, W, H) {
    const defs = el('defs', {}, svg);
    const pat = el('pattern', { id: `${vid}-dots`, width: 18, height: 18, patternUnits: 'userSpaceOnUse' }, defs);
    el('circle', { cx: 1, cy: 1, r: 0.9, class: 'bg-dot' }, pat);
    const f = el('filter', { id: `${vid}-shadow`, x: '-20%', y: '-30%', width: '140%', height: '170%' }, defs);
    el('feDropShadow', { dx: 0, dy: 1, stdDeviation: 1, class: 'sh-1' }, f);
    el('feDropShadow', { dx: 0, dy: 4, stdDeviation: 7, class: 'sh-2' }, f);
    el('rect', { x: 0, y: 0, width: W, height: H, class: 'bg-canvas' }, svg);
    el('rect', { x: 0, y: 0, width: W, height: H, fill: `url(#${vid}-dots)` }, svg);
    return { shadow: `url(#${vid}-shadow)` };
  }
  function drawNode(g, n, fx) {
    const kind = n.kind || 'process';
    if (kind === 'table') return drawTable(g, n, fx);
    // 들어갈 수 있는 카드: 뒤에 한 장이 더 겹친 모양 + 파란 테두리 + 오른쪽 열기 단추
    const fh = n.h - (n.drill ? DRILL_SHEET : 0); // 앞장 높이
    if (n.drill) el('rect', { x: n.x + 7, y: n.y + DRILL_SHEET, width: n.w - 14, height: fh, rx: 11, class: 'n-sheet' }, g);
    const cls = 'n-card' + (kind === 'external' ? ' n-ext' : '') + (n.state === 'planned' ? ' n-planned' : '') + (n.drill ? ' n-drill' : '');
    el('rect', { x: n.x, y: n.y, width: n.w, height: fh, rx: 12, class: cls, filter: n.state === 'planned' ? null : fx.shadow }, g);
    tile(g, n.x + 11, n.y + (fh - 26) / 2, kind);
    const tx = n.x + 47, cy = n.y + fh / 2;
    if (n.sub) {
      text(g, tx, cy - 2, n.label, 't-title', 'start');
      text(g, tx, cy + 14, n.sub, 't-sub', 'start');
    } else text(g, tx, cy + 4.5, n.label, 't-title', 'start');
    if (n.drill) {
      el('line', { x1: n.x + n.w - 36, x2: n.x + n.w - 36, y1: n.y + 9, y2: n.y + fh - 9, class: 'n-divider' }, g);
      el('circle', { cx: n.x + n.w - 18, cy, r: 10, class: 'n-open' }, g);
      glyph(g, 'chevron', n.x + n.w - 25, cy - 7, '--accent');
    }
    if (n.state === 'unverified') {
      const w = tw('검증 전', 'badge') + 14;
      el('rect', { x: n.x + n.w - w - 10, y: n.y - 9, width: w, height: 18, rx: 9, class: 'tag-warn' }, g);
      text(g, n.x + n.w - w / 2 - 10, n.y + 3.5, '검증 전', 't-badge', 'middle', { style: 'fill:var(--warn)' });
    }
  }
  function drawTable(g, n, fx) {
    el('rect', { x: n.x, y: n.y, width: n.w, height: n.h, rx: 10, class: 'n-card', filter: fx.shadow }, g);
    el('path', { d: `M${n.x},${n.y + 32} V${n.y + 10} Q${n.x},${n.y} ${n.x + 10},${n.y} H${n.x + n.w - 10} Q${n.x + n.w},${n.y} ${n.x + n.w},${n.y + 10} V${n.y + 32} Z`, class: 'n-head' }, g);
    glyph(g, 'table', n.x + 12, n.y + 9, '--ink-3');
    text(g, n.x + 34, n.y + 21, n.label, 't-title', 'start');
    n.columns.forEach((c, i) => {
      const ry = n.y + 32 + i * 24;
      el('line', { x1: n.x, x2: n.x + n.w, y1: ry, y2: ry, class: 'n-row' }, g);
      const key = c[2] || '';
      if (/PK/.test(key)) glyph(g, 'key', n.x + 11, ry + 5, '--k-key', 13);
      else if (/FK/.test(key)) glyph(g, 'link', n.x + 11, ry + 5, '--ink-3', 13);
      else if (/UQ/.test(key)) text(g, n.x + 17.5, ry + 15.5, 'UQ', 't-uq');
      text(g, n.x + 32, ry + 16, c[0], 't-mono', 'start', { style: 'fill:var(--ink)' });
      text(g, n.x + n.w - 12, ry + 16, c[1] || '', 't-mono', 'end', { style: 'fill:var(--ink-3)' });
    });
  }
  function drawGroup(layer, gr, nav) {
    const color = `var(--g-${gr.kind || 'compute'})`;
    const wrap = el('g', { class: 'grp' }, layer);
    el('rect', { x: gr.x, y: gr.y, width: gr.w, height: gr.h, rx: 16, class: 'g-panel' + (gr.state === 'planned' ? ' n-planned' : ''), style: `fill:color-mix(in srgb, ${color} 2.5%, var(--group))` }, wrap);
    el('circle', { cx: gr.x + 20, cy: gr.y + 20, r: 4, style: `fill:${color}` }, wrap);
    text(wrap, gr.x + 31, gr.y + 24.5, gr.label, 't-group', 'start');
    let tx = gr.x + 31 + tw(gr.label, 'group') + 8;
    if (gr.badge) {
      const bw = tw(gr.badge, 'badge') + 14;
      el('rect', { x: tx, y: gr.y + 11, width: bw, height: 18, rx: 9, class: 'g-badge' }, wrap);
      text(wrap, tx + bw / 2, gr.y + 23.5, gr.badge, 't-badge', 'middle', { style: 'fill:var(--ink-2)' });
      tx += bw + 6;
    }
    if (gr.drill) {
      wrap.querySelector('.g-panel').classList.add('g-drill');
      const cw = tw('들어가기', 'badge') + 30;
      el('rect', { x: tx, y: gr.y + 11, width: cw, height: 18, rx: 9, class: 'g-open' }, wrap);
      text(wrap, tx + 10, gr.y + 23.5, '들어가기', 't-badge', 'start', { style: 'fill:var(--accent)' });
      glyph(wrap, 'chevron', tx + cw - 16, gr.y + 14, '--accent', 12);
      el('rect', { x: gr.x - 3, y: gr.y - 3, width: gr.w + 6, height: gr.h + 6, rx: 18, class: 'focus' }, wrap);
      makeDrill(wrap, gr.drill, gr.label, nav);
    }
  }
  function drawPill(layer, e) {
    const b = e.labelBox;
    const g = el('g', { class: 'pill edge-el', 'data-a': e.from, 'data-b': e.to }, layer);
    const r = b.h / 2;
    el('rect', { x: b.x, y: b.y, width: b.w, height: b.h, rx: r, class: 'pill-bg' + (e.tone === 'danger' ? ' pill-danger' : '') }, g);
    if (e.protocol) {
      const pw = b.protoW + (e.label ? 0 : 0);
      const d = e.label
        ? `M${b.x + r},${b.y} H${b.x + pw} V${b.y + b.h} H${b.x + r} A${r},${r} 0 0 1 ${b.x + r},${b.y} Z`
        : `M${b.x + r},${b.y} H${b.x + b.w - r} A${r},${r} 0 0 1 ${b.x + b.w - r},${b.y + b.h} H${b.x + r} A${r},${r} 0 0 1 ${b.x + r},${b.y} Z`;
      el('path', { d, class: 'pill-proto' }, g);
      text(g, b.x + pw / 2, b.y + 14, e.protocol, 't-proto');
    }
    if (e.label) text(g, b.x + b.protoW + (b.w - b.protoW) / 2, b.y + 14, e.label, 't-edge');
  }
  function makeDrill(g, target, label, nav) {
    g.classList.add('drill');
    g.setAttribute('tabindex', '0');
    g.setAttribute('role', 'link');
    g.setAttribute('aria-label', `${label} · 안으로 들어가기`);
    const go = () => nav(target, g);
    g.addEventListener('click', (ev) => { ev.stopPropagation(); go(); });
    g.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); ev.stopPropagation(); go(); } });
  }
  // 노드에 올리거나 포커스하면 연결된 선만 남기고 나머지를 흐리게 한다
  function wireHighlight(svg) {
    const on = (id) => {
      svg.classList.add('hl');
      svg.querySelectorAll('.edge-el').forEach((x) => {
        const hot = x.dataset.a === id || x.dataset.b === id;
        x.classList.toggle('hot', hot);
        if (hot) { svg.querySelector(`.node-el[data-id="${CSS.escape(x.dataset.a)}"]`)?.classList.add('hot'); svg.querySelector(`.node-el[data-id="${CSS.escape(x.dataset.b)}"]`)?.classList.add('hot'); }
      });
      svg.querySelector(`.node-el[data-id="${CSS.escape(id)}"]`)?.classList.add('hot');
    };
    const off = () => { svg.classList.remove('hl'); svg.querySelectorAll('.hot').forEach((x) => x.classList.remove('hot')); };
    svg.querySelectorAll('.node-el').forEach((n) => {
      n.addEventListener('pointerenter', () => on(n.dataset.id));
      n.addEventListener('pointerleave', off);
      n.addEventListener('focusin', () => on(n.dataset.id));
      n.addEventListener('focusout', off);
    });
  }

  function renderGraph(view, nav) {
    const G = layoutGraph(view);
    const edges = routeEdges(view, G);
    const marks = [];
    G.groups.forEach((g) => { if (g.badge || g.drill) marks.push({ ...g.titleBox, w: g.titleBox.w + 24 }); });
    G.nodes.forEach((n) => { if (n.state === 'unverified') marks.push({ x: n.x + n.w - 70, y: n.y - 10, w: 64, h: 20 }); });
    placePills(edges, G, marks);
    const svg = el('svg', { class: 'dk', viewBox: `0 0 ${G.W} ${G.H}`, width: G.W, height: G.H, role: 'img' });
    el('title', {}, svg).textContent = view.title;
    el('desc', {}, svg).textContent = view.question || '';
    const fx = svgDefs(svg, view.id, G.W, G.H);
    const marker = markerFactory(svg, view.id);
    const used = new Set();
    const gLayer = el('g', {}, svg);
    [...G.groups].reverse().forEach((gr) => { drawGroup(gLayer, gr, nav); if (gr.drill) used.add('drill'); if (gr.state === 'planned') used.add('planned'); });
    const eLayer = el('g', {}, svg);
    for (const e of edges) {
      const look = edgeLook(e.style, e.tone);
      used.add('edge:' + e.style + (e.tone === 'danger' ? ':danger' : ''));
      if (e.protocol) used.add('proto');
      const attrs = { d: pathD(e.pts, 10), class: look.cls + ' edge-el', 'data-a': e.from, 'data-b': e.to };
      if (view.type !== 'erd') {
        attrs['marker-end'] = marker(look.shape, look.mtone);
        if (e.both) attrs['marker-start'] = marker(look.shape, look.mtone);
      }
      el('path', attrs, eLayer);
      if (view.type === 'erd') { const cg = el('g', { class: 'edge-el', 'data-a': e.from, 'data-b': e.to }, eLayer); drawCrowEnds(cg, e); }
    }
    const nLayer = el('g', {}, svg);
    for (const n of G.nodes) {
      const wrap = el('g', { class: 'node-el', 'data-id': n.id }, nLayer);
      used.add('kind:' + (n.kind || 'process'));
      drawNode(wrap, n, fx);
      if (n.state === 'planned') used.add('planned');
      if (n.state === 'unverified') used.add('unverified');
      if (n.drill) {
        el('rect', { x: n.x - 4, y: n.y - 4, width: n.w + 8, height: n.h + 8, rx: 15, class: 'focus' }, wrap);
        makeDrill(wrap, n.drill, n.label, nav);
        used.add('drill');
      }
    }
    const pLayer = el('g', {}, svg);
    for (const e of edges) if (e.labelBox) drawPill(pLayer, e);
    wireHighlight(svg);

    const lint = lintGraph(view, G, edges);
    const alt = edges.map((e) => `${e.a.label} → ${e.b.label}${e.label ? `: ${e.label}` : ''}${e.protocol ? ` [${e.protocol}]` : ''}${STYLE_WORD[e.style] ? ` (${STYLE_WORD[e.style]})` : ''}`);
    if (view.type === 'erd') {
      ['edge:fk', 'edge:ref', 'kind:table'].forEach((k) => used.delete(k));
      used.add('crow'); used.add('key');
      if (view.tables.some((t) => t.columns.some((c) => /UQ/.test(c[2] || '') && !/PK|FK/.test(c[2])))) used.add('uq');
      if (edges.some((e) => e.style === 'fk')) used.add('erd');
      if (edges.some((e) => e.style === 'ref')) used.add('edge:ref');
    }
    return { svg, w: G.W, h: G.H, used, lint, alt };
  }
  const STYLE_WORD = { async: '비동기', return: '응답', dep: '의존·주입', ref: 'DB 제약 없음', fk: '외래 키' };

  function drawCrowEnds(layer, e) {
    const [manyFrom, manyTo] = (e.card || 'N:1').split(':').map((x) => /N|M|\*/.test(x));
    const ends = [
      { p: e.pts[0], q: e.pts[1], many: manyFrom, opt: !!e.fromOptional },
      { p: e.pts[e.pts.length - 1], q: e.pts[e.pts.length - 2], many: manyTo, opt: !!e.toOptional },
    ];
    for (const end of ends) {
      const len = Math.hypot(end.q.x - end.p.x, end.q.y - end.p.y) || 1;
      const d = { x: (end.q.x - end.p.x) / len, y: (end.q.y - end.p.y) / len };
      const nn = { x: -d.y, y: d.x };
      const at = (k, s = 0) => `${r1(end.p.x + d.x * k + nn.x * s)},${r1(end.p.y + d.y * k + nn.y * s)}`;
      if (end.many) el('path', { d: `M${at(0, 6)} L${at(12)} L${at(0, -6)} M${at(0)} L${at(12)}`, class: 'crow' }, layer);
      el('path', { d: `M${at(end.many ? 15 : 9, 6)} L${at(end.many ? 15 : 9, -6)}` + (!end.many && !end.opt ? ` M${at(14, 6)} L${at(14, -6)}` : ''), class: 'crow' }, layer);
      if (end.opt) el('circle', { cx: end.p.x + d.x * (end.many ? 21 : 19), cy: end.p.y + d.y * (end.many ? 21 : 19), r: 3.5, class: 'crow-bg' }, layer);
    }
  }

  // ───────────── 그래프 검사 ─────────────
  function lintGraph(view, G, edges) {
    const out = [];
    const err = (msg) => out.push({ level: 'error', view: view.id, msg });
    const warn = (msg) => out.push({ level: 'warn', view: view.id, msg });
    const N = G.nodes, GS = G.groups;
    for (let i = 0; i < N.length; i++) for (let j = i + 1; j < N.length; j++) if (inter(N[i], N[j], 8)) err(`노드가 겹치거나 8px보다 가깝다: ${N[i].id} · ${N[j].id}`);
    const ancestors = (id) => { const s = new Set(); let p = id; while (p) { s.add(p); p = G.byId.get(p)?.parent; } return s; };
    const topGroup = (n) => { let g = n.group ? G.byId.get(n.group) : (n.titleBox ? n : null); while (g && g.parent) g = G.byId.get(g.parent); return g ? g.id : null; };
    for (const n of N) for (const g of GS) {
      const mine = n.group && ancestors(n.group).has(g.id);
      if (mine && !contains(g, n)) err(`노드 ${n.id}가 그룹 ${g.id} 밖에 있다`);
      if (!mine && inter(n, g, 0)) err(`노드 ${n.id}가 소속이 아닌 그룹 ${g.id}에 걸친다(colGap/rowGap을 늘린다)`);
    }
    for (let i = 0; i < GS.length; i++) for (let j = i + 1; j < GS.length; j++) {
      const a = GS[i], b = GS[j];
      if (inter(a, b, 0) && !contains(a, b) && !contains(b, a)) err(`그룹이 서로 걸친다: ${a.id} · ${b.id}`);
      else if (!contains(a, b) && !contains(b, a) && inter(a, b, 24)) warn(`그룹 사이 간격이 24px보다 좁다: ${a.id} · ${b.id}`);
    }
    let crossings = 0;
    edges.forEach((e, k) => {
      const last = e.pts.length - 2;
      e.pts.slice(0, -1).forEach((a, i) => {
        const b = e.pts[i + 1];
        for (const n of N) {
          const own = n === e.a || n === e.b;
          if (own && (i === 0 || i === last)) continue;
          if (segHitsRect(a, b, n, own ? 0.5 : -2)) err(`선 ${e.from}→${e.to}가 노드 ${n.id}를 지난다(via로 통로를 지정하거나 배치를 바꾼다)`);
        }
        for (const g of GS) if (segHitsRect(a, b, g.titleBox, 0)) err(`선 ${e.from}→${e.to}가 그룹 제목 ${g.id}를 지난다`);
        for (const o of edges.slice(k + 1)) for (let j = 0; j < o.pts.length - 1; j++) {
          if (segsCross(a, b, o.pts[j], o.pts[j + 1])) crossings++;
          // ERD에서 같은 키 열로 모이는 관계는 한 줄로 합쳐 들어가는 것이 정상이다
          const sameTarget = view.type === 'erd' && e.to === o.to && e.toColumn === o.toColumn;
          if (!sameTarget && segsOverlap(a, b, o.pts[j], o.pts[j + 1])) warn(`선 ${e.from}→${e.to}와 ${o.from}→${o.to}가 같은 길을 겹쳐 달린다`);
        }
      });
      const len = e.pts.slice(1).reduce((m, p, i) => m + Math.abs(p.x - e.pts[i].x) + Math.abs(p.y - e.pts[i].y), 0);
      const direct = Math.abs(e.pts[0].x - e.pts[e.pts.length - 1].x) + Math.abs(e.pts[0].y - e.pts[e.pts.length - 1].y);
      if (len > direct * 1.8 + 80) warn(`선 ${e.from}→${e.to}가 크게 돌아간다(${Math.round(len)}px). 노드를 옮겨 길을 연다`);
      if (!entersFromOutside(e.pts, e.fs, e.ts)) err(`선 ${e.from}→${e.to}가 자기 노드 안을 지나 포트에 닿는다`);
      const L = e.pts[e.pts.length - 1], P = e.pts[e.pts.length - 2];
      if (Math.hypot(L.x - P.x, L.y - P.y) < 12) warn(`선 ${e.from}→${e.to}의 마지막 직선이 12px보다 짧아 화살촉이 꺾임에 붙는다`);
      if (!e.label && view.type !== 'erd') err(`선 ${e.from}→${e.to}에 동작·자료 라벨이 없다`);
      if (e.label && e.label.length > 22) warn(`선 라벨이 길다(22자 초과): "${e.label}" — 설명은 캡션으로 옮긴다`);
      // 실행·저장 경계를 넘는 선은 통신 방식을 적는다
      if (view.type !== 'erd' && e.a.kind !== 'actor' && e.b.kind !== 'actor' && topGroup(e.a) !== topGroup(e.b) && !e.protocol) {
        err(`경계를 넘는 선 ${e.from}→${e.to}에 protocol이 없다(예: "HTTPS · JWT", "CloudKit · HTTPS", "OS API · XPC")`);
      }
      if (e.labelBox) {
        for (const n of N) if (inter(e.labelBox, n, 1)) err(`알약 "${e.label}"이 노드 ${n.id}를 가린다`);
        for (const g of GS) if (inter(e.labelBox, g.titleBox, 1)) err(`알약 "${e.label}"이 그룹 제목 ${g.id}를 가린다`);
        for (const o of edges) if (o !== e && o.labelBox && inter(e.labelBox, o.labelBox, 1)) err(`알약 "${e.label}"과 "${o.label}"이 겹친다`);
        const lens = e.pts.slice(0, -1).map((p, i) => ({ a: p, b: e.pts[i + 1] }));
        if (!lens.some((sg) => segHitsRect(sg.a, sg.b, e.labelBox, -1))) warn(`알약 "${e.label}"이 자기 선 위에 있지 않다`);
        for (const o of edges) if (o !== e) for (let j = 0; j < o.pts.length - 1; j++) if (segHitsRect(o.pts[j], o.pts[j + 1], e.labelBox, -2)) { warn(`알약 "${e.label}"이 선 ${o.from}→${o.to}를 덮는다`); break; }
      }
    });
    if (crossings > 2) warn(`선 교차가 ${crossings}개다. 배치를 바꾸거나 보기를 나눈다`);
    const maxNodes = view.type === 'erd' ? 24 : 14;
    if (N.length > maxNodes) warn(`노드가 ${N.length}개다. 한 보기는 ${maxNodes}개 이하로 두고 상세 보기로 나눈다`);
    if (view.type !== 'erd') for (const n of N) if (n.label && n.label.length > 22) warn(`노드 이름이 길다: "${n.label}"`);
    for (const n of [...N, ...GS]) if (n.drill && !spec.views.some((v) => v.id === n.drill)) err(`${n.id}의 상세 보기 ${n.drill}가 없다`);
    return out;
  }

  // ───────────── 순서도 ─────────────
  function renderSequence(view) {
    const P = view.participants.map((p) => ({ ...p }));
    const idx = new Map(P.map((p, i) => [p.id, i]));
    const pick = (id) => { if (!idx.has(id)) throw new Error(`순서도 ${view.id}: 없는 참여자 ${id}`); return idx.get(id); };
    P.forEach((p) => { sizeNode(p); });
    const headH = Math.max(...P.map((p) => p.h));
    // 간격: 기본 간격, 상자 폭, 라벨 폭을 모두 만족시킨다
    const gaps = P.map((p, i) => (i === 0 ? 0 : Math.max(view.gap || 168, (P[i - 1].w + p.w) / 2 + 40)));
    const msgs = [];
    const walk = (steps) => steps.forEach((s) => {
      for (const k of ['call', 'async', 'return']) if (s[k]) msgs.push({ a: pick(s[k][0]), b: pick(s[k][1]), label: s[k][2] || '', protocol: s[k][3] });
      if (s.self) msgs.push({ a: pick(s.self[0]), b: pick(s.self[0]) + 1, label: s.self[1], self: true });
      if (s.steps) walk(s.steps);
      if (s.branches) s.branches.forEach((b) => walk(b.steps || []));
    });
    walk(view.steps);
    for (let pass = 0; pass < 3; pass++) for (const m of msgs) {
      const lo = Math.min(m.a, m.b), hi = Math.min(Math.max(m.a, m.b), P.length - 1);
      const need = (m.self ? tw(m.label, 'edge') + 64 : msgLabelW(m.label, m.protocol) + 40);
      if (hi <= lo) continue;
      let have = 0; for (let i = lo + 1; i <= hi; i++) have += gaps[i];
      if (have < need) { const add = (need - have) / (hi - lo); for (let i = lo + 1; i <= hi; i++) gaps[i] += add; }
    }
    const PAD = 36;
    function msgLabelW(label, protocol) { return tw(label, 'edge') + (protocol ? tw(protocol, 'proto') + 12 + 6 : 0); }
    function msgLabel(layer, x, y, anchor, label, protocol) {
      const total = msgLabelW(label, protocol);
      let x0 = anchor === 'start' ? x : anchor === 'end' ? x - total : x - total / 2;
      if (protocol) {
        const pw = tw(protocol, 'proto') + 12;
        el('rect', { x: x0, y: y - 12, width: pw, height: 16, rx: 8, class: 'pill-proto' }, layer);
        text(layer, x0 + pw / 2, y - 0.5, protocol, 't-proto');
        x0 += pw + 6;
      }
      text(layer, x0, y, label, 't-edge t-halo', 'start');
    }
    let cx = PAD + P[0].w / 2 + 24;
    P.forEach((p, i) => { cx += gaps[i]; p.cx = cx; });
    const lastSelf = msgs.filter((m) => m.self && m.a === P.length - 1).map((m) => tw(m.label, 'edge') + 64);
    let W = P[P.length - 1].cx + Math.max(P[P.length - 1].w / 2, ...lastSelf, 0) + PAD + 24;

    const svg = el('svg', { class: 'dk', role: 'img' });
    el('title', {}, svg).textContent = view.title;
    el('desc', {}, svg).textContent = view.question || '';
    const marker = markerFactory(svg, view.id);
    const back = el('g', {}, svg), mid = el('g', {}, svg), front = el('g', {}, svg);
    const used = new Set(['seq']);
    const lint = [];
    const alt = [];
    const active = P.map(() => []);
    const acts = [];
    let y = PAD + headH + 28;
    const xAt = (i, dirFrom) => {
      const depth = active[i].length;
      if (!depth) return P[i].cx;
      return P[i].cx + (dirFrom < 0 ? -5 : 5) + (depth - 1) * 4;
    };
    const frameDepth = (s) => {
      const inner = [...(s.steps || []), ...((s.branches || []).flatMap((b) => b.steps || []))];
      return inner.reduce((m, c) => Math.max(m, c.frame ? 1 + frameDepth(c) : 0), 0);
    };
    const span = { lo: Infinity, hi: -Infinity, right: -Infinity };
    const touch = (ext, i, right) => { ext.lo = Math.min(ext.lo, i); ext.hi = Math.max(ext.hi, i); if (right) ext.right = Math.max(ext.right, right); };

    function message(kind, a, b, label, tone, ext, act, protocol) {
      const i = pick(a), j = pick(b);
      const dir = Math.sign(P[j].cx - P[i].cx);
      const look = edgeLook(kind === 'return' ? 'return' : kind, tone);
      y += 18;
      const willAct = (kind === 'call' && act !== false) || (kind === 'async' && act === true);
      const x1 = xAt(i, dir);
      const x2 = willAct ? P[j].cx - dir * 5 + active[j].length * 4 : xAt(j, -dir);
      el('line', { x1, y1: y, x2, y2: y, class: look.cls, 'marker-end': marker(look.shape, look.mtone) }, mid);
      // 생명선 여러 개를 건너는 메시지는 출발점 옆에 라벨을 둔다
      if (Math.abs(j - i) > 1) msgLabel(front, x1 + dir * 12, y - 7, dir > 0 ? 'start' : 'end', label, protocol);
      else msgLabel(front, (x1 + x2) / 2, y - 7, 'middle', label, protocol);
      if (msgLabelW(label, protocol) + 12 > Math.abs(x2 - x1)) lint.push({ level: 'error', view: view.id, msg: `메시지 라벨 "${label}"이 화살표보다 길다` });
      if (P[i].zone && P[j].zone && P[i].zone !== P[j].zone && !protocol) lint.push({ level: 'error', view: view.id, msg: `경계를 넘는 메시지 ${a}→${b} "${label}"에 protocol(4번째 값)이 없다` });
      if (protocol) used.add('proto');
      used.add('edge:' + (kind === 'return' ? 'return' : kind) + (tone === 'danger' ? ':danger' : ''));
      alt.push(`${P[i].label} → ${P[j].label}: ${label}${protocol ? ` [${protocol}]` : ''}${kind === 'return' ? ' (응답)' : kind === 'async' ? ' (비동기)' : ''}`);
      touch(ext, i); touch(ext, j);
      if (kind === 'call' && act !== false) active[j].push(y);
      if (kind === 'async' && act === true) active[j].push(y);
      if (kind === 'return' && active[i].length) { const s = active[i].pop(); acts.push({ i, y1: s, y2: y, depth: active[i].length }); }
      y += 14;
    }
    function selfMsg(a, label, tone, ext) {
      const i = pick(a);
      y += 10;
      const x = xAt(i, 1);
      const look = edgeLook('call', tone);
      el('path', { d: `M${x},${y} H${x + 30} V${y + 18} H${x + 2}`, class: look.cls, 'marker-end': marker('fill', look.mtone) }, mid);
      text(front, x + 38, y + 13, label, 't-edge t-halo', 'start');
      alt.push(`${P[i].label}: ${label}`);
      touch(ext, i, x + 38 + tw(label, 'edge'));
      y += 32;
    }
    function note(s, ext) {
      const over = [].concat(s.over || []).map(pick);
      const lines = String(s.note).split('\n');
      const w = Math.max(...lines.map((l) => tw(l, 'edge'))) + 24;
      const lo = Math.min(...over), hi = Math.max(...over);
      const cxm = (P[lo].cx + P[hi].cx) / 2;
      const bw = Math.max(w, P[hi].cx - P[lo].cx + 48);
      y += 10;
      const h = lines.length * 16 + 12;
      const r = el('rect', { x: cxm - bw / 2, y, width: bw, height: h, rx: 6, class: 's-note' }, mid);
      if (s.tone === 'danger') r.setAttribute('style', 'stroke:var(--danger)');
      if (s.tone === 'warn') r.setAttribute('style', 'stroke:var(--warn)');
      lines.forEach((l, k) => text(front, cxm, y + 20 + k * 16, l, 't-edge', 'middle', s.tone === 'danger' ? { style: 'fill:var(--danger)' } : {}));
      alt.push(`메모(${over.map((o) => P[o].label).join('·')}): ${lines.join(' ')}`);
      over.forEach((o) => touch(ext, o));
      ext.right = Math.max(ext.right, cxm + bw / 2);
      ext.left = Math.min(ext.left ?? Infinity, cxm - bw / 2);
      y += h + 6;
    }
    function frame(s, ext, depth) {
      const inner = { lo: Infinity, hi: -Infinity, right: -Infinity };
      [].concat(s.over || []).forEach((o) => touch(inner, pick(o)));
      y += 12;
      const top = y;
      y += 26;
      const seps = [];
      if (s.branches) {
        s.branches.forEach((b, k) => {
          if (k > 0) { y += 8; seps.push({ y, guard: b.guard }); y += 22; }
          else seps.push({ y: null, guard: b.guard });
          run(b.steps || [], inner, depth + 1);
        });
      } else run(s.steps || [], inner, depth + 1);
      let commitY = null;
      if (s.end) { y += 16; commitY = y; y += 6; }
      y += 12;
      const bottom = y;
      const padX = 30 + frameDepth(s) * 10;
      const x1 = Math.min(P[inner.lo].cx - padX, (inner.left ?? Infinity) - 12);
      const x2 = Math.max(P[inner.hi].cx + padX, inner.right + 14);
      const isTx = s.frame === 'tx';
      const color = s.owner === 'remote' ? 'var(--g-cloud)' : s.owner === 'server' ? 'var(--g-server)' : 'var(--g-store)';
      el('rect', { x: x1, y: top, width: x2 - x1, height: bottom - top, rx: 8, class: 's-frame', style: isTx ? `fill:color-mix(in srgb, ${color} 6%, transparent);stroke:color-mix(in srgb, ${color} 60%, var(--canvas))` : '' }, back);
      const word = { tx: 'BEGIN', alt: 'alt', opt: 'opt', loop: 'loop', par: 'par' }[s.frame] || s.frame;
      const tabText = `${word}${s.label ? ' · ' + s.label : ''}`;
      const tabW = tw(tabText, 'badge') + 20;
      el('path', { d: `M${x1},${top + 8} Q${x1},${top} ${x1 + 8},${top} H${x1 + tabW} V${top + 13} L${x1 + tabW - 7},${top + 20} H${x1} Z`, class: 's-tab', style: isTx ? `fill:color-mix(in srgb, ${color} 16%, var(--canvas));stroke:color-mix(in srgb, ${color} 60%, var(--canvas))` : '' }, mid);
      text(front, x1 + 9, top + 14, tabText, 't-badge', 'start', { style: 'fill:var(--ink)' });
      seps.forEach((sp, k) => {
        const gy = sp.y == null ? top + 34 : sp.y + 14;
        if (sp.y != null) el('line', { x1, x2, y1: sp.y, y2: sp.y, class: 's-sep' }, mid);
        if (sp.guard) {
          const gx0 = sp.y == null ? x1 + tabW + 6 : x1 + 6, gy0 = sp.y == null ? top + 14 : gy;
          const label = `[${sp.guard}]`;
          el('rect', { x: gx0, y: gy0 - 12, width: tw(label, 'badge') + 8, height: 17, rx: 4, style: `fill:${isTx ? 'transparent' : 'var(--canvas)'}` }, front);
          text(front, gx0 + 4, gy0, label, 't-badge', 'start', { style: 'fill:var(--ink-2)' });
        }
        void k;
      });
      if (commitY != null) {
        el('line', { x1: x1 + 10, x2: x2 - 10, y1: commitY, y2: commitY, class: 's-commit', style: `stroke:${color}` }, mid);
        const cw = tw(s.end, 'badge') + 14;
        el('rect', { x: x1 + 14, y: commitY - 9, width: cw, height: 18, rx: 9, style: `fill:${color}` }, mid);
        text(front, x1 + 14 + cw / 2, commitY + 4, s.end, 't-badge', 'middle', { style: 'fill:var(--canvas)' });
      }
      used.add(isTx ? 'tx' : 'frame');
      alt.push(`${tabText}${s.end ? ` … ${s.end}` : ''}`);
      touch(ext, inner.lo); touch(ext, inner.hi, x2);
      ext.left = Math.min(ext.left ?? Infinity, x1);
    }
    function divider(s) {
      y += 14;
      el('line', { x1: PAD, x2: W - PAD, y1: y, y2: y, class: 's-sep' }, mid);
      const w = tw(s.divider, 'badge') + 18;
      el('rect', { x: W / 2 - w / 2, y: y - 10, width: w, height: 20, rx: 10, class: 's-note' }, mid);
      text(front, W / 2, y + 4, s.divider, 't-badge', 'middle', { style: 'fill:var(--ink-2)' });
      alt.push(`— ${s.divider} —`);
      y += 18;
    }
    function run(steps, ext, depth) {
      for (const s of steps) {
        if (s.call) message('call', s.call[0], s.call[1], s.call[2], s.tone, ext, s.activate, s.call[3]);
        else if (s.async) message('async', s.async[0], s.async[1], s.async[2], s.tone, ext, s.activate, s.async[3]);
        else if (s.return) message('return', s.return[0], s.return[1], s.return[2], s.tone, ext, undefined, s.return[3]);
        else if (s.self) selfMsg(s.self[0], s.self[1], s.tone, ext);
        else if (s.note) note(s, ext);
        else if (s.frame) frame(s, ext, depth);
        else if (s.divider) divider(s);
        else if (s.gap) y += s.gap;
      }
    }
    run(view.steps, span, 0);
    // 닫히지 않은 활성 구간 정리
    P.forEach((p, i) => { while (active[i].length) { const s = active[i].pop(); acts.push({ i, y1: s, y2: y, depth: active[i].length }); } });
    y += 20;
    const H = y + PAD;
    W = Math.max(W, span.right + PAD);
    // 배경·머리·생명선
    const fx = svgDefs(svg, view.id, Math.ceil(Math.max(W, span.right + PAD)), Math.ceil(H));
    svg.appendChild(back); svg.appendChild(mid); svg.appendChild(front);
    P.forEach((p) => {
      el('line', { x1: p.cx, x2: p.cx, y1: PAD + headH, y2: H - PAD, class: 's-life' }, back);
      const g = el('g', {}, front);
      const n = { ...p, x: p.cx - p.w / 2, y: PAD + (headH - p.h), kind: p.kind || 'process' };
      drawNode(g, n, fx);
      used.add('kind:' + n.kind);
    });
    acts.forEach((a) => el('rect', { x: P[a.i].cx - 5 + a.depth * 4, y: a.y1 - 4, width: 10, height: a.y2 - a.y1 + 8, rx: 2, class: 's-act' }, back));
    svg.setAttribute('viewBox', `0 0 ${Math.ceil(W)} ${Math.ceil(H)}`);
    svg.setAttribute('width', Math.ceil(W));
    svg.setAttribute('height', Math.ceil(H));
    return { svg, w: Math.ceil(W), h: Math.ceil(H), used, lint, alt };
  }

  // ───────────── 범례 ─────────────
  const LEGEND = [
    ['kind:actor', '사람', 'actor'],
    ['kind:process', '처리·실행 코드', 'process'],
    ['kind:store', '영속 저장소', 'store'],
    ['kind:queue', '대기열·outbox', 'queue'],
    ['kind:doc', '이동·보존되는 자료', 'doc'],
    ['kind:external', '외부·OS 제공자', 'external'],
    ['proto', '통신 방식 | 동작', 'proto'],
    ['edge:call', '호출·자료 전달', 'call'],
    ['edge:async', '비동기 전달(커밋 뒤)', 'async'],
    ['edge:return', '응답', 'return'],
    ['edge:dep', '의존·주입', 'dep'],
    ['edge:call:danger', '실패 경로', 'danger'],
    ['tx', 'transaction 경계', 'tx'],
    ['frame', '조건 분기(alt·opt)', 'frame'],
    ['key', '기본 키', 'key'],
    ['uq', 'UQ: 겹칠 수 없는 값(UNIQUE)', 'uq'],
    ['crow', '까마귀발: 여러 행 · 두 줄: 꼭 하나 · 원: 없을 수 있음', 'fk'],
    ['erd', '실선: 외래 키(DB가 강제)', 'fkline'],
    ['edge:ref', '점선: 앱 수준 ID 연결(DB 제약 없음)', 'ref'],
    ['planned', '승인됐지만 아직 없음', 'planned'],
    ['unverified', '검증 전', 'warn'],
    ['drill', '겹친 카드·파란 테두리: 눌러서 안으로 들어가기', 'drill'],
  ];
  function legendIcon(kind) {
    const s = el('svg', { width: 28, height: 18, viewBox: '0 0 28 18', class: 'dk', 'aria-hidden': 'true' });
    const line = (cls, mk) => { el('line', { x1: 2, y1: 9, x2: 23, y2: 9, class: cls }, s); if (mk) el('path', { d: 'M19 5.5 24 9 19 12.5' + (mk === 'fill' ? 'Z' : ''), class: mk === 'fill' ? 'm-fill' : 'm-open' }, s); };
    if (KIND_COLOR[kind]) { tile(s, 5, 0, kind, 18); return s; }
    switch (kind) {
      case 'proto': el('rect', { x: 1, y: 2, width: 26, height: 14, rx: 7, class: 'pill-bg' }, s); el('path', { d: 'M8 2H14V16H8A7 7 0 0 1 8 2Z', class: 'pill-proto' }, s); break;
      case 'call': line('e-line', 'fill'); break;
      case 'async': line('e-line e-async', 'open'); break;
      case 'return': line('e-line e-return', 'open'); break;
      case 'dep': line('e-line e-dep', 'open'); break;
      case 'danger': el('line', { x1: 2, y1: 9, x2: 24, y2: 9, class: 'e-line e-danger' }, s); break;
      case 'tx': el('rect', { x: 2, y: 3, width: 24, height: 12, rx: 3, class: 's-frame', style: 'fill:color-mix(in srgb, var(--g-store) 10%, transparent);stroke:var(--g-store)' }, s); break;
      case 'frame': el('rect', { x: 2, y: 3, width: 24, height: 12, rx: 3, class: 's-frame' }, s); break;
      case 'key': glyph(s, 'key', 7, 2, '--k-key'); break;
      case 'uq': text(s, 14, 12.5, 'UQ', 't-uq'); break;
      case 'fk': el('line', { x1: 2, y1: 9, x2: 26, y2: 9, class: 'e-line' }, s); el('path', { d: 'M26 4 18 9 26 14', class: 'crow' }, s); el('path', { d: 'M5 4V14M8 4V14', class: 'crow' }, s); break;
      case 'fkline': el('line', { x1: 2, y1: 9, x2: 26, y2: 9, class: 'e-line' }, s); break;
      case 'ref': el('line', { x1: 2, y1: 9, x2: 26, y2: 9, class: 'e-line e-ref' }, s); break;
      case 'planned': el('rect', { x: 2, y: 3, width: 24, height: 12, rx: 4, class: 'n-card n-planned' }, s); break;
      case 'warn': el('rect', { x: 1, y: 3, width: 26, height: 12, rx: 6, class: 'tag-warn' }, s); break;
      case 'drill': el('rect', { x: 5, y: 5, width: 20, height: 12, rx: 4, class: 'n-sheet' }, s); el('rect', { x: 2, y: 1, width: 24, height: 13, rx: 4, class: 'n-card n-drill' }, s); glyph(s, 'chevron', 14, 1, '--accent', 12); break;
    }
    return s;
  }
  function renderLegend(container, used) {
    container.textContent = '';
    for (const [key, label, icon] of LEGEND) {
      if (!used.has(key)) continue;
      const span = document.createElement('span');
      span.appendChild(legendIcon(icon));
      span.appendChild(document.createTextNode(label));
      container.appendChild(span);
    }
  }

  // ───────────── 화면 ─────────────
  const STATUS = { current: '현재 구현', target: '승인된 목표', unlinked: '구현됨 · 앱 경로 미연결', unverified: '검증 전', proposal: '제안 · 승인 전' };
  const views = spec.views;
  const byView = new Map(views.map((v) => [v.id, v]));
  function render(view, nav) {
    if (view.type === 'code') return renderCode(view);
    if (view.type === 'sequence') return renderSequence(view);
    if (view.type === 'erd') {
      const v = { ...view, nodes: view.tables.map((t) => ({ align: 'top', ...t, kind: 'table' })), edges: (view.relations || []).map((r) => {
        const [ft, fc] = r.from.split('.'), [tt, tc] = r.to.split('.');
        return { ...r, from: ft, fromColumn: fc, to: tt, toColumn: tc, style: r.enforced === false ? 'ref' : 'fk' };
      }) };
      return renderGraph(v, nav);
    }
    return renderGraph(view, nav);
  }
  function renderCode(view) {
    const snippets = Array.isArray(view.snippets) ? view.snippets : [];
    const lint = [];
    const alt = [];
    const pad = 28, gap = 20, headH = 58, lineH = 21, gutter = 48;
    const statusName = { current: '현재', target: '목표', proposal: '제안', unlinked: '미연결', unverified: '검증 전' };
    if (!snippets.length) lint.push({ level: 'error', view: view.id, msg: 'code 보기에 snippets가 없다' });
    const prepared = snippets.map((s, i) => {
      const lines = String(s.code || '').replace(/\r\n?/g, '\n').split('\n');
      const widest = Math.max(0, ...lines.map((line) => tw(line, 'mono')));
      const headerW = Math.max(tw(s.path || '', 'mono'), tw(s.title || '', 'title'));
      const panelW = ceil8(Math.max(980, widest + gutter + 72, headerW + 250));
      const panelH = headH + Math.max(1, lines.length) * lineH + 22 + (s.basis ? 22 : 0);
      if (!s.title) lint.push({ level: 'error', view: view.id, msg: `snippets[${i}]에 title이 없다` });
      if (!s.path) lint.push({ level: 'error', view: view.id, msg: `snippets[${i}]에 path가 없다` });
      if (!String(s.code || '').trim()) lint.push({ level: 'error', view: view.id, msg: `snippets[${i}]에 code가 없다` });
      if (lines.length > 120) lint.push({ level: 'warn', view: view.id, msg: `snippets[${i}]가 ${lines.length}줄이다. 별도 보기로 나눈다` });
      lines.forEach((line, li) => {
        if (line.length > 150) lint.push({ level: 'warn', view: view.id, msg: `snippets[${i}] ${li + 1}행이 150자를 넘는다` });
      });
      alt.push(`${s.title || '코드 예시'} · ${s.path || ''} · ${lines.join('\n')}`);
      return { ...s, lines, panelW, panelH };
    });
    const W = Math.max(1040, ...prepared.map((s) => s.panelW)) + pad * 2;
    const H = pad * 2 + prepared.reduce((sum, s) => sum + s.panelH, 0) + Math.max(0, prepared.length - 1) * gap;
    const svg = el('svg', { class: 'dk dk-code', viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img' });
    el('title', {}, svg).textContent = view.title;
    el('desc', {}, svg).textContent = `${view.question || view.title}. ${prepared.map((s) => `${s.title || ''}, ${s.path || ''}, ${s.lines.length}행`).join('. ')}`;
    let y = pad;
    prepared.forEach((s) => {
      const x = pad, w = W - pad * 2;
      el('rect', { x, y, width: w, height: s.panelH, rx: 12, class: 'code-panel' }, svg);
      el('path', { d: `M${x},${y + 46} H${x + w}`, class: 'code-rule' }, svg);
      text(svg, x + 18, y + 22, s.title || '코드 예시', 'code-title', 'start');
      text(svg, x + 18, y + 40, s.path || '', 'code-path', 'start');
      const lang = String(s.language || 'text').toUpperCase();
      const badgeW = tw(lang, 'badge') + 18;
      const state = statusName[s.status || view.status] || (s.status || view.status || '제안');
      const stateW = tw(state, 'badge') + 18;
      const stateX = x + w - stateW - 16;
      const langX = stateX - badgeW - 8;
      el('rect', { x: stateX, y: y + 12, width: stateW, height: 20, rx: 10, class: 'code-badge code-state' }, svg);
      text(svg, stateX + stateW / 2, y + 25.5, state, 'code-state-label', 'middle');
      el('rect', { x: langX, y: y + 12, width: badgeW, height: 20, rx: 10, class: 'code-badge' }, svg);
      text(svg, langX + badgeW / 2, y + 25.5, lang, 'code-lang', 'middle');
      let cy = y + headH + 16;
      s.lines.forEach((line, index) => {
        text(svg, x + 18, cy, String(index + 1).padStart(2, '0'), 'code-ln', 'end');
        if (line) text(svg, x + gutter + 20, cy, line, 'code-line', 'start');
        cy += lineH;
      });
      if (s.basis) text(svg, x + 18, cy + 6, `근거: ${s.basis}`, 'code-basis', 'start');
      y += s.panelH + gap;
    });
    return { svg, w: W, h: H, used: new Set(), lint, alt };
  }
  function exportFrame(view) {
    const frame = document.createElement('div');
    frame.className = 'dk-export-frame';
    const h = document.createElement('h2'); h.textContent = view.title; frame.appendChild(h);
    if (view.question) { const p = document.createElement('p'); p.textContent = view.question; frame.appendChild(p); }
    const r = render(view, () => {});
    frame.appendChild(r.svg);
    const lg = document.createElement('div'); lg.className = 'dk-legend'; renderLegend(lg, r.used); frame.appendChild(lg);
    return { frame, r };
  }
  function mountExport(id) {
    document.body.classList.add('dk-export');
    const main = document.querySelector('main');
    main.textContent = '';
    const { frame } = exportFrame(byView.get(id));
    main.appendChild(frame);
    const box = frame.getBoundingClientRect();
    document.documentElement.dataset.exportSize = `${Math.ceil(box.width)}x${Math.ceil(box.height)}`;
  }
  function mountLint() {
    const results = { views: {}, problems: [] };
    const host = document.createElement('div');
    host.style.cssText = 'position:absolute;left:-100000px;top:0;';
    document.body.appendChild(host);
    for (const v of views) {
      try {
        const { frame, r } = exportFrame(v);
        host.appendChild(frame);
        const b = frame.getBoundingClientRect();
        results.views[v.id] = { w: Math.ceil(b.width), h: Math.ceil(b.height) };
        results.problems.push(...r.lint);
      } catch (e) {
        results.problems.push({ level: 'error', view: v.id, msg: String(e.message || e) });
      }
    }
    // 깊이 경로는 확대 이력이라 캔버스 위에 뜨면 안 된다. 실제 template 순서(viewport 먼저, nav 뒤)를
    // 그대로 시험해 경로 띠가 무대 맨 위를 차지하고 캔버스가 그 아래에서 시작하는지 검사한다.
    const stageTest = document.createElement('section');
    stageTest.className = 'dk-stage';
    stageTest.style.cssText = 'width:900px;height:560px;min-height:0;margin:0;';
    const viewportTest = document.createElement('div');
    viewportTest.className = 'dk-viewport';
    viewportTest.setAttribute('aria-label', 'layout check viewport');
    const depthTest = document.createElement('nav');
    depthTest.className = 'dk-depth';
    depthTest.setAttribute('aria-label', 'layout check history');
    depthTest.hidden = false;
    depthTest.textContent = '전체 지도 / 앱 / 코드';
    stageTest.appendChild(viewportTest);
    stageTest.appendChild(depthTest);
    host.appendChild(stageTest);
    const stageRect = stageTest.getBoundingClientRect();
    const depthRect = depthTest.getBoundingClientRect();
    const viewportRect = viewportTest.getBoundingClientRect();
    if (Math.abs(depthRect.top - stageRect.top - 1) > 2) {
      results.problems.push({ level: 'error', view: 'navigation', msg: '깊이 경로가 무대 맨 위 별도 띠가 아니다' });
    }
    if (depthRect.bottom > viewportRect.top + 1) {
      results.problems.push({ level: 'error', view: 'navigation', msg: '깊이 경로가 그림 캔버스 영역을 덮는다' });
    }
    if (viewportRect.height < 120) {
      results.problems.push({ level: 'error', view: 'navigation', msg: '깊이 경로 때문에 그림 캔버스가 접혔다' });
    }
    stageTest.remove();
    const out = document.createElement('script');
    out.type = 'application/json'; out.id = 'dk-lint';
    out.textContent = JSON.stringify(results);
    document.body.appendChild(out);
  }

  // 화면: 탭은 첫 단계의 관점을 고르고, 노드를 누르면 같은 자리에서 확대되며 한 단계 깊이 들어간다.
  // 깊이는 쌓아 두고(history) 뒤로 가면 들어온 노드 자리로 축소되며 돌아간다.
  function mountApp() {
    const $ = (sel) => document.querySelector(sel);
    $('.dk-eyebrow').textContent = spec.project || '';
    $('.dk-title').textContent = spec.title;
    $('.dk-summary').textContent = spec.summary || '';
    document.title = spec.title;
    const tabsEl = $('.dk-nav'), stage = $('.dk-stage'), vp = $('.dk-viewport'), depthEl = $('.dk-depth'), status = $('.dk-status');
    const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
    let stack = [], scale = 1, natural = { w: 1, h: 1 }, animating = null;
    const tabs = new Map();
    for (const v of views.filter((x) => x.nav !== false)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = v.tab || v.title;
      const k = document.createElement('span'); k.className = 'dk-kind'; k.textContent = { graph: '지도', sequence: '순서', erd: 'ERD', code: '코드' }[v.type || 'graph'];
      b.appendChild(k);
      b.addEventListener('click', () => openTab(v.id));
      tabsEl.appendChild(b);
      tabs.set(v.id, b);
    }
    const save = (replace) => {
      const st = { dk: stack.map((s) => ({ id: s.id, origin: s.origin, view: s.view })) };
      try { replace ? history.replaceState(st, '', '#' + stack.map((s) => s.id).join('/')) : history.pushState(st, '', '#' + stack.map((s) => s.id).join('/')); }
      catch { /* data:·샌드박스 미리보기에서는 주소를 못 바꾼다 */ }
    };
    function applyScale() {
      const svg = vp.querySelector('svg');
      if (!svg) return;
      svg.setAttribute('width', Math.round(natural.w * scale));
      svg.setAttribute('height', Math.round(natural.h * scale));
      $('.dk-zoom output').textContent = Math.round(scale * 100) + '%';
    }
    function fit() { scale = Math.max(0.5, Math.min(1, (vp.clientWidth - 24) / natural.w, (vp.clientHeight - 24) / natural.h || 1)); applyScale(); }
    function paint(view) {
      vp.textContent = '';
      const r = render(view, drill);
      natural = { w: r.w, h: r.h };
      vp.appendChild(r.svg);
      const st = view.status || spec.status;
      status.dataset.status = st || '';
      status.textContent = STATUS[st] || st || '';
      status.hidden = !st;
      $('.dk-question').textContent = view.question || view.title;
      $('.dk-viewcap').textContent = view.caption || '';
      renderLegend($('.dk-legend'), r.used);
      const notes = $('.dk-notes'); notes.textContent = '';
      (view.notes || []).forEach((n) => { const li = document.createElement('li'); li.textContent = n; notes.appendChild(li); });
      const ol = $('details.dk-text ol'); ol.textContent = '';
      r.alt.forEach((a) => { const li = document.createElement('li'); li.textContent = a; ol.appendChild(li); });
      tabs.forEach((b) => b.removeAttribute('aria-current'));
      tabs.get(stack[0].id)?.setAttribute('aria-current', 'page');
      renderDepth();
      if (params.get('lint')) { const pre = $('.dk-lint') || Object.assign(document.createElement('pre'), { className: 'dk-lint' }); pre.textContent = r.lint.map((l) => `${l.level}: ${l.msg}`).join('\n') || '문제 없음'; $('main').appendChild(pre); }
      return r.svg;
    }
    function renderDepth() {
      depthEl.textContent = '';
      depthEl.hidden = stack.length < 2;
      if (stack.length < 2) return;
      const back = document.createElement('button');
      back.type = 'button'; back.className = 'dk-back';
      back.setAttribute('aria-label', `${byView.get(stack[stack.length - 2].id).title}(으)로 돌아가기`);
      back.innerHTML = '<svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true"><path d="M8.6 3.4 5.2 7l3.4 3.6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';
      back.addEventListener('click', goBack);
      depthEl.appendChild(back);
      stack.forEach((s, i) => {
        if (i) { const sep = document.createElement('span'); sep.className = 'dk-sep'; sep.textContent = '/'; depthEl.appendChild(sep); }
        const v = byView.get(s.id);
        if (i === stack.length - 1) { const cur = document.createElement('span'); cur.setAttribute('aria-current', 'location'); cur.textContent = v.title; depthEl.appendChild(cur); }
        else { const b = document.createElement('button'); b.type = 'button'; b.textContent = v.title; b.addEventListener('click', () => goBackTo(i)); depthEl.appendChild(b); }
      });
      depthEl.scrollLeft = depthEl.scrollWidth; // 경로가 길면 지금 위치가 보이게 끝으로 민다
    }
    // 뷰포트 안 좌표로 바꾼 사각형(확대 중심)
    const rectIn = (elm) => { const a = elm.getBoundingClientRect(), b = vp.getBoundingClientRect(); return { x: a.left - b.left + vp.scrollLeft, y: a.top - b.top + vp.scrollTop, w: a.width, h: a.height }; };
    function ghostOf(svg) {
      const g = document.createElement('div');
      g.className = 'dk-ghost';
      g.style.width = vp.clientWidth + 'px'; g.style.height = vp.clientHeight + 'px';
      g.style.left = vp.offsetLeft + 'px'; g.style.top = vp.offsetTop + 'px';
      const inner = document.createElement('div');
      inner.style.transform = `translate(${-vp.scrollLeft}px, ${-vp.scrollTop}px)`;
      inner.style.width = vp.scrollWidth + 'px';
      inner.appendChild(svg);
      g.appendChild(inner);
      stage.appendChild(g);
      return g;
    }
    function transition(direction, origin, prevView) {
      if (animating) animating.forEach((a) => a.finish());
      const old = vp.querySelector('svg');
      const ghost = old ? ghostOf(old) : null;
      const svg = paint(byView.get(stack[stack.length - 1].id));
      if (prevView) { scale = prevView.scale; applyScale(); vp.scrollLeft = prevView.left; vp.scrollTop = prevView.top; } else { fit(); vp.scrollLeft = 0; vp.scrollTop = 0; }
      if (!ghost) return;
      const done = () => { ghost.remove(); svg.style.transform = ''; svg.style.opacity = ''; animating = null; };
      if (reduce || !origin) {
        animating = [ghost.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140, fill: 'forwards' }), svg.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140 })];
        animating[0].onfinish = done;
        return;
      }
      // 노드 자리를 중심으로: 들어갈 때는 바깥이 커지며 사라지고 안이 그 자리에서 커진다. 나올 때는 반대.
      const ox = origin.x + origin.w / 2, oy = origin.y + origin.h / 2;
      const sOut = Math.max(2.2, Math.min(5, vp.clientWidth / Math.max(origin.w, 1) * 0.6));
      const sIn = Math.max(0.12, Math.min(0.5, origin.w / Math.max(natural.w * scale, 1) * 1.6));
      const gx = ox - vp.scrollLeft + (prevView ? 0 : 0), gy = oy - vp.scrollTop;
      ghost.style.transformOrigin = `${gx}px ${gy}px`;
      const svgRect = svg.getBoundingClientRect(), vpRect = vp.getBoundingClientRect();
      const sx = ox - (svgRect.left - vpRect.left + vp.scrollLeft), sy = oy - (svgRect.top - vpRect.top + vp.scrollTop);
      svg.style.transformOrigin = `${sx}px ${sy}px`;
      const ease = 'cubic-bezier(.2,.8,.2,1)';
      if (direction === 'in') {
        animating = [
          ghost.animate([{ transform: 'scale(1)', opacity: 1 }, { transform: `scale(${sOut})`, opacity: 0 }], { duration: 360, easing: ease, fill: 'forwards' }),
          svg.animate([{ transform: `scale(${sIn})`, opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], { duration: 380, easing: ease }),
        ];
      } else {
        animating = [
          ghost.animate([{ transform: 'scale(1)', opacity: 1 }, { transform: `scale(${sIn})`, opacity: 0 }], { duration: 320, easing: ease, fill: 'forwards' }),
          svg.animate([{ transform: `scale(${sOut})`, opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], { duration: 380, easing: ease }),
        ];
      }
      animating[1].onfinish = done;
    }
    function openTab(id) {
      if (stack.length === 1 && stack[0].id === id) return;
      stack = [{ id }];
      save(false);
      transition('swap', null, null);
    }
    function drill(id, fromEl) {
      const origin = rectIn(fromEl);
      stack[stack.length - 1].view = { scale, left: vp.scrollLeft, top: vp.scrollTop };
      stack.push({ id, origin });
      save(false);
      transition('in', origin, null);
    }
    function popTo(n) {
      if (n >= stack.length) return;
      const leaving = stack[n];
      stack = stack.slice(0, n);
      transition('out', leaving.origin, stack[stack.length - 1].view);
    }
    function goBack() { if (stack.length < 2) return; if (history.state && history.state.dk && history.state.dk.length === stack.length) history.back(); else { popTo(stack.length - 1); save(true); } }
    function goBackTo(i) { const n = stack.length - 1 - i; if (history.state && history.state.dk && history.state.dk.length === stack.length) history.go(-n); else { popTo(i + 1); save(true); } }
    window.addEventListener('popstate', (ev) => {
      const next = ev.state && ev.state.dk;
      if (!next) return;
      if (next.length < stack.length && next.every((s, i) => s.id === stack[i].id)) { popTo(next.length); return; }
      stack = next.map((s) => ({ ...s }));
      transition(next.length > 1 ? 'in' : 'swap', next.length > 1 ? next[next.length - 1].origin : null, null);
    });
    stage.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && stack.length > 1) { ev.preventDefault(); goBack(); } });
    // 확대: 기준점(포인터 또는 화면 가운데) 아래의 내용이 제자리에 머물도록 스크롤을 함께 옮긴다
    function zoomTo(next, ax = vp.clientWidth / 2, ay = vp.clientHeight / 2) {
      next = Math.min(2, Math.max(0.4, next));
      if (Math.abs(next - scale) < 0.001) return;
      const px = (vp.scrollLeft + ax) / scale, py = (vp.scrollTop + ay) / scale;
      scale = next;
      applyScale();
      vp.scrollLeft = px * scale - ax;
      vp.scrollTop = py * scale - ay;
    }
    $('.dk-zoom [data-z="out"]').addEventListener('click', () => zoomTo(scale / 1.12));
    $('.dk-zoom [data-z="in"]').addEventListener('click', () => zoomTo(scale * 1.12));
    $('.dk-zoom [data-z="fit"]').addEventListener('click', fit);
    // 휠: ⌘/Ctrl(트랙패드 핀치 포함)일 때만 확대하고 기본 동작을 막는다.
    // 그 밖의 세로 휠은 막지 않아 페이지가 그대로 스크롤된다. 가로가 더 큰 스와이프만 그림을 옆으로 옮긴다.
    vp.addEventListener('wheel', (ev) => {
      const unit = ev.deltaMode === 1 ? 16 : ev.deltaMode === 2 ? 400 : 1;
      if (ev.ctrlKey || ev.metaKey) {
        ev.preventDefault();
        const dy = Math.max(-40, Math.min(40, ev.deltaY * unit));
        const r = vp.getBoundingClientRect();
        zoomTo(scale * Math.exp(-dy * 0.0025), ev.clientX - r.left, ev.clientY - r.top);
        return;
      }
      const dx = (ev.shiftKey && !ev.deltaX ? ev.deltaY : ev.deltaX) * unit;
      const canX = vp.scrollWidth > vp.clientWidth + 1;
      if (canX && Math.abs(dx) > Math.abs(ev.shiftKey ? 0 : ev.deltaY * unit)) {
        const before = vp.scrollLeft;
        vp.scrollLeft += dx;
        if (vp.scrollLeft !== before) ev.preventDefault();
      }
    }, { passive: false });
    // 끌기: 마우스·펜은 모든 방향, 터치는 가로만 그림을 옮긴다(세로 터치는 touch-action으로 페이지가 스크롤).
    let drag = null, dragged = false;
    vp.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || ev.target.closest('.dk-depth, .dk-zoom')) return;
      drag = { id: ev.pointerId, type: ev.pointerType, x: ev.clientX, y: ev.clientY, l: vp.scrollLeft, t: vp.scrollTop };
      dragged = false;
    });
    window.addEventListener('pointermove', (ev) => {
      if (!drag || ev.pointerId !== drag.id) return;
      const mx = ev.clientX - drag.x, my = ev.clientY - drag.y;
      if (!dragged && Math.hypot(mx, my) < 4) return;
      if (!dragged) { dragged = true; vp.classList.add('dk-dragging'); }
      vp.scrollLeft = drag.l - mx;
      if (drag.type !== 'touch') vp.scrollTop = drag.t - my;
    });
    // 끌기 직후 이어지는 click만 무시하고, 그 뒤에는 바로 풀어 다음 클릭을 막지 않는다
    const endDrag = () => { drag = null; vp.classList.remove('dk-dragging'); if (dragged) setTimeout(() => { dragged = false; }, 0); };
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
    // 끌고 난 뒤의 클릭은 카드 열기로 보지 않는다
    vp.addEventListener('click', (ev) => { if (dragged) { ev.stopPropagation(); ev.preventDefault(); dragged = false; } }, true);
    // 화살표 키로 그림 이동(그림 영역에 포커스가 있을 때만)
    vp.addEventListener('keydown', (ev) => {
      const step = ev.shiftKey ? 160 : 48;
      const m = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[ev.key];
      if (!m || ev.target !== vp) return;
      const l = vp.scrollLeft, t = vp.scrollTop;
      vp.scrollLeft += m[0]; vp.scrollTop += m[1];
      if (vp.scrollLeft !== l || vp.scrollTop !== t) ev.preventDefault();
    });
    let rt; window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(fit, 120); });
    const initial = (history.state && history.state.dk) || location.hash.slice(1).split('/').filter((id) => byView.has(id)).map((id) => ({ id }));
    stack = initial.length ? initial : [{ id: (views.find((v) => v.nav !== false) || views[0]).id }];
    save(true);
    paint(byView.get(stack[stack.length - 1].id));
    fit();
  }

  if (params.get('export')) mountExport(params.get('export'));
  else if (params.get('lint') === 'all') mountLint();
  else mountApp();
})();
