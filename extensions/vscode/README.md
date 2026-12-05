# Usage Harbor status for VS Code

This extension shows the highest reported usage percentage in the status bar. Install the Usage Harbor CLI and make `usage-harbor` available on the editor's PATH. The extension runs `usage-harbor limits --json` at startup and every three minutes.

An estimate, stale reading, unknown freshness or incomplete result is labelled. If all reported limits are unlimited, the status says so. If no usable limit is available, it shows unavailable. The tooltip identifies the selected account and window and shows when the reading was taken. The extension makes no network requests.
