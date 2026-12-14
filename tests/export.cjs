const fs = require("node:fs");
const vm = require("node:vm");
const assert = require("node:assert/strict");
const scope = vm.createContext({});
vm.runInContext(fs.readFileSync("ui/export.js", "utf8"), scope);
const { exportPlan, runQueue } = scope;

const path = "D:\\长三角环线\\行程.一.mp4";
const plan = exportPlan(120, 4930, path, 40, 2);
assert.deepEqual(Array.from(plan, ({lo, hi}) => [lo, hi]), [
  [120, 2520], [2520, 4920], [4920, 4930],
]);
assert.equal(plan[1].out, "D:\\长三角环线\\行程.一_002.mp4");
assert.equal(exportPlan(0, 4800, path, 40, 1).length, 2);
assert.equal(exportPlan(0, 4800, path, null, 1)[0].out, path);
assert.equal(exportPlan(0, 57598.518089, path, 40, 2).length, 24);
for (const [minutes, jobs] of [[0,1],[40,0],[40,1.5],[40,9]]) {
  assert.throws(() => exportPlan(0, 100, path, minutes, jobs));
}
(async () => {
  let active = 0, peak = 0;
  const seen = [];
  const completed = await runQueue(plan, 2, async (segment, i) => {
    seen.push(i);
    peak = Math.max(peak, ++active);
    await new Promise(resolve => setImmediate(resolve));
    active--;
    return true;
  }, () => false);
  assert.equal(completed, 3);
  assert.equal(peak, 2);
  assert.deepEqual(seen, [0,1,2]);
  let started = 0;
  await runQueue(plan, 1, async () => { started++; return false; }, () => started > 0);
  assert.equal(started, 1);
  await assert.rejects(runQueue(plan, 1, async () => { throw Error("full"); }, () => false), /full/);
  console.log("Export boundaries, names, concurrency, cancellation and errors OK");
})().catch(e => { console.error(e); process.exitCode = 1; });

const resumed = exportPlan(0, 50660.749746, path, 60, 2, 3);
assert.equal(resumed.length, 13);
assert.equal(resumed[0].number, 3);
assert.equal(resumed[0].lo, 7200);
assert.equal(resumed[0].out, "D:\\长三角环线\\行程.一_003.mp4");
assert.equal(resumed.at(-1).hi, 50660.749746);
assert.throws(() => exportPlan(0, 7200, path, 60, 2, 3));
