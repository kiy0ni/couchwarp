//! What the site's pages may ask the app, through `window.__TAURI_INTERNALS__`. Each
//! command is allowed in `capabilities/site.json`, for the site's address only.

use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use couchwarp_host::account::{self, Provider};
use tauri::ipc::Channel;
use tauri::{AppHandle, State};

use crate::Site;
use crate::hosting::{Hosting, HostingState, StartRequest, WindowInfo, shareable_windows};
use crate::updates::{Available, Progress, Updates};

/// Blocking work (system calls, HTTPS requests) off the thread that draws the window.
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> anyhow::Result<T> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| format!("{error:#}"))
}

#[tauri::command]
pub async fn list_windows() -> Result<Vec<WindowInfo>, String> {
    blocking(|| Ok(shareable_windows()?.iter().map(WindowInfo::from).collect())).await
}

/// A small picture of the window as a `data:` address, or null when it shows nothing.
#[tauri::command]
pub async fn window_preview(id: String) -> Result<Option<String>, String> {
    blocking(move || {
        let Some(window) = shareable_windows()?
            .into_iter()
            .find(|window| window.id.to_string() == id)
        else {
            return Ok(None);
        };
        Ok(window
            .preview()
            .ok()
            .map(|jpeg| format!("data:image/jpeg;base64,{}", STANDARD.encode(jpeg))))
    })
    .await
}

#[tauri::command]
pub fn hosting_state(hosting: State<'_, Hosting>) -> HostingState {
    hosting.state()
}

#[tauri::command]
pub fn start_hosting(
    app: AppHandle,
    site: State<'_, Site>,
    hosting: State<'_, Hosting>,
    request: StartRequest,
) -> Result<(), String> {
    hosting.start(app, site.address(), request)
}

#[tauri::command]
pub fn stop_hosting(hosting: State<'_, Hosting>) {
    hosting.stop();
}

/// Starts the shared game again after it closed; hosting picks up its new window.
/// Pauses (`true`) or resumes the running game: no picture, no input meanwhile.
#[tauri::command]
pub fn set_halted(hosting: State<'_, Hosting>, halted: bool) {
    hosting.set_halted(halted);
}

#[tauri::command]
pub async fn relaunch_game(app: AppHandle) -> Result<(), String> {
    use tauri::Manager;
    blocking(move || app.state::<Hosting>().relaunch_game()).await
}

/// The token this computer keeps for the site, so the page can sign its window in too.
#[tauri::command]
pub fn saved_session(site: State<'_, Site>) -> Option<String> {
    account::token(&site.address())
}

/// Signs in through the system browser. Returns the new token.
#[tauri::command]
pub async fn sign_in(site: State<'_, Site>, provider: String) -> Result<String, String> {
    let provider = match provider.as_str() {
        "discord" => Provider::Discord,
        "google" => Provider::Google,
        _ => return Err("unknown-provider".to_owned()),
    };
    let server = site.address();
    blocking(move || {
        account::sign_in(&server, provider, |_| {})?;
        account::token(&server).ok_or_else(|| anyhow::anyhow!("the session was not kept"))
    })
    .await
}

/// Keeps a session the page obtained with a password, so hosting carries the account.
#[tauri::command]
pub async fn save_session(site: State<'_, Site>, token: String) -> Result<(), String> {
    let server = site.address();
    blocking(move || account::remember(&server, &token)).await
}

#[tauri::command]
pub async fn sign_out(site: State<'_, Site>) -> Result<(), String> {
    let server = site.address();
    blocking(move || account::sign_out(&server).map(|_| ())).await
}

/// Whether guests' keys and mice can reach the game. Never shows a system prompt.
#[tauri::command]
pub fn input_allowed() -> bool {
    couchwarp_host::platform::input_allowed()
}

/// Whether the system's firewall lets guests reach this app. Only Windows can say no.
#[tauri::command]
pub async fn firewall_allowed() -> Result<bool, String> {
    blocking(crate::firewall::allowed).await
}

/// Lets guests through the firewall, after the administrator prompt. Answers whether they
/// now get through.
#[tauri::command]
pub async fn allow_firewall() -> Result<bool, String> {
    blocking(|| {
        crate::firewall::allow()?;
        crate::firewall::allowed()
    })
    .await
}

/// Sends the page every PlayStation and Switch controller's input reports, for their
/// motion sensors: the app's web view cannot read them itself.
#[tauri::command]
pub fn watch_controllers(app: AppHandle, on_report: Channel<crate::motion::Report>) {
    crate::motion::watch(app, on_report);
}

/// The controllers whose motion the app reads now.
#[tauri::command]
pub fn motion_controllers() -> Vec<String> {
    crate::motion::controllers()
}

