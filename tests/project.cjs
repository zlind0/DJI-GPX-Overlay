const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");

// Run the real editor handlers with native file dialogs replaced by selections.
const elems = new Map();
function el(id) {
  if (!elems.has(id))
    elems.set(id, {
      children: [],
      style: { setProperty() {} },
      classList: { toggle() {} },
      replaceChildren() { this.children = []; },
      append(...children) { this.children.push(...children); },
      click() { if (!this.disabled) return this.onclick(); },
      getBoundingClientRect() {
        return {};
      },
      querySelector() {
        return this;
      },
      getContext() {},
      showModal() {
        throw Error(el("error").textContent);
      },
    });
  return elems.get(id);
}
const writes = [];
let nextSave, opened;
async function invoke(cmd, { kind, data }) {
  if (cmd === "player" || cmd === "compute" || kind === "maps") return [];
  if (kind === "open") return structuredClone(opened);
  if (kind === "saveAs" || kind === "save") {
    writes.push([kind, data.path, data.project.view]);
    return kind === "saveAs" || !data.path ? nextSave : data.path;
  }
  throw Error(cmd);
}
let keydown;
const scope = vm.createContext({
  window: { __TAURI__: { core: { invoke } }, addEventListener(name, fn) { if (name === "keydown") keydown = fn; } },
  document: {
    getElementById: el,
    querySelector: (s) => s === "dialog[open]" ? null : el(s),
    createElement: () => el(Symbol()),
  },
  ResizeObserver: class {
    observe() {}
  },
  console,
});
for (const src of ["hud", "app"])
  vm.runInContext(fs.readFileSync("ui/" + src + ".js", "utf8"), scope);
(async () => {
  await new Promise((resolve) => setImmediate(resolve));
  const legacy = { version: 1, gpx: "", stops: [], expr: "v", clips: [] };
  opened = { path: "/a.road", project: legacy };
  await el("open").onclick();
  assert.equal(el("view").value, "full");
  el("view").value = "maps";
  el("view").onchange();
  await el("save").onclick();
  nextSave = null;
  await el("saveAs").onclick();
  assert.equal(el("projectName").textContent, "a.road");
  nextSave = "/b.road";
  await el("saveAs").onclick();
  await el("save").onclick();
  await el("fresh").onclick();
  await el("save").onclick();
  assert.deepEqual(writes, [
    ["save", "/a.road", "maps"],
    ["saveAs", "/a.road", "maps"],
    ["saveAs", "/a.road", "maps"],
    ["save", "/b.road", "maps"],
    ["save", null, "full"],
  ]);
  opened = { path: "/a.road", project: { ...legacy, view: "maps" } };
  await el("open").onclick();
  assert.equal(el("view").value, "maps");
  assert.equal(el("undo").disabled, true);
  const run = (source) => vm.runInContext(source, scope);
  run("paint = () => ''; project.clips = [0,1].map(i => ({path:'clip'+i, a:0, b:40, duration:40, w:16, h:9, start:null})); refresh()");
  const key = (key, extra = {}) => keydown({
    key, code: key, target: { matches: () => false }, preventDefault() {}, ...extra,
  });
  el("back30").click();
  assert.equal(run("time"), 0);
  el("forward5").click();
  key("Space");
  key("Space", {repeat:true});
  assert.equal(run("playing"), true);
  key("ArrowRight", {shiftKey:true});
  key("ArrowRight");
  assert.equal(run("time"), 40);
  assert.equal(run("index"), 1);
  assert.equal(run("playing"), true);
  key("ArrowLeft", {target:{matches:()=>true}});
  assert.equal(run("time"), 40);
  key("Space");
  key("ArrowLeft");
  assert.equal(run("playing"), false);
  assert.equal(run("time"), 35);
  await el("split").click();
  assert.equal(run("project.clips.length"), 3);
  el("city").value = "测试站";
  await el("mark").click();
  assert.equal(run("project.stops.length"), 1);
  await el("undo").click();
  assert.equal(run("project.stops.length"), 0);
  key("z", {ctrlKey:true});
  assert.equal(run("project.clips.length"), 2);
  assert.equal(run("time"), 35);
  assert.equal(el("undo").disabled, true);
  console.log("Project actions, playback shortcuts, cross-clip jumps and undo OK");
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
