//! The app's settings, kept in `settings.json` in its configuration folder
//! (on macOS `~/Library/Application Support/io.github.pfefferniels.keaton`).

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime};

/// What the app remembers from one launch to the next. A setting missing in
/// the file has its default, `false`.
#[derive(Debug, Default, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Settings {
    /// The MCP endpoint was turned off.
    pub mcp_off: bool,
    /// Assistants may not run scripts in the page (the MCP tool `run_script`).
    pub mcp_scripts_off: bool,
    /// Keaton has made itself the app that opens .mus files once already.
    pub default_app_set: bool,
}

/// The settings' file, or `None` when the system names no configuration folder.
fn path<R: Runtime>(app: &AppHandle<R>) -> Option<PathBuf> {
    app.path().app_config_dir().ok().map(|dir| dir.join("settings.json"))
}

/// The settings on disk; the defaults when there are none or they cannot be read.
pub fn load<R: Runtime>(app: &AppHandle<R>) -> Settings {
    path(app).and_then(|path| std::fs::read(path).ok()).and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

/// Puts `json` in the file at `path`, whose folder it makes if need be: all
/// of it, or after an error what the file held before.
fn replace(path: &Path, json: &[u8]) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir)?;
    }
    let fresh = path.with_extension("json.new");
    std::fs::write(&fresh, json)?;
    std::fs::rename(fresh, path)
}

/// Changes the settings and writes them; a failure to write leaves them as they were on disk.
pub fn update<R: Runtime>(app: &AppHandle<R>, change: impl FnOnce(&mut Settings)) {
    let mut settings = load(app);
    change(&mut settings);
    if let (Some(path), Ok(json)) = (path(app), serde_json::to_vec_pretty(&settings)) {
        let _ = replace(&path, &json);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_failed_write_keeps_the_settings_there_were() {
        let dir = std::env::temp_dir().join(format!("keaton-settings-{}", std::process::id()));
        let path = dir.join("new/settings.json");
        replace(&path, b"{}").unwrap();
        replace(&path, b"[]").unwrap();
        assert_eq!(std::fs::read(&path).unwrap(), b"[]");
        // A folder in the way of the fresh file stands for a disk that takes no more.
        std::fs::create_dir(path.with_extension("json.new")).unwrap();
        assert!(replace(&path, b"{}").is_err());
        assert_eq!(std::fs::read(&path).unwrap(), b"[]");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
