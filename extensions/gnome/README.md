# Usage Harbor panel indicator

This extension uses the MIT license included in this directory. It uses the GNOME Shell extension APIs and contains no third-party logos.

Install the Usage Harbor CLI on the desktop session's PATH first. Copy this directory to `~/.local/share/gnome-shell/extensions/usage-harbor@local`, then enable the extension with the GNOME Extensions app. Restart the shell session if the extension is not listed. The indicator calls `usage-harbor limits --json` at startup and every five minutes. It makes no network requests.

The panel shows the highest current finite percentage. The menu lists all returned windows, including unavailable, unlimited, stale and estimated readings. An incomplete label means at least one returned window is stale or unavailable. A CLI error replaces the previous reading with an unavailable state.
