# Synthetic daily parity

Run `node scripts/parity-ccusage.cjs` on macOS with ccusage already installed on a system PATH. The script creates two synthetic days in a fresh temporary home and removes it after the run. It imports those logs into Usage Harbor and compares daily input, output, cache creation, cache read and cost. It prints each difference and exits with a nonzero status when totals differ. It reports why it skips if ccusage is absent, if the platform or sandbox is unsupported, or if the executable is outside the supported system paths. User-managed installations are not run because their dependencies may require access to the real home directory. It never downloads the tool.

The comparison runs ccusage with offline pricing in a sandbox that denies network access. It uses UTC for the comparison. Usage Harbor's daily reports normally use the local time zone, so logs near midnight can fall on different days if the other tool uses a different zone.

Usage Harbor includes cache read and creation tokens in its input total. The comparison separates those fields before checking them. Usage Harbor prices calls with its bundled catalog. ccusage may use a different catalog or pricing rules, so a cost difference does not by itself establish a token mismatch.

No live comparison has been established by this document. Run the script to see the result for the installed version and bundled prices.
