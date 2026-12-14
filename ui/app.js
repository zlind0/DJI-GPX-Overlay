const $ = (id) => document.getElementById(id);
const { invoke } = window.__TAURI__.core;
const files = (kind, data = null) => invoke("files", { kind, data });
const compute = (op, data) => invoke("compute", { op, data });
const canvas = document.querySelector("canvas");
const ctx = canvas.getContext("2d");
const blank = () => ({
  version: 1,
  clips: [],
  gpx: "",
  stops: [],
  expr: "v",
  view: "full",
});
let project = blank(),
  projectPath = null,
  maps = [],
  points = [],
  sampleTimes = [],
  roads = roadIndex([]),
  lookup = [],
  index = 0,
  time = 0,
  busy = false,
  cancelled = false,
  encoding = false;
const clip = () => project.clips[index];
const duration = (c) => c.b - c.a;
const before = (i) =>
  project.clips.slice(0, i).reduce((s, c) => s + duration(c), 0);
const total = () => before(project.clips.length);
const file = (p) => p.split(/[\\/]/).pop();
const format = (t) =>
  [Math.floor(t / 3600), Math.floor(t / 60) % 60, Math.floor(t) % 60]
    .map((v) => String(v).padStart(2, "0"))
    .join(":") +
  "." +
  String(Math.floor(t * 100) % 100).padStart(2, "0");
function fail(e) {
  $("error").querySelector("pre").textContent = String(e);
  $("error").showModal();
}
async function task(fn) {
  if (busy) return;
  busy = true;
  try {
    await fn();
  } catch (e) {
    fail(e);
  } finally {
    busy = false;
  }
}
const click = (id, fn) => ($(id).onclick = () => task(fn));
function button(text, fn) {
  const b = document.createElement("button");
  b.textContent = text;
  b.onclick = () => task(fn);
  return b;
}
function validate(c) {
  if (!(c.a >= 0 && c.b <= c.duration + 0.001 && duration(c) >= 0.02))
    throw Error("请检查裁剪范围，片段需至少 0.02 秒");
}
function locate(t) {
  let i = 0;
  while (i + 1 < project.clips.length && t >= before(i + 1)) i++;
  return i;
}
function paint(t, context = ctx) {
  const i = locate(t),
    c = project.clips[i];
  return drawHUD(
    context,
    points,
    roads,
    lookup,
    project.stops,
    t,
    c.start == null ? null : c.start + c.a + t - before(i),
    project.view,
    sampleTimes,
  );
}
function display() {
  if (markerWindow >= 0) layoutMarkers(false);
  $("seek").value = time;
  $("clock").textContent = format(time) + " / " + format(total());
  $("location").textContent = clip() ? paint(time) : "";
}
function properties() {
  const c = clip();
  $("properties").hidden = !c;
  if (!c) return;
  $("start").value =
    c.start == null
      ? ""
      : new Date((c.start + 28800) * 1000).toISOString().slice(0, -1);
  $("a").value = c.a;
  $("b").value = c.b;
  [...$("clips").children].forEach((b, i) =>
    b.classList.toggle("selected", i === index),
  );
  [...$("strip").children].forEach((b, i) =>
    b.classList.toggle("current", i === index),
  );
}
// Drive the HUD from the current player clock.
let version = 0,
  playing = false;
