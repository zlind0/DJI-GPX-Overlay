const routePink = "#ffb3ce",
  stationBlue = "#9edcff",
  mint = "#5cf3c7",
  white = "#f3f8ff",
  gray = "#a3b5c8",
  panel = "rgba(34, 48, 63, 0.38)";
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const valid = (a, b) =>
  a &&
  b &&
  a[4] === b[4] &&
  b[0] > a[0] &&
  (b[0] - a[0] <= 120 || (a[6] === true && b[0] - a[0] <= 900));
function position(points, t) {
  let l = 0,
    r = points.length;
  while (l < r) {
    const m = (l + r) >> 1;
    if (points[m][0] <= t) l = m + 1;
    else r = m;
  }
  let a = points[l - 1],
    b = points[l];
  if (!valid(a, b)) {
    if (!a || t !== a[0]) return null;
    if (!valid(points[l - 2], a))
      return { x: a[1], y: a[2], v: a[3] < 0 ? null : a[3] * 3.6 };
    b = a;
    a = points[l - 2];
  }
  const dt = b[0] - a[0],
    u = (t - a[0]) / dt,
    dx = b[1] - a[1],
    dy = b[2] - a[2];
  const avg =
    (Math.hypot(dx * Math.cos((a[2] * Math.PI) / 180), dy) * 111195) / dt;
  const v = (a[3] < 0 ? avg : a[3]) * (1 - u) + (b[3] < 0 ? avg : b[3]) * u;
  return {
    x: a[1] + dx * u,
    y: a[2] + dy * u,
    v: a[6] ? (a[7] == null ? null : a[7] * 3.6) : v * 3.6,
    road: a[5],
    estimated: a[6],
  };
}
// Split long ways into small chunks and look up nearby ones by geographic cell.
function roadIndex(ways, places = []) {
  const cells = new Map(),
    routeInfo = new Map();
  for (const [kind, title, path, ref, province] of ways) {
    const signs = routeSigns(ref ?? title, kind, province);
    for (const sign of signs) {
      if (!routeInfo.has(sign.code)) routeInfo.set(sign.code, []);
      const name =
        ref && title.startsWith(ref) ? title.slice(ref.length).trim() : "";
      if (path.length)
        routeInfo
          .get(sign.code)
          .push({ sign, name, xy: path[Math.floor(path.length / 2)] });
    }
    for (let i = 0; i < path.length - 1; i += 24) {
      const coords = path.slice(i, i + 25);
      const xs = coords.map((p) => Math.floor(p[0] * 40)),
        ys = coords.map((p) => Math.floor(p[1] * 40));
      const chunk = [kind, coords, signs];
      for (let x = Math.min(...xs); x <= Math.max(...xs); x++) {
        for (let y = Math.min(...ys); y <= Math.max(...ys); y++) {
          const key = x + "," + y;
          if (!cells.has(key)) cells.set(key, []);
          cells.get(key).push(chunk);
        }
      }
    }
  }
  const query = (pos, mpp = 3) => {
    const nearby = new Set();
    const x = Math.floor(pos.x * 40),
      y = Math.floor(pos.y * 40);
    const rx = Math.ceil(
      (162 * mpp * 40) / (111195 * Math.cos((pos.y * Math.PI) / 180)),
    );
    const ry = Math.ceil((121 * mpp * 40) / 111195);
    for (let i = x - rx; i <= x + rx; i++)
      for (let j = y - ry; j <= y + ry; j++) {
        for (const way of cells.get(i + "," + j) || []) nearby.add(way);
      }
    return nearby;
  };
  query.places = [...places].sort(
    (a, b) => placeOrder.indexOf(a[0]) - placeOrder.indexOf(b[0]),
  );
  query.current = (pos) => {
    const title = pos?.road || "";
    const [ref, ...text] = title.split(/\s+/);
    const signs = routeSigns(ref, "");
    const names = [];
    for (let i = 0; i < signs.length; i++) {
      const code = signs[i].code;
      let nearest = Infinity,
        nearestName = Infinity;
      let name = "";
      for (const entry of routeInfo.get(code) || []) {
        const d = Math.hypot(
          (entry.xy[0] - pos.x) * Math.cos((pos.y * Math.PI) / 180),
          entry.xy[1] - pos.y,
        );
        if (d < nearest) {
          nearest = d;
          signs[i] = entry.sign;
        }
        if (
          d < nearestName &&
          d < 0.3 &&
          entry.name &&
          (!entry.sign.express || /高速/.test(entry.name))
        ) {
          nearestName = d;
          name = entry.name;
        }
      }
      if (name && !names.includes(name)) names.push(name);
    }
    return {
      signs,
      description: signs.length ? text.join(" ") || names.join(" / ") : title,
    };
  };
  return query;
}
// Domestic route numbers can be shared by several roads on the same way.
function routeSigns(ref, kind, province = "") {
  const refs =
    String(ref)
      .toUpperCase()
      .match(/[GS]\s*\d{1,4}[A-Z]?(?![A-Z0-9])/g) || [];
  return [...new Set(refs.map((s) => s.replace(/\s/g, "")))].map((code) => {
    const national = code[0] === "G";
    const digits = code.match(/\d+/)[0].length;
    const express = kind.startsWith("motorway") || digits !== 3;
    return {
      code,
      national,
      express,
      header: express
        ? national
          ? "国家高速"
          : (province || "省") + "高速"
        : "",
    };
  });
}
const placeOrder = [
  "city",
  "county",
  "town",
  "suburb",
  "village",
  "neighbourhood",
  "hamlet",
];
function drawRouteSign(sign, x, y, box, label) {
  const { code, national, express, header } = sign;
  const w = signWidth(sign),
    h = express ? 39 : 25;
  const accent = national ? "#c91c2e" : "#ffda38",
    ink = national ? "#fff" : "#141712";
  const top = y - h / 2;
  box(x - w / 2 - 1, top - 1, w + 2, h + 2, 5, "#0a162593");
  box(x - w / 2, top, w, h, 4, express ? "#fff" : ink);
  box(
    x - w / 2 + 1.5,
    top + 1.5,
    w - 3,
    h - 3,
    3,
    express ? "#007044" : accent,
  );
  if (express) {
    box(x - w / 2 + 1.5, top + 1.5, w - 3, 14, 2, accent);
    label(header, x, top + 12.5, 11, ink, "center", w - 6);
  }
  const base = top + h - 6;
  if (express && /^G\d{4}$/.test(code)) {
    label(code.slice(0, 3), x - 8, base, 17, "#fff");
    label(code.slice(3), x + 16, base + 2, 12, "#fff");
  } else label(code, x, base, 17, express ? "#fff" : ink, "center", w - 6);
}
function signWidth(sign) {
  return Math.max(sign.express ? 56 : 50, sign.code.length * 10 + 8);
}

