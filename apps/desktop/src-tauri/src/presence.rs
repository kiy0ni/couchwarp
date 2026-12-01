//! The host's Discord status while a game runs: "Overcooked 2, 2 of 5", through the Discord
//! app on this computer. With the host's say-so, a "Join" button opens the game's link.
//! Discord not running is no error: the status simply does not show, and the next update
//! tries again.

use std::sync::mpsc::{Sender, channel};

use discord_rich_presence::activity::{Activity, Assets, Button, Party, Timestamps};
use discord_rich_presence::{DiscordIpc, DiscordIpcClient};
use tracing::debug;

/// What the status says. The host counts as a player.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct GameActivity {
    pub game: String,
    pub title: String,
    pub players: u32,
    pub seats: u32,
    /// Unix seconds, for the "elapsed" timer.
    pub started: i64,
    pub join_link: Option<String>,
    /// The site's address, for the Couchwarp picture.
    pub site: String,
}

/// Talks to the local Discord app on its own thread; dropping it clears the status.
pub struct Presence {
    updates: Sender<GameActivity>,
}

impl Presence {
    pub fn start(client_id: String) -> Self {
        let (updates, received) = channel::<GameActivity>();
        let spawned = std::thread::Builder::new()
            .name("discord".into())
            .spawn(move || {
                let mut client: Option<DiscordIpcClient> = None;
                for activity in received {
                    if client.is_none() {
                        let mut fresh = DiscordIpcClient::new(&client_id);
                        match fresh.connect() {
                            Ok(()) => client = Some(fresh),
                            Err(error) => {
                                debug!(%error, "Discord is not running: no status");
                                continue;
                            }
                        }
                    }
                    if let Some(open) = client.as_mut()
                        && let Err(error) = open.set_activity(build(&activity))
                    {
                        debug!(%error, "Discord closed: the status waits for it");
                        client = None;
                    }
                }
                if let Some(mut open) = client {
                    // The game is over; Discord forgets the status as the connection closes.
                    let _ = open.clear_activity();
                    let _ = open.close();
                }
            });
        if let Err(error) = spawned {
            debug!(%error, "no thread for the Discord status");
        }
        Self { updates }
    }

    pub fn show(&self, activity: GameActivity) {
        // The thread only stops with this sender: a failed send means it never started.
        let _ = self.updates.send(activity);
    }
}

fn build(activity: &GameActivity) -> Activity<'_> {
    let details = if activity.game.is_empty() {
        activity.title.as_str()
    } else {
        activity.game.as_str()
    };
    let mut built = Activity::new()
        .details(details)
        .state(activity.title.as_str())
        .timestamps(Timestamps::new().start(activity.started))
        .party(Party::new().size([
            i32::try_from(activity.players).unwrap_or(i32::MAX),
            i32::try_from(activity.seats).unwrap_or(i32::MAX),
        ]))
        .assets(
            Assets::new()
                .large_image(format!("{}/icon-512.png", activity.site))
                .large_text("Couchwarp"),
        );
    if let Some(link) = &activity.join_link {
        built = built.buttons(vec![Button::new("Join", link.as_str())]);
    }
    built
}