function bounds() {
  const r = $("screen").getBoundingClientRect();
  return [r.left, r.top, r.width, r.height, window.innerWidth];
}
function nativePlayer(request) {
  if (window.navigator?.userAgent.includes("Windows")) return windowsPreview(request);
  invoke("player", { request }).catch((error) => {
    if (request.path) window.playerState(request.version, "error", 0, String(error));
    else fail(error);
  });
}
function resizePlayer() {
  nativePlayer({ rect: bounds() });
}
new ResizeObserver(resizePlayer).observe($("viewer"));
window.addEventListener("resize", resizePlayer);
function seek(t, resume = false) {
  version++;
  time = clamp(t, 0, total());
  index = locate(time);
  const c = clip();
  playing = !!c && resume;
  $("play").textContent = playing ? "Ⅱ" : "▶";
  $("loading").hidden = !c;
  $("loading").textContent = "正在读取原片…";
  if (!c) {
    nativePlayer({ version, rect: bounds() });
    display();
    return;
  }
  properties();
  $("screen").style.setProperty("--ratio", c.w / c.h);
  display();
  nativePlayer({
    version,
    rect: bounds(),
    path: c.path,
    audio: c.audio,
    fast: c.codec === "hevc" && c.fps.split("/")[0] / (c.fps.split("/")[1] || 1) >= 48,
    seconds: Math.min(c.a + time - before(index), c.duration - 0.001),
    end: c.b,
    play: playing,
  });
}
window.playerState = (generation, state, seconds, error) => {
  if (generation !== version || !clip()) return;
  $("loading").hidden = true;
  if (state === "error") {
    playing = false;
    $("play").textContent = "▶";
    $("loading").hidden = false;
    $("loading").textContent = error || "macOS 无法解码这段视频";
    return;
  }
  if (state === "ended") {
    if (index + 1 < project.clips.length) seek(before(index + 1), true);
    else {
      playing = false;
      $("play").textContent = "▶";
      time = total();
      display();
    }
    return;
  }
  if (playing && seconds >= clip().a && seconds <= clip().b) {
    time = before(index) + clamp(seconds - clip().a, 0, duration(clip()));
    display();
  }
};
const undoStack = [];
function clearUndo() {
  undoStack.length = 0;
  $("undo").disabled = true;
}
function checkpoint(reloadData = false) {
  undoStack.push({
    project: JSON.parse(JSON.stringify(project)),
    time, reloadData, lo: $("lo").value, hi: $("hi").value,
  });
  if (undoStack.length > 100) undoStack.shift();
  $("undo").disabled = false;
}
click("undo", async () => {
  const entry = undoStack.at(-1);
  if (!entry) return;
  if (project.expr !== entry.project.expr)
    lookup = await compute("formula", { expr: entry.project.expr });
  undoStack.pop();
  $("undo").disabled = !undoStack.length;
  project = entry.project;
  refresh(0, entry.time);
  $("lo").value = entry.lo;
  $("hi").value = entry.hi;
  if (entry.reloadData) await reload();
});

let markerWindow = -1;
function layoutMarkers(force = true) {
  const track = $("markers");
  const width = track.clientWidth;
  if (!project.stops.length || !total() || !width) {
    markerWindow = -1;
    track.replaceChildren();
    return;
  }
  const gap = 26;
  const limit = Math.max(0, width - 90);
  const capacity = Math.max(1, Math.floor((limit - 12) / gap) + 1);
  const next = project.stops.length <= capacity ? 0 : project.stops.findIndex((s) => s.t >= time);
  const first = clamp((next < 0 ? project.stops.length : next) - Math.floor(capacity / 2),
    0, Math.max(0, project.stops.length - capacity));
  if (!force && markerWindow === first) return;
  markerWindow = first;
  track.replaceChildren();
  const shown = project.stops.slice(first, first + capacity);
  let previous = -gap;
  shown.forEach((s, i) => {
    const x = clamp(s.t / total(), 0, 1) * (width - 6) + 3;
    const anchor = clamp(Math.max(12, x), previous + gap, limit - (shown.length - 1 - i) * gap);
    previous = anchor;
    const label = document.createElement("span");
    label.textContent = s.name;
    label.style.left = anchor + "px";
    const stem = document.createElement("i");
    stem.style.left = x + "px";
    stem.style.width = Math.hypot(anchor - x, 18) + "px";
    stem.style.transform = "rotate(" + Math.atan2(-18, anchor - x) + "rad)";
    track.append(stem, label);
  });
}
new ResizeObserver(layoutMarkers).observe($("timeline"));

