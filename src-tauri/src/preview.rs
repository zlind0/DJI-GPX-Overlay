// Windows WebView2 cannot reliably decode camera HEVC. Stream a bounded
// in-memory H.264/AAC preview while keeping the source intact for export.
use crate::{err, runtime_dir, Result};
use serde_json::Value;
use std::{
    io::Read,
    os::windows::process::CommandExt,
    path::Path,
    process::{Child, ChildStdout, Command, Stdio},
    sync::{Arc, Mutex},
};

struct Preview {
    generation: u64,
    child: Child,
    output: Arc<Mutex<ChildStdout>>,
}

impl Drop for Preview {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

static ACTIVE: Mutex<Option<Preview>> = Mutex::new(None);

pub fn stop() {
    ACTIVE.lock().unwrap().take();
}

pub fn start(request: Value) -> Result<()> {
    let Some(generation) = request["version"].as_u64() else {
        return Ok(()); // Resize is handled by CSS.
    };
    let mut active = ACTIVE.lock().unwrap();
    active.take();
    let Some(path) = request["path"].as_str() else {
        return Ok(());
    };
    if !Path::new(path).is_absolute() || !Path::new(path).is_file() {
        return Err(format!("找不到视频：{path}"));
    }
    let seconds = request["seconds"].as_f64().ok_or("缺少播放位置")?;
    let end = request["end"].as_f64().ok_or("缺少片段终点")?;
    let exe = runtime_dir()?.join("ffmpeg.exe");
    let mut cmd = Command::new(if cfg!(debug_assertions) && !exe.exists() {
        "ffmpeg".into()
    } else {
        exe
    });
    cmd.creation_flags(0x08000000)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .args(["-v", "error", "-ss", &seconds.to_string()]);
    let playing = request["play"] == true;
    if playing && request["fast"].as_bool().unwrap_or(false) {
        // High frame rate HEVC can exceed the software decoder's throughput.
        // Keep reference frames and preserve their timestamps for the fps filter.
        cmd.args([
            "-skip_frame",
            "noref",
            "-skip_loop_filter",
            "all",
            "-flags2",
            "+fast",
        ]);
    }
    cmd.args(["-i", path, "-map", "0:v:0"]);
    let scale = "force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1";
    if playing {
        cmd.args([
            "-t",
            &(end - seconds).max(0.04).to_string(),
            "-map",
            "0:a:0?",
            "-vf",
            &format!("fps=24,scale=960:540:flags=fast_bilinear:{scale}"),
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-tune",
            "zerolatency",
            "-pix_fmt",
            "yuv420p",
            "-profile:v",
            "baseline",
            "-level",
            "3.1",
            "-g",
            "12",
            "-crf",
            "22",
            "-c:a",
            "aac",
            "-ac",
            "2",
            "-ar",
            "48000",
            "-movflags",
            "frag_keyframe+empty_moov+default_base_moof",
            "-f",
            "mp4",
            "pipe:1",
        ]);
    } else {
        cmd.args([
            "-vf",
            &format!("scale=1280:720:{scale}"),
            "-frames:v",
            "1",
            "-c:v",
            "mjpeg",
            "-q:v",
            "3",
            "-f",
            "image2pipe",
            "pipe:1",
        ]);
    }
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("预览无法启动 FFmpeg：{e}"))?;
    let output = Arc::new(Mutex::new(child.stdout.take().unwrap()));
    *active = Some(Preview {
        generation,
        child,
        output,
    });
    Ok(())
}

pub fn read(generation: u64) -> Result<tauri::ipc::Response> {
    // Never hold ACTIVE during a blocking pipe read. A seek must be able
    // to terminate the previous decoder immediately.
    let output = ACTIVE
        .lock()
        .unwrap()
        .as_ref()
        .filter(|p| p.generation == generation)
        .map(|p| p.output.clone())
        .ok_or("预览已切换")?;
    // Aggregate small Windows pipe reads before crossing the WebView IPC boundary.
    let mut buf = Vec::with_capacity(65536);
    output
        .lock()
        .unwrap()
        .by_ref()
        .take(65536)
        .read_to_end(&mut buf)
        .map_err(err)?;
    if buf.is_empty() {
        let mut active = ACTIVE.lock().unwrap();
        if active.as_ref().is_some_and(|p| p.generation == generation) {
            let mut preview = active.take().unwrap();
            if !preview.child.wait().map_err(err)?.success() {
                return Err("FFmpeg 无法解码此片段".into());
            }
        }
    }
    Ok(tauri::ipc::Response::new(buf))
}
