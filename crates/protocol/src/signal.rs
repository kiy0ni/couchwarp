//! JSON messages between the host and the room server, over a WebSocket.
//!
//! The room server only relays WebRTC negotiation; video and input never pass through it.

use serde::{Deserialize, Serialize};

use crate::room::{ChatMessage, GuestRole, PadType, RoomSettings, RoomState, SeatedPad};

/// Assigned by the room server, unique within a room.
pub type GuestId = u32;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum EdgeToHost {
    /// `console_key` opens the host console, a page to manage the room from any device.
    RoomCreated {
        code: String,
        console_key: String,
        /// STUN and TURN servers, with credentials, for the host to keep a relay of its own:
        /// from a network that blocks UDP, guests can still reach it through the relay.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        ice_servers: Vec<IceServer>,
    },
    GuestJoined {
        guest_id: GuestId,
        name: String,
        /// A phone playing as this guest's controller: its input counts as theirs, and it
        /// receives no picture.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        companion_of: Option<GuestId>,
    },
    GuestLeft {
        guest_id: GuestId,
    },
    Signal {
        from: GuestId,
        payload: SignalPayload,
    },
    RoomState {
        state: RoomState,
    },
    Chat {
        message: ChatMessage,
    },
    /// The host or a moderator moved a player: the controllers of slots `from` and `to`
    /// swap places (either may be empty).
    SwapSlots {
        from: u8,
        to: u8,
    },
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum HostToEdge {
    Signal {
        to: GuestId,
        payload: SignalPayload,
    },
    Configure {
        settings: RoomSettings,
    },
    SetRole {
        guest_id: GuestId,
        role: GuestRole,
    },
    SetPermissions {
        guest_id: GuestId,
        pads: bool,
        keyboard: bool,
        mouse: bool,
    },
    /// Lets someone at the door in, or turns them away.
    Admit {
        guest_id: GuestId,
        accept: bool,
    },
    SetPadType {
        guest_id: GuestId,
        pad_type: PadType,
    },
    Kick {
        guest_id: GuestId,
        ban: bool,
    },
    NextTurn,
    Chat {
        text: String,
    },
    Close,
    /// Which guest controller plays as which player, sent each time it changes.
    Slots {
        slots: Vec<SeatedPad>,
    },
    SwapSlots {
        from: u8,
        to: u8,
    },
}

/// A STUN or TURN server, as WebRTC describes one: `turn:host:port?transport=udp` URLs.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct IceServer {
    pub urls: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub username: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub credential: Option<String>,
}

/// WebRTC negotiation. The guest always makes the offer; the host answers.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum SignalPayload {
    Offer {
        sdp: String,
    },
    Answer {
        sdp: String,
    },
    Candidate {
        candidate: String,
        sdp_mid: Option<String>,
    },
}