function stations() {
  $("stops").replaceChildren();
  layoutMarkers();
  project.stops.forEach((s, i) => {
    const row = document.createElement("div");
    row.className = "row";
    row.append(
      button(format(s.t) + "　" + s.name, () => seek(s.t)),
      button("×", () => {
        checkpoint();
        project.stops.splice(i, 1);
        stations();
        display();
      }),
    );
    $("stops").append(row);
  });
}
function range() {
  $("lo").value = 0;
  $("hi").value = total();
}
function showProject() {
  $("projectName").textContent = projectPath ? file(projectPath) : "未命名工程";
  $("projectName").title = projectPath || "";
  $("view").value = project.view;
  $("speedControls").hidden = project.view === "maps";
}
$("view").onchange = () => {
  checkpoint();
  project.view = $("view").value;
  showProject();
  display();
};
function refresh(i = 0, position = before(i)) {
  showProject();
  $("clips").replaceChildren();
  $("strip").replaceChildren();
  $("seek").max = total();
  range();
  $("screen").hidden = !project.clips.length;
  $("placeholder").hidden = !!project.clips.length;
  project.clips.forEach((c, n) => {
    const title = n + 1 + "  " + file(c.path);
    $("clips").append(button(title, () => seek(before(n))));
    const block = document.createElement("div");
    block.style.width = (duration(c) / total()) * 100 + "%";
    block.textContent = title;
    $("strip").append(block);
  });
  $("formula").value = project.expr;
  $("track").textContent = file(project.gpx) || "未选择";
  $("maps").textContent = maps.length ? maps.map(file).join(" · ") : "未选择";
  $("maps").title = maps.join("\n");
  stations();
  seek(position);
  properties();
}
async function reload() {
  const snapshot = project;
  points = [];
  sampleTimes = [];
  roads = roadIndex([]);
  $("status").textContent = "正在读取轨迹与地图…";
  try {
    let ways = [],
      places = [],
      samples = 0;
    if (snapshot.gpx && snapshot.clips.length)
      [points, ways, samples, places, sampleTimes = []] = await compute("load", {
        ...snapshot,
        files: maps,
      });
    roads = roadIndex(ways, places);
    $("status").textContent =
      samples +
      " 采样点 · " +
      points.length +
      " 路径点 · " +
      ways.length +
      " 道路 · " +
      places.length +
      " 地名";
  } catch (e) {
    $("status").textContent = "数据读取失败";
    throw e;
  } finally {
    display();
  }
}
click("fresh", () => {
  clearUndo();
  project = blank();
  projectPath = null;
  points = [];
  sampleTimes = [];
  roads = roadIndex([]);
  lookup = Array.from({ length: 4001 }, (_, i) => i / 10);
  refresh();
  $("status").textContent = "新工程";
});
async function saveProject(kind) {
  const target = await files(kind, { path: projectPath, project });
  if (!target) return;
  projectPath = target;
  showProject();
  $("status").textContent = "工程已保存";
}
click("save", () => saveProject("save"));
click("saveAs", () => saveProject("saveAs"));
click("open", async () => {
  const opened = await files("open");
  if (!opened) return;
  const p = opened.project;
  if (p.version !== 1 || !Array.isArray(p.clips) || !Array.isArray(p.stops))
    throw Error("工程格式不正确");
  for (const c of p.clips) {
    const info = await compute("probe", { path: c.path });
    Object.assign(c, info, { start: c.start });
    validate(c);
  }
  lookup = await compute("formula", { expr: p.expr });
  p.view = p.view === "maps" ? "maps" : "full";
  clearUndo();
  projectPath = opened.path;
  project = p;
  refresh();
  await reload();
});
click("add", async () => {
  const paths = await files("video");
  if (!paths) return;
  const list = [];
  for (const path of paths) {
    const info = await compute("probe", { path });
    list.push({ ...info, a: 0, b: info.duration });
  }
  const i = project.clips.length;
  if (!list.length) return;
  checkpoint(true);
  project.clips.push(...list);
  refresh(i);
  await reload();
});
$("begin").onclick = $("add").onclick;
click("gpx", async () => {
  const p = await files("gpx");
  if (p) {
    if (p !== project.gpx) checkpoint(true);
    project.gpx = p;
    $("track").textContent = file(p);
    await reload();
  }
});
click("pbf", async () => {
  const p = await files("pbf");
  if (p) {
    maps = p;
    $("maps").textContent = $("maps").title = p.map(file).join(" · ");
    await reload();
  }
});
click("update", async () => {
  const expr = $("formula").value;
  lookup = await compute("formula", { expr });
  if (expr !== project.expr) checkpoint();
  project.expr = expr;
  display();
});
click("apply", async () => {
  if (!clip()) return;
  const c = {
    ...clip(),
    a: +$("a").value,
    b: +$("b").value,
    start: $("start").value
      ? Date.parse($("start").value + "+08:00") / 1000
      : null,
  };
  validate(c);
  const changed = c.start !== clip().start;
  if (changed || c.a !== clip().a || c.b !== clip().b) checkpoint(changed);
  project.clips[index] = c;
  refresh(index);
  if (changed) await reload();
});
function edit(action) {
  const c = clip(),
    list = project.clips;
  if (!c) return;
  const cut = c.a + time - before(index);
  let i = index;
  if (action === "split" || action === "left" || action === "right") {
    const left = { ...c, b: cut },
      right = { ...c, a: cut };
    if (action !== "left") validate(left);
    if (action !== "right") validate(right);
    checkpoint();
    if (action === "split") {
      list.splice(i, 1, left, right);
      i++;
    } else list[i] = action === "left" ? right : left;
  } else if (action === "del") {
    checkpoint();
    list.splice(i, 1);
    i = Math.max(0, Math.min(i, list.length - 1));
  } else if (action === "copy") {
    checkpoint();
    list.splice(i + 1, 0, { ...c });
    i++;
  } else {
    const j = i + (action === "up" ? -1 : 1);
    if (!list[j]) return;
    checkpoint();
    [list[i], list[j]] = [list[j], list[i]];
    i = j;
  }
  refresh(i);
}
for (const id of ["split", "left", "right", "del", "copy", "up", "down"])
  click(id, () => edit(id));