// Stroke a connected section once. Round corners by at most two pixels
// so short segments blend without cutting across switchbacks.
function traceRoute(ctx, points, project, stamp, overview) {
  let path = [];
  function stroke() {
    if (path.length < 2) return;
    ctx.beginPath();
    ctx.moveTo(...path[0]);
    for (let i = 1; i < path.length - 1; i++) {
      const [x, y] = path[i],
        prev = path[i - 1],
        next = path[i + 1];
      const toward = ([a, b]) => {
        const fraction = Math.min(0.5, 2 / (Math.hypot(a - x, b - y) || 1));
        return [x + (a - x) * fraction, y + (b - y) * fraction];
      };
      ctx.lineTo(...toward(prev));
      ctx.quadraticCurveTo(x, y, ...toward(next));
    }
    ctx.lineTo(...path[path.length - 1]);
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.lineWidth = overview ? 4.8 : 6;
    ctx.strokeStyle = "#54253e";
    ctx.stroke();
    ctx.lineWidth = overview ? 3 : 4;
    ctx.strokeStyle = routePink;
    ctx.stroke();
  }
  const span = overview ? 1200 : 900;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i];
    if (b[0] < stamp - span) continue;
    if (a[0] > stamp + span) break;
    if (a[5] == null || !valid(a, b)) {
      stroke();
      path = [];
      continue;
    }
    if (!path.length) path.push(project([a[1], a[2]]));
    const xy = project([b[1], b[2]]);
    const last = path[path.length - 1];
    if (Math.hypot(xy[0] - last[0], xy[1] - last[1]) > 0.15) path.push(xy);
  }
  stroke();
}

