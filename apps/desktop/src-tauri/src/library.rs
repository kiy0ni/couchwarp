//! Games installed on this computer, read from the stores' own files: Steam's libraries
//! and Epic's manifests. Each comes with the link its store opens to start it, so the
//! Host page can start a game and share its window in one go.

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledGame {
    /// `steam:<app id>` or `epic:<app name>`.
    pub id: String,
    pub name: String,
    pub store: &'static str,
    /// The Steam app id, for its cover.
    pub steam_app_id: Option<u32>,
    /// Unix seconds, when the store says.
    pub last_played: Option<u64>,
    #[serde(skip)]
    launch: String,
}

/// Steam's own tools, installed like games but never played.
const STEAM_TOOLS: [&str; 5] = [
    "Proton",
    "Steam Linux Runtime",
    "Steamworks Common Redistributables",
    "SteamVR",
    "Steamworks SDK",
];

/// Installed games, last played first.
#[tauri::command]
pub fn installed_games() -> Vec<InstalledGame> {
    let mut games = steam_games();
    games.extend(epic_games());
    games.sort_by(|a, b| {
        b.last_played
            .cmp(&a.last_played)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
    });
    games
}

/// Starts the game `id` through its store. Only games found installed can be started, so
/// the page cannot have the app open any other link.
#[tauri::command]
pub fn launch_game(app: AppHandle, id: String) -> Result<(), String> {
    let game = installed_games()
        .into_iter()
        .find(|game| game.id == id)
        .ok_or("game-not-installed")?;
    app.opener()
        .open_url(&game.launch, None::<&str>)
        .map_err(|error| error.to_string())
}

fn steam_games() -> Vec<InstalledGame> {
    let Some(root) = steam_root() else {
        return Vec::new();
    };
    let Ok(text) = fs::read_to_string(root.join("steamapps/libraryfolders.vdf")) else {
        return Vec::new();
    };
    library_paths(&text)
        .iter()
        .flat_map(|library| manifests(&library.join("steamapps")))
        .filter_map(|manifest| fs::read_to_string(manifest).ok())
        .filter_map(|text| steam_game(&text))
        .collect()
}

fn manifests(folder: &Path) -> Vec<PathBuf> {
    let Ok(entries) = fs::read_dir(folder) else {
        return Vec::new();
    };
    entries
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .filter(|path| {
            path.file_name()
                .and_then(|name| name.to_str())
                .is_some_and(|name| name.starts_with("appmanifest_") && name.ends_with(".acf"))
        })
        .collect()
}

/// The libraries listed in `libraryfolders.vdf`.
fn library_paths(text: &str) -> Vec<PathBuf> {
    let Some(Value::Object(root)) = parse_vdf(text).into_iter().next().map(|(_, value)| value)
    else {
        return Vec::new();
    };
    root.iter()
        .filter_map(|(_, folder)| match folder {
            Value::Object(fields) => text_of(fields, "path").map(PathBuf::from),
            Value::Text(_) => None,
        })
        .collect()
}

/// One game from its `appmanifest_<id>.acf`, if it is fully installed and not a tool.
fn steam_game(text: &str) -> Option<InstalledGame> {
    let (_, Value::Object(state)) = parse_vdf(text).into_iter().next()? else {
        return None;
    };
    let app_id: u32 = text_of(&state, "appid")?.parse().ok()?;
    let name = text_of(&state, "name")?.to_owned();
    // Flag 4 is "fully installed"; others (downloading, updating) do not start yet.
    let flags: u32 = text_of(&state, "StateFlags")?.parse().ok()?;
    if flags & 4 == 0 || STEAM_TOOLS.iter().any(|tool| name.starts_with(tool)) {
        return None;
    }
    Some(InstalledGame {
        id: format!("steam:{app_id}"),
        name,
        store: "steam",
        steam_app_id: Some(app_id),
        last_played: text_of(&state, "LastPlayed")
            .and_then(|value| value.parse().ok())
            .filter(|&seconds| seconds > 0),
        launch: format!("steam://rungameid/{app_id}"),
    })
}

