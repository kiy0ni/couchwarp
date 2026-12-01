//! The shared state of a room and the commands that change it.
//! Field meanings and limits: `packages/protocol/src/room.ts`.

use serde::{Deserialize, Serialize};

use crate::signal::GuestId;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum GuestRole {
    Moderator,
    Player,
    Spectator,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Visibility {
    Link,
    Public,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PadType {
    #[default]
    #[serde(rename = "xbox360")]
    Xbox360,
    #[serde(rename = "dualshock4")]
    DualShock4,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum HotseatMode {
    Off,
    Manual,
    Timer,
}

/// Who comes in without the host's yes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum Admission {
    #[default]
    Ask,
    Friends,
    Open,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Hotseat {
    pub mode: HotseatMode,
    pub minutes: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomSettings {
    pub title: String,
    pub game: String,
    pub max_players: u8,
    pub visibility: Visibility,
    pub relay_only: bool,
    pub hotseat: Hotseat,
    /// Missing from rooms opened before the host could let people in.
    #[serde(default)]
    pub admission: Admission,
    /// A player whose picture latency stays above this many milliseconds is warned, then
    /// becomes a spectator. None: no limit.
    #[serde(default)]
    pub ping_limit_ms: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Member {
    pub id: GuestId,
    pub name: String,
    pub avatar_url: Option<String>,
    pub user_id: Option<String>,
    pub role: GuestRole,
    /// Missing in rooms opened before the host could take controllers away.
    #[serde(default = "allowed")]
    pub pads: bool,
    pub keyboard: bool,
    pub mouse: bool,
    pub pad_type: PadType,
}

/// Someone at the door, waiting for the host's answer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WaitingGuest {
    pub id: GuestId,
    pub name: String,
    pub avatar_url: Option<String>,
    pub user_id: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PublicRefused {
    SignInRequired,
    Disabled,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoomState {
    pub code: String,
    pub settings: RoomSettings,
    pub host_name: String,
    pub members: Vec<Member>,
    pub queue: Vec<GuestId>,
    #[serde(default)]
    pub waiting: Vec<WaitingGuest>,
    pub turn_ends_at: Option<u64>,
    pub public_refused: Option<PublicRefused>,
    pub relay_available: bool,
    /// Which guest controller plays as which player, as the host last said.
    #[serde(default)]
    pub slots: Vec<SeatedPad>,
}

/// Player `slot` (1 to 8) is played by controller `pad` of guest `guest_id`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeatedPad {
    pub slot: u8,
    pub guest_id: GuestId,
    pub pad: u8,
}

fn allowed() -> bool {
    true
}

impl RoomState {
    pub fn member(&self, guest: GuestId) -> Option<&Member> {
        self.members.iter().find(|member| member.id == guest)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChatMessage {
    /// None for the host.
    pub from: Option<GuestId>,
    pub name: String,
    pub text: String,
    /// Unix time in milliseconds.
    pub at: u64,
}
