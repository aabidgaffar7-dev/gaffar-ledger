// Gaffar Ledger always-on scanner (Supabase Edge Function "ledger").
// Routes: GET /connect?k= (redirects to Robinhood sign-in) · GET /callback (Robinhood OAuth return) · POST /scan (cron every minute, x-ledger-key)
//         POST /fast (cron every 15 seconds, x-ledger-key: live trigger checks, plus the hot runner scan 8:35-10:30 AM CT) · GET /status?k=[&refresh=1]
//         GET /dry?k=[&pm=1|&runners=1] (setups, the pre-market list or the runner universe, without pinging) · GET /replay?k=&t=A,B&d=YYYY-MM-DD[&v=be:1.5~pbStop:1.5] · POST /test?k=
//         GET /grade?k=&d=YYYY-MM-DD[&write=1] (Lab v13: every setup ping of a day scored on 1-minute bars; write=1 saves outcome and r to ledger.signals)
//         GET /dry?k=&xh=1[&at=ISO time] (v14: the pre-market open ping, pre-market alerts and after-hours alerts as they would read at that time)
//         GET /dry?k=&burst=1[&at=ISO time] (v15: the burst scan with every row's verdict and the pings it would send; nothing sent or saved)
//         GET /grade?k=&d=YYYY-MM-DD&bursts=1[&write=1] (v15: every logged burst of a day, pinged or not, graded from its plan; write=1 saves outcome and r)
//         GET /dry?k=&night=1[&at=ISO time] (v17: the night run as it would read now, or as at the coming 7:00 PM session in daytime; nothing sent or saved)
// v17 24/5 (Dec 8): Robinhood's 24 Hour Market overnight session (7:00 PM-3:00 AM CT, Sunday-Thursday nights, never into a holiday) and its
// 3:00-6:00 AM pre-market run every minute for 24 Hour Market stocks only (get_equity_tradability): his holdings there are managed like after-hours
// (limit-order SELL pings, whole shares), and overnight movers and bursts get a whole-share limit plan at half risk, at most overnightMax a night.
// v15 burst detector (Nov 29): a ping the moment a runner-universe stock explodes (up 15%+ over 5 one-minute candles on 10x its normal
// volume with $750K+ traded) in pre-market, regular hours or after-hours, led by a limit anchored to the signal candle; ledger.bursts logs every burst.
// v14 hours (CT): silent early watch 3:00-6:00 AM, pre-market pings 6:00-8:30, regular session 8:30-3:00, after-hours to 7:00 PM
// (12:00-4:00 PM on early-close days). Extended-hours plans are limit orders at half his normal risk; the SELL ping is the stop.
// v14.1 (Nov 29 review hotfix): one-shot seen keys are written only after the pings go out; the open ping marks every ticker it lists;
// pre/post every-minute runs only for day trades; stale pre-market plans ignored in regular hours; account number from ledger.kv 'rh_account'.
// Read-only on Robinhood: it calls get_equity_positions, get_portfolio, preview_scan, get_equity_quotes, get_equity_tradability (v17) and,
// for /replay and /grade only, get_equity_historicals and get_equity_fundamentals, nothing else. It never places orders.
// News comes from public RSS headline feeds (Yahoo Finance, Google News); nothing is posted anywhere but his ntfy topic.
import postgres from "npm:postgres@3.4.4";
import { NIGHT_DEFAULTS, addDays, nightOf, rnd, type XhPlan, eligible24, nightBurstCfg, nightBurstCheck, nightBurstPing, nightBurstScan, nightCarry, nightCfgOf, nightCheck, nightDedupe, nightEndAt, nightGate, nightHoldSignals, nightHours, nightLive, nightMoverPing, nightNote, nightQuotes, nightScan, nightStopPing, newNight, parseTradability, toNightBurstRows, toNightRows, wholeNote, type LiveQ, type Night, type NightCfg, type NightKind, type NightPhase, type NightRow, HALAL_KINDS, halalBadge, halalBudget, halalFresh, halalFromRow, halalRule, halalVeto, parseHalalTerminal, type HalalRow, type HalalStatus, type HalalVerdict, BURST_DEFAULTS, burstArmed, burstCfgOf, burstCheck, burstDedupe, burstDue, burstEvery, burstExit, burstGate, burstLogDue, burstNote, burstOn, burstPing, burstPlan, burstQuotes, burstScan, burstSessOf, burstSplit, gradeBurst, scanTotal, toBurstRows, uniqRows, type BurstCfg, type BurstCheck, type BurstPlan, type BurstRow, type BurstSess, acctFresh, armOf, clock, dayTradeHeld, hasDayPlan, heldKey, pmKey, pmOpenMarks, redact, xhArmable, type Mark, ahAlertPick, ahAlertPing, ahScan, isPaper, phaseOf, pmHours, pmOpenPing, scanDue, sizeFor, tiedOf, xhArmed, xhPlan, xhPlanText, type Tied, DEFAULT_RISK, EARLY, ETFS, EXIT_DEFAULTS, MOVERS, NO_CALLS, RUNNER_DEFAULTS, RUNNER_EXIT, ctNow, gradePing, noCall, openTradePings, planFor, type Bar, type PingGrade, parseVariants, replayAgg, replayTrades, type ExitOpts, type RunnerExit, type SimResult, armedSignals, barsFrom, classifyNews, dayTradeSignals, etfSetup, gradeOf, holdSignals, isSwing, money, newTrade, parseRss, pmAlertPick, pmAlertPing, premarketPick, premarketPing, premarketScan, quoteRows, rankScore, replaySim, replaySummary, resize, runnerCheck, runnerQualifies, runnersScan, session, setup, setupPing, sizing, toRows, trackingPing, watchScan, type Armed, type DeskExit, type News, type Ping, type Pos, type Risk, type Row, type RunnerOpts, type Setup, type Trade, type Watch } from "./logic.ts";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 1, idle_timeout: 5, connect_timeout: 10 });
const FN = (Deno.env.get("SUPABASE_URL") ?? "").replace(/\/$/, "") + "/functions/v1/ledger";
const RH_MCP = "https://agent.robinhood.com/mcp/trading";
const RH_REG = "https://agent.robinhood.com/oauth/trading/register";
const RH_AUTH = "https://robinhood.com/oauth";
const RH_TOKEN = "https://api.robinhood.com/oauth2/token/";
// Robinhood finishes OAuth only for allowlisted callbacks; custom clients use the loopback one (RFC 8252).
// The browser lands on a localhost page that does not load; the code in that address is finished through /callback.
const REDIRECT = "http://localhost:8765/callback";
let ACCOUNT = ""; // v14.1: read at runtime from ledger.kv rh_account (see loadAccount)
const LEDGER = "https://claude.ai/artifact/7dmAa6HTmQT7fnecEGZgZu";
// v17: get_equity_tradability (read-only: 24 Hour Market eligibility). Never a tool that places, changes or cancels orders or edits alerts, watchlists or scans.
const ALLOWED_TOOLS = new Set(["get_equity_positions", "get_portfolio", "preview_scan", "get_equity_quotes", "get_equity_historicals", "get_equity_fundamentals", "get_equity_tradability"]);

// buys = setup pings sent today (capped by maxSetupPings); entries = day trades he actually opened (capped by maxBuysPerDay).
type Day = { date: string; armed: Armed[]; trades: Record<string, Trade>; losses: number; stopped: boolean; buys: number; lastBuyAt: number; prevLow: Record<string, number>; planLoaded?: boolean; entries?: number; lastRunnerScan?: number; pmAlerts?: number; ahAlerts?: number; closed?: Record<string, number>;
  bursts?: Record<string, { at: number; p: number }>; burstN?: number; burstLog?: Record<string, { at: number; p: number }>; lastBurstScan?: number }; // v15 burst state
type Session = ReturnType<typeof session>;
type Cfg = Risk & BurstCfg & NightCfg & { lossPct: number; maxBuysPerDay: number; maxLossesPerDay: number; enabled: boolean; runners: boolean; etfs: boolean; news: boolean; fast: boolean; premarket: boolean;
  runnerMinPrice: number; runnerMaxPrice: number; runnerMinChg: number; runnerRvol: number; runnerRotation: number; runnerSurge: number; runnerMinDollarVol: number; runnerMaxSpread: number; runnerMaxSpreadLow: number;
  pmMinDollarVol: number; pmAlerts: boolean; pmAlertChg: number; pmAlertDollarVol: number; pmAlertMax: number; hotScan: boolean; hotTo: number; maxSetupPings: number; setupGapSec: number; logCandidates: boolean;
  runnerPbStop: number; runnerBoStop: number; runnerBoMaxChg: number; runnerBeR: number; runnerPartR: number; runnerKeepR: number; runnerTrailFromR: number; runnerTrailAtr: number;
  earlyWatch: boolean; pmFrom: number; ahAlerts: boolean; ahAlertChg: number; ahAlertDollarVol: number; ahAlertMax: number; xhRiskMult: number; halalGate: boolean; halalMaxDay: number; halalMaxMonth: number };
// His rules from Nov 24 2026: bigger positions on the best setups, sized from cash only (no margin borrowing).
// v10 (Nov 25): runners down to $0.50 with a three-way volume test, pre-market alerts, a hot scan in the first two hours,
// and the daily cap counts his actual entries, not pings. Every threshold is tunable through ledger.kv 'config'.
// v15: the burst detector's keys (BURST_DEFAULTS in logic.ts: burst on/off, burstPct, burstVolX, burstMinDollarVol, burstMax, burstGapMin, ...) are
// tunable here too. The sizing keys above stay his rules.
// v17: the overnight keys (NIGHT_DEFAULTS in logic.ts: overnight on/off, overnightMax, overnightMinChg, overnightBurstPct, ...) are tunable here too.
const CFG_DEFAULTS: Cfg = { ...DEFAULT_RISK, ...BURST_DEFAULTS, ...NIGHT_DEFAULTS, lossPct: 8, maxBuysPerDay: 8, maxLossesPerDay: 2, enabled: true, runners: true, etfs: true, news: true, fast: true, premarket: true,
  runnerMinPrice: RUNNER_DEFAULTS.minPrice, runnerMaxPrice: RUNNER_DEFAULTS.maxPrice, runnerMinChg: RUNNER_DEFAULTS.minChg, runnerRvol: RUNNER_DEFAULTS.rvol, runnerRotation: RUNNER_DEFAULTS.rotation,
  runnerSurge: RUNNER_DEFAULTS.surge, runnerMinDollarVol: RUNNER_DEFAULTS.minDollarVol, runnerMaxSpread: RUNNER_DEFAULTS.maxSpread, runnerMaxSpreadLow: RUNNER_DEFAULTS.maxSpreadLow,
  pmMinDollarVol: 500000, pmAlerts: true, pmAlertChg: 0.3, pmAlertDollarVol: 2_000_000, pmAlertMax: 8, hotScan: true, hotTo: 630, maxSetupPings: 24, setupGapSec: 120, logCandidates: true,
  // Lab v11: runner stop widths (ATRs) and runner exits (R multiples), tunable through config; the defaults are the v10 rules.
  // Lab v12: runnerBoMaxChg skips runner breakouts once the stock is already up that much (0.5 = +50%); 0 = off.
  runnerPbStop: 0.8, runnerBoStop: 2.5, runnerBoMaxChg: 0, runnerBeR: RUNNER_EXIT.be, runnerPartR: RUNNER_EXIT.part, runnerKeepR: RUNNER_EXIT.keep, runnerTrailFromR: RUNNER_EXIT.trailFrom, runnerTrailAtr: RUNNER_EXIT.trailAtr,
  // v14 (Nov 29): early watch, pre-market from pmFrom (6:00 AM CT), after-hours alerts. xhRiskMult is HIS rule (extended-hours trades at
  // half his normal risk), not a Lab knob: never change it.
  earlyWatch: true, pmFrom: 360, ahAlerts: true, ahAlertChg: 0.2, ahAlertDollarVol: 1_000_000, ahAlertMax: 6, xhRiskMult: 0.5,
  // v16 (Dec 1): HIS rule: only Shariah-compliant (halal) stocks get buy pings, so halalGate stays on. The caps limit Halal Terminal
  // checks a day and a month (the free tier is 500 tokens = 100 screens a month; raise them if he upgrades).
  halalGate: true, halalMaxDay: 25, halalMaxMonth: 95 };
async function loadCfg(): Promise<Cfg> { return { ...CFG_DEFAULTS, ...((await kvGet("config")) || {}) }; }
function runnerOpts(c: Cfg): RunnerOpts {
  return { minPrice: c.runnerMinPrice, maxPrice: c.runnerMaxPrice, minChg: c.runnerMinChg, rvol: c.runnerRvol, rotation: c.runnerRotation, surge: c.runnerSurge, minDollarVol: c.runnerMinDollarVol, maxSpread: c.runnerMaxSpread, maxSpreadLow: c.runnerMaxSpreadLow,
    pbStop: c.runnerPbStop, boStop: c.runnerBoStop, boMaxChg: c.runnerBoMaxChg };
}
function exitOf(c: Cfg): RunnerExit { return { be: c.runnerBeR, part: c.runnerPartR, keep: c.runnerKeepR, trailFrom: c.runnerTrailFromR, trailAtr: c.runnerTrailAtr }; }
function riskOf(c: Cfg): Risk { return { riskPct: c.riskPct, riskPctA: c.riskPctA, runnerRiskPct: c.runnerRiskPct, maxPosPct: c.maxPosPct, runnerMaxPosPct: c.runnerMaxPosPct, minRisk: c.minRisk }; }

async function kvGet(k: string): Promise<any> { const r = await sql`select value from ledger.kv where key = ${k}`; return r.length ? r[0].value : null; }
async function kvSet(k: string, v: unknown) { await sql`insert into ledger.kv (key, value, updated_at) values (${k}, ${sql.json(v as any)}, now()) on conflict (key) do update set value = excluded.value, updated_at = now()`; }
async function secret(name: string): Promise<string | null> { const r = await sql`select decrypted_secret from vault.decrypted_secrets where name = ${name}`; return r.length ? String(r[0].decrypted_secret) : null; }
async function logRun(ok: boolean, note: string, counts: unknown = {}) { try { await sql`insert into ledger.runs (ok, note, counts) values (${ok}, ${redact(note, ACCOUNT).slice(0, 500)}, ${sql.json(counts as any)})`; } catch (_) { /* ignore */ } }
// v14.1: his Robinhood account number lives in ledger.kv 'rh_account' (a JSON string of digits), read once per request by the routes that
// call Robinhood with it. It is never logged or returned (redact), and a missing row stops the run before anything is read or pinged.
async function loadAccount(): Promise<boolean> { const v = await kvGet("rh_account"); ACCOUNT = typeof v === "string" && /^[0-9]{4,20}$/.test(v) ? v : ""; return ACCOUNT !== ""; }
function acctNo(): string { if (!ACCOUNT) throw new Error("rh_account missing from ledger.kv"); return ACCOUNT; }
async function flushMarks(marks: Mark[]) { for (const [k, d] of marks) await seenSet(k, d); }
async function seenGet(key: string): Promise<boolean> { const r = await sql`select 1 from ledger.seen where key = ${key}`; return r.length > 0; }
async function seenSet(key: string, data: unknown = null) { await sql`insert into ledger.seen (key, at, data) values (${key}, now(), ${sql.json(data as any)}) on conflict (key) do update set at = now(), data = excluded.data`; }
// One scan at a time, so two runs can never refresh the Robinhood login at once.
async function lock(): Promise<boolean> {
  const r = await sql`insert into ledger.kv (key, value, updated_at) values ('scan_lock', to_jsonb(now()), now())
    on conflict (key) do update set value = excluded.value, updated_at = now()
    where ledger.kv.value is null or jsonb_typeof(ledger.kv.value) <> 'string' or (ledger.kv.value #>> '{}')::timestamptz < now() - interval '55 seconds'
    returning key`;
  return r.length > 0;
}
async function unlock() { try { await sql`update ledger.kv set value = 'null'::jsonb where key = 'scan_lock'`; } catch (_) { /* expires anyway */ } }

const f = (v: unknown) => { const n = parseFloat(String(v)); return isFinite(n) ? n : null; };
const dollars = (v: unknown) => f(String(v ?? "").replace(/[^0-9.]/g, ""));
const b64url = (bytes: Uint8Array) => { let s = ""; for (const b of bytes) s += String.fromCharCode(b); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
const rand = (n = 32) => { const a = new Uint8Array(n); crypto.getRandomValues(a); return b64url(a); };
async function challenge(v: string) { return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(v)))); }
const json = (o: unknown, status = 200) => new Response(redact(JSON.stringify(o), ACCOUNT), { status, headers: { "content-type": "application/json" } });
const text = (body: string, status = 200) => new Response(redact(body, ACCOUNT) + "\n", { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });

type PushMsg = { title: string; body: string; priority: number; tags: string[]; t?: string };
type Pushed = { queued: boolean; req: number | null; payload: any; status: number | null };
// ntfy's free tier caps messages per sending IP per day, and the edge runtime's shared IP runs out early.
// So pings go out through the database's own connection (pg_net) and get confirmed on the next run;
// if that route fails, the next run retries the same ping directly from the function.
function ntfyPayload(w: PushMsg, topic: string) {
  const stock = w.t ? `https://robinhood.com/stocks/${encodeURIComponent(w.t)}` : null;
  const actions: unknown[] = [];
  if (stock) actions.push({ action: "view", label: `${w.t} in Robinhood`, url: stock });
  actions.push({ action: "view", label: "Open Ledger", url: LEDGER });
  return { topic, title: w.title, message: w.body, priority: w.priority, tags: w.tags, click: stock || LEDGER, actions };
}
async function ntfyHeaders() { const tk = await kvGet("ntfy_token"); const h: Record<string, string> = { "Content-Type": "application/json" }; if (tk) h.Authorization = "Bearer " + tk; return h; }
async function pushDirect(payload: unknown): Promise<number> {
  try {
    const r = await fetch("https://ntfy.sh/", { method: "POST", headers: await ntfyHeaders(), body: JSON.stringify(payload), signal: AbortSignal.timeout(10000) });
    if (!r.ok) await logRun(false, `direct push failed ${r.status}: ${(await r.text()).slice(0, 160)}`);
    return r.status;
  } catch (e) { await logRun(false, "direct push error: " + String(e)); return 0; }
}
async function push(w: PushMsg): Promise<Pushed> {
  const topic = await kvGet("ntfy_topic");
  if (!topic) return { queued: false, req: null, payload: null, status: null };
  const payload = ntfyPayload(w, topic);
  try {
    const r = await sql`select net.http_post(url := 'https://ntfy.sh/', body := ${sql.json(payload as any)}::jsonb, headers := ${sql.json((await ntfyHeaders()) as any)}::jsonb, timeout_milliseconds := 10000) as id`;
    return { queued: true, req: Number(r[0].id), payload, status: null };
  } catch (e) {
    await logRun(false, "queue push failed, sending directly: " + String(e).slice(0, 160));
    const st = await pushDirect(payload);
    return { queued: st === 200, req: null, payload, status: st };
  }
}
// Confirm pings queued in the last 15 minutes; retry failures once from the function.
async function checkPushes() {
  const rows = await sql`select s.id, s.push_payload, r.status_code, r.timed_out, r.error_msg from ledger.signals s
    left join net._http_response r on r.id = s.push_req
    where s.push_req is not null and s.push_status is null and s.ts > now() - interval '15 minutes'`;
  let retried = 0, failed = 0;
  for (const r of rows) {
    if (r.status_code === null && !r.timed_out && !r.error_msg) continue; // still in flight
    if (r.status_code === 200) { await sql`update ledger.signals set push_status = 200 where id = ${r.id}`; continue; }
    const st = r.push_payload ? await pushDirect(r.push_payload) : 0;
    retried++; if (st !== 200) failed++;
    await sql`update ledger.signals set push_status = ${st === 200 ? 200 : -(r.status_code || 1)} where id = ${r.id}`;
  }
  await sql`update ledger.signals set push_status = -2 where push_req is not null and push_status is null and ts <= now() - interval '15 minutes'`;
  if (retried) await logRun(failed === 0, `ping retry: ${retried} retried, ${failed} still failing`);
}

// ---------- Robinhood OAuth (dynamic client registration + PKCE, public client) ----------
async function rhClient(): Promise<any> {
  const c = await kvGet("rh_client");
  if (c?.client_id && Array.isArray(c.redirect_uris) && c.redirect_uris.includes(REDIRECT)) return c;
  const res = await fetch(RH_REG, { method: "POST", headers: { "content-type": "application/json", accept: "application/json" }, signal: AbortSignal.timeout(15000),
    body: JSON.stringify({ client_name: "Gaffar Ledger Scanner", redirect_uris: [REDIRECT], grant_types: ["authorization_code", "refresh_token"], response_types: ["code"], token_endpoint_auth_method: "none", scope: "internal" }) });
  const txt = await res.text();
  if (!res.ok) throw new Error(`register ${res.status}: ${txt.slice(0, 300)}`);
  const reg = JSON.parse(txt);
  if (!reg.client_id) throw new Error("register: no client_id in response");
  await kvSet("rh_client", reg);
  return reg;
}
async function tokenRequest(form: Record<string, string>) {
  const res = await fetch(RH_TOKEN, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: new URLSearchParams(form), signal: AbortSignal.timeout(15000) });
  const txt = await res.text();
  if (!res.ok) throw new Error(`token ${res.status}: ${txt.slice(0, 200)}`);
  return JSON.parse(txt);
}
async function accessToken(force = false): Promise<string> {
  const t = await kvGet("rh_tokens");
  if (!t?.access_token) throw new Error("not_connected");
  if (!force && Date.now() < (t.expires_at || 0) - 120000) return t.access_token;
  if (!t.refresh_token) throw new Error("login_expired: no refresh token");
  const c = await rhClient();
  let n: any;
  try { n = await tokenRequest({ grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: c.client_id, resource: RH_MCP }); }
  catch (e) { throw new Error("login_expired: " + String(e).slice(0, 160)); }
  const nt = { ...t, access_token: n.access_token, refresh_token: n.refresh_token || t.refresh_token, expires_at: Date.now() + (n.expires_in || 3600) * 1000, refreshed: new Date().toISOString() };
  await kvSet("rh_tokens", nt);
  return nt.access_token;
}