click("mark", () => {
  const name = $("city").value.trim();
  if (!clip() || !name) return;
  checkpoint();
  project.stops.push({ name, t: time });
  project.stops.sort((a, b) => a.t - b.t);
  $("city").value = "";
  stations();
  display();
});
$("seek").oninput = () => seek(+$("seek").value);
function jump(seconds) {
  if (!clip()) return;
  const target = clamp(time + seconds, 0, total());
  seek(target, playing && target < total());
}
for (const [id, seconds] of Object.entries({back30:-30, back5:-5, forward5:5, forward30:30}))
  $(id).onclick = () => jump(seconds);
$("play").onclick = () => {
  if (!clip()) return;
  if (playing) seek(time);
  else seek(time >= total() - 0.001 ? 0 : time, true);
};
click("from", () => {
  $("lo").value = time;
});
click("to", () => {
  $("hi").value = time;
});
click("all", range);
function slices(lo, hi) {
  if (!(lo >= 0 && lo < hi && hi <= total() + 0.00001))
    throw Error("导出范围无效");
  return project.clips.flatMap((c, i) => {
    const start = before(i),
      a = Math.max(lo, start),
      b = Math.min(hi, start + duration(c));
    return b > a ? [{ ...c, offset: c.a + a - start, length: b - a }] : [];
  });
}
let encoderScan = 0;
async function refreshEncoders(c) {
  const id = ++encoderScan;
  const codec = $("codec"),
    previous = codec.value;
  $("render").disabled = codec.disabled = true;
  codec.replaceChildren(new Option("正在试编码…", ""));
  try {
    const rows = await compute("encoders", { w: c.w, h: c.h, fps: c.fps });
    if (id !== encoderScan) return;
    codec.replaceChildren();
    const groups = new Map();
    for (const row of rows) {
      if (!groups.has(row.family)) {
        const group = document.createElement("optgroup");
        group.label = row.family;
        groups.set(row.family, group);
        codec.append(group);
      }
      const option = new Option(row.format + " · " + row.codec, row.codec);
      option.dataset.crf = String(row.crf);
      groups.get(row.family).append(option);
    }
    if (!rows.length) {
      $("progress").textContent = "当前分辨率和帧率下没有可用的视频编码器。";
      return;
    }
    codec.value = rows.some((row) => row.codec === previous)
      ? previous
      : rows[0].codec;
    codec.disabled = $("render").disabled = false;
    updateMode(codec.value !== previous);
  } catch (e) {
    if (id === encoderScan)
      $("progress").textContent = "编码器检测失败 " + String(e);
  }
}
click("export", () => {
  if (!clip()) throw Error("请先添加视频");
  if (project.view !== "maps" && project.expr !== $("formula").value)
    throw Error("车速公式已修改，请先点击应用");
  if (playing) seek(time);
  const lo = +$("lo").value,
    hi = +$("hi").value;
  const [c] = slices(lo, hi);
  $("summary").textContent =
    format(lo) + " — " + format(hi) + " · " + c.w + " × " + c.h;
  $("progress").textContent = "";
  $("startSegment").value = 1;
  showPlan();
  $("settings").showModal();
  refreshEncoders(c);
});
$("mode").onchange = () => {
  $("quality").value = $("mode").value === "crf" ? "18" : "12M";
};
function updateMode(reset) {
  const canCrf = $("codec").selectedOptions[0]?.dataset.crf === "true";
  $("mode").options[0].disabled = !canCrf;
  if (!canCrf && $("mode").value === "crf") {
    $("mode").value = "b:v";
    $("mode").onchange();
  } else if (reset && canCrf) {
    $("mode").value = "crf";
    $("mode").onchange();
  }
}
$("codec").onchange = () => updateMode(true);
$("settings").onclose = () => {
  encoderScan++;
};
const activeExports = new Set();
function cancelExports() {
  cancelled = true;
  $("progress").textContent = "正在停止导出…";
  for (const id of activeExports) invoke("finish", {id, cancel:true}).catch(fail);
}
$("close").onclick = () => {
  if (encoding) cancelExports();
  else $("settings").close();
};
$("settings").oncancel = (e) => {
  if (encoding) {
    e.preventDefault();
    cancelExports();
  }
};

