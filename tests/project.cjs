const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");

// Run the real editor handlers with native file dialogs replaced by selections.
const elems = new Map();
function el(id) {
  if (!elems.has(id))
    elems.set(id, {
      replaceChildren() {},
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
const scope = vm.createContext({
  window: { __TAURI__: { core: { invoke } }, addEventListener() {} },
  document: { getElementById: el, querySelector: el },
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
  console.log("Project save, cancel, save as, new and view restoration OK");
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
