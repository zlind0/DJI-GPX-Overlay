// WebView2 preview. A new request invalidates every callback from the old
// timeline position, including a pending read from the previous FFmpeg pipe.
let previewTimer, previewUrl;
function windowsPreview(request) {
  const generation = request.version;
  if (request.path && !request.play) {
    const clipEnd = clip().duration;
    request.seconds = Math.min(request.seconds, Math.max(0, clipEnd - 0.05));
  }
  if (generation == null) return;
  clearTimeout(previewTimer);
  const old = $("preview");
  old.pause();
  old.removeAttribute("src");
  old.load();
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  const video = document.createElement("video");
  video.id = "preview";
  old.replaceWith(video);
  const current = () => version === generation;
  const state = (name, error) =>
    window.playerState(generation, name, request.seconds + video.currentTime, error);
  const read = () => invoke("preview_chunk", { generation });
  function failPreview(error) {
    if (!current()) return;
    video.pause();
    state("error", String(error));
    invoke("player", { request: { version: generation } }).catch(fail);
  }

  async function still() {
    const parts = [];
    while (current()) {
      const bytes = await read();
      if (!bytes.byteLength) break;
      parts.push(bytes);
    }
    if (!current()) return;
    if (!parts.length) throw Error("未能读取该位置的视频帧");
    previewUrl = URL.createObjectURL(new Blob(parts, { type: "image/jpeg" }));
    video.poster = previewUrl;
    state("ready");
  }

  async function stream(source) {
    const codecs = "avc1.42C01F" + (request.audio ? ",mp4a.40.2" : "");
    const buffer = source.addSourceBuffer('video/mp4; codecs="' + codecs + '"');
    async function pump() {
      if (!current() || source.readyState !== "open" || buffer.updating) return;
      if (buffer.buffered.length) {
        if (video.currentTime - buffer.buffered.start(0) > 12) {
          buffer.remove(0, video.currentTime - 5);
          return;
        }
        if (buffer.buffered.end(buffer.buffered.length - 1) - video.currentTime > 3) {
          previewTimer = setTimeout(() => pump().catch(failPreview), 100);
          return;
        }
      }
      const bytes = await read();
      if (!current()) return;
      if (bytes.byteLength) buffer.appendBuffer(bytes);
      else source.endOfStream();
    }
    buffer.onupdateend = () => pump().catch(failPreview);
    buffer.onerror = () => failPreview("预览流解码失败");
    await pump();
  }

  async function start() {
    await invoke("player", { request });
    if (!current() || !request.path) return;
    if (!request.play) return still();
    const source = new MediaSource();
    source.onsourceopen = () => {
      if (current()) stream(source).catch(failPreview);
    };
    video.onerror = () => failPreview(video.error?.message || "无法播放预览");
    video.onended = () => state("ended");
    video.onplaying = () => {
      video.onplaying = null;
      function tick() {
        if (!current() || video.paused) return;
        state("playing");
        video.requestVideoFrameCallback(tick);
      }
      tick();
    };
    video.src = previewUrl = URL.createObjectURL(source);
    await video.play();
  }
  // Coalesce bursts of slider input before spawning the next decoder.
  previewTimer = setTimeout(() => start().catch(failPreview), request.play ? 0 : 65);
}