// Coordinates are local to a 324 x 242 panel. Both maps use the same
// position, route and road data but lay out their labels independently.
function drawMap(
  ctx,
  points,
  roads,
  pos,
  stamp,
  left,
  mpp,
  { box, line, label, dot },
) {
  const overview = mpp === 30;
  ctx.save();
  ctx.translate(left + 162, 179);
  ctx.beginPath();
  ctx.rect(-162, -121, 324, 242);
  ctx.clip();
  if (!pos) {
    label("无有效 GPX 定位", 0, 4, 19, gray);
    ctx.restore();
    return;
  }
  const lonScale = Math.cos((pos.y * Math.PI) / 180) * 111195;
  const project = ([x, y]) => [
    ((x - pos.x) * lonScale) / mpp,
    ((pos.y - y) * 111195) / mpp,
  ];
  const occupied = [
    [-21, -21, 21, 21],
    [43, 91, 162, 121],
    [108, -121, 162, -84],
  ];
  function reserve(x, y, w, h) {
    const a = x - w / 2,
      b = y - h / 2,
      c = x + w / 2,
      d = y + h / 2;
    if (a < -154 || b < -111 || c > 154 || d > 111) return false;
    if (
      occupied.some(
        ([l, t, r, u]) => a < r + 4 && c > l - 4 && b < u + 4 && d > t - 4,
      )
    )
      return false;
    occupied.push([a, b, c, d]);
    return true;
  }
  const routes = new Map();
  const paths = [];
  for (const [kind, coords, signs] of roads(pos, mpp)) {
    const path = coords.map(project);
    if (
      path.every(([x]) => x < -165) ||
      path.every(([x]) => x > 165) ||
      path.every(([, y]) => y < -124) ||
      path.every(([, y]) => y > 124)
    )
      continue;
    const major = /motorway|trunk|primary|secondary/.test(kind);
    const level = kind.startsWith("motorway") ? 2 : major ? 1 : 0;
    paths.push({ path, level });
    if (!signs.length) continue;
    for (let i = 1; i < path.length; i++) {
      const [ax, ay] = path[i - 1],
        [bx, by] = path[i];
      if (
        Math.min(ax, bx) > 162 ||
        Math.max(ax, bx) < -162 ||
        Math.min(ay, by) > 121 ||
        Math.max(ay, by) < -121
      )
        continue;
      const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / 18));
      for (let j = 0; j <= n; j++) {
        const x = ax + ((bx - ax) * j) / n,
          y = ay + ((by - ay) * j) / n;
        if (Math.abs(x) > 162 || Math.abs(y) > 121) continue;
        for (const sign of signs) {
          if (!routes.has(sign.code))
            routes.set(sign.code, { sign, candidates: [] });
          // Prefer one side of the vehicle, avoiding frame-to-frame flips.
          const score = Math.abs(Math.hypot(x, y) - 94) - x * 0.36 + y * 0.18;
          routes.get(sign.code).candidates.push({ x, y, score });
        }
      }
    }
  }
  for (const { path, level } of paths.sort((a, b) => a.level - b.level)) {
    line(
      path,
      ["#536779", "#d9b37b", "#ed9362"][level],
      (overview ? [1.1, 2.5, 3.5] : [2, 4, 5])[level],
    );
  }
  traceRoute(ctx, points, project, stamp, overview);
  // Place one shield per visible route. Try actual road positions first,
  // then a short leader for roads that just graze the viewport.
  const priority = (s) =>
    pos.road?.split(" ")[0]?.split(";").includes(s.code)
      ? 0
      : s.express
        ? 1
        : 2;
  for (const { sign, candidates } of [...routes.values()].sort(
    (a, b) => priority(a.sign) - priority(b.sign),
  )) {
    candidates.sort((a, b) => a.score - b.score);
    const w = signWidth(sign),
      h = sign.express ? 39 : 25;
    let anchor = candidates.find((p) => reserve(p.x, p.y, w, h));
    if (!anchor) {
      outer: for (const p of candidates) {
        for (const [dx, dy] of [
          [0, 0],
          [w * 0.7, 0],
          [-w * 0.7, 0],
          [0, h + 15],
          [0, -h - 15],
          [w, 0],
          [-w, 0],
        ]) {
          const x = clamp(p.x + dx, -151 + w / 2, 151 - w / 2),
            y = clamp(p.y + dy, -109 + h / 2, 86 - h / 2);
          if (reserve(x, y, w, h)) {
            line(
              [
                [p.x, p.y],
                [x, y],
              ],
              white,
              1.5,
            );
            anchor = { x, y };
            break outer;
          }
        }
      }
    }
    if (anchor) drawRouteSign(sign, anchor.x, anchor.y, box, label);
  }
  const names = new Set();
  for (const [type, name, lon, lat] of roads.places) {
    const [x, y] = project([lon, lat]);
    if (Math.abs(x) > 158 || Math.abs(y) > 117 || names.has(name)) continue;
    const major = placeOrder.indexOf(type) <= 2;
    if (overview && !major && names.size >= 9) break;
    const size = major ? 18 : overview ? 13 : 16,
      w = Math.min(126, name.length * size + 4);
    const dx = clamp(x, -151 + w / 2, 151 - w / 2);
    const options = [
      [dx, y - 14],
      [dx, y + 16],
      [x + w / 2 + 8, y],
      [x - w / 2 - 8, y],
    ];
    if (major)
      options.push(
        [dx, y - 38],
        [dx, y + 38],
        [x + w / 2 + 30, y],
        [x - w / 2 - 30, y],
      );
    const center = options.find(([cx, cy]) => reserve(cx, cy, w, size + 2));
    if (!center) continue;
    names.add(name);
    if (Math.hypot(x, y) > 19)
      dot(x, y, major ? 3 : 2, major ? "#ffdfab" : white);
    const [cx, cy] = center;
    ctx.font = "600 " + size + "px -apple-system,sans-serif";
    ctx.textAlign = "center";
    ctx.lineWidth = 4;
    ctx.strokeStyle = "#0a1729";
    ctx.strokeText(name, cx, cy + size * 0.35, w);
    label(
      name,
      cx,
      cy + size * 0.35,
      size,
      major ? "#ffdfab" : white,
      "center",
      w,
    );
  }
  dot(0, 0, 11, white);
  dot(0, 0, 7, "#087f76");
  label("N ↑", 130, -92, 15);
  if (left === 1276) ctx.translate(-48, 0);
  box(44, 94, 118, 27, [8, 0, 0, 0], "#081422dc");
  line(
    [
      [56, 103],
      [56, 109],
      [89.33, 109],
      [89.33, 103],
    ],
    white,
    1.5,
  );
  label(overview ? "1 km" : "100 m", 118, 112, 13);
  ctx.restore();
}

