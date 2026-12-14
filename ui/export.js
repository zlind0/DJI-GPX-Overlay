// All ranges are absolute project times. Only the encoder starts at zero.
function exportPlan(lo, hi, path, minutes, parallel, start = 1) {
  if (!(lo >= 0 && hi > lo && Number.isFinite(hi))) throw Error("导出范围无效");
  if (minutes === null) return [{lo, hi, out: path}];
  const seconds = minutes * 60;
  if (!Number.isFinite(seconds) || seconds < 1) throw Error("每段时长不能少于 1 秒");
  if (!Number.isInteger(parallel) || parallel < 1 || parallel > 8)
    throw Error("并行数量应为 1 到 8 的整数");
  const count = Math.max(1, Math.ceil((hi - lo - 1e-7) / seconds));
  if (count > 10000) throw Error("分段过多，请增加每段时长");
  if (!Number.isInteger(start) || start < 1 || start > count)
    throw Error("起始段号应为 1 到 " + count + " 的整数");
  const ext = path.match(/\.[^./\\]+$/)?.[0] || "";
  const stem = path.slice(0, path.length - ext.length);
  const digits = Math.max(3, String(count).length);
  return Array.from({length: count}, (_, i) => ({
    number: i + 1,
    lo: lo + i * seconds,
    hi: i + 1 === count ? hi : lo + (i + 1) * seconds,
    out: stem + "_" + String(i + 1).padStart(digits, "0") + (ext || ".mp4"),
  })).slice(start - 1);
}

async function runQueue(plan, parallel, render, stopped) {
  let next = 0, completed = 0, failure;
  async function worker() {
    while (!failure && !stopped() && next < plan.length) {
      const index = next++;
      try {
        if (await render(plan[index], index)) completed++;
      } catch (error) {
        failure ??= Error("第 " + (plan[index].number ?? index + 1) + " 段导出失败：" + error);
      }
    }
  }
  await Promise.all(Array.from({length: Math.min(parallel, plan.length)}, worker));
  if (failure) throw failure;
  return completed;
}
