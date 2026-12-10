#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod util;

use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::collections::HashMap;
use std::io::{BufWriter, Read, Write};
use std::os::windows::process::CommandExt;
use std::path::Path;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::ipc::Channel;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;

const INTEGRATION_PS1: &str = include_str!("integration.ps1");

/// Where a terminal's output goes: the window showing it, plus recent output so another
/// window can take the terminal over (tab dragged out) and repaint it.
struct Sink {
    chan: Channel<String>,
    history: String,
}

/// ponytail: 1 MB replay buffer per terminal; older output is lost on a tab move.
const HISTORY_BYTES: usize = 1 << 20;

struct Pty {
    writer: Box<dyn Write + Send>,
    master: Box<dyn MasterPty + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    sink: Arc<Mutex<Sink>>,
}

#[derive(Default)]
struct Ptys(Mutex<HashMap<u32, Pty>>);

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

fn find_in_path(exe: &str) -> Option<PathBuf> {
    std::env::split_paths(&std::env::var_os("PATH")?)
        .map(|d| d.join(exe))
        .find(|p| p.is_file())
}

fn shell_command(cwd: Option<&str>) -> Result<CommandBuilder, String> {
    let shell = find_in_path("pwsh.exe").unwrap_or_else(|| "powershell.exe".into());
    let script = std::env::temp_dir().join("mabo-integration.ps1");
    // BOM so Windows PowerShell 5.1 reads the script's Unicode glyphs as UTF-8.
    std::fs::write(&script, format!("\u{feff}{INTEGRATION_PS1}")).map_err(err)?;
    let mut cmd = CommandBuilder::new(shell);
    cmd.args(["-NoLogo", "-NoExit", "-Command", &format!(". '{}'", script.display())]);
    match cwd.filter(|d| std::path::Path::new(d).is_dir()) {
        Some(dir) => cmd.cwd(dir),
        None => {
            if let Some(home) = std::env::var_os("USERPROFILE") {
                cmd.cwd(home);
            }
        }
    }
    // Don't leak a parent agent session (e.g. when launched from Claude Code) into new shells;
    // a nested `claude` would otherwise act as a child session (wrong --resume list, etc).
    for (key, _) in std::env::vars_os() {
        let k = key.to_string_lossy().to_ascii_uppercase();
        // Session markers only; user config such as CLAUDE_CONFIG_DIR is kept.
        if k == "CLAUDECODE" || k == "CLAUDE_PID" || k == "CLAUDE_EFFORT" || k.starts_with("CLAUDE_CODE_") {
            cmd.env_remove(key);
        }
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("TERM_PROGRAM", "mabo");
    cmd.env("MABO_VERSION", env!("CARGO_PKG_VERSION"));
    Ok(cmd)
}

#[tauri::command]
fn pty_spawn(
    app: AppHandle,
    ptys: State<Ptys>,
    id: u32,
    cols: u16,
    rows: u16,
    cwd: Option<String>,
    on_data: Channel<String>,
) -> Result<(), String> {
    let pair = native_pty_system()
        .openpty(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
        .map_err(err)?;
    let mut child = pair.slave.spawn_command(shell_command(cwd.as_deref())?).map_err(err)?;
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().map_err(err)?;
    let writer = pair.master.take_writer().map_err(err)?;
    let killer = child.clone_killer();
    let sink = Arc::new(Mutex::new(Sink { chan: on_data, history: String::new() }));
    ptys.0.lock().unwrap().insert(id, Pty { writer, master: pair.master, killer, sink: sink.clone() });

    std::thread::spawn(move || {
        let mut buf = [0u8; 16 * 1024];
        let mut carry = Vec::new();
        while let Ok(n @ 1..) = reader.read(&mut buf) {
            let text = util::decode_utf8(&mut carry, &buf[..n]);
            if text.is_empty() {
                continue;
            }
            let mut sink = sink.lock().unwrap();
            util::push_capped(&mut sink.history, &text, HISTORY_BYTES);
            // A closed window just misses output until another one attaches.
            let _ = sink.chan.send(text);
        }
    });
    // ConPTY keeps the reader open after the shell exits, so watch the child instead
    // and drop the master (closing the pseudoconsole) once it's gone.
    std::thread::spawn(move || {
        let _ = child.wait();
        app.state::<Ptys>().0.lock().unwrap().remove(&id);
        let _ = app.emit("pty-exit", id);
    });
    Ok(())
}

/// Points a running terminal at a new window (tab dragged out) and replays its recent output.
#[tauri::command]
fn pty_attach(ptys: State<Ptys>, id: u32, on_data: Channel<String>) -> Result<(), String> {
    let map = ptys.0.lock().unwrap();
    let mut sink = map.get(&id).ok_or("no such terminal")?.sink.lock().unwrap();
    on_data.send(sink.history.clone()).map_err(err)?;
    sink.chan = on_data;
    Ok(())
}

#[tauri::command]
fn pty_write(ptys: State<Ptys>, id: u32, data: String) -> Result<(), String> {
    let mut map = ptys.0.lock().unwrap();
    let pty = map.get_mut(&id).ok_or("no such terminal")?;
    pty.writer.write_all(data.as_bytes()).map_err(err)
}

#[tauri::command]
fn pty_resize(ptys: State<Ptys>, id: u32, cols: u16, rows: u16) -> Result<(), String> {
    let map = ptys.0.lock().unwrap();
    let pty = map.get(&id).ok_or("no such terminal")?;
    pty.master
        .resize(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
        .map_err(err)
}

#[tauri::command]
fn pty_kill(ptys: State<Ptys>, id: u32) {
    if let Some(mut pty) = ptys.0.lock().unwrap().remove(&id) {
        let _ = pty.killer.kill();
    }
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Paste {
    Text { text: String },
    Paths { paths: Vec<String> },
    Empty,
}

fn save_png(img: arboard::ImageData) -> Result<String, String> {
    // ponytail: files pile up in %TEMP%\mabo-paste; Windows' temp cleanup handles them.
    let dir = std::env::temp_dir().join("mabo-paste");
    std::fs::create_dir_all(&dir).map_err(err)?;
    let ms = SystemTime::now().duration_since(UNIX_EPOCH).map_err(err)?.as_millis();
    let path = dir.join(format!("paste-{ms}.png"));
    let file = BufWriter::new(std::fs::File::create(&path).map_err(err)?);
    let mut enc = png::Encoder::new(file, img.width as u32, img.height as u32);
    enc.set_color(png::ColorType::Rgba);
    enc.set_depth(png::BitDepth::Eight);
    enc.write_header().map_err(err)?.write_image_data(&img.bytes).map_err(err)?;
    Ok(path.to_string_lossy().into_owned())
}

/// Text pastes as text; an image becomes a temp PNG path; copied files paste as paths.
#[tauri::command]
fn clipboard_paste() -> Result<Paste, String> {
    let mut cb = arboard::Clipboard::new().map_err(err)?;
    if let Ok(files) = cb.get().file_list() {
        if !files.is_empty() {
            let paths = files.iter().map(|p| p.to_string_lossy().into_owned()).collect();
            return Ok(Paste::Paths { paths });
        }
    }
    if let Ok(text) = cb.get_text() {
        if !text.is_empty() {
            return Ok(Paste::Text { text });
        }
    }
    match cb.get_image() {
        Ok(img) => Ok(Paste::Paths { paths: vec![save_png(img)?] }),
        Err(_) => Ok(Paste::Empty),
    }
}

#[tauri::command]
fn clipboard_copy(text: String) -> Result<(), String> {
    arboard::Clipboard::new().map_err(err)?.set_text(text).map_err(err)
}

const MAX_DOC_BYTES: u64 = 5 * 1024 * 1024;

#[tauri::command]
fn read_text(path: String) -> Result<String, String> {
    let len = std::fs::metadata(&path).map_err(err)?.len();
    if len > MAX_DOC_BYTES {
        return Err(format!("file is {} MB; limit is 5 MB", len / 1024 / 1024));
    }
    let bytes = std::fs::read(&path).map_err(err)?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

#[tauri::command]
fn resolve_paths(cwd: Option<String>, candidates: Vec<String>) -> Vec<Option<String>> {
    candidates
        .iter()
        .map(|c| util::resolve_path(cwd.as_deref(), c).map(|p| p.to_string_lossy().into_owned()))
        .collect()
}

const CREATE_NO_WINDOW: u32 = 0x0800_0000;

/// Runs `reg query` and returns the value data of the first REG_SZ line.
fn reg_value(key: &str, value: Option<&str>) -> Option<String> {
    let mut cmd = std::process::Command::new("reg");
    cmd.args(["query", key]).creation_flags(CREATE_NO_WINDOW);
    match value {
        Some(v) => cmd.args(["/v", v]),
        None => cmd.arg("/ve"),
    };
    let out = String::from_utf8_lossy(&cmd.output().ok()?.stdout).into_owned();
    let line = out.lines().find(|l| l.contains("REG_SZ"))?;
    Some(line.split_once("REG_SZ")?.1.trim().to_string())
}

fn default_browser() -> Option<String> {
    let prog = reg_value(
        r"HKCU\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice",
        Some("ProgId"),
    )?;
    util::exe_from_command(&reg_value(&format!(r"HKCR\{prog}\shell\open\command"), None)?)
}

fn vscode() -> Option<PathBuf> {
    let env_dir = |k: &str| std::env::var_os(k).map(PathBuf::from);
    [
        env_dir("LOCALAPPDATA").map(|d| d.join(r"Programs\Microsoft VS Code\Code.exe")),
        env_dir("ProgramFiles").map(|d| d.join(r"Microsoft VS Code\Code.exe")),
        // code.cmd lives in <install>\bin
        find_in_path("code.cmd").and_then(|c| Some(c.parent()?.parent()?.join("Code.exe"))),
    ]
    .into_iter()
    .flatten()
    .find(|p| p.is_file())
}

/// Visible subfolders of `path`, sorted case-insensitively.
#[tauri::command]
fn list_dirs(path: String) -> Result<Vec<String>, String> {
    use std::os::windows::fs::MetadataExt;
    const HIDDEN_OR_SYSTEM: u32 = 0x2 | 0x4;
    let mut names: Vec<String> = std::fs::read_dir(&path)
        .map_err(err)?
        .flatten()
        .filter(|e| e.path().is_dir())
        .filter(|e| e.metadata().is_ok_and(|m| m.file_attributes() & HIDDEN_OR_SYSTEM == 0))
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort_by_key(|n| n.to_lowercase());
    Ok(names)
}

#[tauri::command]
fn home_dir() -> Option<String> {
    std::env::var("USERPROFILE").ok()
}

#[tauri::command]
fn is_dir(path: String) -> bool {
    Path::new(&path).is_dir()
}

/// Opens a path with the default app, the default browser, or VS Code.
#[tauri::command]
fn open_with(app: AppHandle, path: String, how: String) -> Result<(), String> {
    if !Path::new(&path).exists() {
        return Err(format!("{path} no longer exists"));
    }
    let (exe, arg) = match how.as_str() {
        "default" => return app.opener().open_path(path, None::<&str>).map_err(err),
        "browser" => match default_browser() {
            Some(exe) => (exe, util::file_url(&path)),
            None => return app.opener().open_url(util::file_url(&path), None::<&str>).map_err(err),
        },
        "vscode" => (vscode().ok_or("VS Code not found")?.to_string_lossy().into_owned(), path),
        _ => return Err(format!("unknown target {how}")),
    };
    std::process::Command::new(exe).arg(arg).spawn().map(drop).map_err(err)
}

/// Recently run shell commands (PSReadLine history), newest first.
#[tauri::command]
fn shell_history() -> Vec<String> {
    let Some(appdata) = std::env::var_os("APPDATA") else { return Vec::new() };
    let file = PathBuf::from(appdata).join(r"Microsoft\Windows\PowerShell\PSReadLine\ConsoleHost_history.txt");
    // ponytail: reads the whole file; PSReadLine caps it at 4096 entries by default.
    std::fs::read(file).map(|b| util::recent_commands(&String::from_utf8_lossy(&b), 200)).unwrap_or_default()
}

/// Folder passed on the command line (`mabo --cwd <dir>`, used by the Explorer menu).
#[tauri::command]
fn initial_cwd() -> Option<String> {
    util::cwd_from_args(std::env::args())
}

fn main() {
    let builder = tauri::Builder::default();
    // Must be first: a second launch (e.g. "Open MABO here") opens a tab in the running window.
    // Dev builds skip it so they can run next to an installed MABO.
    #[cfg(not(debug_assertions))]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
        // ponytail: always the first window; if it was closed, other windows ignore the launch.
        let _ = app.emit_to("main", "open-tab", util::cwd_from_args(argv.into_iter()));
        if let Some(win) = app.get_webview_window("main") {
            let _ = win.unminimize();
            let _ = win.set_focus();
        }
    }));
    builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .manage(Ptys::default())
        .invoke_handler(tauri::generate_handler![
            pty_spawn,
            pty_attach,
            pty_write,
            pty_resize,
            pty_kill,
            clipboard_paste,
            clipboard_copy,
            read_text,
            initial_cwd,
            is_dir,
            home_dir,
            shell_history,
            list_dirs,
            open_with,
            resolve_paths
        ])
        .run(tauri::generate_context!())
        .expect("error while running MABO");
}
