# Usage Harbor status for VS Code

This extension shows the highest reported usage percentage in the status bar. Install the Usage Harbor CLI. The extension searches PATH, the npm global prefix, Scoop shims, Homebrew and `~/.local/bin`, in that order. If it cannot find the CLI, select the status bar item to set its path. The `usageHarbor.cliPath` setting is empty by default for automatic discovery and can be set only in user settings. The `usageHarbor.refresh` setting offers 1, 3, 5 or 15 minutes and defaults to 3 minutes. Use Reset Setting in VS Code to restore either default. Changes take effect immediately.

An estimate, stale reading, unknown freshness or incomplete result is labelled. If all reported limits are unlimited, the status says so. If no usable limit is available, it shows unavailable. The tooltip identifies the selected account and window and shows when the reading was taken. The extension makes no network requests.