fn epic_games() -> Vec<InstalledGame> {
    let Some(folder) = epic_manifests() else {
        return Vec::new();
    };
    let Ok(entries) = fs::read_dir(folder) else {
        return Vec::new();
    };
    entries
        .filter_map(|entry| entry.ok().map(|entry| entry.path()))
        .filter(|path| path.extension().is_some_and(|ext| ext == "item"))
        .filter_map(|path| fs::read_to_string(path).ok())
        .filter_map(|text| epic_game(&text))
        .collect()
}

/// One game from an Epic launcher manifest (`.item`, JSON), if it is a complete game.
fn epic_game(text: &str) -> Option<InstalledGame> {
    let item: serde_json::Value = serde_json::from_str(text).ok()?;
    let field = |key: &str| item.get(key).and_then(|value| value.as_str());
    if item
        .get("bIsIncompleteInstall")
        .and_then(serde_json::Value::as_bool)
        == Some(true)
    {
        return None;
    }
    let is_game = item
        .get("AppCategories")
        .and_then(|categories| categories.as_array())
        .is_some_and(|categories| categories.iter().any(|c| c.as_str() == Some("games")));
    if !is_game {
        return None;
    }
    let app = field("AppName")?;
    let namespace = field("CatalogNamespace")?;
    let item_id = field("CatalogItemId")?;
    Some(InstalledGame {
        id: format!("epic:{app}"),
        name: field("DisplayName")?.to_owned(),
        store: "epic",
        steam_app_id: None,
        last_played: None,
        launch: format!(
            "com.epicgames.launcher://apps/{namespace}%3A{item_id}%3A{app}?action=launch&silent=true"
        ),
    })
}

/// Windows finds both stores without it: the registry for Steam, ProgramData for Epic.
#[cfg(not(windows))]
fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}

#[cfg(target_os = "macos")]
fn steam_root() -> Option<PathBuf> {
    Some(home()?.join("Library/Application Support/Steam"))
}

#[cfg(target_os = "linux")]
fn steam_root() -> Option<PathBuf> {
    let home = home()?;
    [
        ".local/share/Steam",
        ".steam/steam",
        ".var/app/com.valvesoftware.Steam/.local/share/Steam",
    ]
    .iter()
    .map(|folder| home.join(folder))
    .find(|root| root.join("steamapps").is_dir())
}

#[cfg(windows)]
fn steam_root() -> Option<PathBuf> {
    use std::os::windows::process::CommandExt;
    /// No console window flashing up while the registry is read.
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    let output = std::process::Command::new("reg")
        .args(["query", r"HKCU\Software\Valve\Steam", "/v", "SteamPath"])
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .ok()?;
    let text = String::from_utf8_lossy(&output.stdout);
    let path = text
        .lines()
        .find_map(|line| line.split("REG_SZ").nth(1))?
        .trim();
    Some(PathBuf::from(path))
}

#[cfg(target_os = "macos")]
fn epic_manifests() -> Option<PathBuf> {
    Some(home()?.join("Library/Application Support/Epic/EpicGamesLauncher/Data/Manifests"))
}

#[cfg(windows)]
fn epic_manifests() -> Option<PathBuf> {
    let data = std::env::var_os("PROGRAMDATA").map(PathBuf::from)?;
    Some(data.join(r"Epic\EpicGamesLauncher\Data\Manifests"))
}

/// Epic has no launcher on Linux.
#[cfg(target_os = "linux")]
fn epic_manifests() -> Option<PathBuf> {
    None
}

/// Valve's KeyValues text: quoted keys, then a quoted value or a braced block.
#[derive(Debug, PartialEq)]
enum Value {
    Text(String),
    Object(Vec<(String, Value)>),
}

fn text_of<'a>(fields: &'a [(String, Value)], key: &str) -> Option<&'a str> {
    fields.iter().find_map(|(name, value)| match value {
        Value::Text(text) if name.eq_ignore_ascii_case(key) => Some(text.as_str()),
        _ => None,
    })
}

