//! The panic shortcut, Ctrl+Alt+P: something private shows up, or a guest misbehaves, and
//! one press freezes the picture guests see and lets go of every input, whatever app is
//! in front. The same press lets the game go on.

use tauri::plugin::TauriPlugin;
use tauri::{Manager, Runtime};
use tauri_plugin_global_shortcut::{Code, Modifiers, Shortcut, ShortcutState};

use crate::hosting::Hosting;

/// Ctrl+Alt with a letter: a combination games almost never use, on every system.
fn shortcut() -> Shortcut {
    Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyP)
}

pub fn plugin<R: Runtime>() -> TauriPlugin<R> {
    tauri_plugin_global_shortcut::Builder::new()
        .with_shortcuts([shortcut()])
        .expect("the panic shortcut is a valid one")
        .with_handler(|app, pressed, event| {
            if *pressed == shortcut() && event.state() == ShortcutState::Pressed {
                app.state::<Hosting>().toggle_halt();
            }
        })
        .build()
}
