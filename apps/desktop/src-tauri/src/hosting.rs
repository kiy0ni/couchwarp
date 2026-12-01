//! The hosting session behind the Host page: at most one at a time, on its own thread
//! with its own async runtime, like the command line. The page follows it through the
//! `hosting` event and `hosting_state`.

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use couchwarp_host::game::{RELAUNCH_DELAY, Relaunches};
use couchwarp_host::platform::capture::{GameWindow, list_windows};
use couchwarp_host::session::{self, Event, Options};
use couchwarp_host::{Admission, SettingsRequest};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter};
use tokio::sync::{mpsc, oneshot};
use tracing::warn;

use crate::awake::KeepAwake;
use crate::bubble;
use crate::presence::{GameActivity, Presence};

/// How long closing the app waits for the room to hear that it closed.
const FAREWELL: Duration = Duration::from_secs(3);

/// A window that can be shared, as the page lists it.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowInfo {
    /// A string: window handles can exceed what a JavaScript number holds exactly.
    pub id: String,
    pub app: String,
    pub title: String,
}

impl From<&GameWindow> for WindowInfo {
    fn from(window: &GameWindow) -> Self {
        Self {
            id: window.id.to_string(),
            app: window.app.clone(),
            title: window.title.clone(),
        }
    }
}

/// The windows of other apps, largest first: the game is rarely a small one.
pub fn shareable_windows() -> anyhow::Result<Vec<GameWindow>> {
    let own = std::process::id() as i32;
    let mut windows: Vec<GameWindow> = list_windows()?
        .into_iter()
        .filter(|window| window.pid != own)
        .collect();
    windows.sort_by_key(|window| {
        let (width, height) = window.stream_size(u32::MAX);
        std::cmp::Reverse(u64::from(width) * u64::from(height))
    });
    Ok(windows)
}

fn find_window(id: &str) -> anyhow::Result<Option<GameWindow>> {
    Ok(shareable_windows()?
        .into_iter()
        .find(|window| window.id.to_string() == id))
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatsView {
    pub fps: f64,
    pub median_ms: f64,
    pub bitrate_mbps: f64,
    pub guests: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(
    tag = "state",
    rename_all = "camelCase",
    rename_all_fields = "camelCase"
)]
pub enum HostingState {
    /// Not hosting. `error` says why the last session ended, if it failed.
    Idle {
        error: Option<String>,
    },
    Starting {
        window: WindowInfo,
    },
    Live {
        window: WindowInfo,
        code: String,
        console_key: String,
        stats: Option<StatsView>,
        no_input_permission: bool,
        /// The game is behind another window: guests' keyboards and mice wait.
        input_paused: bool,
        public_needs_account: bool,
        /// The game closed: the room waits for it, and guests are told.
        game_closed: bool,
        /// The game's program is known, so the app can start it again.
        can_relaunch: bool,
        /// The app is starting the game again on its own.
        relaunching: bool,
        /// The host paused the game: no picture, no input.
        halted: bool,
    },
}

/// What the page asks for when it starts hosting.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartRequest {
    pub window_id: String,
    pub title: Option<String>,
    pub game: Option<String>,
    pub max_players: Option<u8>,
    pub public: bool,
    pub turn_minutes: Option<u32>,
    pub fps: u32,
    pub bitrate_mbps: u32,
    pub max_height: u32,
    pub keep_awake: bool,
    /// Guests' keys wait while the game window is not in front.
    pub focus_lock: bool,
    /// macOS: guests' mice move the real cursor. Pages before 0.2.6 do not say.
    #[serde(default)]
    pub system_pointer: bool,
    /// The small window over the game, while it runs.
    pub bubble: bool,
    /// Start the game again on its own when it closes. Pages before 0.3.0 do not say.
    #[serde(default)]
    pub auto_relaunch: bool,
    /// Show the game on the host's Discord profile. Pages before 0.3.0 do not say.
    #[serde(default)]
    pub discord: Option<DiscordStatus>,
    /// From the game's profile: who comes in, the relay, the latency limit. Pages before
    /// 0.3.0 send none, and the room's defaults apply.
    #[serde(default)]
    pub admission: Option<Admission>,
    #[serde(default)]
    pub relay_only: bool,
    /// Guests straight to the host even when the server has a relay. A field of its own:
    /// `relay_only` stays a plain boolean, as apps of 0.3.0 read it.
    #[serde(default)]
    pub direct: bool,
    #[serde(default)]
    pub ping_limit_ms: Option<u32>,
    /// UDP port for guests, 0 for any free one.
    pub port: u16,
    pub stun: String,
}

