# Usage Harbor panel indicator

This extension uses the MIT license included in this directory. It uses the GNOME Shell extension APIs and contains no third-party logos.

Install the Usage Harbor CLI first. Copy this directory to `~/.local/share/gnome-shell/extensions/usage-harbor@local`, run `glib-compile-schemas ~/.local/share/gnome-shell/extensions/usage-harbor@local/schemas`, then enable the extension with the GNOME Extensions app. Restart the shell session if the extension is not listed. The indicator calls `usage-harbor limits --json` at startup and every five minutes by default. In extension preferences, set a CLI path or choose a refresh interval of 1, 3, 5 or 15 minutes. An empty path searches the session PATH, `npm_config_prefix/bin`, `NVM_BIN`, `~/.npm-global/bin`, `~/.volta/bin`, Scoop shims, Homebrew and `~/.local/bin`. It makes no network requests.

The panel shows the highest current finite percentage. The menu lists all returned windows, including unavailable, unlimited, stale and estimated readings. An incomplete label means at least one returned window is stale or unavailable. A CLI error replaces the previous reading with an unavailable state.
