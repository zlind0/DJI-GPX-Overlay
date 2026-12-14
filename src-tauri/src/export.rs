use crate::{err, Result};
use std::{
    collections::HashMap,
    fs::File,
    io::{Read, Seek, Write},
    process::{Child, ChildStdin, Command, Stdio},
    sync::{
        atomic::{AtomicU32, Ordering},
        Arc, LazyLock, Mutex,
    },
};

struct Encoder {
    child: Mutex<Child>,
    input: Mutex<Option<ChildStdin>>,
    errors: File,
}

static NEXT: AtomicU32 = AtomicU32::new(1);
static JOBS: LazyLock<Mutex<HashMap<u32, Arc<Encoder>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

pub fn start(args: Vec<String>) -> Result<u32> {
    let mut jobs = JOBS.lock().unwrap();
    if jobs.len() >= 8 {
        return Err("最多同时导出 8 段".into());
    }
    // Keep stderr out of the pipe feeding the HUD. A full stderr pipe
    // would stall long encodes before the caller can wait for completion.
    let errors = tempfile::tempfile().map_err(err)?;
    let mut cmd = Command::new(&args[0]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut child = cmd
        .args(&args[1..])
        .stdin(Stdio::piped())
        .stderr(errors.try_clone().map_err(err)?)
        .spawn()
        .map_err(err)?;
    let id = NEXT.fetch_add(1, Ordering::Relaxed);
    jobs.insert(
        id,
        Arc::new(Encoder {
            input: Mutex::new(child.stdin.take()),
            child: Mutex::new(child),
            errors,
        }),
    );
    Ok(id)
}

pub fn write(id: u32, bytes: &[u8]) -> Result<()> {
    // Release the registry lock before writing. Each decoder can apply
    // backpressure independently, and cancellation can still kill it.
    let job = JOBS
        .lock()
        .unwrap()
        .get(&id)
        .cloned()
        .ok_or("编码器未启动")?;
    let mut input = job.input.lock().unwrap();
    input
        .as_mut()
        .ok_or("编码器已关闭")?
        .write_all(bytes)
        .map_err(err)
}

pub fn finish(id: u32, cancel: bool) -> Result<()> {
    let job = JOBS.lock().unwrap().remove(&id);
    let Some(job) = job else {
        return Ok(());
    };
    let mut child = job.child.lock().unwrap();
    if cancel {
        let _ = child.kill();
    }
    job.input.lock().unwrap().take();
    let status = child.wait().map_err(err)?;
    if !cancel && !status.success() {
        let mut log = &job.errors;
        log.rewind().map_err(err)?;
        let mut bytes = Vec::new();
        log.take(8192).read_to_end(&mut bytes).map_err(err)?;
        return Err(format!(
            "FFmpeg {status} {}",
            String::from_utf8_lossy(&bytes)
        ));
    }
    Ok(())
}

pub fn stop_all() {
    let ids: Vec<_> = JOBS.lock().unwrap().keys().copied().collect();
    for id in ids {
        let _ = finish(id, true);
    }
}