/// The host's Discord status during the game.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscordStatus {
    /// The site's Discord application (`/api/config`).
    pub client_id: String,
    /// A "Join" button on the status, for anyone who sees the profile.
    pub join_button: bool,
}

impl StartRequest {
    fn options(&self, server: &str) -> Options {
        let text = |value: Option<String>| {
            value
                .map(|text| text.trim().to_owned())
                .filter(|text| !text.is_empty())
        };
        Options {
            fps: self.fps.clamp(30, 120),
            bitrate_mbps: self.bitrate_mbps.clamp(2, 50),
            max_height: self.max_height.clamp(480, 2160),
            port: self.port,
            stun: text(Some(self.stun.clone())).unwrap_or_else(|| Options::new(server).stun),
            // Only a Mac sends keys to the game alone, so only there may the lock be off.
            ignore_focus: !self.focus_lock && couchwarp_host::platform::KEYS_REACH_GAME_ONLY,
            system_pointer: self.system_pointer,
            settings: SettingsRequest {
                title: text(self.title.clone()),
                game: text(self.game.clone()),
                max_players: self.max_players.map(|players| players.clamp(1, 8)),
                public: self.public,
                // Hiding guests' addresses is the room's default; a game's profile may say.
                relay_only: match (self.relay_only, self.direct) {
                    (true, _) => Some(true),
                    (false, true) => Some(false),
                    (false, false) => None,
                },
                admission: self.admission,
                turn_minutes: self.turn_minutes.map(|minutes| minutes.clamp(1, 60)),
                ping_limit_ms: self.ping_limit_ms.map(|limit| limit.clamp(40, 500)),
            },
            ..Options::new(server)
        }
    }
}

struct Session {
    stop: Option<oneshot::Sender<()>>,
    /// Pauses (`true`) or resumes the game: the panic shortcut and button.
    halts: mpsc::UnboundedSender<bool>,
    thread: JoinHandle<()>,
}

#[derive(Default)]
pub struct Hosting {
    state: Arc<Mutex<Option<HostingState>>>,
    session: Mutex<Option<Session>>,
    /// The shared game's program, to start it again if it closes.
    program: Arc<Mutex<Option<PathBuf>>>,
}

impl Hosting {
    pub fn state(&self) -> HostingState {
        self.state
            .lock()
            .expect("never poisoned")
            .clone()
            .unwrap_or(HostingState::Idle { error: None })
    }

    /// Starts sharing the window `request.window_id` with guests of `server`.
    pub fn start(
        &self,
        app: AppHandle,
        server: String,
        request: StartRequest,
    ) -> Result<(), String> {
        let mut session = self.session.lock().expect("never poisoned");
        if session.as_ref().is_some_and(|s| !s.thread.is_finished()) {
            return Err("already-hosting".to_owned());
        }
        let info = find_window(&request.window_id)
            .map_err(|error| error.to_string())?
            .as_ref()
            .map(WindowInfo::from)
            .ok_or("window-gone")?;
        let publish = Publisher {
            app,
            state: self.state.clone(),
            bubble: request.bubble,
        };
        publish.set(HostingState::Starting {
            window: info.clone(),
        });

        let (stop_tx, stop) = oneshot::channel();
        let (halts_tx, halts) = mpsc::unbounded_channel();
        let options = request.options(&server);
        let keep_awake = request.keep_awake;
        let auto_relaunch = request.auto_relaunch;
        let status = request.discord.clone().map(|discord| StatusPlan {
            discord,
            game: request.game.clone().unwrap_or_default().trim().to_owned(),
            title: request.title.clone().unwrap_or_default().trim().to_owned(),
            seats: u32::from(request.max_players.unwrap_or(4)) + 1,
            site: server.clone(),
        });
        let program = self.program.clone();
        let thread = std::thread::Builder::new()
            .name("host".to_owned())
            .spawn(move || {
                // Found again on this thread: a window handle stays on the thread using it.
                let _awake = keep_awake.then(KeepAwake::start);
                // The host looks for virtual controllers once, as the game starts.
                crate::controllers::ensure_running();
                let outcome = match find_window(&info.id) {
                    Ok(Some(window)) => {
                        let found = couchwarp_host::game::executable(window.pid);
                        program.lock().expect("never poisoned").clone_from(&found);
                        let channels = Channels { stop, halts };
                        let game = GameProgram {
                            program: found,
                            auto_relaunch,
                            status,
                        };
                        run(&window, info, options, &server, channels, &publish, game)
                    }
                    Ok(None) => Err(anyhow::anyhow!("the window closed before the game started")),
                    Err(error) => Err(error),
                };
                publish.set(HostingState::Idle {
                    error: outcome.err().map(|error| format!("{error:#}")),
                });
            })
            .map_err(|error| error.to_string())?;
        *session = Some(Session {
            stop: Some(stop_tx),
            halts: halts_tx,
            thread,
        });
        Ok(())
    }

