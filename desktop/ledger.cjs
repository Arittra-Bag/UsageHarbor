"use strict";
const { DatabaseSync } = require("node:sqlite");
const { openSync, writeSync, closeSync } = require("node:fs");
const { createHash } = require("node:crypto");
const { providerUsage } = require("./provider-usage.cjs");
const { windowRunOut, recordFirstCall } = require("./plan-window-details.cjs");

const RANGES = Object.freeze([1, 7, 30, 90]);
const HOUR = 3600000;
const DAY = 86400000;
const QUARTER = 900000;
// Cantelli's inequality: P(X - mean >= k*sd) <= 1 / (1 + k^2). k = sqrt(39) bounds each tail at 2.5%.
const CANTELLI_K = Math.sqrt(39);
const FORECAST_DAYS = 56;
const CALENDAR_DAYS = 182;
const RHYTHM_DAYS = 90;
const BLOCK = 5 * HOUR;
const { SOURCES: LIST, LIMIT_SOURCES, serverLimitKey } = require("./sources.cjs");
const SOURCES = [...LIST.map(source => source.id), "relay"];
const SUBSCRIPTION = Object.fromEntries(LIST.filter(source => source.subscriptionProvider).map(source => [source.subscriptionProvider, source.id]));
// A row without its own client is named after the source's first tool.
const SOURCE_NAMES = { ...Object.fromEntries(LIST.map(({ id, name }) => [id, name.split(",")[0]])), relay: "Relay" };
const LIMIT_ORIGINS = ["log", "statusline", "claude-cache", "claude-app", "codex-check"];
const MINUTE = 60000;
const HISTORY_EVERY = 10 * MINUTE;
// A reading this old with calls logged after it is a floor: more was used since.
const BEHIND_AFTER = 15 * MINUTE;
const HISTORY_KEEP = 30 * DAY;
const HISTORY_DAYS = 14;

// Smallest set of rows, by cost, that reaches 80% of the total.
function pareto(rows) {
  const total = rows.reduce((sum, row) => sum + row.cost, 0);
  let running = 0;
  return rows.map(row => {
    const vital = total > 0 && running < 0.8 * total;
    running += row.cost;
    return { ...row, share: total > 0 ? row.cost / total : 0, cumulative: total > 0 ? running / total : 0, vital };
  });
}

// Concentration stats for a breakdown: 80/20 vital count, cumulative share, top driver names and Gini coefficient.
function paretoSummary(items) {
  const positive = items.filter(item => item && Number.isFinite(item.cost) && item.cost > 0)
    .sort((a, b) => b.cost - a.cost || String(a.name ?? a.id ?? "").localeCompare(String(b.name ?? b.id ?? "")));
  const totalCount = positive.length;
  const total = positive.reduce((sum, item) => sum + item.cost, 0);
  if (!totalCount || total <= 0) return { topCount: 0, totalCount: 0, topShare: 0, topNames: [], gini: 0 };
  let acc = 0;
  let topCount = 0;
  for (const item of positive) {
    acc += item.cost;
    topCount++;
    if (acc >= 0.8 * total - 1e-12) break;
  }
  const asc = [...positive].reverse();
  let weighted = 0;
  for (let i = 0; i < totalCount; i++) weighted += (2 * (i + 1) - totalCount - 1) * asc[i].cost;
  const gini = totalCount > 1 ? Math.max(0, Math.min(1, weighted / (totalCount * total))) : 0;
  return {
    topCount,
    totalCount,
    topShare: acc / total,
    topNames: positive.slice(0, Math.min(3, topCount)).map(item => item.name ?? item.folder ?? item.id ?? "Unknown"),
    gini,
  };
}

// Next-7-day spend from 56 full days. With 56 days, simulated coverage of the range stayed at or above 95%
// for steady, heavy-tailed, idle-heavy and multi-week bursty usage.
function forecast(daily) {
  if (daily.length < FORECAST_DAYS) return null;
  const n = daily.length;
  const mean = daily.reduce((sum, value) => sum + value, 0) / n;
  const sd = Math.sqrt(daily.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (n - 1));
  const spread = CANTELLI_K * sd * Math.sqrt(7 + 49 / n);
  return { expected: 7 * mean, low: Math.max(0, 7 * mean - spread), high: 7 * mean + spread };
}

// offset(ms) is the time zone's UTC offset in ms at that instant. Intl takes microseconds per call, so offsets are
// probed every 6 hours and a change between probes is located to the quarter hour by bisection.
function zoneOffset(timeZone) {
  const format = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "numeric",
    day: "numeric", hour: "numeric", minute: "numeric" });
  const exact = new Map();
  const probe = ms => {
    let value = exact.get(ms);
    if (value === undefined) {
      const p = Object.fromEntries(format.formatToParts(new Date(ms)).map(part => [part.type, part.value]));
      value = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - ms;
      exact.set(ms, value);
    }
    return value;
  };
  const STEP = 6 * HOUR;
  return ms => {
    const quarter = Math.floor(ms / QUARTER) * QUARTER;
    let low = Math.floor(quarter / STEP) * STEP;
    let high = low + STEP;
    const before = probe(low);
    if (before === probe(high)) return before;
    while (high - low > QUARTER) {
      const middle = low + Math.floor((high - low) / 2 / QUARTER) * QUARTER;
      if (probe(middle) === before) low = middle; else high = middle;
    }
    return quarter >= high ? probe(high) : before;
  };
}