// Use GPX timestamps because road matching inserts intermediate vertices.
function signalLevel(times, stamp) {
  if (stamp == null || times.length < 2 || stamp < times[0] || stamp > times[times.length - 1])
    return 0;
  let lo = 0, hi = times.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (times[mid] <= stamp) lo = mid + 1;
    else hi = mid;
  }
  const gap = times[lo] - times[lo - 1];
  return gap >= 120 ? 1 : gap >= 20 ? 2 : 3;
}

function drawHUD(ctx, points, roads, lookup, stops, t, stamp, view = "full", sampleTimes = []) {
  const split = view === "maps";
  const pos = stamp == null ? null : position(points, stamp);
  ctx.clearRect(0, 0, 1600, 300);
  function box(x, y, w, h, r, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
  }
  function line(coords, color, width) {
    ctx.beginPath();
    for (const [x, y] of coords) ctx.lineTo(x, y);
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke();
  }
  function label(s, x, y, size, color = white, align = "center", width = 500) {
    ctx.font = "600 " + size + "px -apple-system, sans-serif";
    ctx.textAlign = align;
    ctx.fillStyle = color;
    ctx.fillText(s, x, y, width);
  }
  function dot(x, y, r, color) {
    box(x - r, y - r, r * 2, r * 2, r, color);
  }
  const tools = { box, line, label, dot };
  function mapPanel(left, width, radii, paint) {
    ctx.save();
    box(left, 58, width, 242, radii, panel);
    ctx.clip();
    paint();
    ctx.restore();
  }
  if (split) {
    mapPanel(0, 324, [0, 22, 0, 0], () =>
      drawMap(ctx, points, roads, pos, stamp, 0, 3, tools),
    );
    mapPanel(1276, 324, [22, 0, 0, 0], () =>
      drawMap(ctx, points, roads, pos, stamp, 1276, 30, tools),
    );
  } else {
    mapPanel(0, 648, [0, 22, 0, 0], () => {
      drawMap(ctx, points, roads, pos, stamp, 0, 3, tools);
      drawMap(ctx, points, roads, pos, stamp, 324, 30, tools);
      line(
        [
          [324, 58],
          [324, 300],
        ],
        "#ffffff35",
        1,
      );
    });
  }

  const { signs, description } = roads.current(pos);
  const detail =
    description ||
    (signs.length
      ? ""
      : !pos
        ? "暂无定位"
        : pos.road == null
          ? "未匹配道路"
          : "未命名道路");
  const name = [...signs.map((s) => s.code), detail].filter(Boolean).join(" ");
  ctx.save();
  ctx.shadowColor = "#000";
  ctx.shadowBlur = 4;
  ctx.shadowOffsetY = 1;
  function caption(s, x, y, size, color, align, width) {
    ctx.font = "600 " + size + "px -apple-system,sans-serif";
    ctx.textAlign = align;
    ctx.lineJoin = "round";
    ctx.lineWidth = 3;
    ctx.strokeStyle = "#000a";
    ctx.strokeText(s, x, y, width);
    label(s, x, y, size, color, align, width);
  }
  const roadY = stops.length ? 255 : 245;
  let left = 704, detailWidth;
  if (split) {
    ctx.font = "600 24px -apple-system,sans-serif";
    const badges = signs.reduce((width, sign) => width + signWidth(sign), 0);
    const spacing = 14 * Math.max(0, signs.length + Number(!!detail) - 1);
    detailWidth = Math.min(ctx.measureText(detail).width, 900 - badges - spacing);
    left = 800 - (spacing + badges + detailWidth) / 2;
  }
  for (const sign of signs) {
    const w = signWidth(sign);
    ctx.save();
    ctx.shadowColor = "transparent";
    drawRouteSign(sign, left + w / 2, roadY, box, label);
    ctx.restore();
    left += w + (split ? 14 : 12);
  }
  caption(
    detail,
    left,
    roadY + 8,
    24,
    white,
    "left",
    Math.max(1, split ? detailWidth : 1308 - left),
  );
  const next = stops.findIndex((s) => s.t > t);
  const count = 8;
  const first = clamp(
    (next < 0 ? stops.length : next) - count / 2,
    0,
    Math.max(0, stops.length - count),
  );
  const shown = stops.slice(first, first + count);
  const centerX = split ? 800 : 1008;
  const y = 194;
  const step = Math.min(100, (split ? 720 : 462) / Math.max(1, shown.length - 1));
  const origin = centerX - (step * (shown.length - 1)) / 2;
  // Reserve space to the right of the last stop for long station names.
  const angle = -Math.PI / 4;
  const rightEdge = split ? 1276 : 1327;
  const startX = Math.min(origin, rightEdge - 148 - step * (shown.length - 1));
  shown.forEach((s, i) => {
    if (!i) return;
    const x = startX + i * step;
    const prev = shown[i - 1].t;
    line([[x - step, y], [x, y]], "#62758b", 4);
    if (t >= prev) {
      const fraction = t >= s.t ? 1 : (t - prev) / (s.t - prev);
      line([[x - step, y], [x - step + step * fraction, y]], stationBlue, 4);
    }
  });
  shown.forEach((s, i) => {
    const x = startX + i * step;
    const color = s.t <= t ? stationBlue : gray;
    dot(x, y, 9, color);
    dot(x, y, 4, "#0d1c2b");
    ctx.save();
    ctx.translate(x + 8, y - 14);
    ctx.rotate(angle);
    caption(s.name, 0, 0, 20, color, "left", 184);
    ctx.restore();
  });
  ctx.restore();
  const level = signalLevel(sampleTimes, stamp);
  const active = [null, "#ff5252", "#ffda38", "#39e779"][level];
  box(1552, 260, 42, 34, 7, "#081422dc");
  for (let i = 0; i < 3; i++) {
    const height = 8 + 7 * i;
    box(1559 + i * 10, 288 - height, 8, height, 2, i < level ? active : "#596675");
  }
  if (split) return name;
  dot(1448, 153, 121, panel);
  function polar(v, r) {
    let a = ((135 + (270 * v) / 200) * Math.PI) / 180;
    return [1448 + Math.cos(a) * r, 153 + Math.sin(a) * r];
  }
  for (let i = 0; i <= 200; i += 5) {
    line(
      [polar(i, i % 20 ? 96 : 89), polar(i, 102)],
      i >= 160 ? "#ff9c70" : gray,
      i % 20 ? 2 : 4,
    );
    if (i % 40 === 0) label(i, ...polar(i, 75), 14);
  }
  const v =
    pos?.v == null ? null : lookup[clamp(Math.round(pos.v * 10), 0, 4000)];
  if (v != null)
    line([polar(Math.min(200, v), 41), polar(Math.min(200, v), 100)], mint, 5);
  label(v == null ? "—" : Math.round(v), 1448, 170, 54);
  label("km/h", 1448, 205, 19, mint);
  return name;
}