    /// Pauses or resumes the running game. Nothing happens when no game runs.
    pub fn set_halted(&self, halted: bool) {
        if let Some(session) = self.session.lock().expect("never poisoned").as_ref() {
            let _ = session.halts.send(halted);
        }
    }

    /// The panic shortcut: pauses a running game, or resumes a paused one.
    pub fn toggle_halt(&self) {
        if let HostingState::Live { halted, .. } = self.state() {
            self.set_halted(!halted);
        }
    }

    /// Closes the room for everyone. The state turns idle once the room server heard it.
    pub fn stop(&self) {
        if let Some(stop) = self
            .session
            .lock()
            .expect("never poisoned")
            .as_mut()
            .and_then(|session| session.stop.take())
        {
            let _ = stop.send(());
        }
    }

    /// Starts the shared game again, after it closed. The session finds its new window.
    pub fn relaunch_game(&self) -> anyhow::Result<()> {
        let program = self.program.lock().expect("never poisoned").clone();
        let program = program.ok_or_else(|| anyhow::anyhow!("the game's program is unknown"))?;
        couchwarp_host::game::launch(&program)
    }

    /// Stops and waits a little for the room to close, as the app quits.
    pub fn stop_and_wait(&self) {
        self.stop();
        let Some(session) = self.session.lock().expect("never poisoned").take() else {
            return;
        };
        let deadline = Instant::now() + FAREWELL;
        while !session.thread.is_finished() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

/// Keeps the state and tells the page each time it changes.
struct Publisher {
    app: AppHandle,
    state: Arc<Mutex<Option<HostingState>>>,
    /// Shows the bubble while the game is live.
    bubble: bool,
}

impl Publisher {
    fn set(&self, state: HostingState) {
        match state {
            HostingState::Live { .. } if self.bubble => {
                if let Err(error) = bubble::open(&self.app) {
                    warn!(%error, "the bubble did not open");
                }
            }
            HostingState::Idle { .. } => bubble::close(&self.app),
            _ => {}
        }
        *self.state.lock().expect("never poisoned") = Some(state.clone());
        if let Err(error) = self.app.emit("hosting", state) {
            warn!(%error, "hosting state not sent to the page");
        }
    }

    fn update(&self, change: impl FnOnce(&mut HostingState)) {
        let mut state = self.state.lock().expect("never poisoned");
        let Some(current) = state.as_mut() else {
            return;
        };
        change(current);
        let snapshot = current.clone();
        drop(state);
        if let Err(error) = self.app.emit("hosting", snapshot) {
            warn!(%error, "hosting state not sent to the page");
        }
    }
}

/// What the session listens to besides the game: the end of hosting and the panic button.
struct Channels {
    stop: oneshot::Receiver<()>,
    halts: mpsc::UnboundedReceiver<bool>,
}

/// The shared game's program, whether to start it again on its own when it closes, and
/// what to show on Discord.
struct GameProgram {
    program: Option<PathBuf>,
    auto_relaunch: bool,
    status: Option<StatusPlan>,
}

/// The Discord status to show once the room opens.
struct StatusPlan {
    discord: DiscordStatus,
    game: String,
    title: String,
    /// Seats for players, the host included.
    seats: u32,
    site: String,
}

impl StatusPlan {
    fn activity(&self, code: &str, guests: u32, started: i64) -> GameActivity {
        GameActivity {
            game: self.game.clone(),
            title: self.title.clone(),
            players: guests + 1,
            seats: self.seats,
            started,
            join_link: self
                .discord
                .join_button
                .then(|| format!("{}/{code}", self.site)),
            site: self.site.clone(),
        }
    }
}

fn run(
    window: &GameWindow,
    info: WindowInfo,
    options: Options,
    server: &str,
    channels: Channels,
    publish: &Publisher,
    game: GameProgram,
) -> anyhow::Result<()> {
    let token = session::saved_token(server);
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let Channels { stop, halts } = channels;
    runtime.block_on(async {
        let (events_tx, mut events) = mpsc::unbounded_channel();
        let session = session::run(window, options, token, events_tx, halts, async {
            let _ = stop.await;
        });
        let follow = async {
            let mut no_input_permission = false;
            let mut public_needs_account = false;
            let mut relaunches = Relaunches::default();
            let presence = game
                .status
                .as_ref()
                .map(|plan| (plan, Presence::start(plan.discord.client_id.clone())));
            let started = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |elapsed| elapsed.as_secs() as i64);
            let mut room_code = String::new();
            let mut guests_shown = 0;
            let mut relaunch_at: Option<tokio::time::Instant> = None;
            loop {
                let event = tokio::select! {
                    event = events.recv() => match event {
                        Some(event) => event,
                        None => break,
                    },
                    () = until(relaunch_at) => {
                        relaunch_at = None;
                        relaunch(game.program.as_deref());
                        continue;
                    }
                };
                match event {
                    Event::Opened { code, console_key } => {
                        if let Some((plan, presence)) = &presence {
                            presence.show(plan.activity(&code, 0, started));
                        }
                        room_code.clone_from(&code);
                        publish.set(HostingState::Live {
                            window: info.clone(),
                            code,
                            console_key,
                            stats: None,
                            no_input_permission,
                            input_paused: false,
                            public_needs_account,
                            game_closed: false,
                            can_relaunch: game.program.is_some(),
                            relaunching: false,
                            halted: false,
                        });
                    }
                    Event::Stats(stats) => {
                        let guests = u32::try_from(stats.guests).unwrap_or(u32::MAX);
                        if let Some((plan, presence)) = &presence
                            && guests != guests_shown
                        {
                            guests_shown = guests;
                            presence.show(plan.activity(&room_code, guests, started));
                        }
                        publish.update(|state| {
                            if let HostingState::Live { stats: shown, .. } = state {
                                *shown = Some(StatsView {
                                    fps: stats.fps,
                                    median_ms: stats.median_ms,
                                    bitrate_mbps: f64::from(stats.bitrate) / 1e6,
                                    guests: stats.guests,
                                });
                            }
                        });
                    }
                    Event::InputPermission { allowed } => {
                        no_input_permission = !allowed;
                        publish.update(|state| {
                            if let HostingState::Live {
                                no_input_permission: shown,
                                ..
                            } = state
                            {
                                *shown = !allowed;
                            }
                        });
                    }
                    Event::InputPaused { paused } => publish.update(|state| {
                        if let HostingState::Live {
                            input_paused: shown,
                            ..
                        } = state
                        {
                            *shown = paused;
                        }
                    }),
                    Event::Halted { halted } => publish.update(|state| {
                        if let HostingState::Live { halted: shown, .. } = state {
                            *shown = halted;
                        }
                    }),
                    Event::GameClosed { closed } => {
                        let again = closed
                            && game.auto_relaunch
                            && game.program.is_some()
                            && relaunches.allow(Instant::now());
                        relaunch_at = again.then(|| tokio::time::Instant::now() + RELAUNCH_DELAY);
                        publish.update(|state| {
                            if let HostingState::Live {
                                game_closed,
                                relaunching,
                                ..
                            } = state
                            {
                                *game_closed = closed;
                                *relaunching = again;
                            }
                        });
                    }
                    Event::PublicNeedsAccount => public_needs_account = true,
                }
            }
        };
        // The session ends first; its events channel then closes and `follow` drains it.
        let (outcome, ()) = tokio::join!(session, follow);
        outcome
    })
}

/// Waits until `at`, or forever when nothing is planned.
async fn until(at: Option<tokio::time::Instant>) {
    match at {
        Some(at) => tokio::time::sleep_until(at).await,
        None => std::future::pending().await,
    }
}

/// Starts the game again; the session picks up its new window on its own.
fn relaunch(program: Option<&std::path::Path>) {
    let Some(program) = program else {
        return;
    };
    tracing::info!(program = %program.display(), "starting the game again");
    if let Err(error) = couchwarp_host::game::launch(program) {
        warn!(%error, "the game did not start again");
    }
}
