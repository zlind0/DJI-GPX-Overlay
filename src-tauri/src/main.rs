use serde_json::{json, Value};
use std::{
    collections::HashSet,
    fs,
    io::Write,
    path::PathBuf,
    process::{Child, Command, Stdio},
    sync::Mutex,
};
use tauri::{
    ipc::{InvokeBody, Request},
    AppHandle, Manager,
};
type Result<T> = std::result::Result<T, String>;
static JOB: Mutex<Option<Child>> = Mutex::new(None);
fn err(e: impl ToString) -> String {
    e.to_string()
}
fn run(op: &str, data: Value) -> Result<Value> {
    let mut child = Command::new("python3")
        .args(["-B", "-c", include_str!("../backend.py")])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(err)?;
    serde_json::to_writer(child.stdin.take().unwrap(), &json!([op, data])).map_err(err)?;
    let output = child.wait_with_output().map_err(err)?;
    if !output.status.success() {
        return Err(String::from_utf8_lossy(&output.stderr).into_owned());
    }
    serde_json::from_slice(&output.stdout).map_err(err)
}
#[tauri::command]
async fn compute(app: AppHandle, op: String, data: Value) -> Result<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        if op == "probe" {
            let path = data["path"].as_str().ok_or("视频路径无效")?;
            if !["mp4", "mov", "m4v", "webm", "mkv"]
                .contains(&path.split('.').last().unwrap().to_lowercase().as_str())
            {
                return Err("视频格式无效".into());
            }
        }
        let mut data = data;
        if op == "load" {
            data["cache"] = json!(app.path().app_cache_dir().map_err(err)?.join("roads"));
        }
        let result = run(&op, data)?;
        if op != "encode" {
            return Ok(result);
        }
        let args: Vec<String> = serde_json::from_value(result).map_err(err)?;
        let mut job = JOB.lock().unwrap();
        if job.is_some() {
            return Err("正在编码".into());
        }
        *job = Some(
            Command::new("ffmpeg")
                .args(&args[1..])
                .stdin(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .map_err(err)?,
        );
        Ok(Value::Null)
    })
    .await
    .map_err(err)?
}
#[tauri::command]
async fn frame(request: Request<'_>) -> Result<()> {
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("需要 PNG 数据".into());
    };
    let data = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut job = JOB.lock().unwrap();
        job.as_mut()
            .and_then(|c| c.stdin.as_mut())
            .ok_or("编码器未启动")?
            .write_all(&data)
            .map_err(err)
    })
    .await
    .map_err(err)?
}
#[tauri::command]
async fn finish(cancel: bool) -> Result<()> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(mut child) = JOB.lock().unwrap().take() else {
            return Ok(());
        };
        if cancel {
            let _ = child.kill();
        }
        let o = child.wait_with_output().map_err(err)?;
        if !o.status.success() && !o.stderr.is_empty() {
            return Err(String::from_utf8_lossy(&o.stderr).into_owned());
        }
        if !cancel && !o.status.success() {
            return Err(err(o.status));
        }
        Ok(())
    })
    .await
    .map_err(err)?
}
// Only native dialog selections can become overwrite targets. A path in
// imported project JSON must never grant write access.
#[derive(Default)]
struct SelectedProjects(Mutex<HashSet<PathBuf>>);

fn write_project(path: &std::path::Path, project: &Value) -> Result<()> {
    let mut tmp =
        tempfile::NamedTempFile::new_in(path.parent().ok_or("无效工程目录")?).map_err(err)?;
    serde_json::to_writer_pretty(&mut tmp, project).map_err(err)?;
    tmp.as_file().sync_all().map_err(err)?;
    tmp.persist(path).map_err(err)?;
    Ok(())
}

