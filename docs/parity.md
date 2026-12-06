# Synthetic daily parity

Run `node scripts/parity-ccusage.cjs` on macOS with ccusage 20.1.2 already on PATH. The script checks the executable version inside the offline sandbox before comparing. The script creates two synthetic days in a fresh temporary home and removes it after the run. It imports those logs into Usage Harbor and compares daily input, output, cache creation, cache read and cost. It prints each difference and exits with a nonzero status when totals differ. It reports why it skips if ccusage is absent, if the platform or sandbox is unsupported, or if the executable is outside the supported system paths. The matching native executable is resolved for the standard npm launcher. The pinned native executable in the configured npm cache or an isolated temporary installation is also supported. Executables in the user home are copied into the temporary home before running in the sandbox. Cache discovery runs npm in a read-only, offline sandbox and allows it to read the user npm configuration. Custom config locations and project-specific settings are not used. Other user-managed installations are not run because their dependencies may require access to the real home directory. Other launcher layouts may fail closed. It never downloads the tool.

The comparison runs ccusage with offline pricing in a sandbox that denies network access. It uses UTC for the comparison. Usage Harbor's daily reports normally use the local time zone, so logs near midnight can fall on different days if the other tool uses a different zone.

Usage Harbor includes cache read and creation tokens in its input total. The comparison separates those fields before checking them. Usage Harbor prices calls with its bundled catalog. ccusage may use a different catalog or pricing rules, so a cost difference does not by itself establish a token mismatch.

## Comparison on synthetic logs

On 2026-12-05 UTC, ccusage 20.1.2 and Usage Harbor read the same two synthetic Claude Code records using UTC day boundaries. All token counts matched exactly. Costs matched within the script's USD 0.000001 tolerance.

| UTC day | Fresh input | Cache creation | Cache read | Output | Usage Harbor cost | ccusage cost |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 2026-12-01 | 1000 | 200 | 300 | 50 | $0.00459 | $0.0045899999999999995 |
| 2026-12-02 | 500 | 100 | 400 | 70 | $0.003045 | $0.003045 |

The first cost differs only in floating point representation. There were no token gaps. Usage Harbor used its bundled catalog and ccusage used its offline pricing. Different catalog versions or pricing rules can produce cost differences on other logs. This check does not establish parity for other models, versions or real usage.

The tool was obtained with the explicitly approved `npx --yes ccusage@20.1.2 --help` in a fresh temporary home. The comparison used the installed native executable, not npx. The command below preserves the command form and sandbox policy, with placeholders for the generated temporary paths. The synthetic fixture was `$fixture/.claude/projects/fixture/fixture.jsonl`. The fixture home was the working directory and was removed after the run.

```sh
task_root='/private/tmp/<temporary-root>'
fixture="$task_root/run/tmp/<fixture-home>"
tool="$task_root/cache/npm/_npx/<cache-id>/node_modules/@ccusage/ccusage-darwin-arm64/bin/ccusage"
profile=$(cat <<EOF
(version 1) (allow default) (deny network*) (deny file-read* (subpath "/Users") (subpath "/Library") (subpath "/Volumes") (subpath "/private/etc") (subpath "/private/var") (subpath "/usr/local") (subpath "/opt")) (deny file-read-data (require-all (subpath "/private/tmp") (require-not (subpath "$task_root")))) (deny file-write* (require-all (require-not (subpath "$task_root/run")) (require-not (subpath "/dev")))) (deny mach-lookup (global-name "com.apple.securityd") (global-name "com.apple.SecurityServer"))
EOF
)
cd "$fixture"
env -i HOME="$fixture" USERPROFILE="$fixture" TMPDIR="$fixture" \
  XDG_CONFIG_HOME="$fixture/config" XDG_CACHE_HOME="$fixture/cache" XDG_DATA_HOME="$fixture/data" \
  CLAUDE_CONFIG_DIR="$fixture/.claude" CODEX_HOME="$fixture/.codex" DO_NOT_TRACK=1 TZ=UTC PATH=/usr/bin:/bin \
  /usr/bin/sandbox-exec -p "$profile" "$tool" daily --json --offline --timezone UTC
```

The one-off macOS sandbox denied network, real user home, common system data and other temporary paths. It denied writes outside the temporary run directory except `/dev`, and denied the named keychain services. The tool's offline telemetry status reported disabled by `DO_NOT_TRACK`. The initial npx download and help ran with network access, so telemetry or other network behavior during that step was not independently verified.

The first comparison used a broader one-off sandbox. A revised default-deny profile later ran the script and its conditional parity test against the same native executable with both days matching. Independent synthetic probes of the restrictive profile denied outside reads and writes, a symlink escape and a loopback TCP connection, while allowing a fixture write. CI still skips the external comparison when the executable is absent. Other platforms and launcher layouts were not verified.