// ---------- minimal MCP client over Streamable HTTP ----------
async function mcpSession(tok: string) {
  let sid: string | null = null, ver: string | null = null, id = 0;
  async function rpc(method: string, params?: unknown, notify = false): Promise<any> {
    const h: Record<string, string> = { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer " + tok };
    if (sid) h["mcp-session-id"] = sid;
    if (ver) h["mcp-protocol-version"] = ver;
    const msg: any = { jsonrpc: "2.0", method };
    if (params !== undefined) msg.params = params;
    if (!notify) msg.id = ++id;
    const res = await fetch(RH_MCP, { method: "POST", headers: h, body: JSON.stringify(msg), signal: AbortSignal.timeout(25000) });
    const s = res.headers.get("mcp-session-id"); if (s) sid = s;
    const text = await res.text();
    if (res.status === 401) throw new Error("unauthorized");
    if (notify) return null;
    if (!res.ok) throw new Error(`${method} ${res.status}: ${text.slice(0, 200)}`);
    let out: any = null;
    if ((res.headers.get("content-type") || "").includes("text/event-stream")) {
      for (const line of text.split(/\r?\n/)) if (line.startsWith("data:")) { try { const j = JSON.parse(line.slice(5).trim()); if (j && j.id === msg.id) out = j; } catch (_) { /* skip */ } }
    } else out = JSON.parse(text);
    if (!out) throw new Error(`${method}: empty response`);
    if (out.error) throw new Error(`${method}: ${String(out.error.message || JSON.stringify(out.error)).slice(0, 200)}`);
    return out.result;
  }
  const init = await rpc("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "gaffar-ledger-scanner", version: "1.1.0" } });
  ver = init?.protocolVersion || "2025-06-18";
  await rpc("notifications/initialized", undefined, true);
  return {
    async call(name: string, args: unknown): Promise<any> {
      if (!ALLOWED_TOOLS.has(name)) throw new Error("tool not allowed: " + name);
      const r = await rpc("tools/call", { name, arguments: args });
      const t = (r?.content || []).find((c: any) => c.type === "text");
      if (r?.isError) throw new Error(`${name}: ${String(t?.text || JSON.stringify(r)).slice(0, 200)}`);
      if (t) { try { return JSON.parse(t.text); } catch (_) { /* fall through */ } }
      return r?.structuredContent ?? r;
    },
  };
}
async function mcp() {
  try { return await mcpSession(await accessToken()); }
  catch (e) { if (String(e).includes("unauthorized")) return await mcpSession(await accessToken(true)); throw e; }
}

// ---------- setup + OAuth pages ----------
async function connect(url: URL) {
  const key = await secret("ledger_setup_key");
  if (!key || url.searchParams.get("k") !== key) return text("Not found.", 404);
  let c: any;
  try { c = await rhClient(); } catch (e) { return text(`Robinhood didn't accept the app registration.\n\n${String(e)}\n\nSend Claude a screenshot of this page.`, 502); }
  const verifier = rand(48), state = rand(16);
  await kvSet("rh_pkce", { verifier, state, at: Date.now() });
  const q = new URLSearchParams({ response_type: "code", client_id: c.client_id, redirect_uri: REDIRECT, scope: "internal", state, code_challenge: await challenge(verifier), code_challenge_method: "S256", resource: RH_MCP });
  return new Response(null, { status: 302, headers: { location: RH_AUTH + "?" + q.toString(), "cache-control": "no-store" } });
}

async function callback(url: URL) {
  const err = url.searchParams.get("error");
  if (err) return text(`Not connected. Robinhood said: ${err} ${url.searchParams.get("error_description") || ""}\n\nSend Claude a screenshot of this page.`, 400);
  const code = url.searchParams.get("code"), state = url.searchParams.get("state");
  const p = await kvGet("rh_pkce");
  if (!p || !code || state !== p.state || Date.now() - p.at > 20 * 60 * 1000) return text("This link expired. Open the setup link from Claude again.", 400);
  let t: any;
  try { const c = await rhClient(); t = await tokenRequest({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: c.client_id, code_verifier: p.verifier, resource: RH_MCP }); }
  catch (e) { await logRun(false, "token exchange failed: " + String(e)); return text(`Robinhood didn't finish the connection.\n\n${String(e)}\n\nSend Claude a screenshot of this page.`, 502); }
  if (!t?.access_token) return text("Robinhood didn't grant access. Open the setup link from Claude again.", 502);
  await kvSet("rh_tokens", { access_token: t.access_token, refresh_token: t.refresh_token, expires_at: Date.now() + (t.expires_in || 3600) * 1000, scope: t.scope, obtained: new Date().toISOString() });
  await kvSet("rh_pkce", null);
  await kvSet("rh_issue", null);
  let note = "";
  try {
    if (!(await loadAccount())) throw new Error("rh_account missing from ledger.kv");
    const m = await mcp();
    const r = await m.call("get_equity_positions", { account_number: acctNo() });
    const n = (r?.data?.positions || []).length;
    note = `Read ${n} position${n === 1 ? "" : "s"} from your account.`;
    await kvSet("positions", null);
  } catch (e) { note = "Connected, but the first read failed: " + String(e).slice(0, 160); }
  await push({ title: "Ledger scanner connected", body: `${note} Scans run every minute while the market is open, plus pre-market checks from 7:00 AM CT.`, priority: 3, tags: ["white_check_mark"] });
  await logRun(true, "connected: " + note);
  return text(`Connected. ${note}\n\nPings will come through ntfy while the market is open. You can close this tab.`);
}

async function connIssue(e: unknown) {
  const msg = String(e);
  if (/not_connected/.test(msg)) return;
  const today = session().c.date, prev = await kvGet("rh_issue");
  if (!prev || prev.date !== today) {
    await kvSet("rh_issue", { date: today, msg: msg.slice(0, 200) });
    await push({ title: "Scanner lost its Robinhood connection", body: "Tell Claude \"reconnect the scanner\" and you'll get a fresh link. The hourly desk checks keep running meanwhile.", priority: 4, tags: ["warning"] });
  }
  await logRun(false, "connection: " + msg);
}

// ---------- news check (public RSS headlines; no keys needed) ----------
type NewsHit = News & { checked: boolean };
type NewsCache = Record<string, { at: number; n: NewsHit }>;
async function fetchText(url: string, ms = 4000) {
  const r = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (compatible; GaffarLedger/1.2; personal research)", accept: "application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.5" }, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return await r.text();
}
async function newsFor(t: string, name: string, cache: NewsCache): Promise<NewsHit> {
  const hit = cache[t];
  if (hit && Date.now() - hit.at < 15 * 60000) return hit.n;
  const [y, g] = await Promise.allSettled([
    fetchText(`https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(t)}&region=US&lang=en-US`),
    fetchText(`https://news.google.com/rss/search?q=${encodeURIComponent(t + " stock")}+when:2d&hl=en-US&gl=US&ceid=US:en`),
  ]);
  const items = [...(y.status === "fulfilled" ? parseRss(y.value, "Yahoo Finance") : []), ...(g.status === "fulfilled" ? parseRss(g.value, "Google News") : [])];
  const n: NewsHit = { ...classifyNews(items, t, name, Date.now()), checked: y.status === "fulfilled" || g.status === "fulfilled" };
  cache[t] = { at: Date.now(), n };
  return n;
}

type Newsy = Row & { catalyst?: string | null; catalystSrc?: string | null; catalystAge?: number | null; dilution?: string | null; deal?: string | null; newsChecked?: boolean };
async function enrich(list: Newsy[], notes: string[]) {
  if (!list.length) return;
  const cache: NewsCache = (await kvGet("news_cache")) || {};
  await Promise.all(list.map(async (s) => {
    try { const n = await newsFor(s.t, s.name, cache); Object.assign(s, { catalyst: n.catalyst, catalystSrc: n.src, catalystAge: n.ageMin, dilution: n.dilution, deal: n.deal, newsChecked: n.checked }); }
    catch (e) { notes.push(`news ${s.t}: ` + String(e).slice(0, 80)); }
  }));
  for (const k of Object.keys(cache)) if (Date.now() - (cache[k]?.at || 0) > 6 * 3600000) delete cache[k];
  try { await kvSet("news_cache", cache); } catch (_) { /* the cache is optional */ }
}

// ---------- finding the best setup: movers, runners and leveraged ETFs, then news, grade and size ----------
type Mcp = Awaited<ReturnType<typeof mcp>>;
// arm: false means the scan runs only to log the runner universe (no movers, no ETFs, no news lookups).
type Ctx = { m: Mcp; cfg: Cfg; cash: number; heldSet: Set<string>; recent: Set<string>; hmap: Record<string, Row>; today: string; notes: string[]; runnersOnly?: boolean; arm?: boolean };
type Cand = { t: string; p: number | null; chg: number | null; reason: string; info: Record<string, unknown> };
async function findSetups(c: Ctx): Promise<{ list: Setup[]; log: Cand[] }> {
  const rk = riskOf(c.cfg), szB = sizing("B", c.cash, rk), szR = sizing("R", c.cash, rk), ro = runnerOpts(c.cfg), arm = c.arm !== false;
  // Tickers blocked for the day (ledger.seen '<date>:<TICKER>:blocked'), e.g. a buyout target that slipped through.
  const blocked = new Set((await sql`select split_part(key, ':', 2) as t from ledger.seen where key like ${c.today + ":%:blocked"}`).map((r: any) => String(r.t)));
  const skip = (t: string, name?: string) => c.heldSet.has(t) ? "held" : noCall(t, name) ? "no_calls" : blocked.has(t) ? "blocked" : c.recent.has(t) ? "recent" : null;
  const cands: Setup[] = [], log: Cand[] = [];
  const note = (x: Row, reason: string, extra: Record<string, unknown>) => log.push({ t: x.t, p: x.p, chg: x.chg, reason,
    info: { rv: x.rv, float: x.float ?? null, vol: x.vol ?? null, vol15: x.vol15 ?? null, spr: x.spr, vwap: x.vwap, hi: x.hi, atr: x.atr, status: x.status ?? null, ...extra } });
  if (arm && !c.runnersOnly) {
    try { for (const x of toRows(await c.m.call("preview_scan", MOVERS))) if (!skip(x.t, x.name)) { const s = setup(x, szB.risk, szB.cap); if (s) cands.push(s); } }
    catch (e) { if (isRateLimit(e)) throw e; c.notes.push("movers: " + String(e).slice(0, 140)); }
  }
  if (c.cfg.runners) {
    try {
      for (const x of toRows(await c.m.call("preview_scan", runnersScan(ro)))) {
        const q = runnerQualifies(x, ro), extra = { rot: q.rot, surge: q.surge, dvol: q.dvol };
        const sk = skip(x.t, x.name);
        if (sk) { note(x, sk, extra); continue; }
        if (!q.ok) { note(x, q.reason, extra); continue; }
        const r = runnerCheck(x, szR.risk, szR.cap, ro);
        note(x, r.s ? "candidate" : r.reason, extra);
        if (r.s) cands.push(r.s);
      }
    } catch (e) { if (isRateLimit(e)) throw e; c.notes.push("runners: " + String(e).slice(0, 140)); }
  }
  if (arm && !c.runnersOnly && c.cfg.etfs) for (const [t, e] of Object.entries(ETFS)) {
    if (skip(t) || (await seenGet(`${c.today}:${t}:etf`))) continue;
    const s = etfSetup(c.hmap[t], c.hmap[e.base], e.dir, szB.risk, szB.cap);
    if (s) cands.push(s);
  }
  // One candidate per ticker (a runner can also show up in the movers scan): keep the stronger read.
  const best = new Map<string, Setup>();
  for (const s of cands) { const o = best.get(s.t); if (!o || s.score > o.score) best.set(s.t, s); }
  // v16: the halal gate before ranking, so a non-halal or unverified name never takes one of the three slots
  let pool = [...best.values()];
  if (arm && c.cfg.halalGate && pool.length) {
    const hv = await halCheck(c.cfg, pool.map((s) => s.t), { m: c.m, fetch: true, today: c.today });
    const kept: Setup[] = [];
    for (const s of pool) {
      const v = hv.get(s.t) ?? halUnknown(s.t, "no verdict");
      if (v.ok) { kept.push(s); continue; }
      const code = "halal_" + v.status;
      let hit = false;
      for (const l of log) if (l.t === s.t) { l.reason = code; l.info = { ...l.info, halal: v.reason }; hit = true; }
      if (!hit) log.push({ t: s.t, p: s.p, chg: s.chg, reason: code, info: { halal: v.reason, mode: s.mode } });
      await halBlock(c.today, s.t, "setup", v, s.p);
    }
    pool = kept;
  }
  const top = pool.sort((a, b) => b.score - a.score).slice(0, 3);
  if (arm && c.cfg.news) await enrich(top.filter((s) => s.mode !== "etf"), c.notes);
  for (const s of top) if (s.deal) for (const l of log) if (l.t === s.t) l.reason = "deal";
  const list = top.filter((s) => !s.deal).map((s) => { const g = gradeOf(s), sz = sizing(g, c.cash, rk); return { ...resize(s, sz.risk, sz.cap), grade: g }; })
    .sort((a, b) => rankScore(b) - rankScore(a));
  return { list, log };
}

// Every runner the scanner sees, with why it was or wasn't pinged (one row per ticker per day): the nightly Lab replays these.
async function logCands(today: string, log: Cand[], pinged: string | null) {
  if (!log.length) return;
  for (const l of log) if (l.t === pinged) l.reason = "pinged";
  try {
    await sql`insert into ledger.candidates (date, t, first_ts, first_p, first_chg, first_reason, first_ok_ts, first_ok_p, last_ts, last_p, last_chg, max_p, n, reason, reasons, info, pinged_ts, pinged_p)
      select ${today}::date, r.t, now(), r.p, r.chg, r.reason, case when r.reason in ('candidate', 'pinged') then now() end, case when r.reason in ('candidate', 'pinged') then r.p end,
        now(), r.p, r.chg, r.p, 1, r.reason, jsonb_build_object(r.reason, 1), r.info, case when r.reason = 'pinged' then now() end, case when r.reason = 'pinged' then r.p end
      from jsonb_to_recordset(${sql.json(log as any)}::jsonb) as r(t text, p numeric, chg numeric, reason text, info jsonb)
      on conflict (date, t) do update set last_ts = now(), last_p = excluded.last_p, last_chg = excluded.last_chg, max_p = greatest(ledger.candidates.max_p, excluded.max_p),
        n = ledger.candidates.n + 1, reason = excluded.reason, info = excluded.info,
        reasons = ledger.candidates.reasons || jsonb_build_object(excluded.reason, coalesce((ledger.candidates.reasons ->> excluded.reason)::int, 0) + 1),
        first_ok_ts = coalesce(ledger.candidates.first_ok_ts, excluded.first_ok_ts), first_ok_p = coalesce(ledger.candidates.first_ok_p, excluded.first_ok_p),
        pinged_ts = coalesce(ledger.candidates.pinged_ts, excluded.pinged_ts), pinged_p = coalesce(ledger.candidates.pinged_p, excluded.pinged_p)`;
  } catch (e) { console.log("candidate log failed: " + String(e).slice(0, 160)); }
}

// One new buy setup at most every setupGapSec, 8:35 AM to 30 minutes before the close, while his entries, the ping cap and the
// daily loss limit allow. From the 8:30 open the runner universe is scanned and logged every minute even when nothing can be armed.
type Pick = { cash: number; paper: boolean; bp: number; heldSet: Set<string>; hmap: Record<string, Row>; notes: string[]; runnersOnly: boolean; acct?: any; tied?: Tied | null; marks: Mark[] };
function canArm(cfg: Cfg, s: Session, day: Day, now: number) {
  return s.open && s.c.mins >= 515 && s.c.mins < s.close - 30 && !day.stopped && (day.entries ?? 0) < cfg.maxBuysPerDay && day.buys < cfg.maxSetupPings && now - day.lastBuyAt >= cfg.setupGapSec * 1000;
}
async function pickSetup(m: Mcp, cfg: Cfg, s: Session, day: Day, ctx: Pick, now: number): Promise<{ ping: Ping | null; found: number }> {
  const arm = canArm(cfg, s, day, now);
  if (!(s.open && s.c.mins >= 510 && s.c.mins < s.close - 30) || (!arm && !(cfg.logCandidates && cfg.runners))) return { ping: null, found: -1 };
  const recent = new Set(day.armed.filter((a) => a.mode !== "xh" && now - a.at < (a.mode === "burst" ? cfg.burstGapMin : 90) * 60000).map((a) => a.t)); // v15: a burst plan blocks it for burstGapMin // v14: an extended-hours plan doesn't block the regular setup
  const { list, log } = await findSetups({ m, cfg, cash: ctx.cash, heldSet: ctx.heldSet, recent, hmap: ctx.hmap, today: s.c.date, notes: ctx.notes, runnersOnly: ctx.runnersOnly, arm });
  day.lastRunnerScan = now;
  const best = arm ? list[0] : undefined;
  if (cfg.logCandidates) await logCands(s.c.date, log, best?.t ?? null);
  if (!best) return { ping: null, found: arm ? list.length : -1 };
  // v14: a fresh account read right before the ping (over 60 seconds old or the held set changed), and the size from that read.
  const acc = await freshAcct(m, ctx.acct, ctx.heldSet, now, ctx.notes);
  const z = sizeFor(best, acc, ctx.tied ?? null, riskOf(cfg)), b = z.s;
  day.buys++; day.lastBuyAt = now;
  day.armed.push(armOf(b, z.paper, now)); // v14.1: keeps where the cash is, for the TRIGGERED ping
  if (b.mode === "etf") ctx.marks.push([`${s.c.date}:${b.t}:etf`, { price: b.p }]); // v14.1: written after the ping goes out
  return { ping: setupPing(b, z.paper, acc.bp ?? 0), found: list.length };
}

// ---------- v16 halal gate (Dec 1): his rule: only Shariah-compliant stocks get buy pings ----------
// One verdict per ticker per run (HV), backed by ledger.compliance. Order: gate off > his Musaffa override > leveraged-ETF rule > fresh
// cached verdict > (fetch only) core-business veto from the Robinhood profile > Halal Terminal's AAOIFI screen > unknown. Only "halal"
// passes. Nothing here reads Musaffa: their terms forbid automated access. The API key lives in vault 'halal_terminal_key'.
const HV = new Map<string, HalalVerdict>();
let halNotes: string[] = [];
const halUnknown = (t: string, reason: string): HalalVerdict => ({ t, status: "unknown", source: "none", reason, ok: false, checkedAt: null });
const isDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d);
async function halSave(t: string, status: HalalStatus, source: string, reason: string, detail: unknown) {
  try {
    await sql`insert into ledger.compliance (t, status, source, reason, detail, override, checked_at, updated_at)
      values (${t}, ${status}, ${source}, ${reason.slice(0, 300)}, ${detail === null ? null : sql.json(detail as any)}, false, now(), now())
      on conflict (t) do update set status = excluded.status, source = excluded.source, reason = excluded.reason,
        detail = coalesce(excluded.detail, ledger.compliance.detail), checked_at = now(), updated_at = now() where not ledger.compliance.override`;
  } catch (e) { halNotes.push("halal save: " + String(e).slice(0, 100)); }
}
// The fields worth keeping from a screen, plus its key list, so a changed response shape shows up without a redeploy.
function halDetail(j: any) {
  if (!j || typeof j !== "object") return null;
  const a = j.by_methodology?.AAOIFI ?? j.by_methodology?.aaoifi ?? null;
  return { status: j.shariah_compliance_status ?? null, aaoifi: a ? { is_compliant: a.is_compliant ?? null, disposition: a.disposition ?? null, reason: a.reason ?? null, basis: a.basis ?? null, mc_trailing_disagrees: a.mc_trailing_disagrees ?? null, trailing: a.mc_trailing_basis ?? null } : null,
    aaoifi_compliant: j.aaoifi_compliant ?? null, summary: j.methodology_summary ?? null, business: j.business_screen_pass ?? null, businessWhy: j.business_screen_reason ?? null,
    debt: j.debt_to_market_cap_ratio ?? null, cash: j.cash_to_market_cap_ratio ?? null, interest: j.interest_income_to_revenue_ratio ?? null, sector: j.sector ?? null, industry: j.industry ?? null,
    lastChecked: j.last_checked_at ?? null, stale: j.is_stale ?? null, quality: j.data_quality ?? null, keys: Object.keys(j).slice(0, 80) };
}
async function htScreen(t: string, key: string): Promise<{ code: number; j: any }> {
  try {
    const r = await fetch("https://api.halalterminal.com/api/screen/" + encodeURIComponent(t), { method: "POST", headers: { "X-API-Key": key, accept: "application/json" }, signal: AbortSignal.timeout(9000) });
    let j: any = null;
    try { j = await r.json(); } catch (_) { /* not JSON */ }
    return { code: r.status, j };
  } catch (e) { return { code: 0, j: { error: String(e).slice(0, 80) } }; }
}
// Verdicts for these tickers. fetch=false reads rules and the cache only (log-only bursts and the send check never spend API checks).
async function halCheck(cfg: Cfg, ts: string[], o: { m?: Mcp | null; fetch?: boolean; today?: string } = {}): Promise<Map<string, HalalVerdict>> {
  const out = new Map<string, HalalVerdict>(), now = Date.now();
  const want = [...new Set(ts.map((t) => String(t || "").toUpperCase()).filter(Boolean))];
  if (!cfg.halalGate) { for (const t of want) out.set(t, { t, status: "halal", source: "gate_off", reason: "", ok: true, checkedAt: null }); return out; }
  const need = want.filter((t) => { const v = HV.get(t); if (v) out.set(t, v); return !v; });
  if (!need.length) return out;
  const rows = new Map<string, HalalRow>((await sql`select t, status, source, reason, checked_at, override from ledger.compliance where t = any(${need})`).map((r: any) => [String(r.t), r as HalalRow]));
  const miss: string[] = [];
  for (const t of need) {
    const r = rows.get(t), rule = halalRule(t);
    const v: HalalVerdict | null = r?.override ? halalFromRow(r) : rule ? { t, status: "not_halal", source: "ledger_rule", reason: rule, ok: false, checkedAt: null } : r && halalFresh(r, now) ? halalFromRow(r) : null;
    if (v) { HV.set(t, v); out.set(t, v); } else miss.push(t);
  }
  if (!miss.length) return out;
  if (!o.fetch) { for (const t of miss) out.set(t, halUnknown(t, rows.get(t) ? "verdict out of date" : "not checked yet")); return out; }
  const prof: Record<string, any> = {};
  if (o.m) {
    try { for (let i = 0; i < miss.length; i += 20) for (const r of (await o.m.call("get_equity_fundamentals", { symbols: miss.slice(i, i + 20) }))?.data?.results || []) prof[String(r.symbol || "").toUpperCase()] = r; }
    catch (e) { if (isRateLimit(e)) throw e; halNotes.push("halal profile: " + String(e).slice(0, 80)); }
  }
  const key = await secret("halal_terminal_key"), today = o.today && isDay(o.today) ? o.today : session().c.date;
  let b = halalBudget(await kvGet("halal_usage"), today, cfg.halalMaxDay, cfg.halalMaxMonth), spent = false;
  for (const t of miss) {
    const p = prof[t], veto = halalVeto(p ? { description: p.description, sector: p.sector, industry: p.industry } : null), at = new Date().toISOString();
    let v: HalalVerdict;
    if (veto) { v = { t, status: "not_halal", source: "ledger_rule", reason: "core business: " + veto, ok: false, checkedAt: at }; await halSave(t, v.status, v.source, v.reason, { industry: p?.industry ?? null, sector: p?.sector ?? null }); }
    else if (!key || !b.ok) { v = halUnknown(t, !key ? "no screening key yet" : "out of checks (" + b.why + ")"); await halSave(t, "unknown", "none", v.reason, null); }
    else {
      const r = await htScreen(t, key);
      b.u.n++; b.u.dayN++; spent = true;
      if (r.code === 200) { const z = parseHalalTerminal(r.j); v = { t, status: z.status, source: "halal_terminal", reason: z.reason, ok: z.status === "halal", checkedAt: at }; await halSave(t, z.status, "halal_terminal", z.reason, halDetail(r.j)); }
      else if (r.code === 404) { v = { t, status: "unknown", source: "halal_terminal", reason: "not covered by the screen", ok: false, checkedAt: at }; await halSave(t, "unknown", "halal_terminal", v.reason, null); }
      else {
        const why = r.code === 429 ? "quota" : r.code === 401 || r.code === 403 ? "key" : "error " + r.code;
        if (why === "quota" || why === "key") b.u.stop = why;
        v = halUnknown(t, "screen failed: " + why);
        await halSave(t, "unknown", "none", v.reason, { code: r.code, detail: r.j ? JSON.stringify(r.j).slice(0, 300) : null });
      }
      b = halalBudget(b.u, today, cfg.halalMaxDay, cfg.halalMaxMonth);
    }
    HV.set(t, v); out.set(t, v);
  }
  if (spent) await kvSet("halal_usage", b.u);
  return out;
}
// A held-back buy ping: logged once per day, ticker and kind (the Closing Bell lists them). The first block of the day caused by
// missing or failing checks also pings him once, so a quiet scanner never looks like a broken one.
async function halBlock(today: string, t: string, kind: string, v: HalalVerdict, p: number | null) {
  if (!isDay(today)) return;
  try {
    await sql`insert into ledger.halal_blocks (date, t, kind, status, source, reason, p) values (${today}, ${t}, ${kind}, ${v.status}, ${v.source}, ${v.reason.slice(0, 200)}, ${p})
      on conflict (date, t, kind) do update set last_ts = now(), n = ledger.halal_blocks.n + 1, status = excluded.status, source = excluded.source, reason = excluded.reason, p = coalesce(excluded.p, ledger.halal_blocks.p)`;
  } catch (e) { halNotes.push("halal block log: " + String(e).slice(0, 80)); }
  const nokey = v.reason.startsWith("no screening key"), down = v.reason.startsWith("screen failed") || v.reason.startsWith("out of checks");
  if (!nokey && !down) return;
  const k = `${today}:halal:${nokey ? "nokey" : "down"}`;
  if (await seenGet(k)) return;
  await seenSet(k, { t, reason: v.reason });
  await push(nokey
    ? { title: "Halal gate held a buy ping", body: `${t} would have pinged, but automatic halal checks aren't set up yet, so only stocks you've verified on Musaffa can ping. Send Claude the Halal Terminal key to turn checks on.`, priority: 3, tags: ["shield"] }
    : { title: "Halal checks are failing", body: `${t}: ${v.reason}. Buy pings for unverified stocks are on hold until checks work again. Tell Claude.`, priority: 4, tags: ["warning"] });
}
// Keep only halal-verified names, logging the rest; halOk is the one-name version for loops.
async function halKeep<T extends { t: string; p?: number | null }>(cfg: Cfg, m: Mcp | null, today: string, list: T[], kind: string): Promise<T[]> {
  if (!cfg.halalGate || !list.length) return list;
  const hv = await halCheck(cfg, list.map((x) => x.t), { m, fetch: true, today });
  const keep: T[] = [];
  for (const x of list) { const v = hv.get(x.t.toUpperCase()) ?? halUnknown(x.t, "no verdict"); if (v.ok) keep.push(x); else await halBlock(today, x.t, kind, v, x.p ?? null); }
  return keep;
}
async function halOk(cfg: Cfg, m: Mcp | null, today: string, x: { t: string; p?: number | null }, kind: string): Promise<boolean> { return (await halKeep(cfg, m, today, [x], kind)).length > 0; }

// ---------- sending pings (both the minute scan and the 15-second checks) ----------
async function sendPings(pings: Ping[], today: string, cfg: Cfg): Promise<number> {
  // v16: one last halal check right before sending (his idea): a buy ping without a halal verdict never goes out; a halal one carries the badge
  if (cfg.halalGate) {
    const buy = pings.filter((w) => HALAL_KINDS.has(w.kind) && w.t);
    const hv = buy.length ? await halCheck(cfg, buy.map((w) => w.t), { fetch: false, today }) : new Map<string, HalalVerdict>();
    const keep: Ping[] = [];
    for (const w of pings) {
      if (!HALAL_KINDS.has(w.kind) || !w.t) { keep.push(w); continue; }
      const v = hv.get(w.t.toUpperCase()) ?? halUnknown(w.t, "no verdict");
      if (!v.ok) { halNotes.push(`halal send check held ${w.kind} ${w.t}`); await halBlock(today, w.t, w.kind + "_send", v, w.price ?? null); continue; }
      const badge = w.kind === "pm_open" ? "" : halalBadge(v);
      keep.push(badge ? { ...w, body: `${w.body}\n${badge}` } : w);
    }
    pings = keep;
  }
  pings.sort((a, b) => b.priority - a.priority);
  let sent = 0;
  for (const [i, w] of pings.entries()) {
    const r: Pushed = !w.quiet && i < 5 ? await push(w) : { queued: false, req: null, payload: null, status: null };
    if (r.queued) sent++;
    const ex = (w.extra || {}) as Record<string, any>;
    await sql`insert into ledger.signals (date, t, kind, entry, stop, target, price, rv, chg, dollars, text, pushed, push_req, push_status, push_payload)
      values (${today}, ${w.t}, ${w.kind}, ${w.entry ?? null}, ${w.stop ?? null}, ${w.target ?? null}, ${w.price ?? null}, ${ex.rv ?? null}, ${ex.chg ?? null}, ${ex.dollars ?? null}, ${(w.title + ". " + w.body).slice(0, 1000)}, ${r.queued},
        ${r.req}, ${r.req === null ? r.status : null}, ${r.payload ? sql.json(r.payload) : null})`;
  }
  return sent;
}

// ---------- v15 burst detector: one scan per burst tick, verdicts, plans and pings; every burst logged ----------
type BurstEv = { x: BurstRow & Newsy; chk: BurstCheck; reason: string; pinged: boolean; plan: BurstPlan | null; spread: number | null };
type BurstOut = { pings: Ping[]; evs: BurstEv[]; checked: { x: BurstRow & Newsy; chk: BurstCheck }[]; rows: number; splits: number; acct: any };
// One preview_scan; when it hits the 200-row cap, the band under the lowest Last is re-run (at most 3 more times; counted in splits).
async function burstRows(m: Mcp, bc: BurstCfg, out: BurstOut): Promise<BurstRow[]> {
  const pages: BurstRow[][] = [];
  let band: [number, number] | null = [bc.burstMinPrice, bc.burstMaxPrice];
  for (let i = 0; band && i < 4; i++) {
    const res = await m.call("preview_scan", burstScan(bc, band)), rows = toBurstRows(res);
    pages.push(rows);
    band = burstSplit(rows, scanTotal(res), band);
    if (band) out.splits++;
  }
  return uniqRows(pages);
}
// The burst step (minute scan and 15-second loop share it, on the burstDue cadence): the rule on every row, then for qualifying bursts
// his gates (8:35 rule, daily loss limit, maxBuysPerDay), dedupe and the daily cap, the live spread, the news (deal or share-offering
// news blocks the ping), the plan and the ping; each sent plan is armed (mode "burst") so a fill takes its levels. dry: nothing saved.
async function burstStep(m: Mcp, cfg: Cfg, s: Session, day: Day, now: number, ctx: { acct: any; heldSet: Set<string>; tied: Tied | null; notes: string[]; marks: Mark[]; dry?: boolean }): Promise<BurstOut> {
  const bc = burstCfgOf(cfg), bs = burstSessOf(s), mins = s.c.mins, today = s.c.date;
  const out: BurstOut = { pings: [], evs: [], checked: [], rows: 0, splits: 0, acct: ctx.acct };
  if (!bs || !burstOn(bc, bs, mins, s.close)) return out;
  if (!ctx.dry) day.lastBurstScan = now;
  // never ANT, ANTU or an Anthropic-named fund: no ping and no log row
  const rows = (await burstRows(m, bc, out)).filter((x) => !noCall(x.t, x.name)) as (BurstRow & Newsy)[];
  out.rows = rows.length;
  out.checked = rows.map((x) => ({ x, chk: burstCheck(x, bc, bs, mins, s.close, now) }));
  const passes = out.checked.filter((z) => z.chk.ok).sort((a, b) => (b.chk.volX ?? 0) - (a.chk.volX ?? 0) || (b.chk.dollars ?? 0) - (a.chk.dollars ?? 0));
  const blocked = passes.length ? new Set((await sql`select split_part(key, ':', 2) as t from ledger.seen where key like ${today + ":%:blocked"}`).map((r: any) => String(r.t))) : new Set<string>();
  const room = Math.max(0, bc.burstMax - (day.burstN ?? 0)), perTick = Math.max(0, Math.round(bc.burstPerTick)), live: BurstEv[] = [];
  // v16: halal verdicts before the room and per-tick slots; only a tick that could ping spends API checks (log-only sessions read the cache)
  const hvB = cfg.halalGate && passes.length ? await halCheck(cfg, passes.map((z) => z.x.t), { m, fetch: !burstGate(bs, mins, day, cfg.maxBuysPerDay, bc), today }) : null;
  for (const { x, chk } of passes) {
    const g = burstGate(bs, mins, day, cfg.maxBuysPerDay, bc), d = burstDedupe(day, x.t, now, x.c1 as number, bc, ctx.heldSet);
    let reason = blocked.has(x.t) ? "blocked" : g ?? (d.ok ? "" : d.why === "cap" ? "cap" : "dupe_" + d.why);
    const hb = hvB ? hvB.get(x.t) ?? halUnknown(x.t, "no verdict") : null;
    if (!reason && hb && !hb.ok) { reason = "halal_" + hb.status; if (!ctx.dry) await halBlock(today, x.t, "burst", hb, x.c1); }
    if (!reason && live.length >= room) reason = "cap";
    else if (!reason && live.length >= perTick) reason = "per_tick";
    const ev: BurstEv = { x, chk, reason, pinged: false, plan: null, spread: null };
    out.evs.push(ev);
    if (!reason) live.push(ev);
  }
  if (live.length) {
    try {
      const q = burstQuotes(await m.call("get_equity_quotes", { symbols: live.map((e) => e.x.t) }));
      for (const e of live) { const z = q[e.x.t]; e.spread = z?.spread ?? null; e.reason = !z || z.spread === null ? "no_quote" : z.halted ? "halt" : z.spread > bc.burstMaxSpread ? "spread" : ""; }
    } catch (e) { if (isRateLimit(e)) throw e; ctx.notes.push("burst quotes: " + String(e).slice(0, 100)); for (const v of live) v.reason = "no_quote"; }
    const ok = live.filter((e) => !e.reason);
    if (ok.length && cfg.news) await enrich(ok.map((e) => e.x), ctx.notes);
    for (const e of ok) if (e.x.deal || e.x.dilution) e.reason = "news_block";
    if (!ctx.dry && live.some((e) => !e.reason)) out.acct = await freshAcct(m, ctx.acct, ctx.heldSet, now, ctx.notes);
  }
  const rk = riskOf(cfg);
  for (const e of out.evs) e.plan = burstPlan(e.x, bs, out.acct || {}, ctx.tied, rk, bc, cfg.xhRiskMult);
  for (const e of live) {
    if (e.reason) continue;
    if (!e.plan) { e.reason = "no_plan"; continue; }
    out.pings.push(burstPing(e.x, e.chk, e.plan, bc, cfg.xhRiskMult));
    e.pinged = true;
    if (ctx.dry) continue;
    burstNote(day, e.x.t, now, e.x.c1 as number);
    day.armed.push(burstArmed(e.plan, now));
    // the pre-market and after-hours runner alerts skip a ticker that just got its burst ping (written after the pings go out)
    if (bs !== "reg") ctx.marks.push([bs === "pre" ? pmKey(today, e.x.t) : `${today}:${e.x.t}:ah_runner`, { p: e.x.c1, burst: true }]);
  }
  if (!ctx.dry) await logBursts(today, bs, day, now, out, cfg);
  return out;
}
// ledger.candidates: every row of the burst scan (reason burst, burst_<failed rule>, or pinged). ledger.bursts: one row per burst, pinged
// or not (with the reason), with its plan, for the Lab's out-of-sample grading (/grade?bursts=1).
async function logBursts(today: string, bs: BurstSess, day: Day, now: number, out: BurstOut, cfg: Cfg) {
  const bc = burstCfgOf(cfg), r4 = (v: number | null) => v === null ? null : Math.round(v * 10000) / 10000, r1 = (v: number | null) => v === null ? null : Math.round(v * 10) / 10;
  if (cfg.logCandidates && out.checked.length) {
    const evOf = new Map(out.evs.map((e) => [e.x.t, e]));
    await logCands(today, out.checked.map(({ x, chk }) => {
      const e = evOf.get(x.t);
      return { t: x.t, p: x.p, chg: x.chg, reason: e?.pinged ? "pinged" : chk.ok ? "burst" : "burst_" + chk.why,
        info: { src: "burst", pct5: r4(chk.pct), volX: r1(chk.volX), dollars5: x.dollars5, c1: x.c1, c6: x.c6, hi6: x.hi6, lo6: x.lo6, float: x.float ?? null, spr: x.spr, status: x.status ?? null, why: e ? e.reason || "pinged" : chk.why } };
    }), null);
  }
  const sel = out.evs.filter((e) => e.pinged || burstLogDue(day.burstLog, e.x.t, now, e.x.c1 as number, bc));
  if (!sel.length) return;
  for (const e of sel) (day.burstLog ??= {})[e.x.t] = { at: now, p: e.x.c1 as number };
  const list = sel.map((e) => ({ t: e.x.t, session: bs, price: e.x.c1, chg5: r4(e.chk.pct), volx: r1(e.chk.volX), dollars: e.x.dollars5, window_high: e.x.hi6, window_low: e.x.lo6,
    pinged: e.pinged, reason: e.pinged ? null : e.reason, plan: e.plan,
    info: { last: e.x.p, chg: e.x.chg, c6: e.x.c6, v5: e.x.v5, v35: e.x.v35, float: e.x.float ?? null, spr: e.x.spr, spread: r4(e.spread), atr: e.x.atr, status: e.x.status ?? null,
      catalyst: e.x.catalyst ?? null, dilution: e.x.dilution ?? null, deal: e.x.deal ?? null, ct: ctNow(new Date(now)).hm } }));
  try {
    await sql`insert into ledger.bursts (date, t, session, price, chg5, volx, dollars, window_high, window_low, pinged, reason, plan, info)
      select ${today}::date, r.t, r.session, r.price, r.chg5, r.volx, r.dollars, r.window_high, r.window_low, r.pinged, r.reason, r.plan, r.info
      from jsonb_to_recordset(${sql.json(list as any)}::jsonb) as r(t text, session text, price numeric, chg5 numeric, volx numeric, dollars numeric, window_high numeric, window_low numeric, pinged boolean, reason text, plan jsonb, info jsonb)`;
  } catch (e) { console.log("burst log failed: " + String(e).slice(0, 160)); }
}

// ---------- v17 the night: the 24 Hour Market overnight session (7:00 PM-3:00 AM CT) and its 3:00-6:00 AM pre-market ----------
// Every minute: his 24 Hour Market holdings managed like after-hours, and the overnight movers and bursts on that list pinged with a
// whole-share limit plan at half risk (logic.ts v17). Robinhood calls a run: positions every 2 minutes, the account every 10, one burst scan,
// one mover scan every overnightEvery minutes, tradability only for tickers not cached, one quotes call for his holdings and the finalists
// (and the account right before a ping); the scans and tradability stop at overnightCalls (8), the holdings' quotes never do.
type Budget = { n: number; max: number };
type NightEv = { kind: NightKind; x: any; chk: BurstCheck | null; reason: string; pinged: boolean; plan: any; p: number | null; chg: number | null; spread: number | null };
type NightCtx = { m: Mcp; cfg: Cfg; nb: NightCfg; s: Session; now: number; phase: NightPhase; T: string; budget: Budget; notes: string[]; dry: boolean; acct: any };
type NightScan = { checkedB: { x: BurstRow & Newsy; chk: BurstCheck }[]; checkedM: { x: NightRow & Newsy; why: string }[]; moverScan: boolean };
const SELL_ALL = new Set(["stop", "be_exit", "still_in", "loss_line", "night_drop"]);
// 24 Hour Market eligibility (get_equity_tradability all_day_tradability), cached in ledger.tradability for overnightTradTtlH hours; tickers
// not cached are fetched 20 a call within the run's budget (a ticker left unchecked is treated as not eligible this run).
async function trad24(m: Mcp, ts: string[], nb: NightCfg, budget: Budget, notes: string[]): Promise<Map<string, boolean>> {
  const uniq = [...new Set(ts.filter((t) => /^[A-Z.]{1,8}$/.test(t)))], out = new Map<string, boolean>();
  if (!uniq.length) return out;
  const fresh = Date.now() - nb.overnightTradTtlH * 3600000;
  for (const r of await sql`select t, eligible, checked_at from ledger.tradability where t = any(${uniq})`) if (new Date(r.checked_at).getTime() >= fresh) out.set(String(r.t), !!r.eligible);
  const need = uniq.filter((t) => !out.has(t)).slice(0, 40);
  for (let i = 0; i < need.length; i += 20) {
    if (budget.n >= budget.max) { notes.push(`tradability: ${need.length - i} unchecked (call budget)`); break; }
    budget.n++;
    try {
      const list = parseTradability(await m.call("get_equity_tradability", { account_number: acctNo(), symbols: need.slice(i, i + 20) }));
      for (const z of list) out.set(z.t, eligible24(z));
      if (list.length) await sql`insert into ledger.tradability (t, eligible, all_day, tradeable, state, halts, checked_at)
        select r.t, r.eligible, r.all_day, r.tradeable, r.state, r.halts, now()
        from jsonb_to_recordset(${sql.json(list.map((z) => ({ t: z.t, eligible: eligible24(z), all_day: z.allDay, tradeable: z.tradeable, state: z.state, halts: z.halts })) as any)}::jsonb)
          as r(t text, eligible boolean, all_day boolean, tradeable boolean, state text, halts jsonb)
        on conflict (t) do update set eligible = excluded.eligible, all_day = excluded.all_day, tradeable = excluded.tradeable, state = excluded.state, halts = excluded.halts, checked_at = now()`;
    } catch (e) { if (isRateLimit(e)) throw e; notes.push("tradability: " + String(e).slice(0, 120)); }
  }
  return out;
}
// The night's two scans: bursts every run, movers every overnightEvery minutes (each within the call budget).
async function nightScanStep(c: NightCtx, lastMovers: number): Promise<NightScan> {
  const { m, cfg, nb, s, now, budget, notes } = c, nbc = nightBurstCfg(nb, burstCfgOf(cfg));
  const out: NightScan = { checkedB: [], checkedM: [], moverScan: false };
  if (budget.n < budget.max) {
    try {
      budget.n++;
      const res = await m.call("preview_scan", nightBurstScan(nbc)), rows = toNightBurstRows(res).filter((x) => !noCall(x.t, x.name)) as (BurstRow & Newsy)[];
      if (rows.length >= 200 || (scanTotal(res) ?? 0) > 200) notes.push("night burst scan cut at 200 rows");
      out.checkedB = rows.map((x) => ({ x, chk: nightBurstCheck(x, nbc, now) }));
    } catch (e) { if (isRateLimit(e)) throw e; notes.push("night bursts: " + String(e).slice(0, 120)); }
  }
  if (budget.n < budget.max && now - lastMovers >= nb.overnightEvery * 60000 - 3000) {
    try {
      budget.n++; out.moverScan = true;
      const rows = toNightRows(await m.call("preview_scan", nightScan(nb, nightHours(s.c.mins)))).filter((x) => !noCall(x.t, x.name)) as (NightRow & Newsy)[];
      out.checkedM = rows.map((x) => ({ x, why: nightCheck(x, nb, now) }));
    } catch (e) { if (isRateLimit(e)) throw e; notes.push("night movers: " + String(e).slice(0, 120)); }
  }
  return out;
}
// Graded overnight pings so far (the "untested so far" line stays until overnightTestedN).
async function nightGraded(): Promise<number> {
  try { const r = await sql`select count(*)::int as n from ledger.bursts where session in ('overnight', 'early24') and pinged and outcome in ('win', 'loss', 'scratch')`; return Number(r[0]?.n ?? 0); }
  catch (_) { return 0; }
}
// His 24 Hour Market holdings overnight: a managed trade (seeded from the day session, or opened tonight) gets the after-hours stop, target and
// trailing-sell pings with limit-order wording; a holding carried in gets sell warnings on news since the close, once a night each.
async function nightManage(c: NightCtx, nt: Night, held24: Pos[], heldSet: Set<string>, qrows: Record<string, Row>, pings: Ping[], marks: Mark[]) {
  const { cfg, nb, s, now, T } = c, xo = { phase: "night" as const };
  for (const p of held24) {
    const q = qrows[p.t];
    if (!q || !q.p) continue;
    const x: Row = { ...q, atr: nt.atr?.[p.t] ?? q.atr ?? null };
    let tr = nt.trades[p.t], isNew = false;
    if (!tr && !(p.t in nt.base)) {
      // opened tonight: the ping's plan when it matches the fill, otherwise the extended-hours plan's floor levels (5% stop, +15% = 3R)
      const pf = planFor(nt.armed, p.t, nt.closed?.[p.t], { open: false, fill: p.avg, now });
      const plan = pf.plan ?? (p.avg ? { stop: rnd(p.avg * 0.95), target: rnd(p.avg * 1.15), mode: "xh" as const } : null);
      const t0 = newTrade(p, x, plan, pf.mode === "burst" ? burstExit(burstCfgOf(cfg)) : exitOf(cfg), { mode: pf.mode ?? "xh", re: pf.re });
      if (t0) { tr = nt.trades[p.t] = { ...t0, xh: "night" }; nt.entries = (nt.entries ?? 0) + 1; isNew = true; }
    }
    if (tr) {
      for (const w of isNew ? openTradePings(tr, x, s.c.mins, s.close, xo) : dayTradeSignals(tr, x, s.c.mins, s.close, xo)) {
        if (w.kind === "stop") nt.losses = (nt.losses ?? 0) + 1;
        if (w.kind === "tracking") w.body += " Overnight: stop orders don't run, so my SELL ping is your stop (limit orders for whole shares only).";
        if (SELL_ALL.has(w.kind)) w.body += wholeNote(p.qty);
        pings.push(w);
      }
      continue;
    }
    for (const w of nightHoldSignals(p, x, x.rc ?? null, cfg.lossPct, nb.overnightDropPct)) {
      const k = `${T}:${w.t}:night_${w.kind}`;
      if (await seenGet(k)) continue;
      marks.push([k, { price: w.price }]);
      w.body += wholeNote(p.qty);
      pings.push(w);
    }
  }
  for (const t of Object.keys(nt.trades)) if (!heldSet.has(t)) { (nt.closed ??= {})[t] = now; delete nt.trades[t]; }
  if (!nt.stopped && (nt.losses ?? 0) >= cfg.maxLossesPerDay) { nt.stopped = true; pings.push(nightStopPing(nt.losses, cfg.maxLossesPerDay)); }
}
// One night run (dry: nothing saved, logged or pinged; the caller sends and saves).
async function nightCore(c: NightCtx, held: Pos[]): Promise<{ nt: Night; pings: Ping[]; marks: Mark[]; evs: NightEv[]; held24: Pos[]; sc: NightScan; acct: any }> {
  const { m, cfg, nb, s, now, phase, T, budget, notes, dry } = c;
  const heldSet = new Set(held.map((p) => p.t));
  const stored: Night | null = await kvGet("night");
  let nt: Night | null = stored && stored.date === T ? (dry ? JSON.parse(JSON.stringify(stored)) : stored) : null;
  // 1) the scans, and the moves that pass the rule (bursts by volume, movers by the move; 12 of each at most)
  const sc = await nightScanStep(c, nt?.lastMovers ?? 0);
  const passB = sc.checkedB.filter((z) => z.chk.ok).sort((a, b) => (b.chk.volX ?? 0) - (a.chk.volX ?? 0) || (b.chk.dollars ?? 0) - (a.chk.dollars ?? 0)).slice(0, 12);
  const passM = sc.checkedM.filter((z) => !z.why).sort((a, b) => (b.x.p as number) / (b.x.regClose as number) - (a.x.p as number) / (a.x.regClose as number)).slice(0, 12);
  // 2) 24 Hour Market eligibility for his holdings and those tickers
  const elig = await trad24(m, [...held.map((p) => p.t), ...passB.map((z) => z.x.t), ...passM.map((z) => z.x.t)], nb, budget, notes);
  const held24 = held.filter((p) => elig.get(p.t) === true && p.qty >= 1);
  if (!nt) nt = newNight(T, held, await kvGet("day"), (t) => held24.some((p) => p.t === t), now);
  if (!dry && sc.moverScan) nt.lastMovers = now;
  if (!dry && held24.length && now - (nt.atrAt ?? 0) >= 600000 && budget.n < budget.max) { // ATR (14, 5m) for the trails, every 10 minutes
    try { budget.n++; for (const x of toRows(await m.call("preview_scan", watchScan(held24.map((p) => p.t))))) if (x.atr) (nt.atr ??= {})[x.t] = x.atr; nt.atrAt = now; }
    catch (e) { if (isRateLimit(e)) throw e; notes.push("night atr: " + String(e).slice(0, 100)); }
  }
  // 3) gates, dedupe and the per-night cap: at most 2 finalists a run
  const blocked = passB.length || passM.length ? new Set((await sql`select split_part(key, ':', 2) as t from ledger.seen where key like ${T + ":%:blocked"} or key like ${s.c.date + ":%:blocked"}`).map((r: any) => String(r.t))) : new Set<string>();
  const evs: NightEv[] = [], night = nt;
  const add = (kind: NightKind, x: any, chk: BurstCheck | null, p: number) => {
    const e = elig.get(x.t);
    const reason = e === undefined ? "unchecked" : !e ? "not24h" : blocked.has(x.t) ? "blocked" : nightGate(phase, kind, night, nb, cfg.maxBuysPerDay) ?? nightDedupe(night, x.t, now, p, nb, heldSet) ?? "";
    evs.push({ kind, x, chk, reason, pinged: false, plan: null, p: null, chg: null, spread: null });
  };
  for (const z of passB) add("burst", z.x, z.chk, z.x.c1 as number);
  for (const z of passM) if (!evs.some((e) => e.x.t === z.x.t)) add("mover", z.x, null, z.x.p as number);
  const room = Math.max(0, nb.overnightMax - (nt.n ?? 0));
  let fin = 0;
  for (const e of evs) if (!e.reason) { if (fin >= Math.min(2, room)) e.reason = fin >= room ? "cap" : "per_run"; else fin++; }
  const finals = evs.filter((e) => !e.reason);
  // 4) one live quotes call: his 24 Hour Market holdings and the finalists
  const qsyms = [...new Set([...held24.map((p) => p.t), ...finals.map((e) => e.x.t)])].slice(0, 20);
  let qraw: any = null;
  if (qsyms.length) { try { budget.n++; qraw = await m.call("get_equity_quotes", { symbols: qsyms }); } catch (e) { if (isRateLimit(e)) throw e; notes.push("night quotes: " + String(e).slice(0, 120)); } }
  const live: Record<string, LiveQ> = qraw ? nightQuotes(qraw) : {}, qrows: Record<string, Row> = qraw ? Object.fromEntries(quoteRows(qraw).map((x) => [x.t, x])) : {};
  // 5) his holdings
  const pings: Ping[] = [], marks: Mark[] = [];
  await nightManage(c, nt, held24, heldSet, qrows, pings, marks);
  // 6) the finalists: the live spread and price, the news, the plan and the ping
  for (const e of finals) {
    const q = live[e.x.t], v = nightLive(q, nb, now, e.kind === "mover" ? e.x.regClose : null, e.kind === "mover" ? nb.overnightMinChg : null);
    e.p = v.p; e.chg = v.chg; e.spread = q?.spread ?? null; e.reason = v.why;
  }
  const ok = finals.filter((e) => !e.reason);
  if (ok.length && cfg.news) await enrich(ok.map((e) => e.x), notes);
  for (const e of ok) if (e.x.deal || e.x.dilution) e.reason = "news_block";
  let acct = c.acct;
  if (!dry && finals.some((e) => !e.reason)) { budget.n++; acct = await freshAcct(m, acct, heldSet, now, notes); }
  // the cash can only be freed overnight by selling a 24 Hour Market holding
  const tied = tiedOf(held24, Object.fromEntries(held24.map((p) => [p.t, qrows[p.t]?.p ?? null]))), rk = riskOf(cfg), nbc = nightBurstCfg(nb, burstCfgOf(cfg));
  for (const e of evs) { // plans for every qualifying move he could trade (the Lab grades the log-only ones too)
    if (e.reason === "unchecked" || e.reason === "not24h") continue;
    if (e.kind === "mover") { const pl = xhPlan({ ...e.x, p: e.p ?? e.x.p }, "night", acct || {}, tied, rk, cfg.xhRiskMult); e.plan = pl ? { ...pl, limit: pl.entry } : null; }
    else e.plan = burstPlan(e.x, "night", acct || {}, tied, rk, nbc, cfg.xhRiskMult);
  }
  let graded: number | null = null;
  for (const e of finals) {
    if (e.reason) continue;
    if (!e.plan) { e.reason = "no_plan"; continue; }
    graded ??= await nightGraded();
    const txt = { graded, need: nb.overnightTestedN, phase };
    if (e.kind === "mover") {
      const pl = e.plan as XhPlan;
      pings.push(nightMoverPing(e.x, e.p as number, e.chg as number, pl, xhPlanText(pl, s.close, cfg.xhRiskMult), txt));
      if (!dry && xhArmable(pl)) nt.armed.push(xhArmed(pl, now));
    } else {
      pings.push(nightBurstPing(e.x, e.chk as BurstCheck, e.plan as BurstPlan, nbc, cfg.xhRiskMult, txt));
      if (!dry) nt.armed.push(burstArmed(e.plan as BurstPlan, now));
    }
    e.pinged = true;
    if (!dry) nightNote(nt, e.x.t, now, e.kind === "burst" ? e.x.c1 as number : e.p as number);
  }
  nt.armed = nt.armed.slice(-30);
  return { nt, pings, marks, evs, held24, sc, acct };
}
// ledger.candidates (the night's trading date; reasons night_burst*, night_mover*, night_pinged; info.session) and ledger.bursts (session
// 'overnight' or 'early24'; one row per qualifying move with its plan, pinged or not, again only after overnightGapMin and 10% higher).
async function nightLog(c: NightCtx, nt: Night, sc: NightScan, evs: NightEv[]) {
  const { cfg, nb, phase, T, now } = c, r4 = (v: number | null | undefined) => v === null || v === undefined ? null : Math.round(v * 10000) / 10000, r1 = (v: number | null) => v === null ? null : Math.round(v * 10) / 10;
  const evOf = new Map(evs.map((e) => [e.kind + ":" + e.x.t, e]));
  if (cfg.logCandidates && (sc.checkedB.length || sc.checkedM.length)) {
    const log: Cand[] = [];
    for (const { x, chk } of sc.checkedB) {
      const e = evOf.get("burst:" + x.t);
      log.push({ t: x.t, p: x.p, chg: x.chg, reason: e?.pinged ? "night_pinged" : chk.ok ? "night_burst" + (e?.reason ? "_" + e.reason : "") : "night_burst_" + chk.why,
        info: { src: "night_burst", session: phase, pct5: r4(chk.pct), volX: r1(chk.volX), dollars5: x.dollars5, c1: x.c1, c6: x.c6, hi6: x.hi6, lo6: x.lo6, lastAt: x.lastAt ?? null, status: x.status ?? null } });
    }
    for (const { x, why } of sc.checkedM) {
      if (log.some((l) => l.t === x.t)) continue; // one row per ticker per upsert
      const e = evOf.get("mover:" + x.t);
      log.push({ t: x.t, p: x.p, chg: x.p && x.regClose ? r4(x.p / x.regClose - 1) : null, reason: e?.pinged ? "night_pinged" : !why ? "night_mover" + (e?.reason ? "_" + e.reason : "") : "night_mover_" + why,
        info: { src: "night_mover", session: phase, regClose: x.regClose, onDollars: x.onDollars, onVol: x.onVol, low15: x.low15 ?? null, high15: x.high15 ?? null, lastAt: x.lastAt ?? null, float: x.float ?? null, status: x.status ?? null } });
    }
    await logCands(T, log, null);
  }
  const due = (k: string, p: number) => { const b = nt.burstLog?.[k]; return !b || (now - b.at >= nb.overnightGapMin * 60000 && p >= (1 + nb.overnightRealertPct) * b.p); };
  const sel = evs.filter((e) => e.plan && (e.pinged || due(e.kind + ":" + e.x.t, (e.kind === "burst" ? e.x.c1 : e.p ?? e.x.p) as number)));
  if (!sel.length) return;
  for (const e of sel) (nt.burstLog ??= {})[e.kind + ":" + e.x.t] = { at: now, p: (e.kind === "burst" ? e.x.c1 : e.p ?? e.x.p) as number };
  const list = sel.map((e) => {
    const b = e.kind === "burst", x = e.x;
    return { t: x.t, session: phase, price: b ? x.c1 : e.p ?? x.p, chg5: b ? r4(e.chk?.pct) : r4(e.chg ?? (x.p && x.regClose ? x.p / x.regClose - 1 : null)), volx: b ? r1(e.chk?.volX ?? null) : null,
      dollars: b ? x.dollars5 : x.onDollars, window_high: b ? x.hi6 : x.high15 ?? null, window_low: b ? x.lo6 : x.low15 ?? null, pinged: e.pinged, reason: e.pinged ? null : e.reason || null, plan: e.plan,
      info: { kind: e.kind, last: x.p, chg: x.chg, regClose: x.regClose ?? null, onDollars: x.onDollars ?? null, spread: r4(e.spread), float: x.float ?? null, status: x.status ?? null, lastAt: x.lastAt ?? null,
        catalyst: x.catalyst ?? null, dilution: x.dilution ?? null, deal: x.deal ?? null, ct: ctNow(new Date(now)).hm } };
  });
  try {
    await sql`insert into ledger.bursts (date, t, session, price, chg5, volx, dollars, window_high, window_low, pinged, reason, plan, info)
      select ${T}::date, r.t, r.session, r.price, r.chg5, r.volx, r.dollars, r.window_high, r.window_low, r.pinged, r.reason, r.plan, r.info
      from jsonb_to_recordset(${sql.json(list as any)}::jsonb) as r(t text, session text, price numeric, chg5 numeric, volx numeric, dollars numeric, window_high numeric, window_low numeric, pinged boolean, reason text, plan jsonb, info jsonb)`;
  } catch (e) { console.log("night burst log failed: " + String(e).slice(0, 160)); }
}
async function runNight(s: Session, cfg: Cfg, now: number, earlyDue: boolean) {
  if (!(await loadAccount())) { await logRun(false, "rh_account missing from ledger.kv: night scan stopped, nothing read or pinged"); return json({ error: "rh_account missing" }); }
  try { await checkPushes(); } catch (e) { await logRun(false, "ping check failed: " + String(e).slice(0, 160)); }
  let m: Mcp;
  try { m = await mcp(); } catch (e) { await connIssue(e); return json({ error: String(e) }); }
  HV.clear(); halNotes = [];
  if (earlyDue) { // 3:00-6:00 AM: the v14 early watch keeps logging every 5 minutes exactly as before (its own run row)
    await earlyWatch(m, cfg, s);
    const bo = await kvGet("backoff_until");
    if (typeof bo === "number" && Date.now() < bo) return json({ skipped: "backing off" });
  }
  const nb = nightCfgOf(cfg), T = s.night as string, phase: NightPhase = s.overnight ? "overnight" : "early24", notes: string[] = [];
  const budget: Budget = { n: 0, max: nb.overnightCalls };
  try {
    let pos = await kvGet("positions");
    if (!pos || now - pos.at > 120000) {
      budget.n++;
      const r = await m.call("get_equity_positions", { account_number: acctNo() });
      const list: Pos[] = (r?.data?.positions || []).filter((p: any) => (p.type || "long") === "long")
        .map((p: any) => ({ t: String(p.symbol).toUpperCase(), qty: f(p.quantity) || 0, today: f(p.intraday_quantity) || 0, avg: f(p.average_buy_price) }));
      pos = { at: now, list }; await kvSet("positions", pos);
    }
    const held = (pos.list as Pos[]).filter((p) => !NO_CALLS.has(p.t) && p.qty > 0);
    let acct = await kvGet("account");
    if (!acct || now - acct.at > 600000) {
      budget.n++;
      const d = (await m.call("get_portfolio", { account_number: acctNo() }))?.data || {};
      acct = { at: now, value: f(d.total_value) ?? acct?.value ?? 190, bp: cashOf(d) ?? acct?.bp ?? 0, held: heldKey(new Set(held.map((p) => p.t))) };
      await kvSet("account", acct);
    }
    const c: NightCtx = { m, cfg, nb, s, now, phase, T, budget, notes, dry: false, acct };
    const r = await nightCore(c, held);
    const sent = await sendPings(r.pings, T, cfg);
    await flushMarks(r.marks);
    await nightLog(c, r.nt, r.sc, r.evs);
    await kvSet("night", r.nt);
    await kvSet("rh_issue", null);
    notes.push(...halNotes.splice(0));
    const counts = { phase, night: T, held: held.length, held24: r.held24.length, trades: Object.keys(r.nt.trades).length, burstRows: r.sc.checkedB.length, moverRows: r.sc.moverScan ? r.sc.checkedM.length : null,
      moves: r.evs.length, pings: r.pings.length, sent, nightPings: r.nt.n, calls: budget.n };
    await logRun(notes.length === 0, (phase === "overnight" ? "overnight" : "early 24h") + (notes.length ? " · " + notes.join(" · ") : ""), counts);
    return json({ ok: true, ...counts });
  } catch (e) {
    if (isRateLimit(e)) { await kvSet("backoff_until", now + 180000); await logRun(false, "night: rate limited, pausing 3 minutes: " + String(e)); }
    else if (/unauthorized|login_expired/.test(String(e))) await connIssue(e);
    else await logRun(false, "night scan error: " + String(e));
    return json({ error: String(e) });
  }
}
// v17 /dry?night=1[&at=ISO]: the night run on current data as at that time (outside the night: as at the coming 7:00 PM session), with every
// scan row's verdict, his 24 Hour Market holdings and the pings it would send. Nothing sent, saved or logged (tradability answers are cached).
async function dryNight(m: Mcp, cfg: Cfg, url: URL, notes: string[]) {
  const atQ = url.searchParams.get("at"), at = atQ ? new Date(atQ) : new Date();
  if (isNaN(at.getTime())) return { error: "bad at" };
  const s0 = session(at), nb = nightCfgOf(cfg), asIf = !s0.night;
  const s = asIf ? { ...s0, overnight: true, night: nightOf({ date: s0.c.date, mins: 1140 })?.date ?? addDays(s0.c.date, 1) } : s0;
  const phase: NightPhase = s.overnight ? "overnight" : "early24", acct = (await kvGet("account")) || { value: null, bp: 0 };
  const held = (((await kvGet("positions"))?.list || []) as Pos[]).filter((p) => p.qty > 0 && !NO_CALLS.has(p.t));
  const c: NightCtx = { m, cfg, nb, s, now: at.getTime(), phase, T: s.night as string, budget: { n: 0, max: 12 }, notes, dry: true, acct };
  const r = await nightCore(c, held), r3 = (v: number | null | undefined) => v === null || v === undefined ? null : Math.round(v * 1000) / 1000;
  return { at: at.toISOString(), ct: `${s0.c.wd} ${s0.c.date} ${s0.c.hm}`, phase, night: s.night, asIfOvernight: asIf, on: nb.overnight, rules: nb, calls: c.budget.n,
    account: { value: acct.value ?? null, bp: acct.bp ?? null, paper: isPaper(acct) }, held: held.map((p) => p.t), held24: r.held24.map((p) => p.t),
    nightState: { trades: Object.keys(r.nt.trades), seeded: r.nt.seeded ?? [], pings: r.nt.n, losses: r.nt.losses, entries: r.nt.entries, stopped: r.nt.stopped },
    bursts: r.sc.checkedB.map(({ x, chk }) => ({ t: x.t, last: x.p, c1: x.c1, c6: x.c6, pct5: r3(chk.pct), volX: chk.volX === null ? null : Math.round(chk.volX * 10) / 10, dollars5: x.dollars5, lastAt: x.lastAt ? new Date(x.lastAt).toISOString() : null, why: chk.why || "qualifies" })),
    movers: r.sc.checkedM.map(({ x, why }) => ({ t: x.t, last: x.p, regClose: x.regClose, chg: x.p && x.regClose ? r3(x.p / x.regClose - 1) : null, onDollars: x.onDollars, lastAt: x.lastAt ? new Date(x.lastAt).toISOString() : null, why: why || "qualifies" })),
    moves: r.evs.map((e) => ({ kind: e.kind, t: e.x.t, verdict: e.pinged ? "would ping" : e.reason, p: e.p, chg: r3(e.chg), spread: r3(e.spread), plan: e.plan })),
    pings: r.pings.map((w) => w.title + " | " + w.body), notes };
}

// ---------- the minute-by-minute scan ----------
async function lockWait(tries = 8): Promise<boolean> {
  for (let i = 0; i < tries; i++) { if (await lock()) return true; await new Promise((r) => setTimeout(r, 750)); }
  return false;
}
async function scan(req: Request) {
  const key = await secret("ledger_key");
  if (!key || req.headers.get("x-ledger-key") !== key) return json({ error: "forbidden" }, 403);
  const s = session(), now = Date.now();
  if (!s.open && !s.pre && !s.early && !s.post && !s.overnight) return json({ skipped: "market closed" });
  const cfg = await loadCfg();
  if (!cfg.enabled) return json({ skipped: "disabled" });
  // v17: the night (the overnight session and the 3:00-6:00 AM pre-market of 24 Hour Market stocks) runs every minute; with overnight off,
  // 3:00-6:00 AM is the v14 silent early watch again and the overnight session is skipped.
  if ((s.overnight || s.early) && nightCfgOf(cfg).overnight) {
    if (!(await kvGet("rh_tokens"))?.access_token) return json({ skipped: "not connected" });
    const bo = await kvGet("backoff_until");
    if (typeof bo === "number" && now < bo) return json({ skipped: "backing off" });
    if (!(await lockWait())) return json({ skipped: "previous run still going" });
    try { return await runNight(s, cfg, now, scanDue(s, cfg, false)); } // scanDue: the early watch's 5-minute cadence (never true overnight)
    finally { await unlock(); }
  }
  if (s.overnight) return json({ skipped: "overnight off" });
  // v14 (scanDue): early watch every 5 minutes; pre-market and after-hours every minute while he holds anything, pre-market alerts
  // every minute to 8:15, after-hours alerts every 2 minutes, otherwise every 5 minutes.
  // v14.1: every minute only while he holds a day trade (dayTradeHeld); swing holdings like NVDA are checked every 5 minutes.
  let holding = false;
  if (s.pre || s.post) { const d = await kvGet("day"); holding = dayTradeHeld((((await kvGet("positions"))?.list || []) as Pos[]), d?.date === s.c.date ? d.trades || {} : {}); }
  if (!scanDue(s, cfg, holding) && !((s.pre || s.post) && burstOn(burstCfgOf(cfg), burstSessOf(s), s.c.mins, s.close))) return json({ skipped: `${phaseOf(s)}: not due this minute` }); // v15: bursts every minute
  if (!(await kvGet("rh_tokens"))?.access_token) return json({ skipped: "not connected" });
  const backoff = await kvGet("backoff_until");
  if (typeof backoff === "number" && now < backoff) return json({ skipped: "backing off" });
  if (!(await lockWait())) return json({ skipped: "previous run still going" });
  try { return await runScan(s, cfg, now); }
  finally { await unlock(); }
}

const isRateLimit = (e: unknown) => /\b429\b|rate.?limit|too many/i.test(String(e));
function cashOf(d: any): number | null { return f(d?.buying_power?.unleveraged_buying_power) ?? f(d?.buying_power?.buying_power) ?? f(d?.cash); }
// v14: the stored account read is refreshed right before a setup or alert ping when it is over 60 seconds old or the held set changed
// (Nov 27: the 10:20 AEHL ping used a buying-power read from before the 10:17 PDC sale).
async function freshAcct(m: Mcp, acct: any, heldSet: Set<string>, now: number, notes: string[]): Promise<any> {
  if (acctFresh(acct, heldSet, now)) return acct;
  try {
    const d = (await m.call("get_portfolio", { account_number: acctNo() }))?.data || {};
    const a = { at: now, value: f(d.total_value) ?? acct?.value ?? 190, bp: cashOf(d) ?? acct?.bp ?? 0, held: heldKey(heldSet) };
    await kvSet("account", a);
    return a;
  } catch (e) { if (isRateLimit(e)) throw e; notes.push("portfolio: " + String(e).slice(0, 100)); return acct || { at: 0, value: null, bp: 0 }; }
}
// v14 early watch, 3:00-6:00 AM CT every 5 minutes: no pings, a record of who moves and when (ledger.candidates, reason 'early').
async function earlyWatch(m: Mcp, cfg: Cfg, s: Session) {
  try {
    const rows = toRows(await m.call("preview_scan", premarketScan(cfg.runnerMinPrice, pmHours(s.c.mins))));
    const list = premarketPick(rows, 20, cfg.pmMinDollarVol);
    if (cfg.logCandidates) await logCands(s.c.date, list.map((x) => ({ t: x.t, p: x.p, chg: x.chg, reason: "early", info: { pmVol: x.pmVol ?? null, pmDv: x.pmDv ?? null, float: x.float ?? null, pmHi: x.pmHi ?? null, low15: x.low15 ?? null, spr: x.spr } })), null);
    await logRun(true, "early watch", { rows: rows.length, logged: list.length });
    return json({ ok: true, early: true, rows: rows.length, logged: list.length });
  } catch (e) {
    if (isRateLimit(e)) await kvSet("backoff_until", Date.now() + 180000);
    await logRun(false, "early watch error: " + String(e).slice(0, 200));
    return json({ error: String(e) });
  }
}

async function runScan(s: Session, cfg: Cfg, now: number) {
  if (!(await loadAccount())) { await logRun(false, "rh_account missing from ledger.kv: scan stopped, nothing read or pinged"); return json({ error: "rh_account missing" }); }
  try { await checkPushes(); } catch (e) { await logRun(false, "ping check failed: " + String(e).slice(0, 160)); }
  let m: Mcp;
  try { m = await mcp(); } catch (e) { await connIssue(e); return json({ error: String(e) }); }
  const today = s.c.date, notes: string[] = [];
  HV.clear(); halNotes = [];
  if (s.early) return await earlyWatch(m, cfg, s);
  try {
    let pos = await kvGet("positions");
    if (!pos || now - pos.at > (s.open || s.pre || s.post ? 120000 : 300000)) {
      const r = await m.call("get_equity_positions", { account_number: acctNo() });
      const list: Pos[] = (r?.data?.positions || []).filter((p: any) => (p.type || "long") === "long")
        .map((p: any) => ({ t: String(p.symbol).toUpperCase(), qty: f(p.quantity) || 0, today: f(p.intraday_quantity) || 0, avg: f(p.average_buy_price) }));
      pos = { at: now, list }; await kvSet("positions", pos);
    }
    const held = (pos.list as Pos[]).filter((p) => !NO_CALLS.has(p.t) && p.qty > 0);
    const heldSet = new Set(held.map((p) => p.t));
    let acct = await kvGet("account");
    if (!acct || now - acct.at > 600000) {
      const r = await m.call("get_portfolio", { account_number: acctNo() });
      const d = r?.data || {};
      acct = { at: now, value: f(d.total_value) ?? acct?.value ?? 190, bp: cashOf(d) ?? acct?.bp ?? 0, held: heldKey(heldSet) }; // v14.1: with held, so freshAcct reuses it
      await kvSet("account", acct);
    }
    let day: Day = await kvGet("day");
    if (!day || day.date !== today) {
      day = { date: today, armed: [], trades: {}, losses: 0, stopped: false, buys: 0, lastBuyAt: 0, prevLow: {} };
      // v17: the trading day takes over the night's open trades, mover plans, stops and entries (null when nothing happened overnight:
      // the day then starts exactly as before)
      const carry = nightCfgOf(cfg).overnight ? nightCarry(await kvGet("night"), today, heldSet) : null;
      if (carry) Object.assign(day, carry);
    }
    const waiting = day.armed.filter((a) => a.state === "armed" && !heldSet.has(a.t)).map((a) => a.t);
    const syms = [...new Set([...held.map((p) => p.t), ...waiting, "SPY", "QQQ", ...(cfg.etfs ? [...Object.keys(ETFS), "SMH"] : [])])].slice(0, 30);
    // minute-by-minute alert runs skip the holdings scan unless he holds a day trade (v14.1: swing holdings are checked every 5 minutes)
    const light = (s.pre || s.post) && s.c.mins % 5 !== 0 && !dayTradeHeld(held, day.trades);
    const rows = light ? [] : toRows(await m.call("preview_scan", watchScan(syms)));
    const hmap: Record<string, Row> = Object.fromEntries(rows.map((x) => [x.t, x]));
    // v14: in pre-market and after-hours, holdings are priced from get_equity_quotes (the extended-hours trade, and the bid for sell limits).
    if ((s.pre || s.post) && held.length && !light) {
      try { for (const q of quoteRows(await m.call("get_equity_quotes", { symbols: held.map((p) => p.t).slice(0, 20) }))) hmap[q.t] = { ...(hmap[q.t] || q), p: q.p, chg: q.chg ?? hmap[q.t]?.chg ?? null, bid: q.bid ?? null }; }
      catch (e) { if (isRateLimit(e)) throw e; notes.push("quotes: " + String(e).slice(0, 120)); }
    }
    // Yesterday's low is captured before the open, while the latest regular session is still yesterday's.
    if (s.pre) for (const p of held) { const x = hmap[p.t]; const v = x?.pl ?? x?.lo; if (v) day.prevLow[p.t] = v; }
    const paper = isPaper(acct); // v14: Paper only when the account is under $10 (v13 went by buying power)
    const cash = paper ? 100 : acct.bp; // paper pings are sized as if he had $100
    // v14: where the cash is when buying power can't cover a plan, and the extended-hours plans (limit orders at half risk).
    const tied = tiedOf(held, Object.fromEntries(held.map((p) => [p.t, hmap[p.t]?.p ?? null])));
    const phase = phaseOf(s), xhOk = !day.stopped && (day.entries ?? 0) < cfg.maxBuysPerDay;
    const planOf = async (x: Row, ph: "pre" | "post") => {
      acct = await freshAcct(m, acct, heldSet, now, notes);
      const pl = xhPlan(x, ph, acct, tied, riskOf(cfg), cfg.xhRiskMult);
      return pl ? { pl, txt: xhPlanText(pl, s.close, cfg.xhRiskMult) } : null;
    };
    let pmRows: Row[] | null = null, blocked: Set<string> | null = null;
    const pmScan = async () => pmRows ??= toRows(await m.call("preview_scan", premarketScan(cfg.runnerMinPrice, pmHours(s.c.mins))));
    const isBlocked = async (t: string) => (blocked ??= new Set((await sql`select split_part(key, ':', 2) as t from ledger.seen where key like ${today + ":%:blocked"}`).map((r: any) => String(r.t)))).has(t);
    const szB = sizing("B", cash, riskOf(cfg));
    const pings: Ping[] = [];
    const marks: Mark[] = []; // v14.1: one-shot ledger.seen keys, written only after sendPings (a failed run retries its pings)
    const trading = s.open && s.c.mins >= 515; // no entries before 8:35 AM CT
    let openList = new Set<string>();
    // 0) v14: the PRE-MARKET OPEN ping at the first run at or after 6:00 AM CT: up to 5 movers and the top one's plan (once a day).
    if (s.pre && s.c.mins >= cfg.pmFrom && s.c.mins < 495 && !(await seenGet(`${today}:pm:open`))) {
      try {
        let list: Watch[] = [];
        for (const x of premarketPick(await pmScan(), 8, cfg.pmMinDollarVol)) if (!heldSet.has(x.t) && !(await isBlocked(x.t))) list.push(x);
        list = await halKeep(cfg, m, today, list, "pm_open"); // v16: halal-verified names only
        if (cfg.news) await enrich(list, notes);
        list = list.filter((x) => !x.deal).slice(0, 5);
        if (list.length) {
          const top = list[0], plan = xhOk && !top.dilution ? await planOf(top, "pre") : null;
          const w = pmOpenPing(list, plan?.pl ?? null, plan?.txt ?? null);
          if (w && cfg.halalGate) w.body += "\n✅ Every name here passed the halal check.";
          if (w) pings.push(w);
          if (plan && xhArmable(plan.pl)) day.armed.push(xhArmed(plan.pl, now)); // v14.1: never a 0-share plan
          openList = new Set(list.map((x) => x.t));
        }
        marks.push(...pmOpenMarks(today, list)); // v14.1: every listed ticker counts as alerted, so 6:01 doesn't alert them again
      } catch (e) { if (isRateLimit(e)) throw e; notes.push("pre-market open: " + String(e).slice(0, 140)); }
    }
    // 0') v15 burst detector, every session he can trade, on the burstDue cadence (this loop: every minute; the 15-second loop takes the faster
    // 8:35-10:30 ticks). Regular-session bursts before 8:35 are logged, then pinged from 8:35 if they still qualify.
    let burstInfo: Record<string, unknown> | null = null;
    if (burstOn(burstCfgOf(cfg), burstSessOf(s), s.c.mins, s.close) && burstDue(s.c.mins, day.lastBurstScan, now)) {
      try {
        const b = await burstStep(m, cfg, s, day, now, { acct, heldSet, tied, notes, marks });
        acct = b.acct ?? acct;
        pings.push(...b.pings);
        burstInfo = { rows: b.rows, bursts: b.evs.length, pinged: b.pings.length, splits: b.splits };
      } catch (e) { if (isRateLimit(e)) throw e; notes.push("bursts: " + String(e).slice(0, 140)); }
    }
    // 0a) pre-market runner alerts, pmFrom (6:00 since v14) to 8:14 AM CT, at most 2 a run and pmAlertMax a morning, each with its plan: one early heads-up per big runner (NRSN ran +330% at 7:00 AM on Nov 25)
    if (s.pre && cfg.pmAlerts && s.c.mins >= cfg.pmFrom && s.c.mins < 495 && (day.pmAlerts ?? 0) < cfg.pmAlertMax) {
      try {
        const fresh: Watch[] = [], cand: Watch[] = [];
        for (const x of pmAlertPick(await pmScan(), cfg.pmAlertChg, cfg.pmAlertDollarVol)) {
          if (cand.length >= 8) break;
          if (heldSet.has(x.t) || openList.has(x.t) || (await isBlocked(x.t)) || (await seenGet(pmKey(today, x.t)))) continue;
          cand.push(x);
        }
        if (cfg.halalGate && cand.length) await halCheck(cfg, cand.map((x) => x.t), { m, fetch: true, today }); // v16.1: one batched halal check, so the loop below adds no Robinhood calls
        for (const x of cand) {
          if (fresh.length >= 2 || (day.pmAlerts ?? 0) + fresh.length >= cfg.pmAlertMax) break;
          if (!(await halOk(cfg, m, today, x, "pm_runner"))) continue; // v16
          fresh.push(x);
        }
        if (cfg.news) await enrich(fresh, notes);
        for (const x of fresh) {
          marks.push([pmKey(today, x.t), { p: x.p, chg: x.chg }]);
          if (x.deal) continue;
          day.pmAlerts = (day.pmAlerts ?? 0) + 1;
          const plan = xhOk && !x.dilution ? await planOf(x, "pre") : null; // v14: each alert carries the limit-order plan
          if (plan && xhArmable(plan.pl)) day.armed.push(xhArmed(plan.pl, now));
          pings.push(pmAlertPing(x, plan?.pl ?? null, plan?.txt ?? ""));
        }
      } catch (e) { if (isRateLimit(e)) throw e; notes.push("pre-market alerts: " + String(e).slice(0, 140)); }
    }
    // 0b) the pre-market runner list, once a day at 8:20 AM CT (retried at 8:25 if that run fails)
    if (s.pre && s.c.mins >= 500 && cfg.premarket && !(await seenGet(`${today}:premarket:list`))) {
      try {
        const raw = premarketPick(toRows(await m.call("preview_scan", premarketScan(cfg.runnerMinPrice))), cfg.halalGate ? 8 : 5, cfg.pmMinDollarVol);
        const halList = await halKeep(cfg, m, today, raw, "premarket"); // v16: halal-verified names only
        let list = halList;
        if (cfg.news) await enrich(list, notes);
        list = list.filter((x) => !x.deal).slice(0, 3);
        const pw = premarketPing(list);
        if (cfg.halalGate && list.length) pw.body += "\n✅ Every name here passed the halal check.";
        else if (cfg.halalGate && raw.length && !halList.length) { pw.title = "Pre-market: no halal-verified runners yet"; pw.body = `${raw.length} stocks are moving pre-market, but none passed the halal check or none are verified yet. I'll keep scanning after 8:35.`; }
        pings.push(pw);
        marks.push([`${today}:premarket:list`, { n: list.length, t: list.map((x) => x.t) }]);
      } catch (e) { if (isRateLimit(e)) throw e; notes.push("pre-market list: " + String(e).slice(0, 140)); }
    }
    // 0c) v14 after-hours runner alerts, every 2 minutes from the close until 30 minutes before after-hours ends, each with its plan
    if (s.post && cfg.ahAlerts && s.c.mins < s.close + 210 && (s.c.mins - s.close) % 2 === 0 && (day.ahAlerts ?? 0) < cfg.ahAlertMax && xhOk) {
      try {
        const ro = runnerOpts(cfg), fresh: Watch[] = [], cand: Watch[] = [];
        const rowsAh = toRows(await m.call("preview_scan", ahScan({ minPrice: ro.minPrice, maxPrice: ro.maxPrice, minChg: cfg.ahAlertChg })));
        for (const x of ahAlertPick(rowsAh, { minPrice: ro.minPrice, maxPrice: ro.maxPrice, minChg: cfg.ahAlertChg, minDollarVol: cfg.ahAlertDollarVol, maxSpread: ro.maxSpread, maxSpreadLow: ro.maxSpreadLow })) {
          if (cand.length >= 8) break;
          if (heldSet.has(x.t) || (await isBlocked(x.t)) || (await seenGet(`${today}:${x.t}:ah_runner`))) continue;
          cand.push(x);
        }
        if (cfg.halalGate && cand.length) await halCheck(cfg, cand.map((x) => x.t), { m, fetch: true, today }); // v16.1: one batched halal check
        for (const x of cand) {
          if (fresh.length >= 2 || (day.ahAlerts ?? 0) + fresh.length >= cfg.ahAlertMax) break;
          if (!(await halOk(cfg, m, today, x, "ah_runner"))) continue; // v16
          fresh.push(x);
        }
        if (cfg.news) await enrich(fresh, notes);
        for (const x of fresh) {
          marks.push([`${today}:${x.t}:ah_runner`, { p: x.p, chg: x.ahChg }]);
          if (x.deal || x.dilution) continue;
          const plan = await planOf(x, "post");
          if (!plan) continue;
          day.ahAlerts = (day.ahAlerts ?? 0) + 1;
          if (xhArmable(plan.pl)) day.armed.push(xhArmed(plan.pl, now));
          pings.push(ahAlertPing(x, s.close, plan.pl, plan.txt));
        }
      } catch (e) { if (isRateLimit(e)) throw e; notes.push("after-hours alerts: " + String(e).slice(0, 140)); }
    }
    // The morning edition writes ledger.kv 'plan': today's day-trade watch list, and the desk's exit for each holding.
    const plan = await kvGet("plan");
    const deskExits: Record<string, DeskExit> = {};
    for (const h of Array.isArray(plan?.holdings) ? plan.holdings : []) { const t = String(h?.t || "").toUpperCase(), ex = dollars(h?.exit); if (t && ex) deskExits[t] = { exit: ex }; }
    // The morning edition's day plan: armed at 8:35 so breakouts ping when they trigger,
    // and a plan name he buys is tracked with the plan's own stop and target.
    if (trading && !day.planLoaded) {
      day.planLoaded = true;
      if (plan?.date === today && Array.isArray(plan.watch)) {
        if (cfg.halalGate) await halCheck(cfg, plan.watch.slice(0, 6).map((w: any) => String(w?.t || "").toUpperCase()).filter(Boolean), { m, fetch: true, today }); // v16.1: one batched halal check
        for (const w of plan.watch.slice(0, 6)) {
          const t = String(w?.t || "").toUpperCase(), entry = dollars(w?.entry), stop = dollars(w?.stop), target = dollars(w?.target);
          if (!t || noCall(t) || !entry || !stop || !target || !(entry > stop) || !(target > entry) || hasDayPlan(day.armed, t)) continue; // v14.1: a pre-market plan doesn't block it
          if (!(await halOk(cfg, m, today, { t, p: entry }, "desk_plan"))) continue; // v16: the desk's picks pass the same halal gate
          const kind = w?.kind === "pullback" ? "pullback" : "breakout";
          let sh = szB.risk / (entry - stop); if (sh * entry > szB.cap) sh = szB.cap / entry;
          day.armed.push({ t, kind, entry, stop, target, at: now, state: kind === "breakout" ? "armed" : "triggered", paper, mode: "std", risk: sh * (entry - stop), dollars: sh * entry, shares: sh });
        }
      }
    }

    // 1) sell warnings on swing positions (NVDA and anything else carried overnight)
    for (const p of held.filter((p) => isSwing(p) && day.trades[p.t]?.xh !== "night")) { // v17: a trade carried from the night is managed below
      const x = hmap[p.t];
      let pl: number | null = day.prevLow[p.t] ?? null;
      if (pl === null && x?.pl && x.lo && x.pl !== x.lo) pl = x.pl;
      for (const w of holdSignals(p, x, pl, cfg.lossPct, s.open, deskExits[p.t] ?? null, s.c.mins, s.close)) {
        const k = `${today}:${w.t}:${w.kind}`;
        if (await seenGet(k)) continue;
        marks.push([k, { price: w.price }]);
        pings.push(w);
      }
    }
    // 2) day trades: anything bought today gets a stop, a breakeven move, a target (runners: none), a trailing stop and a close-out reminder
    // v14: managed in pre-market and after-hours too (sell pings carry a limit price then; see dayTradeSignals).
    const xo = { phase: (phase === "pre" || phase === "post" ? phase : "open") as "pre" | "open" | "post", postEnd: s.postEnd };
    if (s.open || s.pre || s.post) {
      for (const p of held.filter((p) => !isSwing(p) || day.trades[p.t]?.xh === "night")) { // v17: plus trades carried from the night
        const x = hmap[p.t];
        let tr = day.trades[p.t], isNew = false;
        if (!tr) {
          // Lab v13: a re-entry after an earlier trade on the ticker closed today gets fresh levels, not the morning setup's stop.
          // v14.1: in regular hours an extended-hours plan is ignored, and a plan 20%+ from his fill gets fresh levels.
          const pf = planFor(day.armed, p.t, day.closed?.[p.t], { open: phase === "open", fill: p.avg, now });
          const fresh = newTrade(p, x, pf.plan, pf.mode === "burst" ? burstExit(burstCfgOf(cfg)) : exitOf(cfg), { mode: pf.mode, re: pf.re });
          if (!fresh) continue;
          tr = day.trades[p.t] = fresh;
          if (phase === "pre" || phase === "post") tr.xh = phase;
          day.entries = (day.entries ?? 0) + 1;
          isNew = true;
        }
        // A brand-new position gets one tracking ping, or the SELL ping alone if it is already through its stop.
        for (const w of isNew ? openTradePings(tr, x, s.c.mins, s.close, xo) : dayTradeSignals(tr, x, s.c.mins, s.close, xo)) { if (w.kind === "stop") day.losses++; pings.push(w); }
      }
      for (const t of Object.keys(day.trades)) if (!heldSet.has(t)) { (day.closed ??= {})[t] = now; delete day.trades[t]; }
      if (!day.stopped && day.losses >= cfg.maxLossesPerDay) {
        day.stopped = true;
        pings.push({ t: "", kind: "daily_stop", priority: 4, tags: ["no_entry"], title: "Daily limit hit: no more buys today", body: `${day.losses} stops hit today. Your rule is to stop after ${cfg.maxLossesPerDay} losses, so buy pings are paused until tomorrow. Sell warnings keep coming.` });
      }
    }
    // 3) setups already sent: ping when a breakout clears its entry (not in the last 20 minutes)
    if (trading && s.c.mins < s.close - 20) for (const a of day.armed) if (!heldSet.has(a.t)) pings.push(...armedSignals(a, hmap[a.t], now, szB.risk, { held: heldSet, tiedP: a.tied ? hmap[a.tied.t]?.p ?? null : null }));
    // 4) new buy setups: movers, runners and leveraged ETFs (see pickSetup for the caps); the runner universe is logged every minute
    let setupsFound = -1;
    if (s.open) {
      const r = await pickSetup(m, cfg, s, day, { cash, paper, bp: acct.bp ?? 0, heldSet, hmap, notes, runnersOnly: false, acct, tied, marks }, now);
      setupsFound = r.found;
      if (r.ping) pings.push(r.ping);
    }
    // 5) send the most urgent first, at most 5 a minute; everything is logged for the closing-bell grading
    const sent = await sendPings(pings, today, cfg);
    await flushMarks(marks); // v14.1: only now are the one-shot pings done for the day
    day.armed = day.armed.slice(-30);
    await kvSet("day", day);
    await kvSet("rh_issue", null);
    notes.push(...halNotes.splice(0));
    const counts = { held: held.length, watched: syms.length, rows: rows.length, setups: setupsFound, pings: pings.length, sent, paper, bursts: burstInfo };
    await logRun(notes.length === 0, (s.open ? "scan" : s.pre ? "pre-market" : "after-hours") + (notes.length ? " · " + notes.join(" · ") : ""), counts);
    if (Math.random() < 0.02) { await sql`delete from ledger.runs where ts < now() - interval '7 days'`; await sql`delete from ledger.seen where at < now() - interval '3 days'`; }
    return json({ ok: true, ...counts });
  } catch (e) {
    if (isRateLimit(e)) { await kvSet("backoff_until", now + 180000); await logRun(false, "rate limited, pausing 3 minutes: " + String(e)); }
    else if (/unauthorized|login_expired/.test(String(e))) await connIssue(e);
    else await logRun(false, "scan error: " + String(e));
    return json({ error: String(e) });
  }
}

// ---------- 15-second checks: armed setups and open day trades only, from live quotes ----------
async function fast(req: Request) {
  const key = await secret("ledger_key");
  if (!key || req.headers.get("x-ledger-key") !== key) return json({ error: "forbidden" }, 403);
  const s = session(), now = Date.now();
  if (!s.open && !s.pre && !s.post) return json({ skipped: "market closed" });
  const cfg = await loadCfg();
  if (!cfg.enabled || !cfg.fast) return json({ skipped: "disabled" });
  HV.clear(); halNotes = [];
  const peek: Day = await kvGet("day");
  if (!peek || peek.date !== s.c.date) return json({ skipped: "no scan yet today" });
  const watching = (peek.armed || []).some((a) => a.state === "armed") || Object.values(peek.trades || {}).some((t) => !t.done || !t.closeWarned);
  // The hot scan: in the first two hours (when AKAN, ALGS and JAGX made their moves) the runner scan runs every 15 seconds, not every minute.
  const hotOk = (d: Day) => cfg.hotScan && cfg.runners && s.c.mins < cfg.hotTo && canArm(cfg, s, d, now) && now - (d.lastRunnerScan ?? 0) >= 12000;
  // v15: the burst scan rides this loop on its own cadence (15 s 8:30-9:00, 30 s to 10:30, 60 s otherwise; the minute scan covers the rest).
  const bc = burstCfgOf(cfg), burstOk = (d: Day) => burstOn(bc, burstSessOf(s), s.c.mins, s.close) && burstDue(s.c.mins, d.lastBurstScan, now);
  if (!watching && !hotOk(peek) && !burstOk(peek)) return json({ skipped: "nothing to watch" });
  const backoff = await kvGet("backoff_until");
  if (typeof backoff === "number" && now < backoff) return json({ skipped: "backing off" });
  if (!(await lock())) return json({ skipped: "scan running" });
  try {
    const day: Day = await kvGet("day"); // re-read under the lock
    if (!day || day.date !== s.c.date) return json({ skipped: "no state" });
    if (!(await loadAccount())) { await logRun(false, "rh_account missing from ledger.kv: fast check stopped, nothing read or pinged"); return json({ error: "rh_account missing" }); }
    const m = await mcp();
    const acct = await kvGet("account");
    const paper = isPaper(acct), cash = paper ? 100 : acct?.bp ?? 0;
    const pings: Ping[] = [], notes: string[] = [], marks: Mark[] = [];
    let hot = false, bursts: Record<string, unknown> | null = null;
    const heldList = (((await kvGet("positions"))?.list || []) as Pos[]).filter((p) => p.qty > 0 && !NO_CALLS.has(p.t));
    const heldNow = new Set(heldList.map((p) => p.t)), tiedNow = tiedOf(heldList, {});
    if (burstOk(day)) {
      try { const b = await burstStep(m, cfg, s, day, now, { acct, heldSet: heldNow, tied: tiedNow, notes, marks }); pings.push(...b.pings); bursts = { rows: b.rows, bursts: b.evs.length, pinged: b.pings.length, splits: b.splits }; }
      catch (e) { if (isRateLimit(e)) throw e; notes.push("bursts: " + String(e).slice(0, 140)); }
    }
    if (hotOk(day)) {
      hot = true;
      const r = await pickSetup(m, cfg, s, day, { cash, paper, bp: acct?.bp ?? 0, heldSet: heldNow, hmap: {}, notes, runnersOnly: true, acct, tied: tiedNow, marks }, now);
      if (r.ping) pings.push(r.ping);
    }
    const armed = day.armed.filter((a) => a.state === "armed");
    const trades = Object.values(day.trades || {});
    const syms = [...new Set([...armed.map((a) => a.t), ...trades.map((t) => t.t)])].slice(0, 20);
    if (syms.length) {
      // v14.1: a breakout sized with tied-up cash: quote the position holding the cash too, for the TRIGGERED ping's sell-first line
      const tiedT = [...new Set(armed.filter((a) => a.tied && !a.paper).map((a) => a.tied!.t))];
      const atr: Record<string, number> = Object.fromEntries(trades.map((t) => [t.t, t.atr || 0]));
      const qmap: Record<string, Row> = Object.fromEntries(quoteRows(await m.call("get_equity_quotes", { symbols: [...new Set([...syms, ...tiedT])].slice(0, 20) }), atr).map((x) => [x.t, x]));
      const heldNow = tiedT.length ? new Set((((await kvGet("positions"))?.list || []) as Pos[]).filter((p) => p.qty > 0).map((p) => p.t)) : undefined;
      const risk = sizing("B", cash, riskOf(cfg)).risk;
      if (s.c.mins >= 515 && s.c.mins < s.close - 20) for (const a of armed) pings.push(...armedSignals(a, qmap[a.t], now, risk, { held: heldNow, tiedP: a.tied ? qmap[a.tied.t]?.p ?? null : null }));
      const xo = { phase: (s.open ? "open" : s.pre ? "pre" : "post") as "pre" | "open" | "post", postEnd: s.postEnd };
      for (const tr of trades) for (const w of dayTradeSignals(tr, qmap[tr.t], s.c.mins, s.close, xo)) { if (w.kind === "stop") day.losses++; pings.push(w); }
    }
    const sent = pings.length ? await sendPings(pings, s.c.date, cfg) : 0;
    notes.push(...halNotes.splice(0));
    await flushMarks(marks);
    await kvSet("day", day);
    if (pings.length || notes.length) await logRun(notes.length === 0, (hot ? "hot scan" : "fast check") + (notes.length ? " · " + notes.join(" · ") : ""), { watched: syms.length, pings: pings.length, sent, hot, bursts });
    return json({ ok: true, watched: syms.length, pings: pings.length, sent, hot, bursts });
  } catch (e) {
    if (isRateLimit(e)) { await kvSet("backoff_until", now + 120000); await logRun(false, "fast check rate limited, pausing 2 minutes"); }
    else if (/unauthorized|login_expired/.test(String(e))) await connIssue(e);
    else await logRun(false, "fast check error: " + String(e).slice(0, 200));
    return json({ error: String(e) });
  } finally { await unlock(); }
}

// ---------- dry run: the whole setup pipeline against live data, with no pings and no saved state ----------
async function dry(url: URL) {
  const key = await secret("ledger_setup_key");
  if (!key || url.searchParams.get("k") !== key) return json({ error: "not found" }, 404);
  const cfg = await loadCfg(), notes: string[] = [];
  await loadAccount(); // v14.1: only the setups view reads the account; without the row its portfolio read fails into notes
  const m = await mcp();
  HV.clear(); halNotes = [];
  // v16 /dry?halal=JEM,GLAS[&fetch=0]: the halal verdicts the gate would use now (fetch=0: rules and cache only, no API checks)
  if (url.searchParams.get("halal")) {
    const ts = String(url.searchParams.get("halal")).split(",").map((t) => t.trim().toUpperCase()).filter((t) => /^[A-Z.]{1,8}$/.test(t)).slice(0, 10);
    const hv = await halCheck(cfg, ts, { m, fetch: url.searchParams.get("fetch") !== "0", today: session().c.date });
    const rows = ts.length ? await sql`select t, status, source, reason, detail, override, checked_at from ledger.compliance where t = any(${ts})` : [];
    return json({ gate: cfg.halalGate, key: !!(await secret("halal_terminal_key")), usage: await kvGet("halal_usage"), caps: { day: cfg.halalMaxDay, month: cfg.halalMaxMonth },
      verdicts: [...hv.values()].map((v) => ({ ...v, badge: halalBadge(v) })), rows, notes: halNotes });
  }
  if (url.searchParams.get("night")) return json(await dryNight(m, cfg, url, notes)); // v17
  if (url.searchParams.get("xh")) return json(await dryXh(m, cfg, url, notes));
  if (url.searchParams.get("burst")) return json(await dryBurst(m, cfg, url, notes));
  if (url.searchParams.get("pm")) {
    const rowsPm = toRows(await m.call("preview_scan", premarketScan(cfg.runnerMinPrice)));
    let list = premarketPick(rowsPm, 5, cfg.pmMinDollarVol);
    await enrich(list, notes);
    list = list.filter((x) => !x.deal).slice(0, 3);
    const p = premarketPing(list);
    const alerts = pmAlertPick(rowsPm, cfg.pmAlertChg, cfg.pmAlertDollarVol).slice(0, 4).map((x) => { const w = pmAlertPing(x); return w.title + " | " + w.body; });
    return json({ notes, premarket: list.map((x) => ({ t: x.t, p: x.p, chg: x.chg, pmVol: x.pmVol, pmRv: x.pmRv, pmRot: x.pmRot, pmDv: x.pmDv, float: x.float, pmHi: x.pmHi, catalyst: x.catalyst ?? null, src: x.catalystSrc ?? null, dilution: x.dilution ?? null, newsChecked: !!x.newsChecked })), ping: p.title + " | " + p.body, alerts });
  }
  if (url.searchParams.get("runners")) {
    const ro = runnerOpts(cfg), sz = sizing("R", 100, riskOf(cfg));
    const rowsR = toRows(await m.call("preview_scan", runnersScan(ro)));
    return json({ rules: ro, n: rowsR.length, rows: rowsR.map((x) => {
      const q = runnerQualifies(x, ro), c = q.ok ? runnerCheck(x, sz.risk, sz.cap, ro) : null;
      return { t: x.t, p: x.p, chg: x.chg, rv: x.rv, rot: q.rot, surge: q.surge, dvol: q.dvol, float: x.float, spr: x.spr, volume: q.reason, setup: c ? c.reason : null, kind: c?.s?.kind ?? null, entry: c?.s?.entry ?? null, stop: c?.s?.stop ?? null, why: c?.s?.why ?? null };
    }) });
  }
  const st = await kvGet("account");
  let bp: number = st?.bp ?? 0, value: number | null = st?.value ?? null;
  try { const r = await m.call("get_portfolio", { account_number: acctNo() }); bp = cashOf(r?.data || {}) ?? bp; value = f(r?.data?.total_value) ?? value; } catch (e) { notes.push("portfolio: " + String(e).slice(0, 100)); }
  const paper = isPaper({ value, bp }), cash = paper ? 100 : bp; // v14: Paper only under $10 of total value
  const rows = toRows(await m.call("preview_scan", watchScan(["SPY", "QQQ", ...Object.keys(ETFS), "SMH"])));
  const hmap: Record<string, Row> = Object.fromEntries(rows.map((r) => [r.t, r]));
  const { list } = await findSetups({ m, cfg, cash, heldSet: new Set(), recent: new Set(), hmap, today: "dry-run", notes });
  return json({ bp, paper, notes, setups: list.map((x) => { const p = setupPing(x, paper, bp); return { t: x.t, mode: x.mode, grade: x.grade, kind: x.kind, price: x.p, entry: x.entry, stop: x.stop, dollars: Math.round(x.dollars), risk: Math.round(x.riskUsd * 100) / 100, catalyst: x.catalyst ?? null, dilution: x.dilution ?? null, newsChecked: !!x.newsChecked, ping: p.title + " | " + p.body }; }),
    watch: rows.map((r) => ({ t: r.t, p: r.p, chg: r.chg, vwap: r.vwap, rv: r.rv, status: r.status })) });
}

// v14 /dry?xh=1[&at=ISO]: the pre-market open ping, pre-market alerts and after-hours alerts as they would read at that time, from
// current market data and the stored account. Nothing is pinged or saved.
async function dryXh(m: Mcp, cfg: Cfg, url: URL, notes: string[]) {
  const atQ = url.searchParams.get("at"), at = atQ ? new Date(atQ) : new Date();
  if (isNaN(at.getTime())) return { error: "bad at" };
  const s = session(at), mins = s.c.mins, rk = riskOf(cfg), date = s.c.date;
  const acct = (await kvGet("account")) || { value: null, bp: 0 };
  const held = (((await kvGet("positions"))?.list || []) as Pos[]).filter((p) => p.qty > 0 && !NO_CALLS.has(p.t));
  const dk = await kvGet("day"), trades = dk?.date === date ? dk.trades || {} : {};
  const tied = tiedOf(held, {});
  const plan = (x: Row, ph: "pre" | "post") => { const pl = xhPlan(x, ph, acct, tied, rk, cfg.xhRiskMult); return pl ? { pl, txt: xhPlanText(pl, s.close, cfg.xhRiskMult) } : null; };
  // v14.1: inside the open-ping window the pre-market part follows the live one-shot rules. Today's ledger.seen says what already went out;
  // for a later time with no record yet, the first run from pmFrom is assumed to have sent the open ping (marking every ticker it lists)
  // and its alerts (2 a run), and the output shows what this run would add.
  const win = s.pre && mins >= cfg.pmFrom && mins < 495;
  const seen = win ? await sql`select key from ledger.seen where key = ${date + ":pm:open"} or key like ${date + ":%:pm_runner"}` : [];
  const pinged = new Set<string>(seen.map((r: any) => String(r.key).split(":")).filter((k: string[]) => k[2] === "pm_runner").map((k: string[]) => k[1]));
  let openSent = seen.some((r: any) => String(r.key) === date + ":pm:open"), assumed = false;
  const due: Record<string, unknown> = { scan: scanDue(s, cfg, dayTradeHeld(held, trades)), earlyWatch: !!s.early && cfg.earlyWatch, openPing: win,
    pmAlerts: s.pre && cfg.pmAlerts && mins >= cfg.pmFrom && mins < 495, ahAlerts: !!s.post && cfg.ahAlerts && mins < s.close + 210 && (mins - s.close) % 2 === 0 };
  const out: Record<string, unknown> = { at: at.toISOString(), ct: `${s.c.wd} ${s.c.date} ${s.c.hm}`, phase: phaseOf(s), close: s.close, postEnd: s.postEnd,
    account: { value: acct.value ?? null, bp: acct.bp ?? null, paper: isPaper(acct), tied: tied?.t ?? null }, due };
  try {
    const rows = toRows(await m.call("preview_scan", premarketScan(cfg.runnerMinPrice, pmHours(Math.max(mins, 360)))));
    const blockedT = new Set((await sql`select split_part(key, ':', 2) as t from ledger.seen where key like ${date + ":%:blocked"}`).map((r: any) => String(r.t)));
    const ok = (t: string) => !held.some((h) => h.t === t) && !blockedT.has(t);
    let list = premarketPick(rows, 8, cfg.pmMinDollarVol).filter((x) => ok(x.t));
    if (cfg.news) await enrich(list, notes);
    list = list.filter((x) => !x.deal).slice(0, 5);
    const picks = pmAlertPick(rows, cfg.pmAlertChg, cfg.pmAlertDollarVol).filter((x) => ok(x.t));
    if (win && !openSent && mins > cfg.pmFrom) {
      assumed = openSent = true;
      for (const x of list) pinged.add(x.t); // pmOpenMarks marks every listed ticker
      for (const x of picks.filter((x) => !pinged.has(x.t)).slice(0, 2)) pinged.add(x.t);
    }
    const openNow = win && !openSent;
    if (win) due.openPing = openNow;
    const top = list[0], p = top && !top.dilution ? plan(top, "pre") : null;
    const w = pmOpenPing(list, p?.pl ?? null, p?.txt ?? null);
    out.premarketOpen = win && !openNow ? `(not repeated: the open ping went out at ${assumed ? `the ${clock(cfg.pmFrom)} run (assumed for this time)` : "an earlier run today"})`
      : w ? w.title + " | " + w.body : "(nothing qualifies: no ping)";
    const skip = new Set([...pinged, ...(openNow ? list.map((x) => x.t) : [])]);
    out.pmAlerts = (win ? picks.filter((x) => !skip.has(x.t)).slice(0, 2) : picks.slice(0, 4)).map((x) => { const q = x.dilution ? null : plan(x, "pre"); const a = pmAlertPing(x, q?.pl ?? null, q?.txt ?? ""); return a.title + " | " + a.body; });
    if (win) { out.pmOpenList = list.map((x) => x.t); out.pmSkipped = picks.filter((x) => skip.has(x.t)).map((x) => x.t); }
    out.pmRows = rows.length;
  } catch (e) { notes.push("pre-market: " + String(e).slice(0, 140)); }
  try {
    const ro = runnerOpts(cfg);
    const rowsAh = toRows(await m.call("preview_scan", ahScan({ minPrice: ro.minPrice, maxPrice: ro.maxPrice, minChg: cfg.ahAlertChg })));
    const picks = ahAlertPick(rowsAh, { minPrice: ro.minPrice, maxPrice: ro.maxPrice, minChg: cfg.ahAlertChg, minDollarVol: cfg.ahAlertDollarVol, maxSpread: ro.maxSpread, maxSpreadLow: ro.maxSpreadLow }).slice(0, 4);
    if (cfg.news) await enrich(picks, notes);
    out.ahRows = rowsAh.map((x) => ({ t: x.t, p: x.p, ahChg: x.ahChg, ahVol: x.ahVol, float: x.float ?? null, spr: x.spr, low15: x.low15 ?? null })).slice(0, 8);
    out.ahAlerts = picks.filter((x) => !x.deal && !x.dilution).map((x) => { const q = plan(x, "post"); return q ? ahAlertPing(x, s.close, q.pl, q.txt) : null; }).filter((w) => w).map((w) => w!.title + " | " + w!.body);
  } catch (e) { notes.push("after-hours: " + String(e).slice(0, 140)); }
  out.notes = notes;
  return out;
}

// v15 /dry?burst=1[&at=ISO]: the burst scan on current market data, judged as at that time (session, 8:35 rule, late windows), with every
// row's verdict and the pings it would send (sized from the stored account, deduped against the stored day). Nothing sent, saved or logged.
async function dryBurst(m: Mcp, cfg: Cfg, url: URL, notes: string[]) {
  const atQ = url.searchParams.get("at"), at = atQ ? new Date(atQ) : new Date();
  if (isNaN(at.getTime())) return { error: "bad at" };
  const s = session(at), bc = burstCfgOf(cfg), bs = burstSessOf(s), now = at.getTime();
  const acct = (await kvGet("account")) || { value: null, bp: 0 };
  const held = (((await kvGet("positions"))?.list || []) as Pos[]).filter((p) => p.qty > 0 && !NO_CALLS.has(p.t));
  const st: Day | null = await kvGet("day");
  const day: Day = st && st.date === s.c.date ? JSON.parse(JSON.stringify(st)) : { date: s.c.date, armed: [], trades: {}, losses: 0, stopped: false, buys: 0, lastBuyAt: 0, prevLow: {} };
  const b = await burstStep(m, cfg, s, day, now, { acct, heldSet: new Set(held.map((p) => p.t)), tied: tiedOf(held, {}), notes, marks: [], dry: true });
  const ev = new Map(b.evs.map((e) => [e.x.t, e])), r3 = (v: number | null) => v === null ? null : Math.round(v * 1000) / 1000;
  return { at: at.toISOString(), ct: `${s.c.wd} ${s.c.date} ${s.c.hm}`, session: bs, on: burstOn(bc, bs, s.c.mins, s.close), every: burstEvery(s.c.mins), burstPingsToday: day.burstN ?? 0,
    account: { value: acct.value ?? null, bp: acct.bp ?? null, paper: isPaper(acct) }, rules: bc, rows: b.rows, splits: b.splits,
    verdicts: b.checked.map(({ x, chk }) => { const e = ev.get(x.t); return { t: x.t, last: x.p, c1: x.c1, c6: x.c6, hi6: x.hi6, lo6: x.lo6, pct5: r3(chk.pct), volX: chk.volX === null ? null : Math.round(chk.volX * 10) / 10,
      dollars5: x.dollars5, float: x.float ?? null, chg: x.chg, why: chk.ok ? (e?.pinged ? "would ping" : e?.reason || "qualifies") : chk.why, spread: e?.spread ?? null, plan: e?.plan ?? null }; }),
    pings: b.pings.map((w) => w.title + " | " + w.body), notes };
}

// ---------- replay: what the current runner rules would have done on a past day (1-minute bars) ----------
async function replay(url: URL) {
  const key = await secret("ledger_setup_key");
  if (!key || url.searchParams.get("k") !== key) return json({ error: "not found" }, 404);
  const d = url.searchParams.get("d") || session().c.date;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return json({ error: "d must be YYYY-MM-DD" }, 400);
  const syms = [...new Set((url.searchParams.get("t") || "").toUpperCase().split(/[,\s]+/).filter((x) => /^[A-Z.]{1,6}$/.test(x)))].slice(0, 12);
  if (!syms.length) return json({ error: "t=SYM1,SYM2 required" }, 400);
  const cfg = await loadCfg(), ro = runnerOpts(cfg), m = await mcp();
  for (const k of Object.keys(ro) as (keyof RunnerOpts)[]) { const v = f(url.searchParams.get(k)); if (v !== null) ro[k] = v; } // try a rule change: &rotation=0.5
  const xo: ExitOpts = { ...EXIT_DEFAULTS, ...exitOf(cfg) };
  for (const k of Object.keys(xo) as (keyof ExitOpts)[]) { const v = f(url.searchParams.get(k)); if (v !== null) xo[k] = v; } // exits too: &be=1.5&trades=2
  // A/B in one call: &v=be:1.5,trailAtr:4~pbStop:1.5 runs each variant on the same bars; agg has one summary line per variant.
  const variants = [{ name: "base", ro, xo }, ...parseVariants(url.searchParams.get("v")).map((v) => ({ name: v.name, ro: { ...ro, ...v.ro }, xo: { ...xo, ...v.xo } }))];
  const sims: SimResult[][][] = variants.map(() => []);
  const start = new Date(Date.parse(d + "T00:00:00Z") - 16 * 86400000).toISOString().slice(0, 10);
  const daily = barsFrom(await m.call("get_equity_historicals", { symbols: syms, start_time: start, end_time: d, interval: "day", bounds: "regular" }));
  const floats: Record<string, number | null> = {};
  try { const fr = await m.call("get_equity_fundamentals", { symbols: syms }); for (const r of fr?.data?.results || []) floats[String(r.symbol).toUpperCase()] = f(r.float); } catch (_) { /* optional */ }
  const out: unknown[] = [], closeMins = EARLY.includes(d) ? 720 : 900;
  for (let i = 0; i < syms.length; i += 4) {
    const batch = syms.slice(i, i + 4);
    const bars = barsFrom(await m.call("get_equity_historicals", { symbols: batch, start_time: `${d}T08:00:00Z`, end_time: `${d}T23:00:00Z`, interval: "minute", bounds: "extended" }));
    for (const t of batch) {
      const dly = (daily[t] || []).filter((b) => new Date(b.at).toISOString().slice(0, 10) < d), prev = dly.length ? dly[dly.length - 1].c : null;
      const last10 = dly.slice(-10), avgVol = last10.length ? last10.reduce((a, b) => a + b.v, 0) / last10.length : null, b = bars[t] || [];
      if (!prev || !b.length) { out.push({ t, error: !prev ? "no previous close" : "no bars" }); continue; }
      const inf = { float: floats[t] ?? null, avgVol };
      const vs = variants.map((v, j) => { const s = replayTrades(b, prev, inf, v.ro, closeMins, v.xo); sims[j].push(s); return s; });
      out.push({ t, prev, avgVol10: avgVol === null ? null : Math.round(avgVol), float: floats[t] ?? null, bars: b.length, summary: replaySummary(b, prev), sim: vs[0][0],
        ...(variants.length > 1 || xo.trades > 1 ? { v: vs.map((s) => s.filter((z) => z.filled).map((z) => z.r)) } : {}) });
    }
  }
  return json({ date: d, rules: ro, exits: xo, variants: variants.map((v) => v.name), agg: variants.map((v, j) => ({ v: v.name, ...replayAgg(sims[j]) })), results: out });
}

// ---------- grade: every setup ping of a day, scored on 1-minute bars as if he took it exactly as pinged (Lab v13) ----------
// The Closing Bell calls /grade?k=&d=<today>&write=1 after the close; the Lab reads ledger.signals outcome and r.
async function grade(url: URL) {
  const key = await secret("ledger_setup_key");
  if (!key || url.searchParams.get("k") !== key) return json({ error: "not found" }, 404);
  const d = url.searchParams.get("d") || session().c.date;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return json({ error: "d must be YYYY-MM-DD" }, 400);
  const write = url.searchParams.get("write") === "1", cfg = await loadCfg(), xo: ExitOpts = { ...EXIT_DEFAULTS, ...exitOf(cfg) };
  // v15: burst pings are graded with gradeBurst (the limit within 2 minutes, then the burst exits); &bursts=1 grades every logged burst
  // (ledger.bursts, pinged or not) from its plan, for the Lab's out-of-sample check of the rule.
  const bursts = url.searchParams.get("bursts") === "1", bc = burstCfgOf(cfg);
  const sigs = bursts
    ? await sql`select id, ts, t, 'burst' as kind, (plan->>'limit')::numeric as entry, (plan->>'stop')::numeric as stop, (plan->>'target')::numeric as target, session, '' as text
      from ledger.bursts where date = ${d}::date and plan is not null order by ts`
    : await sql`select id, ts, t, kind, entry, stop, target, null as session, text from ledger.signals
      where date = ${d}::date and kind in ('breakout', 'pullback', 'burst') and entry is not null and stop is not null order by ts`;
  if (!sigs.length) return json({ date: d, n: 0, rows: [] });
  const m = await mcp(), closeMins = EARLY.includes(d) ? 720 : 900, bars: Record<string, Bar[]> = {};
  // v17: overnight rows (session 'overnight' or 'early24', dated by the night's trading day) are graded on 24-hour bars from 40 minutes
  // before the signal to the next 8:15 AM CT (nightEndAt), with the night's fill window (overnightFillMins) and the burst exits.
  const isNight = (x: any) => x.session === "overnight" || x.session === "early24", nightRows = sigs.filter(isNight), nbars: Record<string, Bar[]> = {};
  if (nightRows.length) {
    const ts = nightRows.map((x: any) => new Date(x.ts).getTime()), from = Math.min(...ts) - 40 * 60000, to = Math.min(Date.now(), Math.max(...ts.map((t: number) => nightEndAt(t))));
    const ns = [...new Set(nightRows.map((x: any) => String(x.t)))];
    for (let i = 0; i < ns.length; i += 4) Object.assign(nbars, barsFrom(await m.call("get_equity_historicals", { symbols: ns.slice(i, i + 4), start_time: new Date(from).toISOString(), end_time: new Date(to).toISOString(), interval: "minute", bounds: "24_5" })));
  }
  const syms = [...new Set(sigs.filter((x: any) => !isNight(x)).map((x: any) => String(x.t)))];
  for (let i = 0; i < syms.length; i += 4) Object.assign(bars, barsFrom(await m.call("get_equity_historicals", { symbols: syms.slice(i, i + 4), start_time: `${d}T08:00:00Z`, end_time: new Date(Date.parse(d + "T00:00:00Z") + 86400000).toISOString().slice(0, 10) + "T01:00:00Z", interval: "minute", bounds: "extended" })));
  const rows: (PingGrade & { id: number; t: string; kind: string; at: string; runner: boolean; paper: boolean })[] = [];
  for (const x of sigs) {
    const text = String(x.text || ""), runner = /RUNNER/.test(text.split(".")[0]), at = new Date(x.ts).getTime();
    const g = isNight(x) ? gradeBurst(nbars[x.t] || [], { entry: Number(x.entry), stop: Number(x.stop), at, sess: "night", endAt: nightEndAt(at) }, closeMins, nightBurstCfg(nightCfgOf(cfg), bc))
      : x.kind === "burst" ? gradeBurst(bars[x.t] || [], { entry: Number(x.entry), stop: Number(x.stop), at, sess: (x.session || null) as BurstSess | null }, closeMins, bc) : gradePing(bars[x.t] || [], { kind: x.kind, entry: Number(x.entry), stop: Number(x.stop), target: x.target === null ? null : Number(x.target), at, runner }, closeMins, xo);
    rows.push({ id: Number(x.id), t: x.t, kind: x.kind, at: ctNow(new Date(at)).hm, runner, paper: /^Paper /.test(text), ...g });
    if (write && g.outcome !== "no_data") {
      if (bursts) await sql`update ledger.bursts set outcome = ${g.outcome}, r = ${g.r}, graded_at = now() where id = ${x.id}`;
      else await sql`update ledger.signals set outcome = ${g.outcome}, r = ${g.r}, graded_at = now() where id = ${x.id}`;
    }
  }
  const rs = rows.filter((r) => typeof r.r === "number").map((r) => r.r as number), total = rs.reduce((a, b) => a + b, 0);
  return json({ date: d, exits: xo, burstExits: burstExit(bc), bursts, written: write, n: rows.length, filled: rs.length, wins: rs.filter((r) => r > 0.05).length, losses: rs.filter((r) => r < -0.05).length,
    totalR: Math.round(total * 100) / 100, avgR: rs.length ? Math.round(total / rs.length * 100) / 100 : null, worst: rs.length ? Math.min(...rs) : null, rows });
}

async function status(url: URL) {
  const key = await secret("ledger_setup_key");
  if (!key || url.searchParams.get("k") !== key) return json({ error: "not found" }, 404);
  let refreshNote: string | null = null;
  // v17: the twice-weekly refresh (Sun and Wed 9:30 PM CT) now falls in the overnight session, so it waits for the scan lock: a scan never
  // runs on a token that is being replaced, and two refreshes never race
  if (url.searchParams.get("refresh")) {
    const got = await lockWait(30);
    try { await accessToken(true); refreshNote = "refreshed" + (got ? "" : " (without the scan lock)"); } catch (e) { refreshNote = "refresh failed: " + String(e).slice(0, 200); }
    finally { if (got) await unlock(); }
  }
  const t = await kvGet("rh_tokens"), c = await kvGet("rh_client"), day = await kvGet("day"), acct = await kvGet("account"), nt: Night | null = await kvGet("night");
  const runs = await sql`select ts, ok, note, counts from ledger.runs order by ts desc limit 8`;
  const sigs = await sql`select ts, t, kind, pushed, push_status from ledger.signals order by ts desc limit 8`;
  return json({ registered: !!c?.client_id, connected: !!t?.access_token, tokenExpires: t?.expires_at ? new Date(t.expires_at).toISOString() : null, refreshed: t?.refreshed ?? null, refreshNote, session: session(), account: acct ? { value: acct.value, bp: acct.bp } : null, config: await loadCfg(),
    day: day ? { date: day.date, setupPings: day.buys, entries: day.entries ?? 0, losses: day.losses, stopped: day.stopped, armed: day.armed?.length, trades: Object.keys(day.trades || {}), pmAlerts: day.pmAlerts ?? 0, burstPings: day.burstN ?? 0, lastBurstScan: day.lastBurstScan ? new Date(day.lastBurstScan).toISOString() : null } : null,
    night: nt ? { date: nt.date, trades: Object.keys(nt.trades || {}), seeded: nt.seeded ?? [], pings: nt.n ?? 0, losses: nt.losses ?? 0, entries: nt.entries ?? 0, stopped: !!nt.stopped, armed: nt.armed?.length ?? 0,
      started: nt.started ? new Date(nt.started).toISOString() : null } : null, runs, signals: sigs });
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const route = url.pathname.replace(/\/+$/, "").split("/").pop();
  try {
    if (route === "scan" && req.method === "POST") return await scan(req);
    if (route === "fast" && req.method === "POST") return await fast(req);
    if (route === "connect") return await connect(url);
    if (route === "callback") return await callback(url);
    if (route === "status") return await status(url);
    if (route === "dry") return await dry(url);
    if (route === "replay") return await replay(url);
    if (route === "grade") return await grade(url);
    if (route === "test" && req.method === "POST") {
      const key = await secret("ledger_setup_key");
      if (!key || url.searchParams.get("k") !== key) return json({ error: "not found" }, 404);
      const r = await push({ title: "Ledger test ping", body: "If you can read this, phone pings work.", priority: 3, tags: ["bell"] });
      return json({ queued: r.queued, req: r.req, status: r.status });
    }
    return json({ error: "not found" }, 404);
  } catch (e) {
    await logRun(false, "route error: " + String(e));
    return json({ error: "server error", detail: String(e).slice(0, 300) }, 500);
  }
});