const dayString = ms => new Date(ms).toISOString().slice(0, 10);
const addDays = (day, n) => dayString(Date.parse(day) + n * DAY);
const nonNegative = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const text = (value, max = 512) => typeof value === "string" && value && value.length <= max ? value : null;
const finite = value => typeof value === "number" && Number.isFinite(value) ? value : null;
// A seat is kept only as this hash of the organization or account id, so the raw id never reaches the ledger.
// A machine has a handful of seats and every row names one, so hashes are remembered in memory.
const seatHashes = new Map();
const seatHash = id => {
  if (!text(id)) return null;
  // Importers hash the id as they read it. Hashing that again would part their rows from the seat's name and limits.
  if (/^[0-9a-f]{16}$/.test(id)) return id;
  if (!seatHashes.has(id)) {
    if (seatHashes.size >= 256) seatHashes.clear();
    seatHashes.set(id, createHash("sha256").update(id).digest("hex").slice(0, 16));
  }
  return seatHashes.get(id);
};
// Codex rate limit windows by length. An unknown length counts as weekly, as in the app window.
// ISO time from an ISO string, epoch seconds or epoch ms.
const timeMillis = value => typeof value === "number" ? (value < 1e12 ? value * 1000 : value) : typeof value === "string" ? Date.parse(value) : NaN;
const toIso = value => {
  const ms = timeMillis(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};
const toServerIso = value => {
  const date = new Date(timeMillis(value));
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};
const windowName = minutes => minutes === 300 ? "5 hour" : minutes === 10080 || minutes == null ? "weekly" : `${minutes / 60} hour`;

const iso = ms => new Date(ms).toISOString();

// A stored limit value's windows as { name, usedPercent, windowMinutes, resetsAt }, before any are dropped.
function limitWindows(source, value, resetIso = toIso) {
  // Codex rollout logs name two windows in snake case. The live check sends a windows list like every other source.
  if (source === "codex" && !Array.isArray(value.windows)) {
    return [value.primary, value.secondary].filter(window => window && typeof window === "object").map(window => ({
      name: windowName(finite(window.window_minutes)), usedPercent: finite(window.used_percent),
      windowMinutes: finite(window.window_minutes), resetsAt: resetIso(finite(window.resets_at)) }));
  }
  return (Array.isArray(value.windows) ? value.windows : []).filter(window => window && typeof window === "object").map(window => {
    const resetsAt = resetIso(window.resetsAt);
    let windowMinutes = finite(window.windowMinutes);
    // Copilot premium requests reset monthly, so the window runs from the same day a month before.
    if (windowMinutes === null && source === "copilot" && resetsAt) {
      const start = new Date(resetsAt);
      start.setUTCMonth(start.getUTCMonth() - 1);
      windowMinutes = (Date.parse(resetsAt) - start.getTime()) / MINUTE;
    }
    // Copilot also reports requests used of the plan's allowance, or an unlimited plan, which the window shows.
    const counts = source === "copilot" ? { used: finite(window.used), entitlement: finite(window.entitlement), unlimited: window.unlimited === true } : {};
    return { name: text(window.name, 64) ?? windowName(windowMinutes), usedPercent: finite(window.usedPercent), windowMinutes, resetsAt, ...counts };
  });
}

const COLUMNS = `id INTEGER PRIMARY KEY, source TEXT NOT NULL, ext_id TEXT, at TEXT NOT NULL, provider TEXT, model TEXT,
  client TEXT, project TEXT, branch TEXT, session TEXT, endpoint TEXT NOT NULL, status INTEGER NOT NULL, milliseconds INTEGER,
  input INTEGER, cached INTEGER, cache_write INTEGER, cache_write_1h INTEGER, output INTEGER, reasoning INTEGER,
  speed TEXT, geo TEXT, key_hint TEXT, known_cost REAL, cost REAL, saved REAL, agent TEXT, account TEXT, via TEXT, seat TEXT,
  granularity TEXT`;
// Rows with usage, summed per UTC quarter hour and attribution. Keys hold '' for NULL so the unique index sees them.
// Quarter hours keep local buckets exact for every time zone, including +05:30 and +05:45.
const PLANNER_CALLS = `source, model, project, session, agent, input, cached, cache_write AS cacheWrite,
  cache_write_1h AS cacheWrite1h, output, cost, speed, geo, granularity, account, seat, at`;
const ROLLUP = `at TEXT NOT NULL, source TEXT NOT NULL, client TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL,
  project TEXT NOT NULL, branch TEXT NOT NULL, session TEXT NOT NULL, calls INTEGER NOT NULL, input INTEGER NOT NULL,
  cached INTEGER NOT NULL, cache_write INTEGER NOT NULL, output INTEGER NOT NULL, cost REAL NOT NULL, saved REAL NOT NULL,
  unpriced INTEGER NOT NULL, first_at TEXT NOT NULL, last_at TEXT NOT NULL`;
const KEYS = "at, source, client, provider, model, project, branch, session";
const QUARTER_SQL = `substr(at, 1, 14) || CASE WHEN substr(at, 15, 2) < '15' THEN '00' WHEN substr(at, 15, 2) < '30' THEN '15'
  WHEN substr(at, 15, 2) < '45' THEN '30' ELSE '45' END || ':00.000Z'`;
const HAS_USAGE = "(input IS NOT NULL OR output IS NOT NULL OR cost IS NOT NULL)";
const COUNTED_ENDPOINT = "endpoint != '/v1/models' AND endpoint NOT LIKE '/v1/models/%'";
const PLAN_KEY_RE = /^(anthropic|openai):([0-9a-f]{16}|default|account:([^\r\n]{1,128}))$/;
const CUMULATIVE_STATE_SQL = `(key LIKE 'crush:%' OR key LIKE 'droid:%' OR key LIKE 'goose:%' OR key LIKE 'hermes:%'
  OR key LIKE 'fx:%' OR key LIKE 'mistral-vibe:%' OR key LIKE 'zed:%' OR key LIKE 'copilot:%' OR key LIKE 'cline%')`;

function migrateWorktreeProjects(db) {
  const worktreeMatch = `(lower(key) LIKE '%worktree%' OR lower(value) LIKE '%worktree%'
    OR lower(key) LIKE '%-wt-%' OR lower(key) LIKE '%/wt/%' OR lower(key) LIKE '%\\wt\\%'
    OR lower(key) LIKE '%/.wt/%' OR lower(key) LIKE '%\\.wt\\%'
    OR lower(value) LIKE '%/wt/%' OR lower(value) LIKE '%\\wt\\%'
    OR lower(value) LIKE '%/.wt/%' OR lower(value) LIKE '%\\.wt\\%'
    OR lower(key) LIKE '%conductor%workspaces%' OR lower(value) LIKE '%conductor%workspaces%')`;
  let cleared = db.prepare(`DELETE FROM states WHERE NOT ${CUMULATIVE_STATE_SQL} AND ${worktreeMatch}`).run().changes;
  const multiProjectSessions = db.prepare(`SELECT DISTINCT session FROM calls
    WHERE session IS NOT NULL AND project IS NOT NULL GROUP BY session HAVING count(DISTINCT project) > 1`).all();
  if (multiProjectSessions.length) {
    const dropSessionState = db.prepare(`DELETE FROM states WHERE NOT ${CUMULATIVE_STATE_SQL} AND instr(key, ?) > 0`);
    for (const { session } of multiProjectSessions) {
      if (session) cleared += dropSessionState.run(session).changes;
    }
  }
  const hasCrushState = Boolean(db.prepare("SELECT 1 FROM states WHERE key LIKE 'crush:%' LIMIT 1").get());
  db.prepare("DELETE FROM saved WHERE name = 'worktree-project-v1'").run();
  db.prepare("INSERT INTO saved (name, value) VALUES ('worktree-project-v2', ?)").run(cleared > 0 || hasCrushState ? "pending" : "done");
}

function planKeyForRow(provider, seat, account) {
  if (seat) return `${provider}:${seat}`;
  if (account) return `${provider}:account:${account}`;
  return `${provider}:default`;
}

function fallbackPlanLabel(folderAccount, seat) {
  if (folderAccount) return folderAccount;
  if (seat) return seat.slice(0, 8);
  return "Default";
}

function mergeUnseatedPlanAccounts(seatSpend, seatMeta, planRows) {
  for (const entry of [...seatSpend.values()]) {
    if (entry.seat || planRows.has(entry.key)) continue;
    const limitSrc = Object.keys(LIMIT_SOURCES).find(limit => LIMIT_SOURCES[limit] === SUBSCRIPTION[entry.provider]);
    const prefix = `${entry.provider}:account:`;
    const folderAccount = entry.key.startsWith(prefix) ? entry.key.slice(prefix.length) : null;
    const targets = [...seatSpend.values()].filter(other => {
      if (other.provider !== entry.provider || !other.seat) return false;
      const meta = seatMeta.get(`${limitSrc}\n${other.seat}`);
      return Boolean(meta) && (meta.account ?? null) === folderAccount;
    });
    // A folder that switched accounts has more than one seat, so its unseated spend stays under the folder label.
    const target = targets.length === 1 ? targets[0] : null;
    if (target) {
      target.value += entry.value;
      seatSpend.delete(entry.key);
    }
  }
}

function buildPlanAccounts(db, thirty, planRows) {
  const providerOfSource = Object.fromEntries(Object.entries(SUBSCRIPTION).map(([provider, source]) => [source, provider]));
  const sourceToLimit = Object.fromEntries(Object.entries(LIMIT_SOURCES).map(([limit, source]) => [source, limit]));
  const seatMeta = new Map(db.prepare("SELECT seat, source, account, label, org_name AS orgName, seat_tier AS seatTier FROM seats").all()
    .map(row => [row.source + "\n" + row.seat, row]));
  const seatSpend = new Map();
  for (const row of db.prepare(`SELECT source, coalesce(seat, '') AS seat,
      CASE WHEN coalesce(seat, '') = '' THEN coalesce(account, '') ELSE coalesce(max(account), '') END AS account,
      coalesce(sum(cost), 0) AS value
    FROM calls WHERE source IN ('claude-code', 'codex') AND at >= ? AND at <= ? AND ${HAS_USAGE}
    GROUP BY source, coalesce(seat, ''), CASE WHEN coalesce(seat, '') = '' THEN coalesce(account, '') ELSE '' END`).all(...thirty)) {
    const provider = providerOfSource[row.source];
    const key = planKeyForRow(provider, row.seat, row.account);
    const meta = row.seat ? seatMeta.get(`${sourceToLimit[row.source]}\n${row.seat}`) : null;
    seatSpend.set(key, {
      key, provider, source: row.source, seat: row.seat || null,
      label: meta?.label ?? (row.account || "Default"), orgName: meta?.orgName ?? null,
      seatTier: meta?.seatTier ?? null, monthly: planRows.get(key) ?? null, value: row.value,
    });
  }
  for (const [key, monthly] of planRows) {
    const match = PLAN_KEY_RE.exec(key);
    if (!match || seatSpend.has(key)) continue;
    const provider = match[1];
    const folderAccount = match[3] ?? null;
    const seat = !folderAccount && match[2] !== "default" ? match[2] : null;
    const source = SUBSCRIPTION[provider];
    const meta = seat ? seatMeta.get(`${sourceToLimit[source]}\n${seat}`) : null;
    seatSpend.set(key, {
      key, provider, source, seat, label: meta?.label ?? fallbackPlanLabel(folderAccount, seat),
      orgName: meta?.orgName ?? null, seatTier: meta?.seatTier ?? null, monthly, value: 0,
    });
  }
  mergeUnseatedPlanAccounts(seatSpend, seatMeta, planRows);
  return [...seatSpend.values()].sort((a, b) => a.provider.localeCompare(b.provider) || b.value - a.value);
}

function openLedger(filename, { database = null } = {}) {
  const db = database ?? new DatabaseSync(filename);
  const tables = () => new Set(db.prepare("SELECT name FROM sqlite_master").all().map(row => row.name));
  const columns = table => db.prepare(`PRAGMA table_info(${table})`).all().map(column => column.name);
  // NORMAL is safe with WAL: a power cut can lose the last commits but never corrupts the ledger.
  let migrated = false;
  if (!database) initialize();
  function initialize() {
  db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL");
  db.exec("BEGIN IMMEDIATE");
  try {
    const existing = tables();
    // 1.0.3 calls had NOT NULL milliseconds and no attribution, so the table is rebuilt with every row kept.
    if (existing.has("calls") && !columns("calls").includes("source")) {
      db.exec(`ALTER TABLE calls RENAME TO calls_103;
        CREATE TABLE calls (${COLUMNS});
        INSERT INTO calls (id, source, at, provider, model, client, endpoint, status, milliseconds, input, cached, output, reasoning)
          SELECT id, 'relay', at, 'openai', model, client, endpoint, status, milliseconds, input, cached, output, reasoning FROM calls_103;
        DROP TABLE calls_103;`);
      migrated = true;
    }
    createCaps(existing);
    db.exec(`
      CREATE TABLE IF NOT EXISTS calls (${COLUMNS});
      CREATE TABLE IF NOT EXISTS saved (name TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS prices (model TEXT PRIMARY KEY, input REAL NOT NULL, cached REAL, output REAL NOT NULL);
      CREATE TABLE IF NOT EXISTS plans (provider TEXT PRIMARY KEY, monthly REAL NOT NULL);
      CREATE TABLE IF NOT EXISTS states (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS limits (source TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS seat_limits (source TEXT NOT NULL, seat TEXT NOT NULL, is_default INTEGER NOT NULL,
        value TEXT NOT NULL, PRIMARY KEY (source, seat));
      CREATE TABLE IF NOT EXISTS limit_history (source TEXT NOT NULL, name TEXT NOT NULL, at TEXT NOT NULL,
        used_percent REAL, resets_at TEXT);
      CREATE TABLE IF NOT EXISTS seats (seat TEXT PRIMARY KEY, source TEXT, account TEXT, label TEXT, org_name TEXT,
        org_type TEXT, seat_tier TEXT, role TEXT, email TEXT, updated_at TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS limit_history_key ON limit_history(source, name, at);
      CREATE INDEX IF NOT EXISTS limit_history_at ON limit_history(at);
      CREATE INDEX IF NOT EXISTS calls_at ON calls(at);
      CREATE INDEX IF NOT EXISTS calls_client_at ON calls(client, at);
      CREATE INDEX IF NOT EXISTS calls_source_at ON calls(source, at);
      CREATE UNIQUE INDEX IF NOT EXISTS calls_ext_id ON calls(ext_id) WHERE ext_id IS NOT NULL;
      DROP INDEX IF EXISTS calls_model;
    `);
    // 1.0.4 and 2.0 calls gain attribution columns in place. Old rows keep null, which reads as unknown.
    let reprice = migrated;
    for (const column of ["agent", "account", "via", "seat", "granularity"]) {
      if (columns("calls").includes(column)) continue;
      db.exec(`ALTER TABLE calls ADD COLUMN ${column} TEXT`);
      // A ledger from before 2.0 holds calls on models that had no price then, so every call is priced once more.
      if (column === "via") reprice = true;
    }
    // 2.0 limit readings say where they came from, when they were seen and which seat they belong to. From 2.3 an added
    // folder's check also names its folder, so revoking that folder drops all of its readings.
    for (const column of ["origin", "observed_at", "seat", "account"]) {
      if (!columns("limit_history").includes(column)) db.exec(`ALTER TABLE limit_history ADD COLUMN ${column} TEXT`);
    }
    // After the account column exists. The sources list counts calls per source and account from this index alone.
    db.exec("CREATE INDEX IF NOT EXISTS calls_source_account_at ON calls(source, account, at)");
    // Session totals are few. Their own index finds them without reading every call's granularity.
    db.exec("CREATE INDEX IF NOT EXISTS calls_session_totals ON calls(source, at) WHERE granularity = 'session'");
    // Recorded in the migration's own transaction and cleared by a full reprice, so an upgrade that stops before
    // pricing its old calls prices them on the next launch.
    if (reprice) db.prepare("INSERT OR REPLACE INTO saved (name, value) VALUES ('reprice', 'pending')").run();
    if (!tables().has("rollup")) {
      db.exec(`CREATE TABLE rollup (${ROLLUP}); CREATE UNIQUE INDEX rollup_key ON rollup(${KEYS})`);
      rebuildRollup();
    }
    // One-time migration: re-read previously imported worktree files and multi-project sessions so calls roll up to the parent repository.
    if (!db.prepare("SELECT value FROM saved WHERE name = 'worktree-project-v2'").get()) {
      migrateWorktreeProjects(db);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    db.close();
    throw error;
  }
  }

  function createCaps(existing) {
    if (existing.has("caps")) return;
    db.exec("CREATE TABLE caps (client TEXT PRIMARY KEY, daily REAL NOT NULL)");
    // The token clients table stays for a downgrade, but its caps now live under the client name.
    if (existing.has("clients") && columns("clients").includes("daily_cap")) {
      db.exec("INSERT OR IGNORE INTO caps (client, daily) SELECT name, daily_cap FROM clients WHERE daily_cap IS NOT NULL");
    }
  }

  function rebuildRollup() {
    db.exec(`DELETE FROM rollup;
      INSERT INTO rollup SELECT ${QUARTER_SQL} AS q, source, coalesce(client, ''), coalesce(provider, ''), coalesce(model, ''),
        coalesce(project, ''), coalesce(branch, ''), coalesce(session, ''), sum(granularity IS NOT 'session'), coalesce(sum(input), 0),
        coalesce(sum(cached), 0), coalesce(sum(cache_write), 0), coalesce(sum(output), 0), coalesce(sum(cost), 0),
        coalesce(sum(saved), 0), count(input) - count(CASE WHEN input IS NOT NULL THEN cost END), min(at), max(at)
      FROM calls WHERE ${HAS_USAGE} GROUP BY q, source, client, provider, model, project, branch, session`);
  }

  const insertCall = db.prepare(`INSERT INTO calls (source, ext_id, at, provider, model, client, project, branch, session,
    endpoint, status, milliseconds, input, cached, cache_write, cache_write_1h, output, reasoning, speed, geo, key_hint,
    known_cost, cost, saved, agent, account, via, seat, granularity) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT (ext_id) WHERE ext_id IS NOT NULL DO NOTHING`);
  const existingCall = db.prepare("SELECT * FROM calls WHERE ext_id = ?");
  const deleteCall = db.prepare("DELETE FROM calls WHERE id = ?");
  const takeRelay = db.prepare(`UPDATE calls SET source = ?, client = ?, endpoint = ?, status = ?, milliseconds = ?, key_hint = ?,
    input = ?, cached = ?, cache_write = ?, cache_write_1h = ?, output = ?, reasoning = ?, speed = ?, geo = ?, known_cost = ?,
    cost = ?, saved = ?, project = coalesce(?, project), branch = coalesce(?, branch), session = coalesce(?, session) WHERE id = ?`);
  const updateMeta = db.prepare("UPDATE calls SET project = ?, branch = ?, session = ? WHERE id = ?");
  const findSessionCalls = db.prepare("SELECT * FROM calls WHERE source = ? AND session = ? AND (project IS NULL OR project != ?)");
  let repairingProjects = db.prepare("SELECT value FROM saved WHERE name = 'worktree-project-v2'").get()?.value === "pending";

  function applyProjectRepairs(list) {
    for (const item of list) {
      const src = text(item?.source, 64);
      const sess = text(item?.session, 256);
      const proj = text(item?.project);
      if (!src || !sess || !proj) continue;
      for (const old of findSessionCalls.all(src, sess, proj)) {
        updateMeta.run(proj, old.branch, old.session, old.id);
        rollup(old, -1);
        rollup({ ...old, project: proj });
      }
    }
  }
  const addRollup = db.prepare(`INSERT INTO rollup VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT (${KEYS}) DO UPDATE SET calls = calls + excluded.calls, input = input + excluded.input,
    cached = cached + excluded.cached, cache_write = cache_write + excluded.cache_write, output = output + excluded.output,
    cost = cost + excluded.cost, saved = saved + excluded.saved, unpriced = unpriced + excluded.unpriced,
    first_at = min(first_at, excluded.first_at), last_at = max(last_at, excluded.last_at)`);
  // Session total rows add no calls, so a key without calls is only empty once no such row is left under it.
  const dropEmptyRollup = db.prepare(`DELETE FROM rollup WHERE ${KEYS.split(", ").map(key => `${key} = ?`).join(" AND ")} AND calls <= 0
    AND NOT EXISTS (SELECT 1 FROM calls WHERE source = rollup.source AND at >= rollup.at AND at < ? AND granularity = 'session'
      AND ${HAS_USAGE} AND ${KEYS.split(", ").slice(2).map(key => `coalesce(${key}, '') = rollup.${key}`).join(" AND ")})`);

  // row uses ledger column names. sign -1 removes a row's share, for an upsert that moves it to a filled project.
  function rollup(row, sign = 1) {
    if (row.input === null && row.output === null && row.cost === null) return;
    const quarter = Math.floor(Date.parse(row.at) / QUARTER) * QUARTER;
    // shortcut: a removed share leaves first_at and last_at of the old key as they were. They only feed session times.
    const key = [iso(quarter), row.source, row.client ?? "", row.provider ?? "", row.model ?? "", row.project ?? "",
      row.branch ?? "", row.session ?? ""];
    // A session total costs money but is not a call, so it leaves the call count alone.
    addRollup.run(...key, row.granularity === "session" ? 0 : sign, sign * (row.input ?? 0), sign * (row.cached ?? 0),
      sign * (row.cache_write ?? 0), sign * (row.output ?? 0), sign * (row.cost ?? 0), sign * (row.saved ?? 0),
      sign * (row.input !== null && row.cost === null ? 1 : 0), row.at, row.at);
    if (sign < 0) dropEmptyRollup.run(...key, iso(quarter + QUARTER));
  }

  let pricer = row => ({ cost: row.knownCost ?? null, saved: null });
  function price(row) {
    try {
      const result = pricer(row);
      return { cost: finite(result?.cost), saved: finite(result?.saved) };
    } catch {
      return { cost: row.knownCost ?? null, saved: null };
    }
  }

  // Rows come from log files and the relay, so each field is checked and anything malformed is dropped or nulled.
  function clean(row) {
    if (!row || typeof row !== "object" || !SOURCES.includes(row.source)) return null;
    const time = typeof row.at === "string" ? Date.parse(row.at) : NaN;
    if (!Number.isFinite(time)) return null;
    return {
      source: row.source, extId: text(row.extId), at: new Date(time).toISOString(), provider: text(row.provider, 128),
      model: text(row.model, 256), client: text(row.client, 128) ?? SOURCE_NAMES[row.source], project: text(row.project),
      branch: text(row.branch), session: text(row.session, 256), endpoint: text(row.endpoint) ?? row.source,
      status: Number.isSafeInteger(row.status) ? row.status : 200, milliseconds: nonNegative(row.milliseconds),
      input: nonNegative(row.input), cached: nonNegative(row.cached), cacheWrite: nonNegative(row.cacheWrite),
      cacheWrite1h: nonNegative(row.cacheWrite1h), output: nonNegative(row.output), reasoning: nonNegative(row.reasoning),
      speed: row.speed === "fast" ? "fast" : null, geo: row.geo === "us" ? "us" : null, keyHint: text(row.keyHint, 16),
      knownCost: finite(row.knownCost) !== null && row.knownCost >= 0 ? row.knownCost : null,
      agent: row.agent === "main" || row.agent === "subagent" ? row.agent : null, account: text(row.account, 128),
      via: text(row.via, 32), seat: seatHash(row.seat), granularity: text(row.granularity, 32),
    };
  }

  // The first row with an ext_id keeps its tokens and cost. Later copies only fill a missing project, branch or session,
  // except a relay row, which replaces an imported one so daily caps, which count relay rows only, see the call.
  function insertOne(input) {
    const row = clean(input);
    if (!row) return 0;
    const { cost, saved } = price(row);
    const result = insertCall.run(row.source, row.extId, row.at, row.provider, row.model, row.client, row.project, row.branch,
      row.session, row.endpoint, row.status, row.milliseconds, row.input, row.cached, row.cacheWrite, row.cacheWrite1h,
      row.output, row.reasoning, row.speed, row.geo, row.keyHint, row.knownCost, cost, saved, row.agent, row.account,
      row.via, row.seat, row.granularity);
    if (result.changes) {
      rollup({ ...row, cache_write: row.cacheWrite, cost, saved });
      budgets.clear();
      return 1;
    }
    const old = existingCall.get(row.extId);
    if (row.source === "relay" && old.source !== "relay") {
      takeRelay.run(row.source, row.client, row.endpoint, row.status, row.milliseconds, row.keyHint, row.input, row.cached,
        row.cacheWrite, row.cacheWrite1h, row.output, row.reasoning, row.speed, row.geo, row.knownCost, cost, saved,
        row.project, row.branch, row.session, old.id);
      rollup(old, -1);
      rollup(existingCall.get(row.extId));
      budgets.clear();
      return 0;
    }
    const nextProject = repairingProjects && old.source === row.source && row.project ? row.project : old.project ?? row.project;
    const nextBranch = old.branch ?? row.branch;
    const nextSession = old.session ?? row.session;
    if (nextProject !== old.project || nextBranch !== old.branch || nextSession !== old.session) {
      updateMeta.run(nextProject, nextBranch, nextSession, old.id);
      rollup(old, -1);
      rollup({ ...old, project: nextProject, branch: nextBranch, session: nextSession });
    }
    return 0;
  }

  function transaction(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  const setState = db.prepare("INSERT OR REPLACE INTO states (key, value) VALUES (?, ?)");
  const putLimit = db.prepare("INSERT OR REPLACE INTO limits (source, value) VALUES (?, ?)");
  const getLimit = db.prepare("SELECT value FROM limits WHERE source = ?");
  // A reading with a seat lives in seat_limits, so two seats of one tool never overwrite each other. The limits table
  // keeps the readings without one, where a 1.x build still finds them.
  const putSeatLimit = db.prepare("INSERT OR REPLACE INTO seat_limits (source, seat, is_default, value) VALUES (?, ?, ?, ?)");
  const getSeatLimit = db.prepare("SELECT value, is_default AS isDefault FROM seat_limits WHERE source = ? AND seat = ?");
  const seatLimits = db.prepare("SELECT is_default AS isDefault, value FROM seat_limits WHERE source = ? ORDER BY seat");
  const otherCodexSeats = db.prepare("UPDATE seat_limits SET is_default = 0 WHERE source = 'codex' AND seat != ?");
  const storedLimit = (source, seat = null) => JSON.parse((seat ? getSeatLimit.get(source, seat) : getLimit.get(source))?.value ?? "null");
  const storedLimits = source => [{ isDefault: 1, value: getLimit.get(source)?.value }, ...seatLimits.all(source)]
    .filter(row => row.value).map(row => ({ isDefault: Boolean(row.isDefault), value: JSON.parse(row.value) }));
  // History rows of the default account: readings without a seat and those of seats stored as the default.
  const DEFAULT_ACCOUNT = "(seat IS NULL OR seat IN (SELECT seat FROM seat_limits WHERE source = limit_history.source AND is_default))";
  const lastReading = db.prepare("SELECT at, used_percent AS usedPercent FROM limit_history WHERE source = ? AND name = ? AND seat IS ? AND account IS ? ORDER BY at DESC LIMIT 1");
  const addReading = db.prepare(`INSERT INTO limit_history (source, name, at, used_percent, resets_at, origin, observed_at, seat, account)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const pruneReadings = db.prepare("DELETE FROM limit_history WHERE at < ?");

  // Latest value per source and seat, plus a history reading per window when its percent moved or 10 minutes passed.
  // origin is the caller's default for a value that does not name its own. A reading is the default account's unless
  // it says isDefault false.
  function storeLimit(source, value, origin) {
    if (!(source in LIMIT_SOURCES)) throw new Error("Unknown limit source.");
    if (!value || typeof value !== "object") throw new Error("A limit value is required.");
    // A cached snapshot names when the tool saw it, so one that is hours old never passes for a fresh reading.
    // A clock that once ran ahead dates a reading in the future. Stored as read now, it cannot block the readings
    // that follow or prune the history.
    const now = new Date().toISOString();
    const past = time => time > now ? now : time;
    const at = past(toIso(value.at) ?? toIso(value.observedAt)) ?? now;
    // A quick read can meet an old file, so an older reading never replaces a newer one.
    const seat = seatHash(value.seat);
    const old = storedLimit(source, seat);
    const stored = old?.revokedCheck && old.origin === "codex-check" ? null : toIso(old?.at);
    // The same bridge payload can lose expired windows between reads, so never replace its original snapshot.
    if (source === "claude" && stored === at && old?.origin === "statusline" && (value.origin ?? origin) === "statusline") return;
    // Saved with the time it was compared by, so a reading without one cannot slip past this check next time.
    const reading = { origin: LIMIT_ORIGINS.includes(value.origin) ? value.origin : origin, observedAt: past(toIso(value.observedAt)) ?? at,
      seat };
    // A desktop app sample has no reset times, so it never replaces a live reading that has them, the order sourceLimit uses.
    const keep = reading.origin === "claude-app" && old && liveLimit(source, Date.parse(now), old)?.windows.some(window => window.resetsAt);
    if (!stored || (at >= stored && !keep)) {
      // A log reading on the Codex check's seat keeps the resets the check banked, with when the check saw them.
      const banked = !old?.revokedCheck && !("resetCredits" in value) && old?.resetCredits ? { resetCredits: old.resetCredits, resetsCheckedAt: old.resetsCheckedAt ?? old.observedAt } : {};
      const extraCheck = source === "codex" && reading.origin === "codex-check" && value.isDefault === false && value.account;
      let fallbackLog = null;
      if (extraCheck) fallbackLog = old?.origin === "log" ? old : old?.fallbackLog;
      let defaultCheck = old?.defaultCheck ?? null;
      if (source === "codex" && reading.origin === "codex-check" && value.isDefault !== false) defaultCheck = { ...value, at, ...reading };
      else if (defaultCheck == null && extraCheck && old?.origin === "codex-check" && old?.isDefault !== false) {
        defaultCheck = { origin: old.origin, at: old.at, observedAt: old.observedAt, seat: old.seat, plan: old.plan, windows: old.windows,
          resetCredits: old.resetCredits };
      }
      const previousChecks = old?.extraChecks ?? (old?.extraCheckAccount && old?.origin === "codex-check"
        ? [{ account: old.extraCheckAccount, reading: old }] : []);
      const extraChecks = extraCheck ? [...previousChecks.filter(check => check.account !== value.account),
        { account: value.account, reading: { ...value, at, ...reading } }] : previousChecks;
      const revokedCheck = source === "codex" && reading.origin !== "codex-check" && old?.revokedCheck === true;
      const json = JSON.stringify({ ...banked, ...value, at, ...reading, ...(fallbackLog && { fallbackLog }),
        ...(extraChecks.length && { extraChecks }), ...(defaultCheck && { defaultCheck }),
        ...(old?.revokedExtraChecks?.length && { revokedExtraChecks: old.revokedExtraChecks }), ...(revokedCheck && { revokedCheck }) });
      // An added folder signed in to the default account's seat leaves that seat the default.
      const isDefault = value.isDefault !== false || Boolean(value.account && getSeatLimit.get(source, seat)?.isDefault);
      if (seat) putSeatLimit.run(source, seat, isDefault ? 1 : 0, json);
      else putLimit.run(source, json);
      // The check reads the account ~/.codex signs in with now, so an account it read before is no longer the default.
      if (seat && reading.origin === "codex-check" && value.isDefault !== false) otherCodexSeats.run(seat);
    } else if (source === "codex" && reading.origin === "codex-check" && value.isDefault === false && value.account && seat) {
      // Concurrent folder checks can arrive out of order, so retain each folder's own verified timestamp.
      const checks = old?.extraChecks ?? [];
      const previous = checks.find(check => check.account === value.account);
      if (!previous || at >= previous.reading.at) {
        const extraChecks = [...checks.filter(check => check.account !== value.account), { account: value.account, reading: { ...value, at, ...reading } }];
        const current = getSeatLimit.get(source, seat);
        putSeatLimit.run(source, seat, current.isDefault, JSON.stringify({ ...old, extraChecks }));
      }
    } else if (source === "codex" && reading.origin === "codex-check" && value.isDefault !== false && seat) {
      // A default check older than a log on its seat still names the account signed in now. The seat becomes the
      // default and keeps the newer log, and only an older default check is replaced.
      if (!old?.defaultCheck || at >= old.defaultCheck.at) {
        putSeatLimit.run(source, seat, 1, JSON.stringify({ ...old, defaultCheck: { ...value, at, ...reading } }));
        otherCodexSeats.run(seat);
      }
    }
    const folder = source === "codex" && value.isDefault === false && typeof value.account === "string" ? value.account : null;
    storeLimitHistory(source, limitWindows(source, value), at, reading, folder);
  }

  function storeLimitHistory(source, windows, at, reading, folder = null) {
    for (const window of windows) {
      // Per folder, so revoking one folder's readings never takes another folder's only reading with them.
      const last = lastReading.get(source, window.name, reading.seat, folder);
      if (last && (at < last.at || (at < iso(Date.parse(last.at) + HISTORY_EVERY) && last.usedPercent === window.usedPercent))) continue;
      addReading.run(source, window.name, at, window.usedPercent, window.resetsAt, reading.origin, reading.observedAt, reading.seat, folder);
    }
    pruneReadings.run(iso(Date.parse(at) - HISTORY_KEEP));
  }

  function storeServerLimit(source, value) {
    if (typeof value.server !== "string" || !/^[A-Za-z0-9._-]{1,60}-[a-f0-9]{8}$/.test(value.server)) return;
    const at = Date.parse(toServerIso(value.at));
    const now = Date.now();
    if (!(at >= now - HISTORY_KEEP)) return;
    const observedAt = iso(Math.min(at, now));
    const windows = limitWindows(source, value, toServerIso).filter(window => Number.isFinite(window.usedPercent) && window.usedPercent >= 0
      && window.windowMinutes > 0 && Number.isFinite(new Date(Date.parse(window.resetsAt) - window.windowMinutes * MINUTE).getTime()));
    if (!windows.length) return;
    const key = serverLimitKey(source, value.server);
    const reading = { origin: "log", observedAt, seat: null };
    // The namespace keeps these samples out of seat storage and out of existing report consumers.
    if (!(storedLimit(key)?.at > observedAt)) putLimit.run(key, JSON.stringify({ at: observedAt, windows, ...reading }));
    storeLimitHistory(key, windows, observedAt, reading);
  }
  const budgets = new Map();
  const capFor = db.prepare("SELECT daily FROM caps WHERE client = ?");
  const spendFor = db.prepare(`SELECT coalesce(sum(cost), 0) AS spent, count(input) - count(CASE WHEN input IS NOT NULL THEN cost END) AS unpriced
    FROM calls WHERE client = ? AND at >= ? AND source = 'relay' AND ${COUNTED_ENDPOINT}`);

  function measureBudget(client, now) {
    const cap = capFor.get(client)?.daily ?? null;
    if (cap === null) return null;
    const spend = spendFor.get(client, new Date(now.getTime() - DAY).toISOString());
    return { cap, spent: spend.spent, unpriced: spend.unpriced };
  }

  // Spend over the last 24 hours against the client's daily cap. Only priced calls can be counted.
  // The relay calls this before every billable call. Summing a busy client's day takes tens of ms on a
  // synchronous database, so each client's result is reused within the same second.
  function budget(client, now = new Date()) {
    const second = Math.floor(now.getTime() / 1000);
    const hit = budgets.get(client);
    if (hit?.second === second) return hit.value;
    const value = measureBudget(client, now);
    budgets.set(client, { second, value });
    return value;
  }

  // A Claude block starts at the hour of the first Claude Code call after a 5 hour gap and lasts 5 hours.
  // shortcut: history starts 48 hours back, so a chain of calls without a 5 hour gap for longer than that may
  // misplace the block start. Read further back if that ever matters.
  function claudeBlock(now) {
    // The 5 hour block belongs to the default account. A second account added as a folder has its own.
    const calls = db.prepare(`SELECT at, cost FROM calls WHERE source = 'claude-code' AND account IS NULL AND at >= ? AND at <= ? ORDER BY at`)
      .all(new Date(now - 48 * HOUR).toISOString(), new Date(now).toISOString());
    let block = null;
    let last = -Infinity;
    for (const call of calls) {
      const at = Date.parse(call.at);
      if (!block || at >= block.end || at - last >= BLOCK) {
        const start = Math.floor(at / HOUR) * HOUR;
        block = { start, end: start + BLOCK, cost: 0, calls: 0 };
      }
      block.cost += call.cost ?? 0;
      block.calls++;
      last = at;
    }
    if (!block || now >= block.end) return null;
    return { start: new Date(block.start).toISOString(), end: new Date(block.end).toISOString(), cost: block.cost, calls: block.calls };
  }

  // A live limit in the shape of section 2: expired or stale windows dropped, the fullest live one binding.
  function liveLimit(source, nowMs, value, includeElapsed) {
    if (value.revokedCheck && value.origin === "codex-check") return null;
    const atMs = Date.parse(toIso(value.at));
    const measured = Number.isFinite(atMs) ? atMs : nowMs;
    const windows = limitWindows(source, value).filter(window => !(window.resetsAt && Date.parse(window.resetsAt) <= nowMs)
      && !(window.windowMinutes !== null && nowMs - measured > window.windowMinutes * MINUTE)).map(window => {
      const start = window.resetsAt && window.windowMinutes !== null ? iso(Date.parse(window.resetsAt) - window.windowMinutes * MINUTE) : null;
      return { ...window, start, ...windowRunOut(window, start, measured, nowMs, includeElapsed) };
    });
    if (!windows.length) return null;
    // Either window can stop the tool first, so the fullest one binds.
    const binding = windows.reduce((best, window) => (window.usedPercent ?? -1) > (best.usedPercent ?? -1) ? window : best, windows[0]);
    // Readings stored before 2.0 name no origin. Then only the statusline wrote Claude's and only logs the others.
    return { kind: "actual", at: toIso(value.at), origin: value.origin ?? (source === "claude" ? "statusline" : "log"),
      observedAt: toIso(value.observedAt) ?? toIso(value.at), seat: text(value.seat, 16),
      plan: text(value.plan, 64), name: binding.name, usedPercent: binding.usedPercent,
      windowMinutes: binding.windowMinutes, resetsAt: binding.resetsAt, runOutAt: binding.runOutAt, windows,
      start: binding.start, end: binding.resetsAt, cost: null, calls: null };
  }

  // The 1.0.4 block estimate, for when no real Claude reading is live.
  function claudeEstimate(nowMs) {
    const block = claudeBlock(nowMs);
    if (!block) return null;
    const window = { name: "5 hour", usedPercent: null, windowMinutes: 300, resetsAt: block.end, start: block.start, runOutAt: null };
    return { kind: "estimate", at: null, plan: null, ...window, windows: [window], ...block };
  }

  // The default account's calls have no account. Another seat's calls carry the folder label its seat was stored with.
  // A verified seat counts its own calls, and on the default account also the default folder's calls that name no seat.
  const callAfter = db.prepare(`SELECT 1 FROM calls WHERE source = ? AND at > ? AND at <= ? AND ${HAS_USAGE}
    AND (? IS NOT NULL OR CASE WHEN ? THEN account IS NULL ELSE account = (SELECT account FROM seats WHERE seat = ?) END)
    AND (? IS NULL OR seat = ? OR (? AND seat IS NULL AND account IS NULL)) LIMIT 1`);
  // The Claude app saves its numbers only every few hours, so an old reading after more calls is marked, not shown as now.
  function usedSince(source, row, nowMs) {
    const at = Date.parse(row.limit.observedAt);
    if (!(nowMs - at > BEHIND_AFTER)) return false;
    const verified = source === "codex" && row.limit.seat && (!row.value.account
      || row.value.seat !== seatHash(`codex-folder:${row.value.account}`)) ? row.limit.seat : null;
    return Boolean(callAfter.get(LIMIT_SOURCES[source], iso(at), iso(nowMs), verified, row.isDefault ? 1 : 0, row.limit.seat ?? null, verified, verified,
      row.isDefault ? 1 : 0));
  }

  // One source's limit in its 1.x shape for the default account, plus bySeat with one live reading per account.
  function sourceLimit(source, nowMs, includeElapsed) {
    const stored = storedLimits(source);
    let live = stored.map(row => {
      const values = source === "codex" && !row.value.revokedCheck
        ? [row.value, ...(row.value.extraChecks ?? []).map(check => check.reading), ...(row.value.defaultCheck ? [row.value.defaultCheck] : [])] : [row.value];
      const limit = values.map(value => liveLimit(source, nowMs, value, includeElapsed)).filter(Boolean)
        .reduce((best, item) => !best || item.at > best.at ? item : best, null);
      return { ...row, limit };
    }).filter(row => row.limit)
      .map(row => ({ ...row, limit: { ...row.limit, usedSince: usedSince(source, row, nowMs),
        ...(source === "codex" && row.value.account && row.value.seat === seatHash(`codex-folder:${row.value.account}`) ? { unverified: true } : {}) } }));
    if (source === "codex") {
      const visibleSeats = new Set(live.map(row => row.value.seat));
      const checked = new Set(stored.flatMap(row => {
        if (row.value.revokedCheck || !visibleSeats.has(row.value.seat)) return [];
        const checks = row.value.extraChecks ?? (row.value.extraCheckAccount && row.value.origin === "codex-check"
          ? [{ account: row.value.extraCheckAccount, reading: row.value }] : []);
        return checks.filter(check => liveLimit(source, nowMs, check.reading)).map(check => check.account);
      }));
      live = live.filter(row => !(checked.has(row.value.account) && row.value.seat === seatHash(`codex-folder:${row.value.account}`)));
    }
    // The desktop app's samples carry no reset times, so a reading that has them comes first. Then the freshest wins.
    const rank = limit => (limit.windows.some(window => window.resetsAt) ? "1" : "0") + (limit.at ?? "");
    const top = live.filter(row => row.isDefault).map(row => row.limit).reduce((best, limit) => !best || rank(limit) > rank(best) ? limit : best, null);
    // The default account can hold a reading with a seat and one without: a log beside a live check, or a reading
    // stored by 1.x. Only the winner stands for it, so one account never shows or alerts twice.
    const bySeat = live.filter(row => !row.isDefault || row.limit === top).map(({ limit }) => ({ seat: limit.seat, windows: limit.windows, origin: limit.origin, observedAt: limit.observedAt, kind: limit.kind, usedSince: limit.usedSince,
      ...(limit.unverified ? { unverified: true } : {}) }));
    // Only other seats have readings: the default account's part is empty and kind says so.
    const limit = top ?? (source === "claude" ? claudeEstimate(nowMs) : null)
      ?? (bySeat.length ? { kind: "none", at: null, plan: null, name: null, usedPercent: null, windows: [] } : null);
    return limit && { ...limit, bySeat };
  }
  const allLimits = (nowMs, windowDetails) => Object.fromEntries(Object.keys(LIMIT_SOURCES)
    .map(source => [source, sourceLimit(source, nowMs, windowDetails && source === "claude")]));

  // The highest reading per window per local day over the last 14 local days, oldest first. The window draws daily
  // maxima, and raw readings every 10 minutes would make each state refresh hundreds of KB.
  function limitHistory(from, nowMs, localDay, midnight) {
    const days = new Map();
    for (const row of db.prepare(`SELECT source, name, at, used_percent AS usedPercent FROM limit_history WHERE at >= ? AND at <= ?
      AND source NOT GLOB 'server:*' AND ${DEFAULT_ACCOUNT} ORDER BY at, rowid`).all(iso(from), iso(nowMs))) {
      const day = localDay(Date.parse(row.at));
      const key = [row.source, row.name, day].join("\n");
      const point = days.get(key);
      if (!point) days.set(key, { source: row.source, at: iso(midnight(day)), name: row.name, usedPercent: row.usedPercent });
      else if (row.usedPercent !== null && !(point.usedPercent >= row.usedPercent)) point.usedPercent = row.usedPercent;
    }
    const history = Object.fromEntries(Object.keys(LIMIT_SOURCES).map(source => [source, []]));
    for (const { source, ...point } of days.values()) history[source]?.push(point);
    return history;
  }

  // What the calls inside a limit's binding window cost, from its start (at most 7 days back, or 31 for Copilot's monthly
  // window) to now. One grouped scan feeds every split, so a heavy week stays one pass over its rows.
  function windowUse(source, limit, nowMs, allAccounts, windowDetails) {
    if (!limit?.start) return null;
    const range = [source, iso(Math.max(Date.parse(limit.start), nowMs - (source === "copilot" ? 31 : 7) * DAY)), iso(nowMs)];
    const from = `FROM calls WHERE source = ? ${allAccounts ? "" : "AND account IS NULL"} AND at >= ? AND at <= ? AND ${HAS_USAGE}`;
    const use = { name: limit.name, start: limit.start, end: limit.resetsAt ?? limit.end, estimated: limit.kind === "estimate", cost: 0, calls: 0, bySession: [],
      byProject: [], byModel: [], byAgent: { main: 0, subagent: 0 }, cacheMisses: [] };
    const sessions = new Map();
    const projects = new Map();
    const models = new Map();
    const add = (map, key, cost, unpriced) => {
      const item = map.get(key) ?? { cost: 0, unpriced: 0 };
      item.cost += cost;
      item.unpriced += unpriced;
      map.set(key, item);
    };
    for (const row of db.prepare(`SELECT session, project, model, agent, via, ${windowDetails ? "min(at) AS firstAt," : ""}
      coalesce(sum(cost), 0) AS cost, count(*) AS calls,
      count(input) - count(CASE WHEN input IS NOT NULL THEN cost END) AS unpriced ${from}
      GROUP BY session, project, model, agent, via`).all(...range)) {
      use.cost += row.cost;
      use.calls += row.calls;
      use.byAgent[row.agent === "subagent" ? "subagent" : "main"] += row.cost;
      if (row.project !== null) add(projects, row.project, row.cost, row.unpriced);
      if (row.model !== null) add(models, row.model, row.cost, row.unpriced);
      if (row.session === null) continue;
      const session = sessions.get(row.session) ?? { session: row.session, folder: null, via: null, cost: 0, calls: 0, unpriced: 0 };
      session.via ??= row.via;
      if (windowDetails) recordFirstCall(session, row.firstAt);
      if (row.project !== null && (session.folder === null || row.project > session.folder)) session.folder = row.project;
      session.cost += row.cost;
      session.calls += row.calls;
      session.unpriced += row.unpriced;
      sessions.set(row.session, session);
    }
    // A session total costs money but is not a call, so it leaves the call counts.
    for (const row of db.prepare(`SELECT session, count(*) AS n FROM calls INDEXED BY calls_session_totals WHERE source = ?
      ${allAccounts ? "" : "AND account IS NULL"} AND at >= ? AND at <= ? AND ${HAS_USAGE} AND granularity = 'session' GROUP BY session`).all(...range)) {
      use.calls -= row.n;
      if (sessions.has(row.session)) sessions.get(row.session).calls -= row.n;
    }
    const ranked = map => [...map].map(([name, { cost, unpriced }]) => ({ name, cost, unpriced }))
      .sort((a, b) => b.cost - a.cost || b.unpriced - a.unpriced || a.name.localeCompare(b.name));
    use.bySession = [...sessions.values()].sort((a, b) => b.cost - a.cost).slice(0, 8);
    use.byProject = ranked(projects);
    use.byModel = ranked(models);
    use.cacheMisses = db.prepare(`SELECT at, session, project AS folder, model, input, coalesce(cached, 0) AS cached, cost ${from}
      AND input > 0 AND coalesce(cached, 0) * 2 < input AND cost IS NOT NULL AND granularity IS NOT 'session'
      ORDER BY cost DESC LIMIT 5`).all(...range)
      .map(row => ({ at: row.at, session: row.session, folder: row.folder, model: row.model, input: row.input,
        cachedShare: row.cached / row.input, cost: row.cost }));
    return use;
  }

  function report({ now = new Date(), days = 7, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone, windowDetails = false, contextFill } = {}) {
    if (!RANGES.includes(days)) throw new Error("Unknown range.");
    const nowMs = now.getTime();
    const offset = zoneOffset(timeZone);
    const localDay = ms => dayString(ms + offset(ms));
    // UTC instant of a local day's midnight. Two passes settle the offset around a change, and a third handles DST at 00:00.
    const midnight = day => {
      const wall = Date.parse(day);
      const guess = wall - offset(wall);
      const t = wall - offset(guess);
      return localDay(t) === day ? t : wall - offset(t);
    };
    const today = localDay(nowMs);
    const calendarStart = addDays(today, 1 - CALENDAR_DAYS);
    const rangeStartDay = addDays(today, 1 - days);
    const rangeStart = midnight(rangeStartDay);
    const previousStart = midnight(addDays(rangeStartDay, -days));
    const nowISO = now.toISOString();
    const earliest = Math.min(previousStart, midnight(calendarStart));

    // One pass over quarter hour sums feeds the series, totals, calendar and rhythm in the local time zone.
    const quarters = db.prepare(`SELECT at, source, sum(cost) AS cost, sum(calls) AS calls, sum(unpriced) AS unpriced FROM rollup WHERE at >= ? AND at <= ?
      GROUP BY at, source`).all(iso(earliest), nowISO);
    const hourly = days === 1;
    const buckets = [];
    if (hourly) {
      for (let start = rangeStart; localDay(start) === today; start += HOUR) {
        buckets.push({ label: new Date(start + offset(start)).toISOString().slice(11, 16), start: iso(start) });
      }
    } else {
      for (let i = 0; i < days; i++) {
        const day = addDays(rangeStartDay, i);
        buckets.push({ label: day, start: iso(midnight(day)) });
      }
    }
    for (const bucket of buckets) { bucket.bySource = Object.fromEntries(SOURCES.map(source => [source, 0])); bucket.total = 0; bucket.calls = 0; }
    const byDay = new Map(buckets.map(bucket => [bucket.label, bucket]));
    const calendar = new Map();
    const rhythm = Array.from({ length: 7 }, () => Array(24).fill(0));
    const rhythmStart = midnight(addDays(today, 1 - RHYTHM_DAYS));
    let previousCost = 0;
    for (const row of quarters) {
      const ms = Date.parse(row.at);
      const wall = new Date(ms + offset(ms));
      const day = wall.toISOString().slice(0, 10);
      const cost = row.cost;
      // Calls count apart from cost, so a day of calls with no price yet still reads as used. The unpriced count
      // tells those from calls on a no-cost model.
      const used = calendar.get(day) ?? calendar.set(day, { cost: 0, calls: 0, unpriced: 0 }).get(day);
      used.cost += cost;
      used.calls += row.calls;
      used.unpriced += row.unpriced;
      if (ms >= rhythmStart) rhythm[(wall.getUTCDay() + 6) % 7][wall.getUTCHours()] += cost;
      if (ms < rangeStart) { if (ms >= previousStart) previousCost += cost; continue; }
      const bucket = hourly ? buckets[Math.floor((ms - rangeStart) / HOUR)] : byDay.get(day);
      if (!bucket) continue;
      bucket.bySource[row.source] = (bucket.bySource[row.source] ?? 0) + cost;
      bucket.total += cost;
      bucket.calls += row.calls;
    }
    const rhythmTotal = rhythm.flat().reduce((sum, value) => sum + value, 0);
    const calendarDays = Array.from({ length: CALENDAR_DAYS }, (_, i) => {
      const day = addDays(calendarStart, i);
      return { day, cost: 0, calls: 0, unpriced: 0, ...calendar.get(day) };
    });

    const range = [iso(rangeStart), nowISO];
    const totals = db.prepare(`SELECT coalesce(sum(cost), 0) AS cost, coalesce(sum(calls), 0) AS calls,
      coalesce(sum(input), 0) AS input, coalesce(sum(cached), 0) AS cached, coalesce(sum(cache_write), 0) AS cacheWrite,
      coalesce(sum(output), 0) AS output, coalesce(sum(saved), 0) AS saved, coalesce(sum(unpriced), 0) AS unpriced
      FROM rollup WHERE at >= ? AND at <= ?`).get(...range);
    totals.previousCost = previousCost;
    const tools = db.prepare(`SELECT source, client, sum(cost) AS cost, sum(calls) AS calls, sum(unpriced) AS unpriced FROM rollup
      WHERE at >= ? AND at <= ? GROUP BY source, client ORDER BY cost DESC`).all(...range)
      .map(row => ({ id: row.source === "relay" ? "relay:" + row.client : row.source, name: row.client, cost: row.cost, calls: row.calls,
        unpriced: row.unpriced }));
    const models = new Map();
    for (const row of db.prepare(`SELECT model, client, sum(cost) AS cost, sum(unpriced) AS unpriced FROM rollup WHERE at >= ? AND at <= ?
      AND model != '' GROUP BY model, client`).all(...range)) {
      const model = models.get(row.model) ?? { name: row.model, tools: [], cost: 0, unpriced: 0 };
      model.tools.push(row.client);
      model.cost += row.cost;
      model.unpriced += row.unpriced;
      models.set(row.model, model);
    }
    const projects = new Map();
    for (const row of db.prepare(`SELECT project, source, sum(cost) AS cost, count(DISTINCT nullif(session, '')) AS sessions
      FROM rollup WHERE at >= ? AND at <= ? AND project != '' GROUP BY project, source`).all(...range)) {
      const project = projects.get(row.project) ?? { name: row.project, sessions: 0, cost: 0, bySource: {} };
      project.sessions += row.sessions;
      project.cost += row.cost;
      project.bySource[row.source] = row.cost;
      projects.set(row.project, project);
    }
    // A session shows the model it spent most on.
    const sessionMap = new Map();
    for (const row of db.prepare(`SELECT session, source, client, project, branch, model, sum(cost) AS cost, sum(unpriced) AS unpriced,
      min(first_at) AS startedAt, max(last_at) AS endedAt, sum(input) AS input, sum(cached) AS cached, sum(output) AS output
      FROM rollup WHERE at >= ? AND at <= ? AND session != '' GROUP BY session, source, client, project, branch, model`).all(...range)) {
      const key = row.source + "\n" + row.session;
      let session = sessionMap.get(key);
      if (!session) {
        session = { id: row.session, source: row.source, tool: row.client, folder: null, branch: null, model: null,
          startedAt: row.startedAt, endedAt: row.endedAt, input: 0, cached: 0, output: 0, cost: 0, unpriced: 0, top: -1 };
        sessionMap.set(key, session);
      }
      session.folder ||= row.project || null;
      session.branch ||= row.branch || null;
      if (row.cost > session.top) { session.top = row.cost; session.model = row.model || null; }
      if (row.startedAt < session.startedAt) session.startedAt = row.startedAt;
      if (row.endedAt > session.endedAt) session.endedAt = row.endedAt;
      session.input += row.input;
      session.cached += row.cached;
      session.output += row.output;
      session.cost += row.cost;
      session.unpriced += row.unpriced;
    }
    // The rollup keeps no front end, so the app that started each session and the spend per app come from the calls.
    const vias = new Map();
    const byVia = new Map();
    for (const row of db.prepare(`SELECT source, session, via, coalesce(sum(cost), 0) AS cost, sum(granularity IS NOT 'session') AS calls
      FROM calls WHERE at >= ? AND at <= ? AND via IS NOT NULL AND ${HAS_USAGE} GROUP BY source, session, via`).all(...range)) {
      const total = byVia.get(row.via) ?? byVia.set(row.via, { via: row.via, cost: 0, calls: 0 }).get(row.via);
      total.cost += row.cost;
      total.calls += row.calls;
      const key = row.source + "\n" + row.session;
      if (row.session !== null && !vias.has(key)) vias.set(key, row.via);
    }
    // The added folder or server a session's calls came from, which the rollup does not keep either.
    const accounts = new Map(db.prepare(`SELECT source, session, max(account) AS account FROM calls
      WHERE at >= ? AND at <= ? AND account IS NOT NULL GROUP BY source, session`).all(...range).map(row => [row.source + "\n" + row.session, row.account]));
    const sessions = [...sessionMap.values()].sort((a, b) => b.cost - a.cost).slice(0, 100)
      .map(({ top: _, ...row }) => ({ ...row, via: vias.get(row.source + "\n" + row.id) ?? null,
        // Only a session from an added folder or a server carries the key.
        ...(accounts.has(row.source + "\n" + row.id) && { account: accounts.get(row.source + "\n" + row.id) }) }));

    // Forecast from the complete local days before today, from the calendar sums.
    // History starts at the first call, priced or not, so calls with no price yet still count as days of use.
    const firstCall = db.prepare("SELECT min(at) AS at FROM rollup").get().at;
    const historyDays = firstCall ? Math.max(0, Math.round((Date.parse(today) - Date.parse(localDay(Date.parse(firstCall)))) / DAY)) : 0;
    const daily = historyDays >= FORECAST_DAYS ? calendarDays.slice(-1 - FORECAST_DAYS, -1).map(day => day.cost) : [];
    // Unpriced calls in the forecast's own 56 days, so the window can say when the forecast leaves some out.
    const forecastUnpriced = daily.length ? db.prepare("SELECT coalesce(sum(unpriced), 0) AS n FROM rollup WHERE at >= ? AND at < ?")
      .get(iso(midnight(calendarDays.at(-1 - FORECAST_DAYS).day)), iso(midnight(today))).n : 0;
    let longestStreak = 0;
    let streak = 0;
    let biggestDay = null;
    for (const day of calendarDays) {
      streak = day.cost > 0 ? streak + 1 : 0;
      longestStreak = Math.max(longestStreak, streak);
      if (day.cost > 0 && (!biggestDay || day.cost > biggestDay.cost)) biggestDay = day;
    }
    // Busiest 4 consecutive local hours, wrapping past midnight, by share of cost over the rhythm window.
    const byHour = Array.from({ length: 24 }, (_, hour) => rhythm.reduce((sum, day) => sum + day[hour], 0));
    let busiest = null;
    if (rhythmTotal > 0) {
      for (let from = 0; from < 24; from++) {
        const share = [0, 1, 2, 3].reduce((sum, i) => sum + byHour[(from + i) % 24], 0) / rhythmTotal;
        if (!busiest || share > busiest.share) busiest = { from, to: (from + 4) % 24, share };
      }
    }

    // Plan value always covers 30 local calendar days, the same ones the Overview shows for 30 days.
    const thirty = [iso(midnight(addDays(today, 1 - 30))), nowISO];
    const planRows = new Map(db.prepare("SELECT provider, monthly FROM plans").all().map(row => [row.provider, row.monthly]));
    const plans = Object.fromEntries(Object.entries(SUBSCRIPTION).map(([provider, source]) => [provider, {
      monthly: planRows.get(provider) ?? null,
      value: db.prepare("SELECT coalesce(sum(cost), 0) AS value FROM rollup WHERE source = ? AND at >= ? AND at <= ?")
        .get(source, ...thirty).value,
    }]));
    const planAccounts = buildPlanAccounts(db, thirty, planRows);

    // Active sessions: any session with logged calls in the last 15 minutes.
    const activeSessions = db.prepare(`SELECT session, source, max(client) AS tool, max(account) AS account,
      max(project) AS project, max(branch) AS branch, max(model) AS model, max(via) AS via,
      sum(granularity IS NOT 'session') AS calls, coalesce(sum(cost), 0) AS cost, max(at) AS lastAt
      FROM calls WHERE at >= ? AND at <= ? AND session IS NOT NULL AND session != '' AND ${HAS_USAGE}
      GROUP BY session, source ORDER BY lastAt DESC LIMIT 10`).all(iso(nowMs - 15 * MINUTE), nowISO);

    const modelList = pareto([...models.values()].sort((a, b) => b.cost - a.cost));
    const projectList = [...projects.values()].sort((a, b) => b.cost - a.cost);
    const limits = allLimits(nowMs, windowDetails);
    // Every app that used the relay gets a row, so it can be given its first limit.
    const budgetRows = db.prepare(`SELECT client FROM caps UNION SELECT DISTINCT client FROM calls WHERE source = 'relay' AND client IS NOT NULL
      ORDER BY client`).all().map(({ client }) => {
      const value = budget(client, now) ?? { cap: null, ...spendFor.get(client, iso(nowMs - DAY)) };
      return { client, cap: value.cap, spent: value.spent, unpriced: value.unpriced, stopped: value.cap !== null && value.spent >= value.cap };
    });

    const useInWindow = (source, limit, allAccounts) => windowUse(source, limit, nowMs, allAccounts, windowDetails);
    const activeWindow = {
      claude: useInWindow("claude-code", limits.claude?.start ? limits.claude : claudeEstimate(nowMs)),
      codex: useInWindow("codex", limits.codex),
    };
    if (limits.copilot?.start) {
      activeWindow.copilot = useInWindow("copilot", limits.copilot, true);
    }
    const fiveHour = { name: "5 hour", start: iso(nowMs - 5 * HOUR), resetsAt: iso(nowMs), kind: "estimate" };
    for (const { source: src } of db.prepare(`SELECT DISTINCT source FROM calls WHERE at >= ? AND at <= ?
      AND source NOT IN ('claude-code', 'codex') AND ${HAS_USAGE}`).all(fiveHour.start, fiveHour.resetsAt)) {
      if (src in activeWindow) continue;
      const use = useInWindow(src, fiveHour, true);
      if (use && (use.calls > 0 || use.cost > 0)) activeWindow[src] = use;
    }

    return {
      range: days,
      rangeStart: iso(rangeStart),
      updatedAt: nowISO,
      firstRun: !db.prepare("SELECT 1 FROM calls LIMIT 1").get(),
      totals,
      series: { unit: hourly ? "hour" : "day", buckets },
      tools,
      models: modelList,
      projects: projectList,
      sessions: contextFill ? contextFill(db, sessions, ...range) : sessions,
      activeSessions,
      byVia: [...byVia.values()].sort((a, b) => b.cost - a.cost),
      calendar: calendarDays,
      rhythm: rhythm.map(day => day.map(value => rhythmTotal > 0 ? value / rhythmTotal : 0)),
      insights: {
        cacheRate: totals.input > 0 ? totals.cached / totals.input : null,
        cacheSaved: totals.saved,
        priciestSession: sessions[0] ?? null,
        busiest,
        forecast: forecast(daily),
        forecastDays: FORECAST_DAYS,
        forecastUnpriced,
        // Today counts as a day of history, though the forecast waits for complete days.
        historyDays: firstCall ? Math.min(historyDays + 1, FORECAST_DAYS) : 0,
        longestStreak,
        biggestDay,
        pareto: {
          projects: paretoSummary(projectList),
          models: paretoSummary(modelList),
          sessions: paretoSummary([...sessionMap.values()]),
        },
      },
      plans,
      planAccounts,
      limitSources: LIMIT_SOURCES,
      planSources: SUBSCRIPTION,
      providerUsage: providerUsage(db, range),
      limits,
      limitHistory: limitHistory(midnight(addDays(today, 1 - HISTORY_DAYS)), nowMs, localDay, midnight),
      // The Claude app's numbers carry no reset time, so its window falls back to the 5 hour block of your activity.
      windowUse: activeWindow,
      budgets: budgetRows,
      prices: {
        overrides: db.prepare("SELECT model, input, cached, output FROM prices ORDER BY model").all(),
        unpriced: db.prepare(`SELECT model, sum(unpriced) AS calls FROM rollup WHERE model != '' GROUP BY model
          HAVING sum(unpriced) > 0 ORDER BY calls DESC`).all(),
      },
    };
  }

  function plannerReadings(since, every) {
    const stored = storedLimits("codex");
    const revoked = new Set(stored.filter(row => row.value.revokedCheck).map(row => row.value.seat));
    // Each revoked reading with the folders it came from. Another folder's equal reading stays, and rows stored before
    // 2.3 name no folder and still match exactly.
    const revokedReadings = new Map();
    // A revoked folder's readings on a seat, up to its last one.
    const revokedUntil = new Map();
    for (const row of stored) for (const reading of row.value.revokedExtraChecks ?? []) {
      for (const window of limitWindows("codex", reading)) {
        const key = JSON.stringify([row.value.seat, reading.at, window.name, window.usedPercent, window.resetsAt]);
        revokedReadings.set(key, (revokedReadings.get(key) ?? new Set()).add(reading.account ?? null));
      }
      const key = row.value.seat + "\n" + reading.account;
      if (reading.account && !(revokedUntil.get(key) >= reading.at)) revokedUntil.set(key, reading.at);
    }
    return db.prepare(`SELECT source, name, used_percent AS usedPercent, resets_at AS resetsAt, seat, ${DEFAULT_ACCOUNT} AS mine, at, origin, account
      FROM limit_history WHERE at >= ? AND source NOT GLOB 'server:*' AND origin IS NOT 'claude-app' ORDER BY at`).all(since).flatMap(({ origin, account, ...row }) => {
      const owners = row.source === "codex" && revokedReadings.get(JSON.stringify([row.seat, row.at, row.name, row.usedPercent, row.resetsAt]));
      if (row.source === "codex" && origin === "codex-check" && (revoked.has(row.seat)
        || (account !== null && row.at <= revokedUntil.get(row.seat + "\n" + account))
        || (owners && (account === null || owners.has(account) || owners.has(null))))) return [];
      return every || row.mine ? [row] : [];
    });
  }

  return {
    migrated,
    // Stores rows in one transaction and returns how many were new.
    insert(rows) {
      return transaction(() => rows.reduce((count, row) => count + insertOne(row), 0));
    },
    // An import run's rows, per file read positions and rate limits land together or not at all.
    // Importers send null for parts a batch does not have. A source's limits can be one reading or a list of them.
    // drop: [{ source, extId }] names stored calls an importer has learned were copies, removed before the rows go in.
    commitImport({ rows, states, limits, drop, repairProjects } = {}) {
      return transaction(() => {
        for (const item of drop ?? []) {
          const old = typeof item?.extId === "string" ? existingCall.get(item.extId) : null;
          if (!old || old.source !== item.source) continue;
          deleteCall.run(old.id);
          rollup(old, -1);
          budgets.clear();
        }
        const inserted = (rows ?? []).reduce((count, row) => count + insertOne(row), 0);
        if (repairingProjects && Array.isArray(repairProjects) && repairProjects.length) applyProjectRepairs(repairProjects);
        for (const [key, value] of Object.entries(states ?? {})) setState.run(key, JSON.stringify(value));
        for (const [source, value] of Object.entries(limits ?? {})) {
          for (const one of [value].flat()) if (one && Object.hasOwn(LIMIT_SOURCES, source)) {
            if (one.server !== undefined) storeServerLimit(source, one);
            else storeLimit(source, one, "log");
          }
        }
        return inserted;
      });
    },
    // Forgets read positions under these key prefixes that the last import run did not see, as for deleted log files.
    pruneStates(prefixes, keep) {
      const seen = new Set(keep);
      const remove = db.prepare("DELETE FROM states WHERE key = ?");
      transaction(() => {
        for (const { key } of db.prepare("SELECT key FROM states").all()) {
          if (prefixes.some(prefix => key.startsWith(prefix)) && !seen.has(key)) remove.run(key);
        }
      });
    },
    finishProjectRepair() {
      repairingProjects = false;
      db.prepare("INSERT OR REPLACE INTO saved (name, value) VALUES ('worktree-project-v2', 'done')").run();
    },
    // A limit reading as section 2 of the contract describes, from the statusline bridge or an importer.
    setLimit(source, value) {
      transaction(() => storeLimit(source, value, "statusline"));
    },
    // Drops Claude's statusline readings that are seatless or under the given seat, with the ones from before 2.0 that
    // name no origin. Every other seat and origin stays, so the next read of a cache puts its reading back.
    forgetStatusline(seat) {
      const hash = seatHash(seat);
      const fromStatusline = value => Boolean(value) && (value.origin ?? "statusline") === "statusline";
      transaction(() => {
        db.prepare(`DELETE FROM limit_history WHERE source = 'claude' AND (origin IS NULL OR origin = 'statusline')
          AND (seat IS NULL OR seat IS ?)`).run(hash ?? null);
        if (fromStatusline(storedLimit("claude"))) db.prepare("DELETE FROM limits WHERE source = 'claude'").run();
        if (hash && fromStatusline(storedLimit("claude", hash))) db.prepare("DELETE FROM seat_limits WHERE source = 'claude' AND seat = ?").run(hash);
      });
    },
    // Stores what is known about a seat under the hash of its raw id and returns the hash. A field left out keeps its
    // stored value and null clears it, so an owner can remove an email. The email never leaves this machine.
    upsertSeat(input) {
      const seat = seatHash(input?.seat);
      if (!seat) throw new Error("A seat id is required.");
      const old = db.prepare("SELECT * FROM seats WHERE seat = ?").get(seat) ?? {};
      const field = (name, column, max) => input[name] === undefined ? old[column] ?? null : text(input[name], max);
      db.prepare("INSERT OR REPLACE INTO seats VALUES (?,?,?,?,?,?,?,?,?,?)").run(seat, field("source", "source", 64),
        field("account", "account", 128), field("label", "label", 128), field("orgName", "org_name", 256),
        field("orgType", "org_type", 64), field("seatTier", "seat_tier", 64), field("role", "role", 64),
        field("email", "email", 320), new Date().toISOString());
      return seat;
    },
    seats() {
      return db.prepare(`SELECT seat, source, account, label, org_name AS orgName, org_type AS orgType, seat_tier AS seatTier,
        role, email, updated_at AS updatedAt FROM seats ORDER BY source, seat`).all();
    },
    getStates() {
      return Object.fromEntries(db.prepare("SELECT key, value FROM states").all().map(row => [row.key, JSON.parse(row.value)]));
    },
    // fn(row) returns { cost, saved } in USD for a row in the import shape. Call reprice() to apply it to stored rows.
    setPricer(fn) {
      if (typeof fn !== "function") throw new TypeError("A pricer function is required.");
      pricer = fn;
    },
    // Recomputes cost and saved in one transaction, in batches to bound memory. A pricer sees the fields that set a
    // price, and only changed rows are written. models limits the pass to rows whose model contains one of those ids,
    // so one changed price does not reprice every call: a full pass over 500,000 calls blocks for seconds.
    reprice(models = null) {
      if (Array.isArray(models) && !models.length) return;
      // Dots and dashes match each other, as in claude-sonnet-4.5 and claude-sonnet-4-5.
      const only = Array.isArray(models) ? JSON.stringify(models.map(model => String(model).toLowerCase().replaceAll(".", "-"))) : null;
      const page = db.prepare(`SELECT id, source, at, provider, model, endpoint, input, cached, cache_write AS cacheWrite,
        cache_write_1h AS cacheWrite1h, output, reasoning, speed, geo, granularity, known_cost AS knownCost, cost AS oldCost, saved AS oldSaved
        FROM calls WHERE id > ? AND (? IS NULL OR EXISTS (SELECT 1 FROM json_each(?) WHERE instr(replace(lower(calls.model), '.', '-'), value) > 0))
        ORDER BY id LIMIT 5000`);
      const update = db.prepare("UPDATE calls SET cost = ?, saved = ? WHERE id = ?");
      transaction(() => {
        let changed = 0;
        for (let last = 0, rows; (rows = page.all(last, only, only)).length; last = rows.at(-1).id) {
          for (const { id, oldCost, oldSaved, ...row } of rows) {
            const { cost, saved } = price(row);
            if (cost !== oldCost || saved !== oldSaved) { update.run(cost, saved, id); changed++; }
          }
        }
        if (changed) rebuildRollup();
        if (only === null) db.prepare("DELETE FROM saved WHERE name = 'reprice'").run();
      });
      budgets.clear();
    },
    // True when calls stored before an upgrade still wait for their first full reprice.
    needsReprice() {
      return Boolean(db.prepare("SELECT 1 FROM saved WHERE name = 'reprice'").get());
    },
    budget,
    // Every app that used the relay or has a cap, for the check before a run. uncounted is the calls that may have cost
    // money but gave no token counts, which budget leaves out: answered ones, and ones cut off before their usage came,
    // logged as 499, 502, 504 or 524. Model lists and token counting are free.
    relayApps(now = new Date()) {
      const since = iso(now.getTime() - DAY);
      const uncounted = db.prepare(`SELECT count(*) AS calls FROM calls WHERE client = ? AND at >= ? AND source = 'relay' AND ${COUNTED_ENDPOINT}
        AND endpoint NOT LIKE '/anthropic/v1/models%' AND endpoint != '/anthropic/v1/messages/count_tokens' AND input IS NULL AND cost IS NULL AND (status < 300 OR status IN (499, 502, 504, 524))`);
      return db.prepare(`SELECT client FROM caps UNION SELECT DISTINCT client FROM calls WHERE source = 'relay' AND client IS NOT NULL
        ORDER BY client`).all().map(({ client }) => ({ client, cap: capFor.get(client)?.daily ?? null, ...spendFor.get(client, since),
        uncounted: uncounted.get(client, since).calls }));
    },
    caps() {
      return db.prepare("SELECT client, daily FROM caps ORDER BY client").all();
    },
    setCap(client, value) {
      if (typeof client !== "string" || !client.trim() || client.length > 128) throw new Error("Unknown client.");
      if (value === null) db.prepare("DELETE FROM caps WHERE client = ?").run(client);
      else if (typeof value === "number" && Number.isFinite(value) && value >= 0.01 && value <= 100000) {
        db.prepare("INSERT OR REPLACE INTO caps (client, daily) VALUES (?, ?)").run(client, value);
      } else throw new Error("Enter a daily cap between $0.01 and $100,000, or leave it blank for no cap.");
      budgets.clear();
    },
    setPlan(provider, monthly) {
      const raw = String(provider ?? "");
      const match = PLAN_KEY_RE.exec(raw);
      const validKey = provider in SUBSCRIPTION || (Boolean(match) && (!match[3] || match[3].trim() === match[3]));
      if (!validKey) throw new Error("Unknown provider.");
      if (monthly === null) db.prepare("DELETE FROM plans WHERE provider = ?").run(provider);
      else if (typeof monthly === "number" && Number.isFinite(monthly) && monthly >= 0 && monthly <= 100000) {
        db.prepare("INSERT OR REPLACE INTO plans (provider, monthly) VALUES (?, ?)").run(provider, monthly);
      } else throw new Error("Enter a monthly plan price between $0 and $100,000, or leave it blank.");
    },
    sessionDetail(sessionId, source = null) {
      const id = text(sessionId, 256);
      if (!id) throw new Error("Unknown session.");
      const src = source == null ? null : text(source, 64);
      const rows = db.prepare(`SELECT at, source, client, account, via, project, branch, model, agent, input, cached,
        cache_write AS cacheWrite, cache_write_1h AS cacheWrite1h, output, reasoning, cost, granularity
        FROM calls WHERE session = ? AND (? IS NULL OR source = ?) AND ${HAS_USAGE} ORDER BY at ASC, id ASC`).all(id, src, src);
      if (!rows.length) return null;
      const summary = {
        session: id, source: rows[0].source, tool: rows[0].client, account: null, via: null, project: null, branch: null,
        firstAt: rows[0].at, lastAt: rows.at(-1).at, calls: 0, cost: 0, input: 0, cached: 0, cacheWrite: 0,
        cacheWrite1h: 0, output: 0, reasoning: 0, mainCost: 0, subagentCost: 0,
      };
      const models = new Map();
      for (const row of rows) {
        summary.account ||= row.account;
        summary.via ||= row.via;
        summary.project ||= row.project;
        summary.branch ||= row.branch;
        if (row.granularity !== "session") summary.calls++;
        summary.cost += row.cost ?? 0;
        summary.input += row.input ?? 0;
        summary.cached += row.cached ?? 0;
        summary.cacheWrite += row.cacheWrite ?? 0;
        summary.cacheWrite1h += row.cacheWrite1h ?? 0;
        summary.output += row.output ?? 0;
        summary.reasoning += row.reasoning ?? 0;
        if (row.agent === "subagent") summary.subagentCost += row.cost ?? 0;
        else summary.mainCost += row.cost ?? 0;
        const name = row.model || "Unknown";
        const m = models.get(name) ?? models.set(name, { model: name, calls: 0, cost: 0, input: 0, cached: 0, output: 0 }).get(name);
        if (row.granularity !== "session") m.calls++;
        m.cost += row.cost ?? 0;
        m.input += row.input ?? 0;
        m.cached += row.cached ?? 0;
        m.output += row.output ?? 0;
      }
      return {
        ...summary,
        cacheRate: summary.input > 0 ? summary.cached / summary.input : 0,
        models: [...models.values()].sort((a, b) => b.cost - a.cost),
        recentCalls: rows.slice(-25).reverse().map(r => ({ at: r.at, model: r.model, agent: r.agent,
          input: r.input, cached: r.cached, output: r.output, cost: r.cost })),
      };
    },
    prices() {
      return db.prepare("SELECT model, input, cached, output FROM prices ORDER BY model").all();
    },
    // A user override in USD per 1M tokens. The caller updates its pricer and calls reprice() afterwards.
    savePrice(model, input, cached, output) {
      if (typeof model !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_:./@-]{0,127}$/.test(model)) throw new Error("Unknown model.");
      if (input === null && output === null && cached === null) {
        db.prepare("DELETE FROM prices WHERE model = ?").run(model);
        return;
      }
      const valid = value => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 10000;
      if (!valid(input) || !valid(output) || (cached !== null && !valid(cached))) {
        throw new Error("Enter prices between 0 and 10,000 USD per 1M tokens. Cached input is optional.");
      }
      db.prepare("INSERT OR REPLACE INTO prices(model,input,cached,output) VALUES(?,?,?,?)").run(model, input, cached, output);
    },
    async comparisonRows(since, until) {
      const query = db.prepare(`SELECT id, at, model, input, cached, cache_write AS cacheWrite, cache_write_1h AS cacheWrite1h,
        output, speed, geo, granularity FROM calls WHERE (at, id) > (?, ?) AND at < ? ORDER BY at, id LIMIT 512`);
      const changes = db.prepare("SELECT total_changes() AS n");
      const version = db.prepare("PRAGMA data_version");
      const initialChanges = changes.get().n;
      const initialVersion = version.get().data_version;
      const rows = [];
      let at = since;
      let id = 0;
      while (true) {
        if (changes.get().n !== initialChanges || version.get().data_version !== initialVersion) {
          throw new Error("The ledger changed during the price comparison. Please try again.");
        }
        const batch = query.all(at, id, until);
        if (changes.get().n !== initialChanges || version.get().data_version !== initialVersion) {
          throw new Error("The ledger changed during the price comparison. Please try again.");
        }
        rows.push(...batch);
        if (batch.length < 512) return rows;
        ({ at, id } = batch.at(-1));
        await new Promise(resolve => setImmediate(resolve));
      }
    },
    // Only the limits, for alerts and the menu bar, without building a whole report.
    limits(now = new Date()) {
      return allLimits(now.getTime());
    },
    serverLimits(servers, now = new Date()) {
      return Object.fromEntries(Object.keys(LIMIT_SOURCES).map(source => [source, servers.flatMap(({ id, label }) => {
        const value = storedLimit(serverLimitKey(source, id));
        const reading = value && liveLimit(source, now.getTime(), value, true);
        return reading ? [{ ...reading, server: id, label }] : [];
      })]));
    },
    hasLimitReadings(source, seat, window, now = new Date()) {
      if (!window.start || !window.resetsAt) return false;
      const reset = Date.parse(window.resetsAt);
      return Boolean(db.prepare(`SELECT 1 FROM limit_history WHERE source = ? AND seat IS ? AND name = ?
        AND at >= ? AND at <= ? AND at < ? AND used_percent IS NOT NULL AND resets_at > ? AND resets_at > ? AND resets_at < ?
        GROUP BY at LIMIT 1 OFFSET 1`).get(source, seat, window.name, window.start, now.toISOString(), window.resetsAt, now.toISOString(),
        iso(reset - HOUR), iso(reset + HOUR)));
    },
    // When the newest stored reading of a source was taken, even after its windows have ended. With an origin, when
    // that origin last gave a reading. History rows from 1.x name no origin and count for any.
    limitAt(source, origin) {
      if (origin) return db.prepare("SELECT max(at) AS at FROM limit_history WHERE source = ? AND (origin = ? OR origin IS NULL)").get(source, origin).at;
      // ISO times compare as plain strings, so the greatest is the newest.
      return storedLimits(source).map(row => toIso(row.value.at)).filter(Boolean).reduce((newest, at) => (newest === null || at > newest ? at : newest), null);
    },
    // Banked resets from the newest Codex check of the source's readings, with when it ran, or null. A log reading
    // stored over the check's seat keeps them with the check's time, so a fresher one does not hide them.
    resetCredits(source) {
      const checkedAt = value => value.resetsCheckedAt ?? value.observedAt;
      const checked = storedLimits(source).filter(row => row.isDefault).map(row => row.value).filter(value => value.resetCredits)
        .reduce((newest, value) => !newest || String(checkedAt(value)) > String(checkedAt(newest)) ? value : newest, null);
      return checked && { count: checked.resetCredits.count, credits: checked.resetCredits.credits ?? null, observedAt: toIso(checkedAt(checked)) };
    },
    // What the planner cards read: the default account's calls and limit readings since a time, oldest first, or with
    // every set those of every account, where mine marks the default account's readings. The desktop app's samples carry
    // no reset times, which the planner needs to tell one window from the next.
    plannerRows(since, every = false) {
      return {
        calls: db.prepare(`SELECT ${PLANNER_CALLS} FROM calls WHERE at >= ?
          ${every ? "" : "AND account IS NULL"} ORDER BY at`).all(since),
        readings: plannerReadings(since, every),
      };
    },
    // plannerRows' calls of every account, read in parts so the app can answer in between. A change part way would mix two
    // versions of the ledger, so it starts again once, then reads everything in one go.
    async plannerCalls(since) {
      const query = db.prepare(`SELECT ${PLANNER_CALLS}, id FROM calls WHERE (at, id) > (?, ?) ORDER BY at, id LIMIT ?`);
      const state = db.prepare("SELECT total_changes() || ' ' || data_version AS now FROM pragma_data_version");
      for (let tries = 0; tries < 2; tries++) {
        const before = state.get().now;
        const rows = [];
        let last = { at: since, id: 0 };
        while (state.get().now === before) {
          const part = query.all(last.at, last.id, 8192);
          for (const row of part) rows.push(row);
          if (part.length < 8192) return rows;
          last = part.at(-1);
          await new Promise(resolve => setImmediate(resolve));
        }
      }
      return query.all(since, 0, -1);
    },
    branchCosts(project, since, until, all = false) {
      const rows = db.prepare(`SELECT branch, sum(cost) AS cost, sum(cost IS NULL) AS unpriced FROM calls
        WHERE project = ? AND at >= ? AND at <= ? AND ${HAS_USAGE}
        GROUP BY branch ORDER BY cost DESC, branch`).all(project, since, until);
      if (all || rows.length <= 6) return rows;
      const other = rows.slice(6).reduce((sum, row) => ({ branch: "Other", grouped: true,
        cost: row.cost == null ? sum.cost : (sum.cost ?? 0) + row.cost, unpriced: sum.unpriced + row.unpriced }),
      { branch: "Other", grouped: true, cost: null, unpriced: 0 });
      return [...rows.slice(0, 6), other];
    },
    codexUsedRecently(seat, account, isDefault, now = new Date()) {
      return Boolean(db.prepare(`SELECT 1 FROM calls WHERE source = 'codex' AND at > ? AND at <= ? AND ${HAS_USAGE}
        AND (seat = ? OR (seat IS NULL AND account IS ?)) LIMIT 1`)
        .get(iso(now.getTime() - 3600000), iso(now.getTime()), seat, isDefault ? null : account));
    },
    // Old readings are shown separately and never enter the live limits used by alerts and forecasts.
    staleLimits(now = new Date()) {
      const nowMs = now.getTime();
      return Object.fromEntries(Object.keys(LIMIT_SOURCES).map(source => [source, storedLimits(source).flatMap(({ value, isDefault }) => {
        const at = toIso(value.at) ?? toIso(value.observedAt);
        if (!at || (value.revokedCheck && value.origin === "codex-check")) return [];
        const windows = limitWindows(source, value).filter(window => (window.resetsAt && Date.parse(window.resetsAt) <= nowMs)
          || (window.windowMinutes !== null && nowMs - Date.parse(at) > window.windowMinutes * MINUTE)).map(window => window.name);
        return windows.length ? [{ seat: value.seat ?? null, origin: value.origin ?? (source === "claude" ? "statusline" : "log"), observedAt: at, windows,
          ...(source === "codex" && value.seat && isDefault && { isDefault }) }] : [];
      })]));
    },
    // A shared seat remains valid, but a revoked folder must no longer supply its anonymous log alias.
    rebindCodexCheck(seat, oldAccount, newAccount, allowDefault = false) {
      const hash = seatHash(seat);
      const stored = hash && getSeatLimit.get("codex", hash);
      const value = stored && JSON.parse(stored.value);
      if (!value) return false;
      const checks = value.extraChecks ?? (value.extraCheckAccount && value.origin === "codex-check"
        ? [{ account: value.extraCheckAccount, reading: value }] : []);
      const remaining = checks.filter(check => check.account !== oldAccount);
      const candidates = [...remaining.map(check => check.reading), ...(allowDefault && value.defaultCheck ? [value.defaultCheck] : [])];
      const now = Date.now();
      const selected = candidates.reduce((best, candidate) => {
        if (!best) return candidate;
        const live = Boolean(liveLimit("codex", now, candidate));
        const bestLive = Boolean(liveLimit("codex", now, best));
        return (live && !bestLive) || (live === bestLive && String(candidate.at).localeCompare(String(best.at)) > 0) ? candidate : best;
      }, null);
      if (!selected) return false;
      const { extraChecks, extraCheckAccount, extraCheckAccounts, lastExtraCheck, resetCredits, resetsCheckedAt, ...rest } = value;
      const removed = checks.find(check => check.account === oldAccount)?.reading;
      const next = { ...rest, ...selected, extraChecks: remaining,
        ...(removed ? { revokedExtraChecks: [...(value.revokedExtraChecks ?? []), removed] } : {}) };
      if (!allowDefault) delete next.defaultCheck;
      if (next.account === oldAccount) next.account = newAccount ?? null;
      putSeatLimit.run("codex", hash, stored.isDefault, JSON.stringify(next));
      return true;
    },
    // Revoke only this folder's own check, retaining its earlier log and all historical rows.
    revokeCodexCheck(seat) {
      const hash = seatHash(seat);
      if (!hash) return;
      const stored = getSeatLimit.get("codex", hash);
      const value = stored && JSON.parse(stored.value);
      if (!(value?.extraChecks?.length || value?.extraCheckAccount || value?.extraCheckAccounts?.length)) return;
      const { extraChecks, extraCheckAccounts, extraCheckAccount, lastExtraCheck, fallbackLog, resetCredits, resetsCheckedAt, ...rest } = value;
      // The revoked readings stay named, so a later check on this seat does not bring them back to the planner.
      const removed = (extraChecks ?? (extraCheckAccount && value.origin === "codex-check" ? [{ account: extraCheckAccount, reading: value }] : []))
        .map(check => check.reading);
      const revokedExtraChecks = [...(value.revokedExtraChecks ?? []), ...removed];
      const next = { ...(value.origin === "codex-check" && fallbackLog ? fallbackLog : rest),
        ...(revokedExtraChecks.length && { revokedExtraChecks }), revokedCheck: true };
      delete next.extraChecks;
      delete next.extraCheckAccounts;
      delete next.extraCheckAccount;
      delete next.lastExtraCheck;
      delete next.defaultCheck;
      delete next.fallbackLog;
      delete next.resetCredits;
      delete next.resetsCheckedAt;
      putSeatLimit.run("codex", hash, stored.isDefault, JSON.stringify(next));
    },
    // Rows this connection has written, deleted or changed since it opened. Every write goes through it, so a reader can
    // tell the ledger has not changed without reading it again.
    changes() {
      return db.prepare("SELECT total_changes() AS n").get().n;
    },
    // Stored calls per source and account (null for the default folders), for the sources list. The
    // (source, account, at) index answers it without reading rows.
    sources() {
      return db.prepare("SELECT source, account, count(*) AS rows, max(at) AS lastAt FROM calls GROUP BY source, account").all();
    },
    recentSources(since, until) {
      return db.prepare("SELECT DISTINCT source FROM calls WHERE at >= ? AND at <= ?").all(since, until);
    },
    // Cost and calls per added folder or server in a range, counted as the report counts them, for the overview's line about servers.
    // The report filters quarter-hour rollup slots, so the bounds widen to whole slots the same way.
    accountTotals(since, until) {
      const from = Math.ceil(Date.parse(since) / QUARTER) * QUARTER;
      const to = Math.floor(Date.parse(until) / QUARTER) * QUARTER + QUARTER;
      return db.prepare(`SELECT account, coalesce(sum(cost), 0) AS cost, sum(granularity IS NOT 'session') AS calls FROM calls
        WHERE account IS NOT NULL AND at >= ? AND at < ? AND ${HAS_USAGE} GROUP BY account`).all(iso(from), iso(to));
    },
    recent(limit = 50) {
      return db.prepare(`SELECT at, client, key_hint AS keyHint, endpoint, model, status, milliseconds, cost FROM calls
        WHERE source = 'relay' ORDER BY at DESC, id DESC LIMIT ?`).all(limit);
    },
    report,
    saveReport(value) {
      db.prepare("INSERT OR REPLACE INTO saved(name,value) VALUES('report',?)").run(JSON.stringify(value));
    },
    official() {
      return JSON.parse(db.prepare("SELECT value FROM saved WHERE name = 'report'").get()?.value ?? "null");
    },
    clearReport() { db.prepare("DELETE FROM saved WHERE name = 'report'").run(); },
    // Every stored call as CSV, oldest first, streamed so a large ledger is never held in memory.
    exportCsv(file) {
      const columns = ["at", "source", "client", "provider", "model", "project", "branch", "session", "endpoint", "status",
        "milliseconds", "input", "cached", "cache_write", "cache_write_1h", "output", "reasoning", "cost", "saved", "agent", "account"];
      // Text that starts like a formula is quoted so spreadsheets show it instead of running it.
      const cell = value => {
        if (value === null || value === undefined) return "";
        let text = String(value);
        if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = "'" + text;
        return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
      };
      const out = openSync(file, "w");
      try {
        let chunk = columns.join(",") + "\n";
        for (const row of db.prepare(`SELECT ${columns.join(",")} FROM calls ORDER BY at, id`).iterate()) {
          chunk += columns.map(column => cell(row[column])).join(",") + "\n";
          if (chunk.length > 65536) { writeSync(out, chunk); chunk = ""; }
        }
        writeSync(out, chunk);
      } finally {
        closeSync(out);
      }
    },
    close() { db.close(); },
  };
}

module.exports = { openLedger, forecast, pareto, paretoSummary, windowName, RANGES };