function planFor(out) {
  return exportPlan(+$("lo").value, +$("hi").value, out,
    $("segmented").checked ? +$("minutes").value : null, +$("parallel").value, +$("startSegment").value);
}
function showPlan() {
  const split = $("segmented").checked;
  $("segments").hidden = !split;
  $("queue").replaceChildren();
  try {
    const plan = planFor("Road HUD.mp4");
    $("plan").textContent = split
      ? "第 " + plan[0].number + "–" + plan.at(-1).number + " 段 · 同时最多 " + Math.min(plan.length, +$("parallel").value) +
        " 段 · 共 " + plan.length + " 个文件"
      : "";
  } catch (error) {
    $("plan").textContent = error.message;
  }
}
for (const id of ["segmented","minutes","parallel","startSegment"]) $(id).oninput = showPlan;

async function renderSegment(segment, settings, report) {
  const {lo, hi, out} = segment;
  const buffer = document.createElement("canvas");
  buffer.width = 1600;
  buffer.height = 300;
  const context = buffer.getContext("2d");
  const id = await compute("encode", { ...settings, parts: slices(lo, hi), out });
  activeExports.add(id);
  try {
    const count = Math.ceil((hi - lo) * settings.hz);
    let last = -1;
    for (let i = 0; i < count && !cancelled; i++) {
      paint(lo + i / settings.hz, context);
      const blob = await new Promise((resolve) => buffer.toBlob(resolve));
      if (cancelled) break;
      if (!blob) throw Error("无法绘制 HUD");
      // Prefix the PNG with the encoder ID, also used by finish().
      const packet = new Uint8Array(4 + blob.size);
      new DataView(packet.buffer).setUint32(0, id, true);
      packet.set(new Uint8Array(await blob.arrayBuffer()), 4);
      await invoke("frame", packet);
      const percent = Math.min(99, Math.floor(100 * (i+1) / count));
      if (percent !== last) report(last = percent);
    }
    await invoke("finish", {id, cancel: cancelled});
    return !cancelled;
  } catch (error) {
    // Closing the pipe lets FFmpeg report the actual encoder error.
    await invoke("finish", {id, cancel: cancelled});
    if (!cancelled) throw error;
    return false;
  } finally {
    activeExports.delete(id);
  }
}

