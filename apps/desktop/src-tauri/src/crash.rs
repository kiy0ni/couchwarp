//! Crash reports. A panic writes what happened to a file in the app's data folder before
//! the app goes down; the next time the window opens, the page takes the files
//! (`take_crash_reports`) and sends them, unless the person turned error reports off.

use std::backtrace::Backtrace;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

/// Crashes kept at most, newest first: an app crashing at every start fills nothing.
const MAX_KEPT: usize = 5;
/// The hosting session's thread, named in `hosting.rs`.
const HOSTING_THREAD: &str = "host";

#[derive(Serialize, Deserialize)]
pub struct CrashReport {
    message: String,
    backtrace: String,
    version: String,
    hosting: bool,
}

fn folder(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_data_dir()
        .ok()
        .map(|dir| dir.join("crashes"))
}

/// Writes every panic of this app to its own file, then lets the usual hook print it.
pub fn install(app: &AppHandle) {
    let Some(dir) = folder(app) else {
        tracing::warn!("no data folder: crashes will not be reported");
        return;
    };
    let version = app.package_info().version.to_string();
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let payload = info
            .payload()
            .downcast_ref::<&str>()
            .map(|text| (*text).to_owned())
            .or_else(|| info.payload().downcast_ref::<String>().cloned())
            .unwrap_or_else(|| "panic".to_owned());
        let location = info
            .location()
            .map(|at| format!(" at {}:{}", at.file(), at.line()))
            .unwrap_or_default();
        let report = CrashReport {
            message: format!("{payload}{location}"),
            backtrace: Backtrace::force_capture().to_string(),
            version: version.clone(),
            hosting: std::thread::current().name() == Some(HOSTING_THREAD),
        };
        // Nothing can be done about a crash report that cannot be written: the app is
        // already going down, and the usual hook still prints the panic.
        let _ = save(&dir, &report);
        previous(info);
    }));
}

fn save(dir: &Path, report: &CrashReport) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|elapsed| elapsed.as_millis())
        .unwrap_or_default();
    let text = serde_json::to_string(report).map_err(std::io::Error::other)?;
    fs::write(dir.join(format!("crash-{millis}.json")), text)
}

/// The saved crashes, newest first, removed from the disk once read.
#[tauri::command]
pub fn take_crash_reports(app: AppHandle) -> Vec<CrashReport> {
    let Some(dir) = folder(&app) else {
        return Vec::new();
    };
    let Ok(entries) = fs::read_dir(&dir) else {
        return Vec::new();
    };
    let mut paths: Vec<PathBuf> = entries
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .filter(|path| path.extension().is_some_and(|ext| ext == "json"))
        .collect();
    paths.sort();
    paths.reverse();
    let reports = paths
        .iter()
        .take(MAX_KEPT)
        .filter_map(|path| fs::read_to_string(path).ok())
        .filter_map(|text| serde_json::from_str(&text).ok())
        .collect();
    for path in &paths {
        if let Err(error) = fs::remove_file(path) {
            tracing::warn!(%error, "could not remove a crash report");
        }
    }
    reports
}
