//! The app's settings, kept in `settings.json` in its configuration folder
//! (on macOS `~/Library/Application Support/io.github.pfefferniels.keaton`).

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
fn path<R: Runtime>(app: &AppHandle<R>) -> Option<std::path::PathBuf> {
    app.path().app_config_dir().ok().map(|dir| dir.join("settings.json"))
}

/// The settings on disk; the defaults when there are none or they cannot be read.
pub fn load<R: Runtime>(app: &AppHandle<R>) -> Settings {
    path(app).and_then(|path| std::fs::read(path).ok()).and_then(|bytes| serde_json::from_slice(&bytes).ok()).unwrap_or_default()
}

/// Changes the settings and writes them; a failure to write leaves them as they were on disk.
pub fn update<R: Runtime>(app: &AppHandle<R>, change: impl FnOnce(&mut Settings)) {
    let mut settings = load(app);
    change(&mut settings);
    if let (Some(path), Ok(json)) = (path(app), serde_json::to_vec_pretty(&settings)) {
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(path, json);
    }
}