/// Whether guests' controllers can play into games on this computer.
#[tauri::command]
pub async fn controller_support() -> Result<crate::controllers::Support, String> {
    blocking(|| Ok(crate::controllers::support())).await
}

/// Installs what guests' controllers need: VIIPER on Windows, a udev rule on Linux.
#[tauri::command]
pub async fn install_controller_support() -> Result<crate::controllers::Support, String> {
    blocking(|| {
        crate::controllers::install()?;
        Ok(crate::controllers::support())
    })
    .await
}

/// Starts the app again: macOS applies a permission granted in the settings to new
/// processes only, and screen recording needs it every time.
#[tauri::command]
pub fn restart_app(app: AppHandle, hosting: State<'_, Hosting>) {
    hosting.stop_and_wait();
    app.restart();
}

/// Forgets what macOS remembers about this app for one permission, then asks again.
///
/// An app signed without a stable identity (every version before 0.2) looks like a new
/// app to macOS after each update: the old entry stays ticked in the settings but no
/// longer matches, and ticking it again does nothing. Resetting removes that entry, and
/// the request adds one for this version.
#[tauri::command]
pub async fn repair_permission(app: AppHandle, pane: String) -> Result<(), String> {
    let service = match pane.as_str() {
        "screen" => "ScreenCapture",
        "input" => "Accessibility",
        _ => return Err("unknown-pane".to_owned()),
    };
    if !cfg!(target_os = "macos") {
        return Ok(());
    }
    let identifier = app.config().identifier.clone();
    blocking(move || {
        let status = std::process::Command::new("/usr/bin/tccutil")
            .args(["reset", service, &identifier])
            .status()?;
        anyhow::ensure!(status.success(), "tccutil answered {status}");
        Ok(())
    })
    .await?;
    if pane == "input" {
        couchwarp_host::platform::ask_input_permission();
    } else {
        couchwarp_host::platform::ask_screen_permission();
    }
    Ok(())
}

/// Opens the system settings where the app is allowed to record the screen or to send
/// keys. Only a Mac asks for these.
#[tauri::command]
pub fn open_privacy_settings(app: AppHandle, pane: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let anchor = match pane.as_str() {
        "screen" => "Privacy_ScreenCapture",
        "input" => "Privacy_Accessibility",
        _ => return Err("unknown-pane".to_owned()),
    };
    if !cfg!(target_os = "macos") {
        return Ok(());
    }
    app.opener()
        .open_url(
            format!("x-apple.systempreferences:com.apple.preference.security?{anchor}"),
            None::<&str>,
        )
        .map_err(|error| error.to_string())
}

/// Opens the bubble into its panel, or closes it back into a pill. Answers which way the
/// panel unfolds, so the page can lay it out from that side.
#[tauri::command]
pub fn set_bubble_open(app: AppHandle, open: bool) -> Result<crate::bubble::Direction, String> {
    crate::bubble::set_open(&app, open).map_err(|error| error.to_string())
}

/// Shows or hides, on the closed bubble, that someone asks to join.
#[tauri::command]
pub fn set_bubble_notice(app: AppHandle, shown: bool) -> Result<(), String> {
    crate::bubble::set_notice(&app, shown).map_err(|error| error.to_string())
}

/// Brings the main window forward, from the bubble.
#[tauri::command]
pub fn show_main_window(app: AppHandle) -> Result<(), String> {
    use tauri::Manager;
    let window = app.get_webview_window("main").ok_or("no-main-window")?;
    window.unminimize().map_err(|error| error.to_string())?;
    window.show().map_err(|error| error.to_string())?;
    window.set_focus().map_err(|error| error.to_string())
}

/// The version waiting to be installed, if the last look found one.
#[tauri::command]
pub fn update_available(updates: State<'_, Updates>) -> Option<Available> {
    updates.available()
}

/// This app's version, as released.
#[tauri::command]
pub fn app_version(app: AppHandle) -> String {
    app.package_info().version.to_string()
}

/// Looks for a newer version now, as the person asked. `None` means this is the latest.
/// A development build is never offered one: its version is not a released one.
#[tauri::command]
pub async fn check_for_update(app: AppHandle) -> Result<Option<Available>, String> {
    if tauri::is_dev() {
        return Ok(None);
    }
    crate::updates::check(&app)
        .await
        .map_err(|error| format!("{error:#}"))
}

/// Downloads and installs the waiting version, then restarts the app into it.
#[tauri::command]
pub async fn install_update(app: AppHandle, on_progress: Channel<Progress>) -> Result<(), String> {
    crate::updates::install(&app, on_progress)
        .await
        .map_err(|error| format!("{error:#}"))
}