#[tauri::command]
fn files(
    app: AppHandle,
    selected: tauri::State<'_, SelectedProjects>,
    kind: String,
    data: Value,
) -> Result<Value> {
    let dir = app.path().app_config_dir().map_err(err)?;
    fs::create_dir_all(&dir).map_err(err)?;
    let config = dir.join("maps.json");
    let dialog = rfd::FileDialog::new();
    let read = |p: PathBuf| -> Result<Value> {
        serde_json::from_slice(&fs::read(p).map_err(err)?).map_err(err)
    };
    match kind.as_str() {
        "maps" => {
            if config.exists() {
                read(config)
            } else {
                // When no library has been chosen, use PBFs next to the macOS bundle.
                let exe = std::env::current_exe().map_err(err)?;
                let root = exe.ancestors().nth(4).ok_or("找不到应用目录")?;
                let paths: Vec<_> = fs::read_dir(root)
                    .into_iter()
                    .flatten()
                    .flatten()
                    .map(|f| f.path())
                    .filter(|p| p.extension().is_some_and(|x| x == "pbf"))
                    .collect();
                Ok(json!(paths))
            }
        }
        "pbf" | "video" => {
            let extensions: &[&str] = if kind == "pbf" {
                &["pbf"]
            } else {
                &["mp4", "mov", "m4v", "webm", "mkv"]
            };
            let paths = dialog.add_filter(&kind, extensions).pick_files();
            if kind == "pbf" && paths.is_some() {
                fs::write(config, serde_json::to_vec(&paths).map_err(err)?).map_err(err)?
            }
            Ok(json!(paths))
        }
        "gpx" => Ok(json!(dialog.add_filter("GPX", &["gpx"]).pick_file())),
        "open" => match dialog.add_filter("Road HUD", &["road"]).pick_file() {
            Some(p) => {
                let project = read(p.clone())?;
                selected.0.lock().unwrap().insert(p.clone());
                Ok(json!({"path":p,"project":project}))
            }
            None => Ok(Value::Null),
        },
        "save" | "saveAs" => {
            let current = data["path"].as_str().map(PathBuf::from);
            if let Some(ref path) = current {
                if !selected.0.lock().unwrap().contains(path) {
                    return Err("请先打开工程或选择另存为".into());
                }
            }
            let target = if kind == "saveAs" || current.is_none() {
                let mut chooser = dialog.add_filter("Road HUD", &["road"]);
                if let Some(dir) = current.as_ref().and_then(|p| p.parent()) {
                    chooser = chooser.set_directory(dir);
                }
                let name = current
                    .as_ref()
                    .and_then(|p| p.file_stem())
                    .map(|s| format!("{} 副本.road", s.to_string_lossy()))
                    .unwrap_or("旅程.road".into());
                chooser.set_file_name(name).save_file()
            } else {
                current
            };
            let Some(path) = target else {
                return Ok(Value::Null);
            };
            write_project(&path, &data["project"])?;
            selected.0.lock().unwrap().insert(path.clone());
            Ok(json!(path))
        }
        "output" => Ok(json!(dialog.set_file_name("Road HUD.mp4").save_file())),
        _ => Err(kind),
    }
}
#[cfg(target_os = "macos")]
extern "C" {
    fn road_player(view: *mut std::ffi::c_void, request: *const std::ffi::c_char);
}

#[tauri::command]
fn player(window: tauri::WebviewWindow, request: Value) -> Result<()> {
    #[cfg(target_os = "macos")]
    {
        let message = std::ffi::CString::new(request.to_string()).map_err(err)?;
        window
            .with_webview(move |view| {
                // Tauri runs this closure on AppKit's main thread. The native side
                // copies the JSON before returning and never retains the pointer.
                unsafe { road_player(view.inner(), message.as_ptr()) }
            })
            .map_err(err)
    }
    #[cfg(not(target_os = "macos"))]
    Err("原生预览需要 macOS".into())
}

fn main() {
    let path = std::env::var("PATH").unwrap_or_default();
    std::env::set_var("PATH", format!("/opt/homebrew/bin:/usr/local/bin:{path}"));
    tauri::Builder::default()
        .manage(SelectedProjects::default())
        .invoke_handler(tauri::generate_handler![
            files, compute, frame, finish, player
        ])
        .run(tauri::generate_context!())
        .expect("Road HUD");
}

#[test]
fn project_replacement_and_copy() {
    let d = tempfile::tempdir().unwrap();
    let a = d.path().join("工程.road");
    let b = d.path().join("副本.road");
    let old = json!({"version":1,"view":"full"});
    let new = json!({"version":1,"view":"maps"});
    write_project(&a, &old).unwrap();
    write_project(&a, &new).unwrap();
    write_project(&b, &old).unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(a).unwrap()).unwrap(),
        new
    );
    assert_eq!(
        serde_json::from_slice::<Value>(&fs::read(b).unwrap()).unwrap(),
        old
    );
    assert_eq!(fs::read_dir(d.path()).unwrap().count(), 2);
}
