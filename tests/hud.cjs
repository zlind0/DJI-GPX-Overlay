const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const hud = vm.createContext({});
vm.runInContext(fs.readFileSync("ui/hud.js", "utf8"), hud);
const points = [
  [-223, 117.994555, 29.35193, 5.59, 0],
  [38, 117.997637, 29.351029, 17.51, 0],
  [42, 117.998477, 29.350809, 17.26, 0],
];
assert.equal(hud.position(points, 0), null);
assert.equal(hud.position(points, 37.99), null);
assert.equal(hud.position(points, 38).v, 17.51 * 3.6);
assert.ok(Math.abs(hud.position(points, 40).v - 62.586) < 1e-6);
const segmentBreak = [
  [0, 0, 0, -1, 0],
  [10, 0.001, 0, -1, 1],
];
assert.equal(hud.position(segmentBreak, 5), null);
segmentBreak[1][4] = 0;
assert.ok(Math.abs(hud.position(segmentBreak, 5).v - 40.03) < 0.01);
const nearby = hud.roadIndex([
  ["primary", "G237", points.slice(1).map((p) => p.slice(1, 3))],
]);
assert.equal(nearby(hud.position(points, 40)).size, 1);
assert.equal(nearby({ x: 0, y: 0 }).size, 0);
console.log("GPS gaps, speed interpolation and road index OK");
const matched = [
  [0, 0, 0, 10, 1, "A", false],
  [15, 0.002, 0.002, 12, 1, "B", false],
  [30, 0.004, 0, 11, 1, "B", false],
];
assert.equal(hud.position(matched, 15).road, "B");
assert.equal(hud.position(matched, 7.5).y, 0.001);
matched[0][6] = true;
assert.equal(hud.position(matched, 7.5).v, null);
assert.equal(hud.position(matched, 7.5).estimated, true);

const sign = (code, kind, region) => hud.routeSigns(code, kind, region)[0];
assert.equal(sign("G237", "trunk").express, false);
assert.equal(sign("S101", "primary").national, false);
assert.equal(sign("S101", "primary").express, false);
assert.equal(sign("G56", "motorway").header, "国家高速");
assert.equal(sign("S12", "motorway", "皖").header, "皖高速");
assert.equal(sign("S 36", "motorway", "赣").header, "赣高速");
assert.equal(hud.routeSigns("G237;S101;G237", "primary").length, 2);
assert.equal(hud.routeSigns("X721", "secondary").length, 0);

const atlas = hud.roadIndex(
  [
    [
      "trunk",
      "G237",
      [
        [-0.01, 0],
        [0.01, 0],
      ],
      "G237",
      "赣",
    ],
    [
      "motorway",
      "S12",
      [
        [0.039, -0.012],
        [0.039, 0.012],
      ],
      "S12",
      "赣",
    ],
  ],
  [["town", "江湾镇", 0, 0]],
);
const maps = [[], []];
let panel;
const context = new Proxy(
  {
    translate(x) {
      panel = x < 300 ? 0 : 1;
    },
    restore() {
      panel = null;
    },
    fillText(s) {
      if (panel !== null) maps[panel].push(s);
    },
  },
  { get: (obj, k) => obj[k] || (() => {}) },
);
hud.drawHUD(
  context,
  [
    [0, 0, 0, 5, 1, "G237"],
    [30, 0, 0, 5, 1, "G237"],
  ],
  atlas,
  [0],
  [],
  0,
  10,
);
for (const labels of maps) {
  assert.ok(labels.includes("江湾镇"));
  assert.equal(labels.filter((x) => x === "G237").length, 1);
}
assert.ok(maps[0].includes("100 m") && !maps[0].includes("S12"));
assert.ok(maps[1].includes("1 km") && maps[1].includes("S12"));
assert.ok(maps[1].includes("赣高速"));
console.log("Dual scales, place labels and Chinese route shields OK");
const motorway = hud.roadIndex([
  [
    "motorway",
    "G56",
    [
      [118, 29],
      [118.01, 29],
    ],
    "G56",
    "皖",
  ],
  [
    "motorway",
    "G56 杭瑞高速",
    [
      [118.01, 29],
      [118.02, 29],
    ],
    "G56",
    "皖",
  ],
]);
const current = motorway.current({ x: 118, y: 29, road: "G56" });
assert.equal(current.description, "杭瑞高速");
assert.equal(current.signs[0].header, "国家高速");
const gap = [
  [0, 118, 29, 20, 2, "G56", true, 20],
  [900, 118.2, 29, 22, 2, "G56"],
];
assert.equal(hud.position(gap, 450).v, 72);
assert.equal(hud.position(gap, 450).estimated, true);
gap[1][0] = 901;
assert.equal(hud.position(gap, 450), null);
console.log("Current road sign, name lookup and gap display OK");
const calls = [];
const ctxLayout = new Proxy(
  {
    translate(x, y) {
      if (y === 179) calls.push(["map", x, y]);
      if (y === 180) calls.push(["station", x - 8, y]);
    },
    rotate(angle) {
      calls.push(["rotation", angle]);
    },
    measureText(s) {
      return { width: s.length * 14 };
    },
    fillText(s, x, y) {
      calls.push([s, x, y]);
    },
  },
  { get: (obj, k) => obj[k] || (() => {}) },
);
hud.drawHUD(
  ctxLayout,
  [
    [0, 118, 29, 20, 1, "G56"],
    [5, 118.01, 29, 20, 1, "G56"],
  ],
  motorway,
  [],
  [
    { t: 0, name: "起" },
    { t: 3, name: "终" },
  ],
  0,
  1,
  "maps",
);
assert.deepEqual(
  calls.filter((c) => c[0] === "map").map((c) => c[1]),
  [162, 1438],
);
assert.ok(
  !calls.some(
    ([key]) => key === "km/h" || String(key).includes("OpenStreetMap"),
  ),
);
const xOf = (s) => calls.find((c) => c[0] === s)[1];
const stations = calls.filter(([key]) => key === "station");
assert.equal((stations[0][1] + stations[1][1]) / 2, 800);
assert.equal(calls.filter(([key, angle]) => key === "rotation" && angle === -Math.PI/4).length, 2);
assert.ok(!calls.some(([key]) => /当前道路|推算/.test(key)));
assert.equal(xOf("杭瑞高速") - (56 + 14 + 56) / 2 + 56, 800);
for (const [gap, level] of [[19.99, 3], [20, 2], [119.99, 2], [120, 1], [901, 1]])
  assert.equal(hud.signalLevel([0, gap], 1), level);
assert.equal(hud.signalLevel([0, 5, 125], 5), 1);
assert.equal(hud.signalLevel([0, 5, 125], 125), 1);
assert.equal(hud.signalLevel([0, 5], 6), 0);
assert.equal(hud.signalLevel([], null), 0);
console.log("Split layout centered without speedometer or map credits");