click("render", async () => {
  planFor("Road HUD.mp4");
  const out = await files("output");
  if (out) await startExport(out);
});
async function startExport(out) {
  const plan = planFor(out);
  await files("checkOutputs", plan.map(s => s.out));
  const parallel = $("segmented").checked ? +$("parallel").value : 1;
  const settings = {hz: +$("hz").value, value: $("quality").value};
  for (const key of ["codec","mode","extra"]) settings[key] = $(key).value;
  const queue = $("queue");
  queue.replaceChildren();
  const rows = plan.map(segment => {
    const row = document.createElement("li");
    row.textContent = file(segment.out) + " · 等待";
    row.title = format(segment.lo) + " — " + format(segment.hi);
    queue.append(row);
    return row;
  });
  encoding = true;
  cancelled = false;
  $("exportOptions").disabled = $("render").disabled = true;
  $("close").textContent = "停止全部";
  let done = 0;
  const progress = () => {
    $("progress").textContent = "已完成 " + done + " / " + plan.length + " 段";
  };
  progress();
  try {
    const completed = await runQueue(plan, parallel, async (segment, i) => {
      const status = text => rows[i].textContent = file(segment.out) + " · " + text;
      status("启动中");
      try {
        const ok = await renderSegment(segment, settings, n => status(n + "%"));
        status(ok ? "完成" : "已取消");
        if (ok) done++;
        progress();
        return ok;
      } catch (error) {
        status("失败");
        throw error;
      }
    }, () => cancelled);
    $("settings").close();
    $("status").textContent = cancelled
      ? "已取消，完成 " + completed + " 段，可能保留不完整文件"
      : plan.length === 1 ? "已导出 " + file(plan[0].out) : "已导出 " + completed + " 段";
    $("status").title = $("status").textContent;
  } catch (error) {
    $("progress").textContent = "导出停止，已完成 " + done + " 段";
    throw error;
  } finally {
    encoding = false;
    $("exportOptions").disabled = $("render").disabled = false;
    $("close").textContent = "取消";
  }
}
task(async () => {
  maps = await files("maps");
  lookup = await compute("formula", { expr: "v" });
  refresh();
});

window.addEventListener("keydown", (e) => {
  if (e.isComposing || e.defaultPrevented || e.altKey || document.querySelector("dialog[open]")) return;
  const editing = e.target.isContentEditable || e.target.matches("input:not([type=range]),textarea,select");
  if (e.metaKey || e.ctrlKey) {
    const key = e.key.toLowerCase();
    if (key === "z" && !editing && !e.shiftKey) {
      e.preventDefault();
      $("undo").click();
    } else if (key === "s" || key === "o") {
      e.preventDefault();
      if (!e.repeat) $(key === "o" ? "open" : e.shiftKey ? "saveAs" : "save").click();
    }
    return;
  }
  if (editing || !clip()) return;
  if (e.code === "Space") {
    e.preventDefault();
    if (!e.repeat) $("play").click();
  } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
    e.preventDefault();
    jump((e.key === "ArrowLeft" ? -1 : 1) * (e.shiftKey ? 30 : 5));
  }
});
