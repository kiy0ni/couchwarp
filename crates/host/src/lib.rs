//! Couchwarp host: shares one game window with guests who join from a browser.
//!
//! The command line (`main.rs`) and the desktop app (`apps/desktop`) both drive a
//! [`session`]: pick a window, open a room, stream until someone stops it.

pub mod account;
mod audio;
#[cfg(any(target_os = "macos", test))]
mod avcc;
mod bitrate;
#[cfg(any(target_os = "linux", test))]
mod cursor;
#[cfg(any(windows, test))]
mod ds4;
pub mod game;
mod host;
mod input;
// Elsewhere only its tests run, which leave a few codes unused.
#[cfg(any(target_os = "linux", test))]
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
mod linux_input;
mod net;
#[cfg(any(windows, test))]
mod nv12;
#[cfg(any(target_os = "macos", test))]
mod pad_keys;
#[cfg(any(windows, target_os = "linux", test))]
mod pc_keys;
mod peer;
mod ping;
pub mod platform;
#[cfg(any(target_os = "linux", test))]
mod pulse;
pub mod session;
mod signaling;
#[cfg(any(windows, target_os = "linux", test))]
mod software_h264;
mod stats;
mod stun;
mod thumbnail;
mod turn;
mod video;
#[cfg(any(windows, test))]
mod xinput;

pub use couchwarp_protocol::room::Admission;
pub use host::SettingsRequest;