fn parse_vdf(text: &str) -> Vec<(String, Value)> {
    let mut tokens = tokens(text).into_iter();
    object(&mut tokens)
}

#[derive(Debug, PartialEq)]
enum Token {
    Quoted(String),
    Open,
    Close,
}

fn object(tokens: &mut impl Iterator<Item = Token>) -> Vec<(String, Value)> {
    let mut fields = Vec::new();
    while let Some(Token::Quoted(key)) = tokens.next() {
        match tokens.next() {
            Some(Token::Quoted(value)) => fields.push((key, Value::Text(value))),
            Some(Token::Open) => fields.push((key, Value::Object(object(tokens)))),
            Some(Token::Close) | None => break,
        }
    }
    fields
}

fn tokens(text: &str) -> Vec<Token> {
    let mut tokens = Vec::new();
    let mut chars = text.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '{' => tokens.push(Token::Open),
            '}' => tokens.push(Token::Close),
            '"' => {
                let mut quoted = String::new();
                while let Some(c) = chars.next() {
                    match c {
                        '"' => break,
                        '\\' => {
                            if let Some(escaped) = chars.next() {
                                quoted.push(escaped);
                            }
                        }
                        _ => quoted.push(c),
                    }
                }
                tokens.push(Token::Quoted(quoted));
            }
            // Comments run to the end of the line.
            '/' if chars.peek() == Some(&'/') => {
                for c in chars.by_ref() {
                    if c == '\n' {
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    tokens
}

#[cfg(test)]
mod tests {
    use super::*;

    const LIBRARIES: &str = r#""libraryfolders"
{
	"0"
	{
		"path"		"/Users/sam/Library/Application Support/Steam"
		"apps" { "3812600" "1003265452" }
	}
	"1" { "path" "D:\\SteamLibrary" }
}"#;

    fn manifest(app_id: u32, name: &str, flags: u32) -> String {
        format!(
            "\"AppState\"\n{{\n\t\"appid\"\t\t\"{app_id}\"\n\t\"name\"\t\t\"{name}\"\n\t\"StateFlags\"\t\t\"{flags}\"\n\t\"LastPlayed\"\t\t\"1787510258\"\n}}"
        )
    }

    #[test]
    fn steam_libraries_are_all_listed_escapes_included() {
        assert_eq!(
            library_paths(LIBRARIES),
            [
                PathBuf::from("/Users/sam/Library/Application Support/Steam"),
                PathBuf::from(r"D:\SteamLibrary")
            ]
        );
    }

    #[test]
    fn installed_steam_games_start_through_steam() {
        let game = steam_game(&manifest(3812600, "ReStory", 4)).expect("a game");
        assert_eq!(game.id, "steam:3812600");
        assert_eq!(game.launch, "steam://rungameid/3812600");
        assert_eq!(game.last_played, Some(1787510258));
    }

    #[test]
    fn downloads_and_steam_tools_are_not_games() {
        assert!(steam_game(&manifest(1, "Overcooked! 2", 1026)).is_none());
        assert!(steam_game(&manifest(1493710, "Proton Experimental", 4)).is_none());
    }

    #[test]
    fn epic_games_start_through_the_launcher() {
        let item = r#"{"DisplayName":"Fall Guys","AppName":"0a2d9f","CatalogNamespace":"ns",
            "CatalogItemId":"item","AppCategories":["public","games","applications"]}"#;
        let game = epic_game(item).expect("a game");
        assert_eq!(game.name, "Fall Guys");
        assert_eq!(
            game.launch,
            "com.epicgames.launcher://apps/ns%3Aitem%3A0a2d9f?action=launch&silent=true"
        );
        assert!(epic_game(&item.replace("\"games\",", "")).is_none());
        assert!(epic_game(&item.replace('{', "{\"bIsIncompleteInstall\":true,")).is_none());
    }
}
