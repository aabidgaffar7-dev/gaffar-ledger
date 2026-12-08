// Pure logic for the Gaffar Ledger always-on scanner (no I/O). Mirrors the Ledger site's Live tab rules.

export const HOLIDAYS = ["2026-11-26", "2026-12-25", "2027-01-01", "2027-01-18", "2027-02-15", "2027-03-26", "2027-05-31", "2027-06-18", "2027-07-05", "2027-09-06", "2027-11-25", "2027-12-24"];
export const EARLY = ["2026-11-27", "2026-12-24", "2027-11-26"];
// Claude is made by Anthropic, so the desk makes no calls and sends no alerts on ANT.
export const NO_CALLS = new Set(["ANT", "ANTU", "ANTC", "ANTO", "AIL"]); // v15: the 2x Anthropic funds (Lab Nov 30)
// Lab v13: ANTU (a 2x ANT fund) and any company or fund whose name mentions Anthropic get no calls either.
export function noCall(t: string, name?: string | null) { return NO_CALLS.has(t) || /\banthropic\b/i.test(name || "") || /\bANT\b/.test(name || ""); /* v15: "2X ANT Long" funds too */ }
// Leveraged ETFs he approved for same-day trades on strong market-direction days, with the index fund that sets the direction.
export const ETFS: Record<string, { dir: 1 | -1; base: string; label: string }> = {
  TQQQ: { dir: 1, base: "QQQ", label: "3x the Nasdaq-100" },
  SQQQ: { dir: -1, base: "QQQ", label: "3x the inverse of the Nasdaq-100" },
  SOXL: { dir: 1, base: "SMH", label: "3x the chip stocks" },
  SOXS: { dir: -1, base: "SMH", label: "3x the inverse of the chip stocks" },
};

const RVOL = 'dayVolume / volumeAvg(candleCount=10, candlePeriod="1d", session="all")';
const BASE_COLS = [
  { display_name: "VWAP", expression: "dayVwap" },
  { display_name: "High", expression: 'dayHighPrice(session="regular")' },
  { display_name: "Low", expression: 'dayLowPrice(session="regular")' },
  { display_name: "Spread $", expression: "quote.spread" },
  { display_name: "ATR (14, 5m)", expression: 'atr(candleCount=14, candlePeriod="5m")' },
];
const HALT_COLS = [
  { display_name: "Status", expression: "tradingStatus" },
  { display_name: "Halt end", expression: "haltEndTime" },
];
export const MOVERS = {
  filters: [
    { filter_type: "FILTER_TYPE_INSTRUMENT_TYPE", predicate: "=", values: ["STOCK"] },
    { filter_type: "FILTER_TYPE_LAST", predicate: "BETWEEN", values: ["2", "300"] },
    { filter_type: "FILTER_TYPE_PERCENT_CHANGE_FROM_CLOSE", predicate: ">=", values: ["0.05"], interval: "1d", plot: "Close" },
    { filter_type: "FILTER_TYPE_AVERAGE_VOLUME", predicate: ">=", values: ["750000"], interval: "1d", length: 30 },
    { expression: RVOL, predicate: ">=", values: ["2"], display_title: "Rel vol (10d)" },
    { expression: "tradeAllDay.price > dayVwap", predicate: "=", values: ["True"], display_title: "Above VWAP" },
  ],
  columns: BASE_COLS.concat(HALT_COLS),
};
// Runner mode: small-float stocks spiking on heavy volume (BNAI, NRSN, ALGS, BGLC kind of days), down to $0.50.
// The scanner ANDs its filters, so the scan pulls the wide universe and the volume test runs in code (runnerQualifies):
// a runner needs ANY of 5x its 10-day volume, a third of its float traded today, or a 15-minute volume burst.
// v9 required 5x the 10-day average and $2+; that missed 16 of Nov 24-25's 20 biggest gainers.
// pbStop / boStop (optional, Lab v11): runner stop widths in ATRs. Pullbacks stop at VWAP - pbStop ATR (0.8); breakouts at most boStop ATR (2.5) under the entry.
// boMaxChg (optional, Lab v12): no breakout entries once the stock is already up this much from yesterday's close (0.5 = +50%; 0 or unset = off).
// Nov 16-25 replays: 13 runner breakouts taken after the stock had already crossed +50% won 0 and lost 9 (-8.3R); pullbacks after +50% still paid.
export type RunnerOpts = { minPrice: number; maxPrice: number; minChg: number; rvol: number; rotation: number; surge: number; minDollarVol: number; maxSpread: number; maxSpreadLow: number; pbStop?: number; boStop?: number; boMaxChg?: number };
export const RUNNER_DEFAULTS: RunnerOpts = { minPrice: 0.5, maxPrice: 30, minChg: 0.15, rvol: 5, rotation: 0.3, surge: 8, minDollarVol: 1_000_000, maxSpread: 0.012, maxSpreadLow: 0.015 };
const AVGV = 'volumeAvg(candleCount=10, candlePeriod="1d", session="all")';
// The runner universe's float ceiling (the live scan and, from Lab v13, the replay).
export const RUNNER_MAX_FLOAT = 20_000_000;
export function runnersScan(o: RunnerOpts = RUNNER_DEFAULTS) {
  return {
    filters: [
      { filter_type: "FILTER_TYPE_INSTRUMENT_TYPE", predicate: "=", values: ["STOCK"] },
      { filter_type: "FILTER_TYPE_LAST", predicate: "BETWEEN", values: [String(o.minPrice), String(o.maxPrice)] },
      { filter_type: "FILTER_TYPE_PERCENT_CHANGE_FROM_CLOSE", predicate: ">=", values: [String(o.minChg)], interval: "1d", plot: "Close" },
      { expression: "fundamental.sharesFloat", predicate: "<=", values: [String(RUNNER_MAX_FLOAT)], display_title: "Float" },
      { expression: "dayVolume", predicate: ">=", values: ["200000"], display_title: "Day volume" },
    ],
    columns: BASE_COLS.concat([
      { display_name: "Rel vol (10d)", expression: RVOL },
      { display_name: "Vol 15m", expression: 'volume(candleCount=3, candlePeriod="5m")' },
      { display_name: "Avg day volume", expression: AVGV },
    ], HALT_COLS),
  };
}
export const RUNNERS = runnersScan();
// Pre-market runner list (8:20 AM CT) and pre-market alerts (7:00-8:15): stocks up 8%+ before the open on real volume.
// Before the open, dayVolume and dayHighPrice still hold yesterday's numbers, so pre-market volume and the
// pre-market high come from the last six hourly bars (4:00 AM ET onward at 8:20 CT).
const PM_VOL = 'volume(candleCount=6, candlePeriod="1h", session="all")';
// The 15-minute low across all sessions (confirmed with preview_scan Nov 29: the minimum of the last three 5-minute candles).
export const LOW15 = 'low(candleCount=3, candlePeriod="5m", session="all")';
export const HI15 = 'high(candleCount=3, candlePeriod="5m", session="all")'; // v15 (Lab Nov 30): the stale-price guard
// v14: hours = hourly candles since 4:00 AM ET (pmHours); 6 keeps the 8:20 list exactly as before.
export function premarketScan(minPrice = 0.5, hours = 6) {
  const h = Math.min(Math.max(Math.round(hours), 1), 12), vol = h === 6 ? PM_VOL : `volume(candleCount=${h}, candlePeriod="1h", session="all")`;
  return {
    filters: [
      { filter_type: "FILTER_TYPE_INSTRUMENT_TYPE", predicate: "=", values: ["STOCK"] },
      { filter_type: "FILTER_TYPE_LAST", predicate: "BETWEEN", values: [String(minPrice), "50"] },
      { filter_type: "FILTER_TYPE_PERCENT_CHANGE_FROM_CLOSE", predicate: ">=", values: ["0.08"], interval: "1d", plot: "Close" },
      { expression: vol, predicate: ">=", values: ["100000"], display_title: "PM volume" },
    ],
    columns: [
      { display_name: "PM high", expression: `high(candleCount=${h}, candlePeriod="1h", session="all")` },
      { display_name: "Low 15m", expression: LOW15 },
      { display_name: "High 15m", expression: HI15 },
      { display_name: "Avg day volume", expression: AVGV },
      { display_name: "Float", expression: "fundamental.sharesFloat" },
      { display_name: "Spread $", expression: "quote.spread" },
      { display_name: "Status", expression: "tradingStatus" },
    ],
  };
}
export const PREMARKET = premarketScan();
export function watchScan(symbols: string[]) {
  return {
    filters: [{ expression: "symbol", predicate: "ANY_OF", values: symbols }],
    columns: BASE_COLS.concat([
      { display_name: "Rel vol (10d)", expression: RVOL },
      { display_name: "Prev low", expression: 'low(candleCount=1, candlePeriod="1d", session="regular")' },
    ], HALT_COLS),
  };
}

export type Row = { t: string; name: string; p: number | null; chg: number | null; rv: number | null; vwap: number | null; hi: number | null; lo: number | null; spr: number | null; atr: number | null; pl: number | null; float?: number | null; status?: string | null; haltEnd?: number | null; vol?: number | null; pmHi?: number | null; pmVol?: number | null; avgVol?: number | null; vol15?: number | null; low15?: number | null; bid?: number | null; ahChg?: number | null; ahVol?: number | null; high15?: number | null; rc?: number | null; ask?: number | null; lastAt?: number | null };
export function num(v: unknown): number | null { if (v === null || v === undefined || v === "") return null; const n = parseFloat(String(v)); return isFinite(n) ? n : null; }
export function toRow(r: any): Row {
  const c = (r && r.columns) || {};
  return { t: String(r?.ticker || c.Symbol || "").toUpperCase(), name: c.Name || "", p: num(c.Last), chg: num(c["% Change"]), rv: num(c["Rel vol (10d)"]), vwap: num(c.VWAP), hi: num(c.High), lo: num(c.Low), spr: num(c["Spread $"]), atr: num(c["ATR (14, 5m)"]), pl: num(c["Prev low"]),
    float: num(c.Float), status: c.Status ? String(c.Status) : null, haltEnd: num(c["Halt end"]), vol: num(c.Volume ?? c["Day volume"]), pmHi: num(c["PM high"] ?? c["Pre-market high"]), pmVol: num(c["PM volume"]), avgVol: num(c["Avg day volume"]), vol15: num(c["Vol 15m"]), low15: num(c["Low 15m"]), bid: num(c["Bid Price"] ?? c.Bid), ahChg: num(c["AH chg"]), ahVol: num(c["AH volume"]), ...(c["High 15m"] !== undefined ? { high15: num(c["High 15m"]) } : {}) };
}
export function toRows(res: any): Row[] {
  const d = res?.data?.result || res?.result || res?.data || res || {};
  return (Array.isArray(d.results) ? d.results : []).map(toRow).filter((x: Row) => x.t);
}
// Halted (or otherwise not trading normally) stocks get no buy pings.
export function halted(x: Row) { return !!x.status && /halt|suspend|paus|closed|stopped/i.test(x.status); }
export function rnd(x: number) { return x >= 1 ? Math.round(x * 100) / 100 : Math.round(x * 10000) / 10000; }
export function money(x: number | null | undefined, d = 2) { if (x === null || x === undefined || !isFinite(x)) return "—"; return (x < 0 ? "-" : "") + "$" + Math.abs(x).toFixed(d); }
function shares(n: number) { return n >= 10 ? Math.floor(n).toString() : n >= 1 ? n.toFixed(1).replace(/\.0$/, "") : n.toFixed(2); }
function compact(n: number) { return n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M" : n >= 1e3 ? Math.round(n / 1e3) + "K" : String(Math.round(n)); }
function usdCompact(n: number) { return n >= 1e7 ? `$${Math.round(n / 1e6)}M` : n >= 1e6 ? `$${(n / 1e6).toFixed(1).replace(/\.0$/, "")}M` : `$${Math.round(n / 1e3)}K`; }

export type Ping = { t: string; kind: string; title: string; body: string; priority: number; tags: string[]; price?: number | null; entry?: number; stop?: number; target?: number; quiet?: boolean; extra?: Record<string, unknown> };

// ---------- sizing (his rules, Nov 24 2026) ----------
// Risk is what a trade loses if its stop hits, as a share of his cash buying power. Position size = risk / (entry - stop),
// capped at his cash (half of it for low-float runners, because a halt can gap the price straight past a stop).
// On a tight stop the best setups use all of his cash; the stop still caps the loss.
export type Grade = "A" | "B" | "R";
export type Mode = "std" | "runner" | "etf" | "xh" | "burst";
export type Risk = { riskPct: number; riskPctA: number; runnerRiskPct: number; maxPosPct: number; runnerMaxPosPct: number; minRisk: number };
export const DEFAULT_RISK: Risk = { riskPct: 0.05, riskPctA: 0.10, runnerRiskPct: 0.05, maxPosPct: 1, runnerMaxPosPct: 0.5, minRisk: 2 };
export function sizing(grade: Grade, cash: number, r: Risk = DEFAULT_RISK) {
  const pct = grade === "A" ? r.riskPctA : grade === "R" ? r.runnerRiskPct : r.riskPct;
  return { risk: Math.max(r.minRisk, cash * pct), cap: Math.max(5, cash * (grade === "R" ? r.runnerMaxPosPct : r.maxPosPct)) };
}

// ---------- buy setups (same math as the Live tab) ----------
export type Setup = Row & { tied?: Tied | null; kind: string; mode: Mode; grade: Grade; entry: number; stop: number; target: number; shares: number; dollars: number; riskUsd: number; capped: boolean; score: number; why: string; catalyst?: string | null; catalystSrc?: string | null; catalystAge?: number | null; dilution?: string | null; deal?: string | null; newsChecked?: boolean };
export function resize<T extends Setup>(s: T, risk: number, cap: number): T {
  const rps = s.entry - s.stop;
  let sh = risk / rps, dol = sh * s.entry, capped = false;
  if (dol > cap) { dol = cap; sh = dol / s.entry; capped = true; }
  return { ...s, shares: sh, dollars: dol, riskUsd: sh * rps, capped };
}
export function setup(x: Row, risk: number, cap: number): Setup | null {
  const p = x.p, v = x.vwap, hi = x.hi;
  if (!(p && v && hi) || p <= v || halted(x)) return null;
  const atr = Math.max(x.atr || 0, p * 0.002), sprPct = x.spr && x.spr > 0 ? x.spr / p : 0, chg = (x.chg || 0) * 100;
  if (sprPct > 0.006) return null;
  if (x.atr !== null && x.atr < p * 0.0015) return null; // barely moving (a buyout pin, for example): nothing to trade
  const vol = x.rv !== null ? ` on ${x.rv.toFixed(1)}x normal volume` : "";
  if ((p - v) / atr > 4) return null; // stretched: don't chase
  let kind = "", entry = 0, stop = 0, target = 0, why = "";
  if (p >= hi - 0.6 * atr) {
    kind = "breakout"; entry = rnd(hi + Math.max(0.01, 0.1 * atr)); stop = rnd(Math.max(v - 0.1 * atr, entry - 2 * atr)); target = rnd(entry + 2 * (entry - stop));
    why = `Up ${chg.toFixed(1)}%${vol}, above VWAP ${money(v)} and pressing the day's high ${money(hi)}.`;
  } else if (p - v <= 1.2 * atr) {
    kind = "pullback"; entry = rnd(p); stop = rnd(v - 0.8 * atr); target = rnd(hi);
    if (!(entry > stop) || (target - entry) / (entry - stop) < 1.5) return null;
    why = `Up ${chg.toFixed(1)}%${vol} and pulling back to VWAP ${money(v)}.`;
  } else return null;
  if (!(entry - stop > 0)) return null;
  if ((entry - stop) / entry < 0.003 || (target - entry) / entry < 0.0075) return null; // stop inside the noise, or too little room to the target
  const score = (kind === "breakout" ? 3 : 2.4) + Math.min(x.rv || 1, 8) * 0.6 + Math.min(chg, 30) / 10 - sprPct * 200;
  return resize({ ...x, kind, mode: "std", grade: "B", entry, stop, target, shares: 0, dollars: 0, riskUsd: 0, capped: false, score, why }, risk, cap);
}
// The volume signals behind a runner: float rotation (share of the float traded today) and the last 15 minutes'
// volume against a normal 15 minutes (the 10-day average spread over a 390-minute session).
export function volSignals(x: Row) {
  const rot = x.vol && x.float ? x.vol / x.float : null;
  const surge = x.vol15 && x.avgVol ? x.vol15 / (x.avgVol * 15 / 390) : null;
  return { rot, surge, dvol: x.vol && x.p ? x.vol * x.p : null };
}
export function runnerQualifies(x: Row, o: RunnerOpts = RUNNER_DEFAULTS) {
  const v = volSignals(x);
  if ((x.chg ?? 0) < o.minChg) return { ok: false, reason: "chg", ...v };
  if (v.dvol === null || v.dvol < o.minDollarVol) return { ok: false, reason: "dollar_vol", ...v };
  const ok = (x.rv ?? 0) >= o.rvol || (v.rot ?? 0) >= o.rotation || (v.surge ?? 0) >= o.surge;
  return { ok, reason: ok ? "ok" : "volume", ...v };
}
function volText(x: Row, o: RunnerOpts) {
  const { rot, surge } = volSignals(x);
  if ((x.rv ?? 0) >= o.rvol) return `on ${(x.rv as number).toFixed(0)}x normal volume`;
  if (rot !== null && rot >= o.rotation) return `with ${rot >= 10 ? rot.toFixed(0) : rot.toFixed(1)}x its float traded today`;
  if (surge !== null && surge >= o.surge) return `on a volume burst (${surge.toFixed(0)}x the normal pace in the last 15 minutes)`;
  return `on ${(x.rv || 0).toFixed(1)}x normal volume`;
}
// Runner mode: wider stops, no fixed target (exits trail the move), and no buys while the stock is halted.
// Returns the reason when there's no setup, so every candidate the scanner sees can be logged and replayed.
export function runnerCheck(x: Row, risk: number, cap: number, o: RunnerOpts = RUNNER_DEFAULTS): { s: Setup | null; reason: string } {
  const p = x.p, v = x.vwap, hi = x.hi;
  if (!(p && v && hi)) return { s: null, reason: "no_data" };
  if (halted(x)) return { s: null, reason: "halted" };
  if (p <= v) return { s: null, reason: "below_vwap" };
  const atr = Math.max(x.atr || 0, p * 0.004), sprPct = x.spr && x.spr > 0 ? x.spr / p : 0, chg = (x.chg || 0) * 100;
  if (sprPct > (p < 2 ? o.maxSpreadLow : o.maxSpread)) return { s: null, reason: "spread" };
  if ((p - v) / atr > 6) return { s: null, reason: "extended" }; // too far above VWAP: wait for a pullback
  const tick = p < 1 ? 0.001 : 0.01; // stocks under $1 trade in fractions of a cent
  let kind = "", entry = 0, stop = 0;
  if (p >= hi - 0.8 * atr) { kind = "breakout"; entry = rnd(hi + Math.max(tick, 0.1 * atr)); stop = rnd(Math.max(v - 0.1 * atr, entry - (o.boStop ?? 2.5) * atr)); }
  else if (p - v <= 1.5 * atr) { kind = "pullback"; entry = rnd(p); stop = rnd(v - (o.pbStop ?? 0.8) * atr); }
  else return { s: null, reason: "no_setup" };
  if (kind === "breakout" && (o.boMaxChg ?? 0) > 0 && (x.chg ?? 0) >= (o.boMaxChg ?? 0)) return { s: null, reason: "late_breakout" }; // already up too far to chase a new high: wait for a pullback
  if (!(entry - stop > 0) || (entry - stop) / entry > 0.25 || (entry - stop) / entry < 0.005) return { s: null, reason: "stop_width" };
  const target = rnd(entry + 3 * (entry - stop)); // a marker for grading; the exit trails
  const flt = x.float ? `, ${compact(x.float)}-share float` : "";
  const why = `Up ${chg.toFixed(0)}% ${volText(x, o)}${flt}, ${kind === "breakout" ? `pressing the day's high ${money(hi)}` : `pulling back toward VWAP ${money(v)}`}.`;
  const { rot, surge } = volSignals(x);
  const score = 4 + Math.min(x.rv || 1, 20) * 0.3 + Math.min(chg, 100) / 20 + (x.float ? Math.max(0, (20e6 - x.float) / 20e6) : 0) - sprPct * 100
    + Math.min(rot ?? 0, 5) * 0.3 + Math.min(surge ?? 0, 50) / 25;
  return { s: resize({ ...x, kind, mode: "runner", grade: "R", entry, stop, target, shares: 0, dollars: 0, riskUsd: 0, capped: false, score, why }, risk, cap), reason: "ok" };
}
export function runnerSetup(x: Row, risk: number, cap: number, o: RunnerOpts = RUNNER_DEFAULTS): Setup | null { return runnerCheck(x, risk, cap, o).s; }
// Leveraged ETFs: only when the index fund behind them is clearly moving one way, and only as same-day trades.
export function etfSetup(x: Row | undefined, base: Row | undefined, dir: 1 | -1, risk: number, cap: number): Setup | null {
  if (!x || !base || !base.p || !base.vwap || base.chg === null) return null;
  const strong = dir === 1 ? base.p > base.vwap && base.chg >= 0.006 : base.p < base.vwap && base.chg <= -0.006;
  if (!strong || (x.rv ?? 0) < 1.2) return null;
  const s = setup({ ...x, rv: x.rv }, risk, cap);
  if (!s) return null;
  const e = ETFS[x.t];
  const why = `${base.t} is ${base.chg >= 0 ? "up" : "down"} ${Math.abs(base.chg * 100).toFixed(1)}% and ${dir === 1 ? "above" : "below"} its VWAP, a strong one-way day. ${x.t} moves ${e ? e.label : "3x the index"}. Same-day trade only.`;
  return { ...s, mode: "etf", why, score: s.score - 0.5 };
}
// A setups: a real news catalyst, 5x+ volume, a clean breakout, a tight spread and no share-offering news.
export function gradeOf(s: Setup): Grade {
  if (s.mode === "runner") return "R";
  if (s.mode === "std" && s.kind === "breakout" && (s.rv || 0) >= 5 && s.catalyst && !s.dilution && (!s.spr || s.spr / (s.p || 1) <= 0.004)) return "A";
  return "B";
}
export function rankScore(s: Setup) { return s.score + (s.grade === "A" ? 3 : 0) + (s.catalyst ? 1.5 : 0) - (s.dilution ? 3 : 0); }
function ago(min: number | null | undefined) { if (min === null || min === undefined) return ""; return min < 60 ? `${Math.max(1, Math.round(min))}m ago` : min < 48 * 60 ? `${Math.round(min / 60)}h ago` : `${Math.round(min / 1440)}d ago`; }
export function setupPing(x: Setup, paper: boolean, bp: number): Ping {
  const allIn = x.dollars >= bp * 0.95 && !paper && !x.tied;
  const sizeTxt = `Buy about ${shares(x.shares)} shares (${money(x.dollars, 0)}${allIn ? ", all your cash" : ""})`;
  const usd = (v: number) => money(v, Math.abs(v) < 10 ? 2 : 0);
  const lose = `if the stop hits you lose about ${usd(x.riskUsd)}`;
  const gain = x.mode === "runner" ? `no fixed target: I'll trail it and ping you when to sell (3R would be about +${usd(x.shares * (x.target - x.entry))})` : `at the target you make about ${usd(x.shares * (x.target - x.entry))}`;
  const label = x.mode === "runner" ? "RUNNER" : x.mode === "etf" ? "ETF BUY" : x.grade === "A" ? "A+ BUY" : "BUY setup";
  const where = x.kind === "breakout" ? `above ${money(x.entry)}` : `near ${money(x.entry)}`;
  const title = (paper ? "Paper " : "") + `${label}: ${x.t} ${where}`;
  const news = x.catalyst ? ` News: ${x.catalyst}${x.catalystSrc ? ` (${x.catalystSrc}${x.catalystAge !== null && x.catalystAge !== undefined ? ", " + ago(x.catalystAge) : ""})` : ""}.` : x.newsChecked ? " No fresh news found: this is momentum only." : "";
  const warn = x.dilution ? ` Warning: recent share-offering news (${x.dilution}); offerings often cap or sink these moves.` : "";
  const halts = x.mode === "runner" ? " Runners can halt, and a halt can open past your stop." : "";
  const tail = (paper ? ` Paper trade only: your buying power is ${money(bp)}.` : x.kind === "breakout" ? " I'll ping again the moment it breaks out." : "") + (!paper && x.tied ? " " + cashLine(x.tied) : "");
  return { t: x.t, kind: x.kind, priority: paper ? 2 : x.grade === "A" ? 5 : 4, tags: [x.mode === "runner" ? "rocket" : "chart_with_upwards_trend"], price: x.p, entry: x.entry, stop: x.stop, target: x.target, title,
    body: `${sizeTxt}. Stop ${money(x.stop)}${x.mode === "runner" ? "" : `, target ${money(x.target)}`}: ${lose}, ${gain}. ${x.why}${news}${warn}${halts}${tail}`,
    extra: { rv: x.rv, chg: x.chg, dollars: Math.round(x.dollars * 100) / 100, paper, mode: x.mode, grade: x.grade } };
}

// ---------- pre-market runner list (8:20 AM CT) ----------
export type Watch = Row & { score: number; pmRv: number | null; pmRot?: number | null; pmDv?: number | null; catalyst?: string | null; catalystSrc?: string | null; catalystAge?: number | null; dilution?: string | null; deal?: string | null; newsChecked?: boolean };
// Judged by TODAY's pre-market dollar volume and float rotation, not the stock's history: v9's 100K average-volume floor
// dropped NRSN (normally ~21K shares a day) the morning it traded 18M shares before the open and ran +330%.
// v15 (Lab Nov 30): an extended-hours price must sit inside the recently traded range (15-minute high +10%, low -10%) when the scan
// returns it; a stale price from the previous session fails (AEHL at 3:00 PM Nov 30). Burst pings have the same guard as last_mismatch.
export function freshPrice(x: Row) { return !!x.p && !(x.high15 !== null && x.high15 !== undefined && x.p > x.high15 * 1.1) && !(x.low15 !== null && x.low15 !== undefined && x.p < x.low15 * 0.9); }
export function premarketPick(rows: Row[], n = 3, minDollarVol = 500000): Watch[] {
  return rows.map((x) => ({ ...x, pmRv: x.pmVol && x.avgVol ? x.pmVol / x.avgVol : null, pmRot: x.pmVol && x.float ? x.pmVol / x.float : null, pmDv: x.pmVol && x.p ? x.pmVol * x.p : null }))
    .filter((x) => x.p && x.chg !== null && x.chg >= 0.08 && !noCall(x.t, x.name) && !halted(x) && freshPrice(x) && (x.pmDv ?? 0) >= minDollarVol
      && ((x.pmRv === null && x.pmRot === null) || (x.pmRv ?? 0) >= 0.1 || (x.pmRot ?? 0) >= 0.1))
    .map((x) => ({ ...x, score: Math.min((x.chg || 0) * 100, 100) / 10 + Math.min(Math.max(x.pmRv || 0, x.pmRot || 0), 3) * 2.5 + (x.float && x.float < 20e6 ? 2 : 0) + (x.float && x.float < 5e6 ? 1 : 0)
      + Math.min(Math.max(Math.log10((x.pmDv || 1) / 1e5), 0), 3) }))
    .sort((a, b) => b.score - a.score).slice(0, n);
}
// Early heads-up (6:00-8:15 AM CT since v14) on big pre-market runners: NRSN made its whole +330% move at 7:00 AM on Nov 25.
export function pmAlertPick(rows: Row[], minChg = 0.3, minDollarVol = 2_000_000): Watch[] {
  return premarketPick(rows, 50, minDollarVol).filter((x) => (x.chg || 0) >= minChg);
}
export function pmAlertPing(x: Watch, plan: XhPlan | null = null, planTxt = ""): Ping {
  const bits: string[] = [];
  if (x.pmVol) bits.push(`${compact(x.pmVol)} shares${x.pmDv ? ` (${usdCompact(x.pmDv)})` : ""} traded since 4 AM ET`);
  if (x.float) bits.push(`${compact(x.float)}-share float`);
  const news = x.catalyst ? ` News: ${x.catalyst}${x.catalystSrc ? ` (${x.catalystSrc}${x.catalystAge !== null && x.catalystAge !== undefined ? ", " + ago(x.catalystAge) : ""})` : ""}.` : x.newsChecked ? " No fresh news found: be careful, this may be pure hype." : "";
  const warn = x.dilution ? ` Share-offering news: ${x.dilution}.` : "";
  const lvl = x.pmHi && x.p && x.pmHi > x.p ? ` Key level: the pre-market high ${money(x.pmHi)}.` : "";
  return { t: x.t, kind: "pm_runner", priority: 4, tags: ["sunrise", "rocket"], price: x.p, title: `PRE-MARKET RUNNER: ${x.t} +${((x.chg || 0) * 100).toFixed(0)}% at ${money(x.p)}`,
    body: `${bits.join(", ")}.${news}${warn}${lvl} ${planTxt ? `${planTxt} Pre-market is thin and fast: a fade can take 30% in minutes.` : "Pre-market is thin and fast: if you trade it before 8:30, use a limit order, keep it to half your cash at most, and know a fade can take 30% in minutes."} Otherwise watch the open: I'll ping a setup after 8:35 if it holds.`,
    ...(plan ? { entry: plan.entry, stop: plan.stop, target: plan.target } : {}), extra: { chg: x.chg } };
}
export function premarketPing(list: Watch[]): Ping {
  if (!list.length) return { t: "", kind: "tracking", priority: 2, tags: ["sunrise"], title: "Pre-market: no strong runners yet", body: "Nothing is up 8%+ on real volume before the open. I'll keep scanning after 8:35 and ping a setup the moment one qualifies." };
  const lines = list.map((x, i) => {
    const bits = [money(x.p), `up ${((x.chg || 0) * 100).toFixed(0)}%`];
    if (x.float) bits.push(`${compact(x.float)}-share float`);
    if (x.pmVol) bits.push(`${compact(x.pmVol)} shares traded pre-market${x.pmRv && x.pmRv >= 1 ? ` (${x.pmRv.toFixed(1)}x a normal day)` : x.pmRot && x.pmRot >= 0.2 ? ` (${x.pmRot.toFixed(1)}x its float)` : x.pmRv ? ` (${Math.round(x.pmRv * 100)}% of a normal day)` : ""}`);
    const news = x.catalyst ? ` News: ${x.catalyst}${x.catalystSrc ? ` (${x.catalystSrc}${x.catalystAge !== null && x.catalystAge !== undefined ? ", " + ago(x.catalystAge) : ""})` : ""}.` : x.newsChecked ? " No fresh news found." : "";
    const warn = x.dilution ? ` Share-offering news: ${x.dilution}.` : "";
    const lvl = x.pmHi && x.p && x.pmHi >= x.p ? ` Key level: the pre-market high ${money(x.pmHi)}.` : "";
    return `${i + 1}) ${x.t} ${bits.join(", ")}.${news}${warn}${lvl}`;
  });
  return { t: "", kind: "tracking", priority: 3, tags: ["sunrise"], title: `Pre-market runners: ${list.map((x) => `${x.t} +${((x.chg || 0) * 100).toFixed(0)}%`).join(", ")}`,
    body: `${lines.join("\n")}\nNothing to buy yet. After 8:35 I'll ping a setup only if one breaks out on volume, with the exact amount, stop and target.` };
}

// Setups already sent: breakouts wait for price to clear the entry.
// v14.1: tied = where the cash is when the setup was sized on total value (sizeFor), so the TRIGGERED ping repeats the sell-first line.
export type Armed = { t: string; kind: string; entry: number; stop: number; target: number; at: number; state: "armed" | "triggered" | "dead"; paper: boolean; mode?: Mode; risk?: number; dollars?: number; shares?: number; tied?: Tied | null };
// o.held: what he holds now (no line once the tied position is sold); o.tiedP: its current price (left out rather than stale).
export function armedSignals(a: Armed, x: Row | undefined, now: number, risk: number, o: { held?: Set<string>; tiedP?: number | null } = {}): Ping[] {
  if (a.state !== "armed" || !x || !x.p) return [];
  const p = x.p;
  if (p <= a.stop || now - a.at > 90 * 60000) { a.state = "dead"; return []; }
  if (p < a.entry) return [];
  // v16.4 (Weekend Lab, Dec 5): no buy ping once the price has run past the plan. DOCU Dec 4: TRIGGERED at $90.73 on an $83.60
  // trigger with an $86.40 target and an $82.20 stop, sized off $83.60 (real risk ~7x the ping's). Past the target, or more than 1R
  // over the trigger, the setup dies and he gets a skip notice instead (no entry, stop or target: nothing to grade or buy).
  const R = a.entry - a.stop, pastTarget = a.target > a.entry && p >= a.target, overR = R > 0 ? (p - a.entry) / R : 0;
  if (pastTarget || overR > 1) {
    a.state = "dead";
    const why = pastTarget ? `already past the ${money(a.target)} target` : `${overR.toFixed(1)}R over the trigger`;
    const mult = R > 0 ? (p - a.stop) / R : 0;
    return [{ t: a.t, kind: "ran_past", priority: 3, quiet: a.paper, tags: ["no_entry_sign"], price: p,
      title: `SKIP: ${a.t} ran past the plan`, body: `Now ${money(p)}, ${why} (trigger ${money(a.entry)}, stop ${money(a.stop)}). Buying here would risk about ${mult.toFixed(1)}x the planned amount to that stop. No trade; I'll ping a fresh setup if it sets one up.` }];
  }
  a.state = "triggered";
  const size = a.dollars && a.shares ? `Buy about ${shares(a.shares)} shares (${money(a.dollars, 0)}); the stop costs about ${money(a.risk ?? risk, (a.risk ?? risk) < 10 ? 2 : 0)}.` : `Size it so the stop costs about ${money(a.risk ?? risk)}.`;
  const exit = a.mode === "runner" ? "No fixed target: I'll trail it and tell you when to sell." : `Target ${money(a.target)}. Once you buy, I'll track it and tell you when to sell.`;
  const cash = a.tied && !a.paper && (!o.held || o.held.has(a.tied.t)) ? " " + cashLine({ ...a.tied, p: o.tiedP ?? null }) : "";
  return [{ t: a.t, kind: "triggered", priority: a.paper ? 2 : 5, quiet: a.paper, tags: ["rotating_light"], price: p, entry: a.entry, stop: a.stop, target: a.target,
    title: `TRIGGERED: ${a.t} broke ${money(a.entry)}`, body: `Now ${money(p)}. Stop ${money(a.stop)}. ${size} ${exit}${cash}` }];
}
// The armed record of a setup ping (pickSetup); v14.1 keeps tied (never on paper pings).
export function armOf(b: Setup, paper: boolean, now: number): Armed {
  return { t: b.t, kind: b.kind, entry: b.entry, stop: b.stop, target: b.target, at: now, state: b.kind === "breakout" ? "armed" : "triggered", paper, mode: b.mode, risk: b.riskUsd, dollars: b.dollars, shares: b.shares,
    ...(b.tied && !paper ? { tied: b.tied } : {}) };
}

// ---------- positions ----------
export type Pos = { t: string; qty: number; today: number; avg: number | null };
// Shares carried from a previous day make it a swing position; a position opened today is a day trade.
export function isSwing(p: Pos) { return p.qty - p.today > 1e-6; }
// v14.1: pre-market and after-hours check holdings every minute only for day trades (bought today, or a trade opened in extended hours);
// swing positions like NVDA are checked every 5 minutes, so holding one doesn't spend ~5 Robinhood calls a minute for hours.
export function dayTradeHeld(list: Pos[], trades: Record<string, { xh?: "pre" | "post" | "night" }> = {}): boolean {
  return list.some((p) => p.qty > 0 && !NO_CALLS.has(p.t) && (!isSwing(p) || !!trades[p.t]?.xh));
}

// Sell warnings on swing positions (like NVDA). Each kind fires at most once a day per ticker (the caller dedupes).
// When the morning edition has set an exit for the holding (sell on a close below a level), the pings follow that plan:
// a heads-up when it trades under the level, and a sell ping 15 minutes before the close if it's still under.
export type DeskExit = { exit: number };
export function clock(mins: number) { const h = Math.floor(mins / 60), m = mins % 60; return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; }
export function holdSignals(p: Pos, x: Row | undefined, prevLow: number | null, lossPct: number, open: boolean, desk: DeskExit | null = null, mins = 0, closeMins = 900): Ping[] {
  if (noCall(p.t, x?.name) || !x || !x.p) return [];
  const out: Ping[] = [], price = x.p;
  const fromCost = p.avg ? (price / p.avg - 1) * 100 : null;
  const line = p.avg ? rnd(p.avg * (1 - lossPct / 100)) : null;
  const exit = desk && desk.exit > 0 ? desk.exit : null;
  const costTxt = fromCost !== null ? ` You're ${fromCost >= 0 ? "up" : "down"} ${Math.abs(fromCost).toFixed(1)}% from your ${money(p.avg)} cost.` : "";
  if (open && prevLow && x.vwap && price < prevLow && price < x.vwap) {
    out.push({ t: p.t, kind: "below_prev_low", priority: exit ? 3 : 4, tags: ["warning"], price, title: exit ? `${p.t} broke yesterday's low` : `Sell warning: ${p.t} broke yesterday's low`,
      body: `${p.t} ${money(price)} is under yesterday's low ${money(prevLow)} and below VWAP ${money(x.vwap)}, so sellers are in control.${costTxt}` +
        (exit ? ` The desk's exit is a close below ${money(exit)}.` : line && price > line ? ` If you'd rather not ride it down to your ${money(line)} loss line, this is the spot to sell.` : " Decide your exit now and don't add to it.") });
  }
  if (exit) {
    if (open && price < exit) {
      out.push({ t: p.t, kind: "loss_line", priority: 4, tags: ["warning"], price, title: `${p.t} is under the desk's ${money(exit)} exit`,
        body: `${p.t} ${money(price)}.${costTxt} The plan is to sell on a close below ${money(exit)}, not on an intraday dip. If it's still below at ${clock(closeMins - 15)}, I'll ping you to sell before the bell.` });
    }
    if (open && mins >= closeMins - 15 && price < exit) {
      out.push({ t: p.t, kind: "closeout", priority: 5, tags: ["rotating_light"], price, title: `SELL ${p.t} before the close`,
        body: `${p.t} ${money(price)} is still below the desk's ${money(exit)} exit with 15 minutes left. That's the plan's exit: sell before ${clock(closeMins)}.` });
    }
  } else if (fromCost !== null && line && fromCost <= -lossPct) {
    out.push({ t: p.t, kind: "loss_line", priority: 5, tags: ["rotating_light"], price, title: `Loss line hit: ${p.t} down ${Math.abs(fromCost).toFixed(1)}%`,
      body: `${p.t} is ${money(price)}, under your ${money(line)} loss line (${lossPct}% below your ${money(p.avg)} cost). Sell, or set a hard stop now. Don't average down.` });
  }
  if (x.chg !== null && x.chg <= -0.04) {
    out.push({ t: p.t, kind: "drop4", priority: 4, tags: ["chart_with_downwards_trend"], price, title: `${p.t} down ${Math.abs(x.chg * 100).toFixed(1)}% today`,
      body: `${p.t} ${money(price)}, ${(x.chg * 100).toFixed(1)}% vs yesterday's close.${costTxt} Check the news before you act; the hourly desk check will weigh in.` +
        (exit ? ` The desk's exit is a close below ${money(exit)}.` : line && price > line ? ` Your loss line is ${money(line)}.` : "") });
  }
  return out;
}

// Day trades: positions opened today get a stop, a breakeven move at +1R, a target (runners have none), a trailing stop
// that rides the move up, and a close-out reminder.
// Runner exits in R multiples (Lab v11, tunable through ledger.kv 'config'): stop to breakeven at +be R, sell half at +part R and keep
// the rest's stop at +keep R or better, then trail trailAtr ATR under the high from +trailFrom R. The defaults are his v10 rules.
export type RunnerExit = { be: number; part: number; keep: number; trailFrom: number; trailAtr: number };
export const RUNNER_EXIT: RunnerExit = { be: 1, part: 2, keep: 0.5, trailFrom: 1.5, trailAtr: 2.5 };
const fmtR = (n: number) => String(Math.round(n * 10) / 10);
export type Trade = { t: string; avg: number; stop: number; target: number; r1: number; be: boolean; tgtHit: boolean; done: boolean; closeWarned: boolean; src: "setup" | "auto"; mode?: Mode; hi?: number; trail?: number; atr?: number; lastTrail?: number; ex?: RunnerExit; re?: boolean; xh?: "pre" | "post" | "night"; stopTold?: boolean; postWarned?: boolean; burst?: boolean; exitP?: number; nag?: number };
// opts (Lab v13): a re-entry gets fresh levels from today's volatility but keeps its setup's mode (and a runner's exits).
export function newTrade(p: Pos, x: Row | undefined, plan: { stop: number; target: number; mode?: Mode } | null, ex?: RunnerExit, opts: { mode?: Mode; re?: boolean } = {}): Trade | null {
  if (!p.avg) return null;
  // v14: an extended-hours plan (mode "xh") is managed with the runner exits. v15: so is a burst plan (mode "burst"), with the
  // burst exits the caller passes as ex (burstExit: no breakeven before +2R, half at +2R, the rest kept at +0.5R and trailed).
  const avg = p.avg, atr = (x && x.atr) || 0, m0 = plan?.mode || opts.mode || "std", mode: Mode = m0 === "xh" || m0 === "burst" ? "runner" : m0, bt = m0 === "burst" ? { burst: true } : {};
  if (plan && plan.stop < avg) {
    const r = avg - plan.stop, rx = mode === "runner" && ex ? { ...ex } : undefined;
    return { t: p.t, avg, stop: plan.stop, target: plan.target > avg + 0.5 * r ? plan.target : rnd(avg + 2 * r), r1: rnd(avg + (rx ? rx.be : 1) * r), be: false, tgtHit: false, done: false, closeWarned: false, src: "setup", mode, hi: avg, trail: plan.stop, atr, lastTrail: plan.stop, ...(rx ? { ex: rx } : {}), ...bt };
  }
  const a = Math.max(atr, avg * 0.002);
  const r = Math.max(2 * a, avg * 0.01), rx = mode === "runner" && ex ? { ...ex } : undefined;
  return { t: p.t, avg, stop: rnd(avg - r), target: rnd(avg + 2 * r), r1: rnd(avg + (rx ? rx.be : 1) * r), be: false, tgtHit: false, done: false, closeWarned: false, src: "auto", mode, hi: avg, trail: rnd(avg - r), atr, lastTrail: rnd(avg - r),
    ...(rx ? { ex: rx } : {}), ...(opts.re ? { re: true } : {}), ...bt };
}
// Re-entries (Lab v13): a setup armed before an earlier trade on the same ticker closed today is stale. PDC on Nov 27: the re-entry
// at $0.79 kept the 9:32 setup's $0.65 stop, an 18% risk. A re-entry gets fresh levels instead (newTrade's auto levels).
// v14.1 (o.open, o.fill): in regular hours an extended-hours plan (mode "xh") is ignored, and in any phase a plan whose entry is more
// than PLAN_MAX_GAP from his fill is stale: fresh auto levels (a 6:05 AM $4 plan's $3.60 stop on a $9 buy at 10:00 was a 60% risk).
export const PLAN_MAX_GAP = 0.2;
// v15 (o.now): a burst plan (a limit "no higher", cancelled after 2 minutes) applies only in the session it was made in and within
// BURST_PLAN_MINS of the ping, and only to a fill within BURST_PLAN_GAP of its entry; otherwise the fill gets fresh levels.
export const BURST_PLAN_GAP = 0.05, BURST_PLAN_MINS = 20;
export function planFor(armed: Armed[], t: string, closedAt?: number | null, o: { open?: boolean; fill?: number | null; now?: number } = {}): { plan: { stop: number; target: number; mode?: Mode } | null; mode?: Mode; re: boolean } {
  const stale = (z: Armed) => z.mode === "burst" && o.now !== undefined && (o.now - z.at > BURST_PLAN_MINS * 60000 || burstSession(new Date(z.at)) !== burstSession(new Date(o.now)));
  const a = armed.filter((z) => z.t === t && !(o.open && z.mode === "xh") && !stale(z)).pop();
  if (!a) return { plan: null, re: false };
  if (closedAt && a.at <= closedAt) return { plan: null, mode: a.mode, re: true };
  if (o.fill && o.fill > 0 && Math.abs(a.entry - o.fill) > (a.mode === "burst" ? BURST_PLAN_GAP : PLAN_MAX_GAP) * o.fill) return { plan: null, mode: a.mode, re: false };
  return { plan: { stop: a.stop, target: a.target, mode: a.mode }, mode: a.mode, re: false };
}
// v14.1: an extended-hours plan doesn't keep the 8:35 morning plan from arming (LAB_NOTES backlog 00); v15: nor does a burst plan.
export function hasDayPlan(armed: Armed[], t: string) { return armed.some((a) => a.t === t && a.mode !== "xh" && a.mode !== "burst"); }
export function trackingPing(tr: Trade): Ping {
  const ex = { ...RUNNER_EXIT, ...(tr.ex || {}) };
  const exit = tr.burst ? `sell half at ${px(rnd(tr.avg + ex.part * (tr.avg - tr.stop)))} (+${fmtR(ex.part)}R), then the rest's stop moves to +${fmtR(ex.keep)}R and trails the move up`
    : tr.mode === "runner" ? "No fixed target: the stop trails the move up" : `target ${money(tr.target)}, then the stop trails the move up`;
  return { t: tr.t, kind: "tracking", priority: 3, tags: ["eyes"], price: tr.avg, entry: tr.avg, stop: tr.stop, target: tr.target, title: `Tracking your ${tr.t} trade`,
    body: `You're in at ${money(tr.avg)}. Stop ${money(tr.stop)}, ${exit}${tr.re ? " (fresh levels for this re-entry, set from today's volatility: the earlier setup's stop no longer fits)" : tr.src === "auto" ? " (levels set from today's volatility)" : tr.burst ? " (levels from the burst ping)" : " (levels from the setup)"}. I'll ping you when to sell.` };
}
export function trailLevel(tr: Trade): number {
  const r = Math.max(tr.avg - tr.stop, tr.avg * 0.002), atr = Math.max(tr.atr || 0, tr.avg * 0.002), hi = tr.hi ?? tr.avg, runner = tr.mode === "runner";
  const ex = runner ? { ...RUNNER_EXIT, ...(tr.ex || {}) } : null;
  let trail = Math.max(tr.trail ?? tr.stop, tr.stop);
  if (hi >= tr.r1) trail = Math.max(trail, tr.avg);                                 // +1R (runners: +be R): never let it turn into a loss
  if (!runner && hi >= tr.target) trail = Math.max(trail, rnd(tr.avg + r));         // target: lock in +1R
  if (ex && tr.tgtHit) trail = Math.max(trail, rnd(tr.avg + ex.keep * r));          // runner sold half at +2R: the rest keeps +0.5R
  if (hi >= tr.avg + (ex ? ex.trailFrom : 1.5) * r) trail = Math.max(trail, rnd(hi - (ex ? ex.trailAtr : 2) * atr)); // then ride under the high
  return trail;
}
// v14 o.phase: "pre"/"post" sell pings carry a limit price (market and stop orders don't run then); o.postEnd is when after-hours ends.
// v17 "night": the 24 Hour Market overnight session and its 3:00-6:00 AM pre-market (limit orders for whole shares only, no closeouts).
export type XhOpts = { phase?: "pre" | "open" | "post" | "night"; postEnd?: number };
// v16.3 (Lab Dec 3): still holding after the SELL ping. RETO on Dec 3: bought at $67.82, the 11:09 AM stop ping at $53.54 went
// unanswered and the next ping was the 2:45 PM closeout at $13.53 (-80%). Once a stop or trailing-stop ping has gone out and he
// still holds, each further 1R drop below that ping's price sends one more SELL ping (at most STILL_IN_MAX). Trade management only:
// never halal-gated, never counted as a new loss.
export const STILL_IN_MAX = 3;
export function dayTradeSignals(tr: Trade, x: Row | undefined, mins: number, closeMins: number, o: XhOpts = {}): Ping[] {
  if (!x || !x.p) return [];
  const p = x.p, out: Ping[] = [];
  if (x.atr) tr.atr = x.atr;
  tr.hi = Math.max(tr.hi ?? tr.avg, p);
  const runner = tr.mode === "runner", ex = { ...RUNNER_EXIT, ...(tr.ex || {}) };
  const r = Math.max(tr.avg - tr.stop, tr.avg * 0.002), atr = Math.max(tr.atr || 0, tr.avg * 0.002);
  const trail = tr.trail = trailLevel(tr);
  const base = { t: tr.t, price: p, entry: tr.avg, stop: trail, target: tr.target };
  const move = (q: number) => `${q >= tr.avg ? "up" : "down"} ${money(Math.abs(q - tr.avg))} a share (${q >= tr.avg ? "+" : ""}${((q / tr.avg - 1) * 100).toFixed(1)}%)`;
  if (!tr.done) {
    if (trail > tr.stop + 1e-9 && p <= trail) {
      tr.done = true; tr.exitP = p; tr.nag = 0;
      if (p <= tr.avg) out.push({ ...base, kind: "be_exit", priority: 5, tags: ["warning"], title: `Exit ${tr.t}: back to your entry`, body: `${tr.t} ${money(p)} came back to your ${money(tr.avg)} entry after running to ${money(tr.hi)}. Sell now so a winner doesn't turn into a loss.` });
      else out.push({ ...base, kind: "be_exit", priority: 5, tags: ["moneybag"], title: `SELL ${tr.t}: trailing stop hit`, body: `${tr.t} ${money(p)} dropped to its ${money(trail)} trailing stop after topping at ${money(tr.hi)}. You're ${move(p)} from your ${money(tr.avg)} entry. Take the profit now.` });
    } else if (p <= tr.stop) {
      tr.done = true; tr.exitP = p; tr.nag = 0;
      out.push({ ...base, kind: "stop", priority: 5, tags: ["rotating_light"], title: `SELL ${tr.t}: stop hit`, body: `${tr.t} ${money(p)} hit your ${money(tr.stop)} stop (you bought at ${money(tr.avg)}). Get out now: a small loss was the plan, a big one isn't.` });
    } else if (runner && !tr.tgtHit && p >= tr.avg + ex.part * r) {
      // Low-float runners spike and fade fast (NRSN gave back 60% from its high on Nov 25): bank half at +2R.
      tr.tgtHit = true; tr.be = true;
      const keep = tr.trail = trailLevel(tr);
      tr.lastTrail = keep;
      out.push({ ...base, stop: keep, kind: "target", priority: 5, tags: ["moneybag"], title: `TAKE SOME PROFIT: ${tr.t} up ${fmtR(ex.part)}R`, body: `${tr.t} ${money(p)}, ${move(p)} from your ${money(tr.avg)} entry. Sell half now to lock it in. Keep a stop at ${money(keep)} on the rest (still a winner if it hits); I'll trail it up and ping you when the move ends.` });
    } else if (!runner && !tr.tgtHit && p >= tr.target) {
      tr.tgtHit = true; tr.be = true; tr.lastTrail = trail;
      out.push({ ...base, kind: "target", priority: 5, tags: ["moneybag"], title: `TAKE PROFIT: ${tr.t} hit ${money(tr.target)}`, body: `${tr.t} ${money(p)}, ${move(p)} from your ${money(tr.avg)} entry. Sell at least half now. Keep a stop at ${money(trail)} on the rest (locks in +1R); I'll trail it up and ping you when the move ends.` });
    } else if (!tr.be && p >= tr.r1) {
      tr.be = true; tr.lastTrail = Math.max(tr.lastTrail ?? 0, tr.avg);
      out.push({ ...base, kind: "breakeven", priority: 3, tags: ["shield"], title: `${tr.t} is working: move your stop up`, body: `${tr.t} ${money(p)} is up ${runner ? fmtR(ex.be) : "1"}R. Move your stop to ${money(tr.avg)} (your entry) so this can't turn into a loss.${runner ? " No fixed target: I'll trail it from here." : ` Target ${money(tr.target)}.`}` });
    } else if ((tr.tgtHit || (runner && tr.hi >= tr.avg + ex.trailFrom * r)) && trail - (tr.lastTrail ?? tr.stop) >= Math.max(r, 1.5 * atr)) {
      tr.lastTrail = trail;
      out.push({ ...base, kind: "breakeven", priority: 3, tags: ["arrow_up"], title: `Raise your ${tr.t} stop to ${money(trail)}`, body: `${tr.t} ${money(p)}, high ${money(tr.hi)}. A stop at ${money(trail)} locks in ${money(trail - tr.avg)} a share. I'll ping you to sell if it drops there.` });
    }
  } else if (tr.exitP && (tr.nag ?? 0) < STILL_IN_MAX && p <= tr.exitP - ((tr.nag ?? 0) + 1) * r) {
    tr.nag = Math.min(STILL_IN_MAX, Math.floor((tr.exitP - p) / r + 1e-9));
    const lossR = (tr.avg - p) / r;
    out.push({ ...base, stop: tr.exitP, kind: "still_in", priority: 5, tags: ["rotating_light"], title: `SELL ${tr.t}: still falling after my SELL ping`,
      body: `${tr.t} ${money(p)} is ${money(tr.exitP - p)} a share below my ${money(tr.exitP)} SELL ping, and you still hold it. You're ${move(p)} from your ${money(tr.avg)} entry${lossR > 0 ? `: a ${fmtR(lossR)}R loss on a trade planned to risk 1R` : ""}. Sell now; the stop is how a small loss stays small.` });
  }
  const ph = o.phase || "open", postEnd = o.postEnd ?? closeMins + 240, lim = sellLimit(x.bid, p);
  if (ph === "pre" || ph === "post") for (const w of out) {
    if (w.kind === "stop" || w.kind === "be_exit" || w.kind === "still_in") { w.title = `SELL ${tr.t} now: limit at ${px(lim)}`; w.body += ` Extended hours: market and stop orders don't run now, so sell with a limit at ${px(lim)}${x.bid ? `, just under the ${px(x.bid)} bid` : ""}.`; }
    else if (w.kind === "target") w.body += ` Extended hours: sell with a limit at ${px(lim)}, not a market order.`;
    else if (w.kind === "breakeven") w.body += " Stop orders don't run in extended hours: my SELL ping is your stop.";
  }
  if (ph === "night") for (const w of out) {
    if (w.kind === "stop" || w.kind === "be_exit" || w.kind === "still_in") { w.title = `SELL ${tr.t} now: limit at ${px(lim)}`; w.body += ` Overnight (24 Hour Market): only limit orders for whole shares run now, so sell with a limit at ${px(lim)}${x.bid ? `, just under the ${px(x.bid)} bid` : ""}.`; }
    else if (w.kind === "target") w.body += ` Overnight: sell with a limit at ${px(lim)} (whole shares), not a market order.`;
    else if (w.kind === "breakeven") w.body += " Stop orders don't run overnight: my SELL ping is your stop.";
  }
  // v17: a trade carried from the overnight session gets the same 8:30 "place your stop order now" ping as a pre-market trade
  if (ph === "open" && (tr.xh === "pre" || tr.xh === "night") && !tr.stopTold && !tr.done) {
    tr.stopTold = true;
    out.push({ ...base, kind: "real_stop", priority: 4, tags: ["shield"], title: `${tr.t}: place your stop order now`, body: `Regular hours started: you can now place a real stop order at ${px(trail)}.` });
  }
  if (ph === "open" && !tr.closeWarned && mins >= closeMins - 15) {
    tr.closeWarned = true;
    out.push({ ...base, kind: "closeout", priority: 4, tags: ["alarm_clock"], title: `${tr.t}: regular hours end in 15 minutes`,
      body: `Sell ${tr.t} before ${clock(closeMins)}, or if you hold into after-hours, your stop order stops working at ${clock(closeMins).replace(/ [AP]M$/, "")} and my SELL ping is your stop until ${clock(postEnd)}. ${tr.t} is ${money(p)}, ${move(p)} from your ${money(tr.avg)} entry.` });
  }
  if (ph === "post" && !tr.postWarned && mins >= postEnd - 15) {
    tr.postWarned = true;
    out.push({ ...base, kind: "closeout", priority: 5, tags: ["alarm_clock"], title: `Sell ${tr.t}: after-hours ends in 15 minutes`,
      body: `Sell ${tr.t} now with a limit at ${px(lim)}. Day trades shouldn't ride overnight. ${tr.t} is ${money(p)}, ${move(p)} from your ${money(tr.avg)} entry.` });
  }
  return out;
}

// A position seen for the first time (Lab v13): one tracking ping, unless it is already through its stop (or trail), in which case
// the SELL ping goes out alone. PDC on Nov 27 got "Tracking your trade" and "SELL: stop hit" in the same minute.
export function openTradePings(tr: Trade, x: Row | undefined, mins: number, closeMins: number, o: XhOpts = {}): Ping[] {
  const w = dayTradeSignals(tr, x, mins, closeMins, o);
  if (w.some((z) => z.kind === "stop" || z.kind === "be_exit")) return w;
  return [trackingPing(tr), ...w];
}

// ---------- quotes (the 15-second checks) ----------
export function quoteRows(res: any, atr: Record<string, number> = {}): Row[] {
  const list = res?.data?.results || res?.results || [];
  const out: Row[] = [];
  for (const it of Array.isArray(list) ? list : []) {
    const q = it?.quote || it;
    const t = String(q?.symbol || "").toUpperCase();
    if (!t) continue;
    const reg = num(q.last_trade_price), ext = num(q.last_non_reg_trade_price);
    const tr = Date.parse(q.venue_last_trade_time || "") || 0, te = Date.parse(q.venue_last_non_reg_trade_time || "") || 0;
    const p = ext !== null && te > tr ? ext : reg;
    const prev = num(q.adjusted_previous_close);
    // v17: rc = the regular session's last trade (the regular close in extended hours and overnight), ask and the time of p
    out.push({ t, name: "", p, chg: p && prev ? p / prev - 1 : null, rv: null, vwap: null, hi: null, lo: null, spr: null, atr: atr[t] ?? null, pl: null, status: q.state && q.state !== "active" ? String(q.state) : null, bid: num(q.bid_price) || null,
      rc: reg, ask: num(q.ask_price) || null, lastAt: (ext !== null && te > tr ? te : tr) || null });
  }
  return out;
}

// ---------- news (headlines from public RSS feeds) ----------
export type NewsItem = { title: string; desc: string; at: number | null; src: string };
export type News = { catalyst: string | null; src: string | null; ageMin: number | null; dilution: string | null; deal: string | null };
function decode(s: string) {
  return s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&amp;/g, "&")
    .replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
}
function tag(block: string, name: string) { const m = block.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, "i")); return m ? decode(m[1]) : ""; }
export function parseRss(xml: string, feed: string): NewsItem[] {
  const out: NewsItem[] = [];
  for (const m of xml.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const b = m[1];
    let title = tag(b, "title"), src = tag(b, "source") || feed;
    const dash = title.lastIndexOf(" - ");
    if (feed === "Google News" && dash > 20) { if (!tag(b, "source")) src = title.slice(dash + 3); title = title.slice(0, dash); }
    const at = Date.parse(tag(b, "pubDate"));
    if (title || tag(b, "description")) out.push({ title, desc: tag(b, "description").slice(0, 600), at: isFinite(at) ? at : null, src });
  }
  return out;
}
const CATALYST = /\b(announc\w*|reports?|reported|results?|revenue|earnings|guidance|fda|approv\w*|clearance|trial|data|contract|award\w*|orders?|partner\w*|agreement|acquisi\w*|acquires?|merger|buyout|deal|licens\w*|patent|launch\w*|upgrade\w*|raises?|record|wins?|selected|grant\w*|soars?|surges?|jumps?)\b/i;
// Buyouts pin the target's price near the deal price, so they are never momentum trades.
const DEAL = /\b(to acquire|acquisition of|acquired by|to be acquired|agrees? to be acquired|buyout|take[- ]private|go(?:ing)?[- ]private|merger agreement|definitive (?:merger )?agreement|per share in cash|all[- ]cash (?:deal|transaction|offer)|tender offer)\b/i;
const DILUTION = /\b(public offering|registered direct|private placement|pricing of|priced at|warrants?|at-the-market|ATM program|shelf registration|dilut\w*|reverse (stock )?split|S-1|S-3|424B\d?)\b/i;
export function classifyNews(items: NewsItem[], t: string, name: string, now: number): News {
  const word = (name || "").split(/[\s,.]+/).find((w) => w.length >= 4 && !/^(the|inc|corp|holdings|group|company|technologies)$/i.test(w));
  const tickerRe = new RegExp(`\\b${t.replace(/[^A-Z0-9.]/gi, "")}\\b`);
  const rel = items.filter((i) => tickerRe.test(i.title + " " + i.desc) || (word ? new RegExp(`\\b${word.replace(/[^\w]/g, "")}\\b`, "i").test(i.title) : false))
    .sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  const age = (i: NewsItem) => (i.at ? (now - i.at) / 60000 : null);
  const fresh = rel.filter((i) => i.at !== null && now - i.at <= 36 * 3600000 && now - i.at >= -3600000);
  const dil = rel.find((i) => i.at !== null && now - i.at <= 72 * 3600000 && DILUTION.test(i.title + " " + i.desc));
  const cat = fresh.find((i) => !DILUTION.test(i.title) && CATALYST.test(i.title + " " + i.desc)) || null;
  const deal = rel.find((i) => i.at !== null && now - i.at <= 72 * 3600000 && DEAL.test(i.title)) || null;
  const short = (s: string) => (s.length > 110 ? s.slice(0, 107).replace(/\s+\S*$/, "") + "…" : s);
  return { catalyst: cat ? `"${short(cat.title || cat.desc)}"` : null, src: cat ? cat.src : null, ageMin: cat ? age(cat) : null, dilution: dil ? short(dil.title || dil.desc) : null, deal: deal ? short(deal.title) : null };
}

// ---------- replay: rerun the runner rules on a past day's 1-minute bars (for the nightly Lab) ----------
// Bar-level, conservative: inside a bar the low is assumed to come before the high, so stops hit first.
export type Bar = { at: number; o: number; h: number; l: number; c: number; v: number; s: string };
export function barsFrom(res: any): Record<string, Bar[]> {
  const list = res?.data?.results || res?.results || [];
  const out: Record<string, Bar[]> = {};
  for (const r of Array.isArray(list) ? list : []) {
    const t = String(r?.symbol || "").toUpperCase();
    if (!t) continue;
    out[t] = (Array.isArray(r.bars) ? r.bars : []).filter((b: any) => !b.interpolated)
      .map((b: any) => ({ at: Date.parse(b.begins_at), o: +b.open_price, h: +b.high_price, l: +b.low_price, c: +b.close_price, v: +b.volume || 0, s: String(b.session || "") }))
      .filter((b: Bar) => isFinite(b.at) && b.h > 0);
  }
  return out;
}
// Central-time minutes for a day's bars from one offset (fast: no date formatting per bar; no DST change during market hours).
function dayClock(bars: Bar[]) {
  if (!bars.length) return (_at: number) => 0;
  const u0 = new Date(bars[0].at), off = ctNow(u0).mins - (u0.getUTCHours() * 60 + u0.getUTCMinutes());
  return (at: number) => { const u = new Date(at); return (((u.getUTCHours() * 60 + u.getUTCMinutes() + off) % 1440) + 1440) % 1440; };
}
const hmOf = (mins: number) => { const h = Math.floor(mins / 60) % 24, m = mins % 60; return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`; };
export function replaySummary(bars: Bar[], prev: number) {
  const pre = bars.filter((b) => b.s === "pre"), reg = bars.filter((b) => b.s === "reg"), mm = dayClock(bars), ctHm = (at: number) => hmOf(mm(at));
  let pmHi = 0, pmHiAt = "", pmVol = 0, hod = 0, hodAt = "", hodIdx = -1, cum = 0;
  for (const b of pre) { pmVol += b.v; if (b.h > pmHi) { pmHi = b.h; pmHiAt = ctHm(b.at); } }
  reg.forEach((b, i) => { if (b.h > hod) { hod = b.h; hodAt = ctHm(b.at); hodIdx = i; } });
  const crosses: Record<string, { at: string; p: number; vol: number }> = {};
  for (const b of bars) {
    cum += b.v;
    for (const k of [10, 20, 30, 50, 100]) { const lvl = prev * (1 + k / 100); if (!crosses[k] && b.h >= lvl) crosses[k] = { at: ctHm(b.at), p: rnd(lvl), vol: cum }; }
  }
  return { prev, pmHi: pmHi || null, pmHiAt: pmHiAt || null, pmVol, open: reg.length ? reg[0].o : null, hod: hod || null, hodAt: hodAt || null,
    close: reg.length ? reg[reg.length - 1].c : null, lowAfterHod: hodIdx >= 0 ? Math.min(...reg.slice(hodIdx).map((b) => b.l)) : null, regVol: reg.reduce((a, b) => a + b.v, 0), crosses };
}
export type SimResult = { filled: boolean; reason?: string; detectAt?: string; detectP?: number; kind?: string; entry?: number; stop?: number; fillAt?: string; fillP?: number; exitAt?: string; exitP?: number; exitWhy?: string; r?: number; pct?: number; partial?: boolean };
// Exit and re-entry options for the Lab's A/B replays (Lab v11). The defaults are the live runner rules (RUNNER_EXIT) and one trade.
export type ExitOpts = RunnerExit & { trades: number; rearm: number };
export const EXIT_DEFAULTS: ExitOpts = { ...RUNNER_EXIT, trades: 1, rearm: 90 };
// The trades the live rules would have produced: qualify (runnerQualifies) from 8:35 to 30 minutes before the close,
// arm the runner setup (runnerCheck; breakouts wait up to 90 minutes for a fill, die at the stop), then manage it like
// dayTradeSignals (stop, breakeven at +be R, half off at +part R with the rest kept at +keep R or better, trail trailAtr ATR
// under the high from +trailFrom R, out 15 minutes before the close). With trades > 1 the same ticker can be armed again
// `rearm` minutes after the last filled setup was armed (the live scanner skips a ticker for 90 minutes after a ping).
// The ATR is estimated from 1-minute true ranges x 2.24 (about a 5-minute ATR). Always returns at least one result.
export function replayTrades(bars: Bar[], prev: number, info: { float: number | null; avgVol: number | null }, o: RunnerOpts = RUNNER_DEFAULTS, closeMins = 900, xo: Partial<ExitOpts> = {}): SimResult[] {
  const xp: ExitOpts = { ...EXIT_DEFAULTS, ...xo }, mm = dayClock(bars), ctHm = (at: number) => hmOf(mm(at));
  const maxTrades = Math.max(1, Math.min(5, Math.round(xp.trades)));
  let cumV = 0, pv = 0, hod = 0, lastArm = -1e9, prevC: number | null = null, blockTo = -1e9;
  let detectAt: string | undefined, detectP: number | undefined;
  const trs: number[] = [], recent: { m: number; v: number }[] = [], out: SimResult[] = [];
  let pending: { kind: string; entry: number; stop: number; m: number } | null = null;
  let tr: { kind: string; entry: number; stop: number; r: number; hi: number; trail: number; partial: boolean; fillAt: string; fillP: number; m: number } | null = null;
  // Records the open trade's exit; true when no more trades are allowed.
  const close = (b: Bar, exitP: number, exitWhy: string): boolean => {
    const t = tr!, rr = (exitP - t.entry) / t.r, r = t.partial ? 0.5 * xp.part + 0.5 * rr : rr;
    out.push({ filled: true, detectAt, detectP, kind: t.kind, entry: t.entry, stop: t.stop, fillAt: t.fillAt, fillP: t.fillP, exitAt: ctHm(b.at), exitP: rnd(exitP), exitWhy, r: Math.round(r * 100) / 100, pct: Math.round(r * t.r / t.entry * 1000) / 10, partial: t.partial });
    blockTo = t.m + xp.rearm; tr = null;
    return out.length >= maxTrades;
  };
  for (const b of bars) {
    const m = mm(b.at);
    cumV += b.v; pv += b.v * (b.h + b.l + b.c) / 3;
    trs.push(prevC === null ? b.h - b.l : Math.max(b.h - b.l, Math.abs(b.h - prevC), Math.abs(b.l - prevC))); if (trs.length > 14) trs.shift();
    prevC = b.c;
    recent.push({ m, v: b.v }); while (recent.length && recent[0].m <= m - 15) recent.shift();
    if (b.s !== "reg") continue;
    const atr = Math.max(trs.reduce((a, q) => a + q, 0) / trs.length * 2.24, b.c * 0.004);
    hod = Math.max(hod, b.h);
    if (tr) {
      const lvl = Math.max(tr.stop, tr.trail);
      if (b.l <= lvl) { if (close(b, Math.min(lvl, b.o), lvl > tr.stop + 1e-9 ? "trail" : "stop")) return out; continue; }
      tr.hi = Math.max(tr.hi, b.h);
      if (!tr.partial && tr.hi >= tr.entry + xp.part * tr.r) tr.partial = true;
      let t = tr.trail;
      if (tr.hi >= tr.entry + xp.be * tr.r) t = Math.max(t, tr.entry);
      if (tr.partial) t = Math.max(t, tr.entry + xp.keep * tr.r);
      if (tr.hi >= tr.entry + xp.trailFrom * tr.r) t = Math.max(t, tr.hi - xp.trailAtr * atr);
      tr.trail = t;
      if (m >= closeMins - 15) { close(b, b.c, "close"); return out; }
      continue;
    }
    if (pending) {
      if (b.l <= pending.stop || m - pending.m > 90) pending = null;
      else if (b.h >= pending.entry) {
        const fillP = Math.max(pending.entry, b.o);
        tr = { kind: pending.kind, entry: fillP, stop: pending.stop, r: fillP - pending.stop, hi: Math.max(fillP, b.c), trail: pending.stop, partial: false, fillAt: ctHm(b.at), fillP, m: pending.m };
        pending = null;
        continue;
      }
    }
    if (pending || m < 515 || m >= closeMins - 30) continue;
    // Lab v13: only what the live runner scan can see (price inside minPrice-maxPrice, float at most 20M; an unknown float passes).
    if (b.c < o.minPrice || b.c > o.maxPrice || (info.float !== null && info.float > RUNNER_MAX_FLOAT)) continue;
    const vwap = cumV ? pv / cumV : b.c;
    const x: Row = { t: "SIM", name: "", p: b.c, chg: b.c / prev - 1, rv: info.avgVol ? cumV / info.avgVol : null, vwap, hi: hod, lo: null, spr: 0, atr, pl: null,
      float: info.float, vol: cumV, vol15: recent.reduce((a, r) => a + r.v, 0), avgVol: info.avgVol, status: "Regular" };
    if (!runnerQualifies(x, o).ok) continue;
    if (detectAt === undefined) { detectAt = ctHm(b.at); detectP = b.c; }
    if (m - lastArm < 2 || m < blockTo) continue;
    const c = runnerCheck(x, 5, 1e9, o);
    if (!c.s) continue;
    lastArm = m;
    if (c.s.kind === "breakout") pending = { kind: "breakout", entry: c.s.entry, stop: c.s.stop, m };
    else tr = { kind: "pullback", entry: c.s.entry, stop: c.s.stop, r: c.s.entry - c.s.stop, hi: c.s.entry, trail: c.s.stop, partial: false, fillAt: ctHm(b.at), fillP: c.s.entry, m };
  }
  if (tr && bars.length) close(bars[bars.length - 1], bars[bars.length - 1].c, "end of data");
  if (!out.length) out.push({ filled: false, reason: detectAt ? "setup never filled" : "never qualified", detectAt, detectP });
  return out;
}
// The first trade only (what /replay has always reported as `sim`).
export function replaySim(bars: Bar[], prev: number, info: { float: number | null; avgVol: number | null }, o: RunnerOpts = RUNNER_DEFAULTS, closeMins = 900, xo: Partial<ExitOpts> = {}): SimResult {
  return replayTrades(bars, prev, info, o, closeMins, { ...xo, trades: 1 })[0];
}
// One summary line per rule variant: trades, wins (> +0.05R), losses (< -0.05R), total and average R, and the worst trade.
export function replayAgg(sims: SimResult[][]) {
  const rs = sims.flat().filter((s) => s.filled && typeof s.r === "number").map((s) => s.r as number);
  const total = rs.reduce((a, b) => a + b, 0);
  return { trades: rs.length, wins: rs.filter((r) => r > 0.05).length, losses: rs.filter((r) => r < -0.05).length, totalR: Math.round(total * 100) / 100,
    avgR: rs.length ? Math.round(total / rs.length * 100) / 100 : null, worst: rs.length ? Math.min(...rs) : null };
}
// ---------- grading pings (Lab v13): each setup ping scored on the day's 1-minute bars, as if he took it exactly as pinged ----------
// Breakouts fill when a bar trades through the entry within 90 minutes of the ping (not in the last 20 minutes) and die if the stop
// trades first; pullbacks fill at the ping's entry. Then the live exits: the stop, breakeven at +1R (runners +be R), half off at the
// target (runners at +part R, the rest kept at +keep R; standard setups lock +1R), a trail under the high (standard 2 ATR from +1.5R,
// runners trailAtr from +trailFrom R), out 15 minutes before the close. Conservative inside a bar: the low comes before the high.
export type PingGrade = { outcome: "win" | "loss" | "scratch" | "no_fill" | "no_data"; r: number | null; why: string; fillAt?: string; fillP?: number; exitAt?: string; exitP?: number; mfeR?: number; partial?: boolean };
export type PingToGrade = { kind: string; entry: number; stop: number; target: number | null; at: number; runner: boolean };
export function gradePing(bars: Bar[], g: PingToGrade, closeMins = 900, xo: Partial<ExitOpts> = {}): PingGrade {
  if (!bars.some((b) => b.s === "reg")) return { outcome: "no_data", r: null, why: "no bars" };
  if (!(g.entry > g.stop)) return { outcome: "no_data", r: null, why: "bad levels" };
  const xp: ExitOpts = { ...EXIT_DEFAULTS, ...xo }, mm = dayClock(bars), ctHm = (at: number) => hmOf(mm(at)), pingM = mm(g.at);
  const be = g.runner ? xp.be : 1, from = g.runner ? xp.trailFrom : 1.5, trailAtr = g.runner ? xp.trailAtr : 2;
  const start = Math.floor(g.at / 60000) * 60000 + 60000; // the first full minute after the ping
  const trs: number[] = [];
  let prevC: number | null = null, tr: { entry: number; r: number; hi: number; trail: number; partial: boolean; fillAt: string; fillP: number } | null = null;
  const done = (b: Bar, exitP: number, why: string): PingGrade => {
    const t = tr!, rr = (exitP - t.entry) / t.r, half = g.runner ? xp.part : g.target !== null ? (g.target - t.entry) / t.r : 0;
    const r = Math.round((t.partial ? 0.5 * half + 0.5 * rr : rr) * 100) / 100;
    return { outcome: r > 0.05 ? "win" : r < -0.05 ? "loss" : "scratch", r, why, fillAt: t.fillAt, fillP: rnd(t.fillP), exitAt: ctHm(b.at), exitP: rnd(exitP), mfeR: Math.round((t.hi - t.entry) / t.r * 100) / 100, partial: t.partial };
  };
  for (const b of bars) {
    trs.push(prevC === null ? b.h - b.l : Math.max(b.h - b.l, Math.abs(b.h - prevC), Math.abs(b.l - prevC))); if (trs.length > 14) trs.shift();
    prevC = b.c;
    if (b.s !== "reg" || b.at < start) continue;
    const m = mm(b.at), atr = Math.max(trs.reduce((a, q) => a + q, 0) / trs.length * 2.24, b.c * (g.runner ? 0.004 : 0.002));
    if (!tr) {
      if (g.kind === "breakout") {
        if (m - pingM > 90 || m >= closeMins - 20) return { outcome: "no_fill", r: null, why: "never broke out in time" };
        if (b.l <= g.stop) return { outcome: "no_fill", r: null, why: "hit the stop before breaking out" };
        if (b.h < g.entry) continue;
        const fillP = Math.max(g.entry, b.o);
        tr = { entry: fillP, r: fillP - g.stop, hi: Math.max(fillP, b.c), trail: g.stop, partial: false, fillAt: ctHm(b.at), fillP };
        continue;
      }
      tr = { entry: g.entry, r: g.entry - g.stop, hi: g.entry, trail: g.stop, partial: false, fillAt: ctHm(g.at), fillP: g.entry };
    }
    const lvl = Math.max(g.stop, tr.trail);
    if (b.l <= lvl) return done(b, Math.min(lvl, b.o), lvl > g.stop + 1e-9 ? "trail" : "stop");
    tr.hi = Math.max(tr.hi, b.h);
    if (!tr.partial && (g.runner ? tr.hi >= tr.entry + xp.part * tr.r : g.target !== null && g.target > tr.entry && tr.hi >= g.target)) tr.partial = true;
    let t = tr.trail;
    if (tr.hi >= tr.entry + be * tr.r) t = Math.max(t, tr.entry);
    if (tr.partial) t = Math.max(t, tr.entry + (g.runner ? xp.keep : 1) * tr.r);
    if (tr.hi >= tr.entry + from * tr.r) t = Math.max(t, tr.hi - trailAtr * atr);
    tr.trail = t;
    if (m >= closeMins - 15) return done(b, b.c, "close");
  }
  if (tr) return done(bars[bars.length - 1], bars[bars.length - 1].c, "end of data");
  return { outcome: "no_fill", r: null, why: "never broke out" };
}

// /replay?v=be:1.5,trailAtr:4~pbStop:1.5 → rule variants tried on top of the base rules, same tickers and day (at most 6).
// Entry keys: RunnerOpts plus pbStop/boStop/boMaxChg. Exit keys: ExitOpts. Unknown keys and non-numbers are ignored.
export function parseVariants(spec: string | null, max = 6): { name: string; ro: Partial<RunnerOpts>; xo: Partial<ExitOpts> }[] {
  if (!spec) return [];
  const rk = new Set([...Object.keys(RUNNER_DEFAULTS), "pbStop", "boStop", "boMaxChg"]), xk = new Set(Object.keys(EXIT_DEFAULTS));
  return spec.split("~").map((s) => s.trim()).filter(Boolean).slice(0, max).map((name) => {
    const ro: Record<string, number> = {}, xo: Record<string, number> = {};
    for (const kv of name.split(",")) {
      const [k, v] = kv.split(":").map((s) => s.trim()), n = num(v);
      if (!k || n === null) continue;
      if (rk.has(k)) ro[k] = n; else if (xk.has(k)) xo[k] = n;
    }
    return { name, ro: ro as Partial<RunnerOpts>, xo: xo as Partial<ExitOpts> };
  });
}

// ---------- clock ----------
let CT_FMT: Intl.DateTimeFormat | null = null;
export function ctNow(d = new Date()) {
  const f = CT_FMT ??= new Intl.DateTimeFormat("en-US", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hour12: false });
  const o: Record<string, string> = {};
  for (const part of f.formatToParts(d)) o[part.type] = part.value;
  const h = parseInt(o.hour, 10) % 24, m = parseInt(o.minute, 10);
  return { date: `${o.year}-${o.month}-${o.day}`, wd: o.weekday, mins: h * 60 + m, hm: `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}` };
}
// v17 (Dec 8 2026, 24/5): Robinhood's 24 Hour Market runs an overnight session 7:00 PM-3:00 AM CT, Sunday night through Thursday night,
// for the stocks on its 24 Hour Market list only, and never into a market holiday; 3:00-6:00 AM is pre-market for those stocks only.
// The scanner's night is both windows, and it belongs to the trading day that follows (Robinhood and the exchanges date overnight
// trades that way), so the night's state, signals, candidates and bursts carry that trading date.
export function addDays(date: string, n: number): string { return new Date(Date.parse(date + "T12:00:00Z") + n * 86400000).toISOString().slice(0, 10); }
export function weekdayOf(date: string): number { return new Date(Date.parse(date + "T12:00:00Z")).getUTCDay(); }
export function isTradingDay(date: string): boolean { const w = weekdayOf(date); return w >= 1 && w <= 5 && !HOLIDAYS.includes(date); }
export const NIGHT_START = 1140, NIGHT_END = 180; // 7:00 PM and 3:00 AM CT
export type NightPhase = "overnight" | "early24";
export function nightOf(c: { date: string; mins: number }): { date: string; phase: NightPhase } | null {
  if (c.mins >= NIGHT_START) { const t = addDays(c.date, 1); return isTradingDay(t) ? { date: t, phase: "overnight" } : null; }
  if (c.mins < NIGHT_END) return isTradingDay(c.date) ? { date: c.date, phase: "overnight" } : null;
  if (c.mins < 360) return isTradingDay(c.date) ? { date: c.date, phase: "early24" } : null;
  return null;
}
// Times in minutes after midnight Central (v14, every hour Robinhood trades): early watch 3:00-6:00 AM (silent), pre-market 6:00-8:30
// (Robinhood's pre-market opens at 7:00 ET), regular session 8:30-3:00 (12:00 on early-close days), after-hours from the close
// for 4 hours (to 7:00 PM CT, 8:00 PM ET; 4:00 PM on early-close days). Weekends and holidays are closed all day.
// v17: overnight = the 24 Hour Market's overnight session (nightOf); night = the trading date a night run belongs to (also set 3:00-6:00 AM).
// The day-session fields (open, pre, early, post, close, postEnd) are unchanged.
export function session(d = new Date()) {
  const c = ctNow(d);
  const close = EARLY.includes(c.date) ? 720 : 900, postEnd = close + 240, m = c.mins;
  const nt = nightOf(c), overnight = nt?.phase === "overnight", night = nt?.date ?? null;
  if (c.wd === "Sat" || c.wd === "Sun" || HOLIDAYS.includes(c.date)) return { open: false, pre: false, early: false, post: false, overnight, night, close, postEnd, c };
  return { open: m >= 510 && m < close, pre: m >= 360 && m < 510, early: m >= 180 && m < 360, post: m >= close && m < postEnd, overnight, night, close, postEnd, c };
}

// ---------- extended hours (v14, Nov 29 2026) ----------
// Robinhood trades 7:00 AM-8:00 PM ET: pre-market 6:00-8:30 AM CT and after-hours from the close to 7:00 PM CT. In those hours it
// takes limit orders only and stop orders wait for the next regular open, so the scanner's SELL ping is the stop.
// His rule (chat, Nov 29): extended-hours trades risk half his normal runner risk (xhRiskMult 0.5). Nov 27: POM ran $4.33 to $7.39
// at 6:09-6:11 AM, before the old 7:00 pre-market watch; AEHL doubled at 12:25 PM in after-hours, after the noon close.
export type Phase = "early" | "pre" | "open" | "post" | "closed";
export function phaseOf(s: { open: boolean; pre: boolean; early?: boolean; post?: boolean }): Phase { return s.open ? "open" : s.pre ? "pre" : s.post ? "post" : s.early ? "early" : "closed"; }
// Which minutes the /scan cron does work: early watch every 5 minutes; pre-market and after-hours every minute while he holds
// a day trade (holding = dayTradeHeld, v14.1), pre-market alerts every minute from pmFrom to 8:15, after-hours alerts every 2 minutes
// to 30 minutes before the end, otherwise every 5 minutes (to notice new positions).
export function scanDue(s: { open: boolean; pre: boolean; early?: boolean; post?: boolean; close: number; c: { mins: number } }, o: { earlyWatch: boolean; pmAlerts: boolean; pmFrom: number; ahAlerts: boolean }, holding: boolean): boolean {
  const m = s.c.mins;
  if (s.open) return true;
  if (s.early) return o.earlyWatch && m % 5 === 0;
  if (s.pre) return holding || m % 5 === 0 || (o.pmAlerts && m >= o.pmFrom && m < 495);
  if (s.post) return holding || m % 5 === 0 || (o.ahAlerts && m < s.close + 210 && (m - s.close) % 2 === 0);
  return false;
}
// Hourly candles since 4:00 AM ET (3:00 AM CT), for "shares traded since 4 AM ET", counting the hour in progress: 4 from 6:00 to
// 6:59, 6 at 8:20. v14.1: v14's ceil() gave 3 at 6:00 sharp and dropped the 3:00 AM CT candle from the open ping.
export function pmHours(mins: number) { return Math.min(Math.max(Math.floor((mins - 180) / 60) + 1, 1), 6); }
export function tickOf(p: number) { return p < 1 ? 0.001 : 0.01; }
const tk = (n: number) => Math.round(n * 1000) / 1000;
export function tickUp(p: number) { const t = tickOf(p); return tk(Math.ceil(p / t - 1e-6) * t); }
export function tickDown(p: number) { const t = tickOf(p); return tk(Math.floor(p / t + 1e-6) * t); }
export function px(v: number | null | undefined) { return v !== null && v !== undefined && isFinite(v) && v < 1 ? money(v, 3) : money(v); }
// A sell limit three ticks under the bid (the last trade when there is no bid): marketable, but never a market order.
export function sellLimit(bid: number | null | undefined, p: number) { const b = bid && bid > 0 ? bid : p; return Math.max(tickOf(b), tickDown(b - 3 * tickOf(b))); }

// ---------- the account (v14 Paper fix) ----------
// Paper mode only when the account itself is under $10. v13 went by buying power, so a $316 account whose cash was still in PDC
// (AEHL 10:20 Nov 27, graded +3.05R, three minutes after the PDC sale) got "Paper ... $50".
export type Acct = { value?: number | null; bp?: number | null };
export function isPaper(a: Acct | null | undefined) { return (a?.value ?? a?.bp ?? 0) < 10; }
// v14.1: every stored account read carries the held set it was made with, so freshAcct reuses a read under 60 seconds old.
export function heldKey(held: Iterable<string>) { return [...new Set(held)].sort().join(","); }
export function acctFresh(a: (Acct & { at?: number; held?: string }) | null | undefined, held: Iterable<string>, now: number) { return !!a && now - (a.at ?? 0) <= 60000 && a.held === heldKey(held); }
// v14.1: his account number (ledger.kv 'rh_account') is masked out of anything logged or returned.
export function redact(s: string, secret: string) { return secret ? s.split(secret).join("[account]") : s; }
export type Tied = { t: string; p: number | null; avg: number | null };
export function cashLine(z: Tied) {
  const chg = z.p && z.avg ? (z.p / z.avg - 1) * 100 : null;
  const now = z.p ? `now ${px(z.p)}${chg !== null ? `, ${chg >= 0 ? "+" : "-"}${Math.abs(chg).toFixed(1)}% from your entry` : ""}` : "";
  return `Your cash is in ${z.t}${now ? ` (${now})` : ""}: sell ${z.t} first if you'd rather have this one.`;
}
// The biggest position (by value) is where the cash is.
export function tiedOf(held: { t: string; qty: number; avg: number | null }[], prices: Record<string, number | null | undefined>): Tied | null {
  let best: Tied | null = null, bv = -1;
  for (const h of held) { const p = prices[h.t] ?? null, v = h.qty * (p ?? h.avg ?? 0); if (v > bv) { bv = v; best = { t: h.t, p, avg: h.avg }; } }
  return best;
}
// Setups are sized from unleveraged buying power (his no-margin rule). When that cash is tied up in a position and can't cover the
// normal plan, the plan is sized on the account's total value and the ping says which position holds the cash.
export function sizeFor<T extends Setup>(s: T, a: Acct, tied: Tied | null, r: Risk = DEFAULT_RISK): { s: T; paper: boolean } {
  const paper = isPaper(a), bp = a.bp ?? 0, value = a.value ?? bp;
  const sz = sizing(s.grade, paper ? 100 : bp, r), base = { ...resize(s, sz.risk, sz.cap), tied: null };
  if (paper || !tied || !(value > bp)) return { s: base, paper };
  const fz = sizing(s.grade, value, r), full = resize(s, fz.risk, fz.cap);
  return full.dollars > bp + 0.005 ? { s: { ...full, tied }, paper } : { s: base, paper };
}

// ---------- the extended-hours trade plan ----------
// Buy limit at the price rounded up to the tick, "no higher". Stop at the 15-minute low, clamped to 5-15% under the entry.
// Shares = floor(equity x runnerRiskPct x xhRiskMult / (entry - stop)), capped at runnerMaxPosPct of equity and by buying power;
// when buying power can't cover it because the cash is in a position, the size stays and the ping says to sell that first.
export type XhPlan = { t: string; phase: "pre" | "post" | "night"; entry: number; stop: number; target: number; shares: number; dollars: number; riskUsd: number; tied: Tied | null; paper: boolean; short: boolean };
export function xhPlan(x: Row, phase: "pre" | "post" | "night", a: Acct, tied: Tied | null, r: Risk = DEFAULT_RISK, mult = 0.5): XhPlan | null {
  if (!x.p || !(x.p > 0)) return null;
  const paper = isPaper(a), equity = paper ? 100 : (a.value ?? a.bp ?? 0), bp = paper ? 100 : (a.bp ?? 0);
  const entry = tickUp(x.p);
  let stop = Math.min(Math.max(x.low15 && x.low15 > 0 ? x.low15 : entry * 0.95, entry * 0.85), entry * 0.95);
  stop = tickDown(stop);
  if (stop < entry * 0.85 - 1e-9) stop = tickUp(entry * 0.85);
  const rps = entry - stop;
  if (!(rps > 0)) return null;
  let sh = Math.floor(equity * r.runnerRiskPct * mult / rps + 1e-9);
  const cap = r.runnerMaxPosPct * equity;
  if (sh * entry > cap) sh = Math.floor(cap / entry + 1e-9);
  let tiedOut: Tied | null = null, short = false;
  if (sh * entry > bp + 0.005) { if (tied && !paper) tiedOut = tied; else { sh = Math.floor(bp / entry + 1e-9); short = true; } }
  sh = Math.max(0, sh);
  return { t: x.t, phase, entry, stop, target: rnd(entry + 3 * rps), shares: sh, dollars: sh * entry, riskUsd: sh * rps, tied: tiedOut, paper, short };
}
export function xhPlanText(pl: XhPlan, close = 900, mult = 0.5) {
  const when = pl.phase === "pre" ? "before 8:30 AM" : pl.phase === "night" ? "overnight or before 8:30 AM" : `after ${clock(close)}`;
  const half = Math.abs(mult - 0.5) < 1e-9 ? "half your normal risk" : `${Math.round(mult * 100)}% of your normal risk`;
  const usd = (v: number) => money(v, Math.abs(v) < 10 ? 2 : 0);
  // v14.1: a 0-share plan says why: buying power, or half-risk sizing under one share (that case used to blame buying power too).
  const size = pl.shares >= 1 ? `${pl.shares} shares (${usd(pl.dollars)}) at ${half}${pl.short ? ", capped by your buying power" : ""}: you'd lose about ${usd(pl.riskUsd)} if the stop hits.`
    : pl.short ? "Your buying power can't cover a share right now." : `Sizing at ${half} allows less than one share here (the stop is ${px(pl.entry - pl.stop)} a share away), so there's no trade at your size.`;
  return `Plan (limit orders only${pl.phase === "night" ? ", whole shares" : ""}): buy with a limit at ${px(pl.entry)}, no higher. Stop ${px(pl.stop)}: Robinhood won't run a stop order ${when}, so my SELL ping is your stop. ${size}${pl.tied ? " " + cashLine(pl.tied) : ""}${pl.paper ? " Paper trade only: your account is under $10." : ""}`;
}
// Saved with the day's armed setups so a fill picks up the plan's levels through planFor() (and counts toward maxBuysPerDay as usual).
export function xhArmed(pl: XhPlan, now: number): Armed {
  return { t: pl.t, kind: "limit", entry: pl.entry, stop: pl.stop, target: pl.target, at: now, state: "triggered", paper: pl.paper, mode: "xh", risk: pl.riskUsd, dollars: pl.dollars, shares: pl.shares };
}
// v14.1: a plan under one share is never armed (the ping still goes out and says why).
export function xhArmable(pl: XhPlan | null | undefined): pl is XhPlan { return !!pl && pl.shares >= 1; }
const pctTxt = (c: number | null | undefined) => ((c || 0) * 100).toFixed(0);
function newsTxt(x: Watch, none: string) {
  const news = x.catalyst ? ` News: ${x.catalyst}${x.catalystSrc ? ` (${x.catalystSrc}${x.catalystAge !== null && x.catalystAge !== undefined ? ", " + ago(x.catalystAge) : ""})` : ""}.` : x.newsChecked ? none : "";
  return news + (x.dilution ? ` Share-offering news: ${x.dilution}.` : "");
}
// ledger.seen keys that make the pre-market pings one-shot. v14.1: the open ping marks every ticker it lists as alerted (v14 marked
// only the top one, and only with a plan, so the 6:01 run alerted the rest again); the caller writes them after the pings go out.
export type Mark = [string, unknown];
export function pmKey(date: string, t: string) { return `${date}:${t}:pm_runner`; }
export function pmOpenMarks(date: string, list: Watch[]): Mark[] {
  return [[`${date}:pm:open`, { n: list.length, t: list.map((x) => x.t) }], ...list.map((x): Mark => [pmKey(date, x.t), { p: x.p, chg: x.chg, open: true }])];
}
// The PRE-MARKET OPEN ping (first run at or after 6:00 AM CT): up to 5 movers by the premarketPick ranking, and the top one's plan.
export function pmOpenPing(list: Watch[], plan: XhPlan | null, planTxt: string | null): Ping | null {
  const l = list.slice(0, 5);
  if (!l.length) return null;
  const lines = l.map((x, i) => {
    const bits = [px(x.p), `up ${pctTxt(x.chg)}%`];
    if (x.pmVol) bits.push(`${compact(x.pmVol)} shares${x.pmDv ? ` (${usdCompact(x.pmDv)})` : ""} traded since 4 AM ET`);
    if (x.float) bits.push(`${compact(x.float)}-share float`);
    return `${i + 1}) ${x.t} ${bits.join(", ")}.${newsTxt(x, " No fresh news found.")}`;
  });
  return { t: l[0].t, kind: "pm_open", priority: 4, tags: ["sunrise"], price: l[0].p, ...(plan ? { entry: plan.entry, stop: plan.stop, target: plan.target } : {}),
    title: `PRE-MARKET OPEN: ${l.map((x) => `${x.t} +${pctTxt(x.chg)}%`).join(", ")}`,
    body: `${lines.join("\n")}${planTxt ? `\nTop pick ${l[0].t}. ${planTxt}` : ""}\nPre-market is thin and fast: a fade can take 30% in minutes.`, extra: { chg: l[0].chg } };
}
// After-hours runners: the runner universe ($0.50-$30, float up to 20M, not halted, spread within 2x the regular runner limits) up
// ahAlertChg from the regular close on ahAlertDollarVol traded after hours. The move is tradeAllDay.price against price(session=
// "regular") and the volume is volumePostMarket (both checked with preview_scan Nov 29 on Friday's after-hours: AEHL +10.6%, 2.4M).
export function ahScan(o: { minPrice: number; maxPrice: number; minChg: number }) {
  return {
    filters: [
      { filter_type: "FILTER_TYPE_INSTRUMENT_TYPE", predicate: "=", values: ["STOCK"] },
      { filter_type: "FILTER_TYPE_LAST", predicate: "BETWEEN", values: [String(o.minPrice), String(o.maxPrice)] },
      { expression: 'tradeAllDay.price / price(session="regular") - 1', predicate: ">=", values: [String(o.minChg)], display_title: "AH chg" },
      { expression: "fundamental.sharesFloat", predicate: "<=", values: [String(RUNNER_MAX_FLOAT)], display_title: "Float" },
      { expression: "volumePostMarket", predicate: ">=", values: ["50000"], display_title: "AH volume" },
    ],
    columns: [{ display_name: "Spread $", expression: "quote.spread" }, { display_name: "Low 15m", expression: LOW15 }, { display_name: "High 15m", expression: HI15 }, ...HALT_COLS],
  };
}
export type AhOpts = { minPrice: number; maxPrice: number; minChg: number; minDollarVol: number; maxSpread: number; maxSpreadLow: number };
export function ahAlertPick(rows: Row[], o: AhOpts): Watch[] {
  return rows.map((x) => ({ ...x, pmRv: null, pmDv: x.ahVol && x.p ? x.ahVol * x.p : null, score: x.ahChg ?? 0 }))
    .filter((x) => !!x.p && x.p >= o.minPrice && x.p <= o.maxPrice && (x.ahChg ?? 0) >= o.minChg && (x.pmDv ?? 0) >= o.minDollarVol
      && x.float !== null && x.float !== undefined && x.float <= RUNNER_MAX_FLOAT && !halted(x) && !noCall(x.t, x.name) && freshPrice(x)
      && !(x.spr && x.spr > 0 && x.spr / (x.p as number) > 2 * ((x.p as number) < 2 ? o.maxSpreadLow : o.maxSpread)))
    .sort((a, b) => b.score - a.score);
}
export function ahAlertPing(x: Watch, close: number, plan: XhPlan | null, planTxt: string): Ping {
  const bits = [`up ${pctTxt(x.ahChg)}% since the ${clock(close)} close`];
  if (x.ahVol) bits.push(`${compact(x.ahVol)} shares${x.pmDv ? ` (${usdCompact(x.pmDv)})` : ""} traded after hours`);
  if (x.float) bits.push(`${compact(x.float)}-share float`);
  return { t: x.t, kind: "ah_runner", priority: 4, tags: ["night_with_stars", "rocket"], price: x.p, ...(plan ? { entry: plan.entry, stop: plan.stop, target: plan.target } : {}),
    title: `AFTER-HOURS RUNNER: ${x.t} +${pctTxt(x.ahChg)}% at ${px(x.p)}`,
    body: `${x.t} ${bits.join(", ")}.${newsTxt(x, " No fresh news found: be careful, this may be pure hype.")} ${planTxt} After-hours is thin and fast: a fade can take 30% in minutes.`, extra: { chg: x.chg } };
}

// ---------- v15 burst detector (Nov 29 2026; spec: ledger.files 'specs/burst-detector.md') ----------
// "It's moving NOW": a ping within a minute of a runner-universe stock exploding, in any session he can trade. A burst is up burstPct
// over the last burstWindow 1-minute candles on burstVolX times its normal volume (per candle, the burstBaseCandles before the window),
// with burstMinDollarVol traded (scanner dollars), still within 30% of the window high, and the last trade within 3% of the candle close
// (bad prints: POM's 6:02 AM spike to 37.19 on Nov 27). Calibration (5 days x 217 small caps, Nov 20-27): 26 trades, 54% winners,
// +11.7R, positive 4 of 5 days. The edge is speed: a limit anchored to the signal candle kept +11.7R where a market buy a minute late
// kept +3.4R, so the ping leads with the limit (+1% regular hours, +2% pre-market and after-hours) and he must not chase.
export type BurstSess = "pre" | "reg" | "post" | "night"; // v17: "night" only for overnight burst plans (burstPlan, gradeBurst)
export type BurstCfg = { burst: boolean; burstWindow: number; burstPct: number; burstVolX: number; burstBaseCandles: number; burstMinDollarVol: number; burstScanPct: number;
  burstScanDollarVol: number; burstMinPrice: number; burstMaxPrice: number; burstMaxFloat: number; burstNearHigh: number; burstMaxPct: number; burstLastTol: number;
  burstMaxSpread: number; burstMax: number; burstGapMin: number; burstRealertPct: number; burstNoEntryMins: number; burstPostNoEntryMins: number; burstPre: boolean;
  burstPost: boolean; burstFillMins: number; burstStopMin: number; burstStopMax: number; burstPartR: number; burstKeepR: number; burstTrailAtr: number;
  burstLimitReg: number; burstLimitExt: number; burstPerTick: number; burstHaltMins: number; burstPingPre: boolean; burstPingPost: boolean };
export const BURST_DEFAULTS: BurstCfg = { burst: true, burstWindow: 5, burstPct: 0.15, burstVolX: 10, burstBaseCandles: 30, burstMinDollarVol: 750_000, burstScanPct: 0.10,
  burstScanDollarVol: 300_000, burstMinPrice: 0.5, burstMaxPrice: 30, burstMaxFloat: RUNNER_MAX_FLOAT, burstNearHigh: 0.7, burstMaxPct: 2.0, burstLastTol: 0.03,
  burstMaxSpread: 0.02, burstMax: 8, burstGapMin: 30, burstRealertPct: 0.10, burstNoEntryMins: 20, burstPostNoEntryMins: 30, burstPre: true,
  burstPost: true, burstFillMins: 2, burstStopMin: 0.05, burstStopMax: 0.15, burstPartR: 2, burstKeepR: 0.5, burstTrailAtr: 2,
  burstLimitReg: 0.01, burstLimitExt: 0.02, burstPerTick: 3, burstHaltMins: 3, burstPingPre: false, burstPingPost: false };
// The burst keys of the merged config (ledger.kv 'config' over CFG_DEFAULTS); a value of the wrong type keeps the default.
export function burstCfgOf(cfg: Record<string, unknown> = {}): BurstCfg {
  const o: Record<string, unknown> = { ...BURST_DEFAULTS };
  for (const k of Object.keys(BURST_DEFAULTS)) {
    const v = cfg[k], d = (BURST_DEFAULTS as Record<string, unknown>)[k];
    if (typeof d === "boolean") { if (typeof v === "boolean") o[k] = v; } else { const n = num(v); if (n !== null) o[k] = n; }
  }
  return o as BurstCfg;
}
export function burstSessOf(s: { open: boolean; pre: boolean; post?: boolean }): BurstSess | null { return s.pre ? "pre" : s.open ? "reg" : s.post ? "post" : null; }
// Pre-market 6:00-8:30, regular 8:30 to the close, after-hours to 7:00 PM (4:00 PM on early-close days); null when closed.
export function burstSession(d = new Date()): BurstSess | null { return burstSessOf(session(d)); }
// Cadence (keeps Robinhood calls modest): every 15 s 8:30-9:00, every 30 s to 10:30, then every 60 s, and every 60 s in pre-market and
// after-hours. burstDue allows 3 s of timer jitter.
export function burstEvery(mins: number) { return mins >= 510 && mins < 540 ? 15 : mins >= 540 && mins < 630 ? 30 : 60; }
export function burstDue(mins: number, lastAt: number | null | undefined, now: number) { return now - (lastAt ?? 0) >= burstEvery(mins) * 1000 - 3000; }
// Whether the burst scan runs at this minute: on, a session he can trade, and after-hours only until its last burstPostNoEntryMins.
export function burstOn(o: BurstCfg, sess: BurstSess | null, mins: number, close: number) {
  if (!o.burst || !sess) return false;
  if (sess === "pre") return o.burstPre;
  if (sess === "post") return o.burstPost && mins < close + 240 - o.burstPostNoEntryMins;
  return true;
}
const cdl = (f: string, n: number) => `${f}(candleCount=${n}, candlePeriod="1m", session="all")`;
// One preview_scan per burst tick: a looser pre-filter (up burstScanPct in the window on burstScanDollarVol) so near-misses get logged;
// the exact rule runs in burstCheck. band replaces the Last filter when a cut-off result is split. Column names stay c1/c6/hi6/lo6/v5/v35
// whatever the window: c6 is the close at the window's start, v35 the window plus the baseline candles.
export function burstScan(o: BurstCfg = BURST_DEFAULTS, band?: [number, number]) {
  const w = Math.max(1, Math.round(o.burstWindow)), k = Math.max(1, Math.round(o.burstBaseCandles));
  return {
    filters: [
      { filter_type: "FILTER_TYPE_INSTRUMENT_TYPE", predicate: "=", values: ["STOCK"] },
      { filter_type: "FILTER_TYPE_LAST", predicate: "BETWEEN", values: (band || [o.burstMinPrice, o.burstMaxPrice]).map(String) },
      { expression: `${cdl("close", 1)} >= ${(1 + o.burstScanPct).toFixed(4).replace(/0{1,2}$/, "")} * ${cdl("close", w + 1)}`, predicate: "=", values: ["True"], display_title: `Up ${Math.round(o.burstScanPct * 100)}%+ in ${w}m` },
      { expression: cdl("turnover", w), predicate: ">=", values: [String(o.burstScanDollarVol)], display_title: `$ traded ${w}m` },
    ],
    columns: [
      { display_name: "c1", expression: cdl("close", 1) },
      { display_name: "c6", expression: cdl("close", w + 1) },
      { display_name: "hi6", expression: cdl("high", w + 1) },
      { display_name: "lo6", expression: cdl("low", w + 1) },
      { display_name: "v5", expression: cdl("volume", w) },
      { display_name: "v35", expression: cdl("volume", w + k) },
      { display_name: "Float", expression: "fundamental.sharesFloat" },
      { display_name: "Spread $", expression: "quote.spread" },
      { display_name: "ATR (14, 5m)", expression: 'atr(candleCount=14, candlePeriod="5m")' },
      ...HALT_COLS,
    ],
  };
}
export type BurstRow = Row & { c1: number | null; c6: number | null; hi6: number | null; lo6: number | null; v5: number | null; v35: number | null; dollars5: number | null };
export function toBurstRow(r: any): BurstRow {
  const c = (r && r.columns) || {}, dk = Object.keys(c).find((k) => /^\$ traded/i.test(k));
  return { ...toRow(r), c1: num(c.c1), c6: num(c.c6), hi6: num(c.hi6), lo6: num(c.lo6), v5: num(c.v5), v35: num(c.v35), dollars5: dk ? num(c[dk]) : null };
}
function scanResult(res: any) { return res?.data?.result || res?.result || res?.data || res || {}; }
export function toBurstRows(res: any): BurstRow[] { const d = scanResult(res); return (Array.isArray(d.results) ? d.results : []).map(toBurstRow).filter((x: BurstRow) => x.t); }
export function scanTotal(res: any): number | null { return num(scanResult(res).total_items); }
// The scan returns at most 200 rows sorted by Last, highest first: when cut, re-run the band from its bottom up to the lowest Last returned
// (the cheapest names, the usual runners, are the ones a cut drops). uniqRows merges the pages, first copy wins.
export function burstSplit(rows: Row[], total: number | null, band: [number, number]): [number, number] | null {
  if (!(rows.length >= 200 || (total ?? 0) > 200)) return null;
  const lo = Math.min(...rows.map((x) => x.p ?? Infinity));
  return isFinite(lo) && lo > band[0] ? [band[0], lo] : null;
}
export function uniqRows<T extends { t: string }>(lists: T[][]): T[] { const m = new Map<string, T>(); for (const l of lists) for (const x of l) if (!m.has(x.t)) m.set(x.t, x); return [...m.values()]; }
// haltEndTime is a timestamp (0 when there was no halt): seconds, milliseconds or finer, returned in milliseconds.
export function haltMs(v: number | null | undefined): number | null {
  if (!v || !(v > 0)) return null;
  let x = v;
  while (x > 1e13) x /= 1000;
  return x > 1e11 ? x : x > 1e9 ? x * 1000 : null;
}
export type BurstCheck = { ok: boolean; why: string; pct: number | null; volX: number | null; dollars: number | null; base: number | null };
// The burst rule; why = the first failing rule ("" when it qualifies). A volume baseline of 0 counts as passing (a stock waking up: volX 999).
export function burstCheck(x: BurstRow, o: BurstCfg, sess: BurstSess | null, mins: number, close: number, now: number): BurstCheck {
  const c1 = x.c1, c6 = x.c6, w = Math.max(1, Math.round(o.burstWindow)), k = Math.max(1, Math.round(o.burstBaseCandles));
  const pct = c1 && c6 ? c1 / c6 - 1 : null;
  const prior = x.v5 !== null && x.v35 !== null ? Math.max(0, x.v35 - x.v5) / k : null;
  const volX = prior === null || x.v5 === null ? null : prior > 0 ? x.v5 / (w * prior) : x.v5 > 0 ? 999 : 0;
  const he = haltMs(x.haltEnd);
  const res = (why: string): BurstCheck => ({ ok: !why, why, pct, volX, dollars: x.dollars5, base: x.lo6 });
  if (noCall(x.t, x.name)) return res("nocall");
  if (!sess || (sess === "pre" && !o.burstPre) || (sess === "post" && !o.burstPost)) return res("session");
  if ((sess === "reg" && mins >= close - o.burstNoEntryMins) || (sess === "post" && mins >= close + 240 - o.burstPostNoEntryMins)) return res("late");
  if (halted(x) || (he !== null && now - he < o.burstHaltMins * 60000)) return res("halt"); // a resumption gap is not a burst
  if (!c1 || !c6 || x.hi6 === null || x.v5 === null || x.v35 === null) return res("no_data");
  if (pct === null || pct < o.burstPct) return res("pct");
  if (pct > o.burstMaxPct) return res("bad_print");
  if (volX === null || volX < o.burstVolX) return res("volx");
  if ((x.dollars5 ?? 0) < o.burstMinDollarVol) return res("dollars");
  if (c1 < o.burstMinPrice || c1 > o.burstMaxPrice) return res("price");
  if (x.float === null || x.float === undefined || x.float > o.burstMaxFloat) return res("float");
  if (c1 < o.burstNearHigh * x.hi6) return res("fading");
  if (x.p === null || Math.abs(x.p - c1) / c1 > o.burstLastTol) return res("last_mismatch");
  if (x.chg === null) return res("no_prev"); // no prior close: an IPO or new listing
  return res("");
}
// Ping-time gates on a qualifying burst: a regular-session burst waits for his 8:35 first-entry rule (logged, then pinged from 8:35 if it
// still qualifies), and nothing goes out after the daily loss limit or once his entries reach maxBuysPerDay. Pre-market and after-hours
// bursts are log-only unless burstPingPre / burstPingPost: on the Nov 30 out-of-sample day all 5 extended-hours trades lost money but
// one (-3.7R), and with the backtest the extended-hours bursts total 12 trades, -2.4R (regular hours: 19, +10.3R). Two early losses
// would also have tripped his 2-loss daily stop at 7:46 AM and silenced every regular-session setup. The Lab turns them on from graded logs.
export function burstGate(sess: BurstSess, mins: number, day: { stopped?: boolean; entries?: number }, maxBuys: number, o: BurstCfg = BURST_DEFAULTS): string | null {
  if ((sess === "pre" && !o.burstPingPre) || (sess === "post" && !o.burstPingPost)) return "log_only";
  if (sess === "reg" && mins < 515) return "before_835";
  if (day.stopped) return "daily_stop";
  if ((day.entries ?? 0) >= maxBuys) return "max_buys";
  return null;
}
export type BurstMark = { at: number; p: number };
export type BurstDay = { trades?: Record<string, unknown>; armed?: Armed[]; bursts?: Record<string, BurstMark>; burstN?: number; burstLog?: Record<string, BurstMark> };
// One ping per burst: the same ticker again only after burstGapMin and burstRealertPct above the last burst ping; never on an open
// trade, a holding, or a ticker that got a setup or plan ping within burstGapMin; at most burstMax burst pings a day.
export function burstDedupe(day: BurstDay, t: string, now: number, p: number, o: BurstCfg, held: Set<string> = new Set()): { ok: boolean; why: string } {
  const gap = o.burstGapMin * 60000;
  if (day.trades && day.trades[t]) return { ok: false, why: "open_trade" };
  if (held.has(t)) return { ok: false, why: "held" };
  if ((day.armed || []).some((a) => a.t === t && a.mode !== "burst" && now - a.at < gap)) return { ok: false, why: "recent_ping" };
  const b = day.bursts?.[t];
  if (b && now - b.at < gap) return { ok: false, why: "gap" };
  if (b && p < (1 + o.burstRealertPct) * b.p) return { ok: false, why: "not_higher" };
  if ((day.burstN ?? 0) >= o.burstMax) return { ok: false, why: "cap" };
  return { ok: true, why: "" };
}
export function burstNote(day: BurstDay, t: string, now: number, p: number) { (day.bursts ??= {})[t] = { at: now, p }; day.burstN = (day.burstN ?? 0) + 1; }
// ledger.bursts gets one row per burst: an unpinged burst is logged again only after burstGapMin and burstRealertPct higher.
export function burstLogDue(log: Record<string, BurstMark> | undefined, t: string, now: number, p: number, o: BurstCfg) {
  const b = log?.[t];
  return !b || (now - b.at >= o.burstGapMin * 60000 && p >= (1 + o.burstRealertPct) * b.p);
}
// The live quote: spread as a share of the mid (above burstMaxSpread the ping is suppressed) and whether it trades normally.
export function burstQuotes(res: any): Record<string, { bid: number | null; ask: number | null; spread: number | null; halted: boolean }> {
  const out: Record<string, { bid: number | null; ask: number | null; spread: number | null; halted: boolean }> = {};
  const list = res?.data?.results || res?.results || [];
  for (const it of Array.isArray(list) ? list : []) {
    const q = it?.quote || it, t = String(q?.symbol || "").toUpperCase();
    if (!t) continue;
    const bid = num(q.bid_price), ask = num(q.ask_price), ok = bid !== null && ask !== null && bid > 0 && ask >= bid;
    out[t] = { bid: bid || null, ask: ask || null, spread: ok ? ((ask as number) - (bid as number)) / (((ask as number) + (bid as number)) / 2) : null, halted: !!q.state && q.state !== "active" };
  }
  return out;
}
// The trade plan. Entry: a LIMIT at the signal candle's close +1% (regular hours) or +2% (pre-market, after-hours), "no higher", cancel if
// not filled in burstFillMins. Stop at the window low, clamped 5-15% under the entry. Size (his rules): low-float runner risk
// max(minRisk, cash x runnerRiskPct), x xhRiskMult in pre-market and after-hours, capped at runnerMaxPosPct of the cash and by buying power
// (no margin); when the cash is tied up in a position the size stays (on total value) and the ping says to sell that first.
export type BurstPlan = { t: string; sess: BurstSess; limit: number; stop: number; target: number; keep: number; R: number; stopPct: number; shares: number; dollars: number; riskUsd: number; tied: Tied | null; paper: boolean; short: boolean; ext: boolean };
export function burstPlan(x: BurstRow, sess: BurstSess, a: Acct, tied: Tied | null, r: Risk = DEFAULT_RISK, o: BurstCfg = BURST_DEFAULTS, mult = 0.5): BurstPlan | null {
  const c1 = x.c1;
  if (!c1 || !(c1 > 0)) return null;
  const ext = sess !== "reg", limit = rnd(c1 * (1 + (ext ? o.burstLimitExt : o.burstLimitReg)));
  const base = x.lo6 && x.lo6 > 0 ? x.lo6 : limit * (1 - o.burstStopMax);
  const dist = Math.min(Math.max(limit - base, o.burstStopMin * limit), o.burstStopMax * limit);
  const stop = rnd(limit - dist), R = rnd(limit - stop);
  if (!(R > 0) || !(stop > 0)) return null;
  const paper = isPaper(a), bp = paper ? 100 : Math.max(0, a.bp ?? 0), value = paper ? 100 : Math.max(0, a.value ?? bp);
  const size = (cash: number) => {
    const risk = Math.max(r.minRisk, cash * r.runnerRiskPct) * (ext ? mult : 1), cap = cash * r.runnerMaxPosPct;
    const n = Math.floor(Math.min(risk / R, cap / limit) + 1e-9);
    return isFinite(n) && n > 0 ? n : 0;
  };
  let sh = size(bp), tiedOut: Tied | null = null, short = false;
  if (!paper && tied && value > bp) { const full = size(value); if (full > sh && full * limit > bp + 0.005) { sh = full; tiedOut = tied; } }
  if (!tiedOut && sh * limit > bp + 0.005) { sh = Math.max(0, Math.floor(bp / limit + 1e-9)); short = true; }
  return { t: x.t, sess, limit, stop, target: rnd(limit + o.burstPartR * R), keep: rnd(limit + o.burstKeepR * R), R, stopPct: (limit - stop) / limit,
    shares: sh, dollars: sh * limit, riskUsd: sh * R, tied: tiedOut, paper, short, ext };
}
const p4 = (v: number | null | undefined) => v !== null && v !== undefined && isFinite(v) && v < 1 ? money(v, 4) : money(v);
type NewsFields = { catalyst?: string | null; catalystSrc?: string | null; catalystAge?: number | null; dilution?: string | null; newsChecked?: boolean };
// The ping leads with the limit; regular hours vs pre-market/after-hours wording (Robinhood runs no stop orders then: the SELL ping is
// the stop, and the size is his half-risk extended-hours size).
export function burstPing(x: BurstRow & NewsFields, chk: BurstCheck, pl: BurstPlan, o: BurstCfg = BURST_DEFAULTS, mult = 0.5): Ping {
  const usd = (v: number) => money(v, Math.abs(v) < 10 ? 2 : 0), w = Math.max(1, Math.round(o.burstWindow));
  const where = pl.sess === "pre" ? " (pre-market)" : pl.sess === "post" ? " (after hours)" : "";
  const title = (pl.paper ? "Paper " : "") + `BURST: ${x.t} +${Math.round((chk.pct ?? 0) * 100)}% in ${w} min at ${money(x.c1)}${where}`;
  const lead = `Buy limit ${p4(pl.limit)}, no higher${pl.ext ? " (limit orders only)" : ""}: don't chase above it, cancel if not filled in ${o.burstFillMins} minutes.`;
  const stopTxt = `Stop ${p4(pl.stop)} (-${Math.round(pl.stopPct * 100)}%)` + (pl.ext ? `: Robinhood won't run a stop order ${pl.sess === "pre" ? "in pre-market" : "after hours"}, so my SELL ping is your stop: sell the moment I ping.` : ".");
  const half = Math.abs(mult - 0.5) < 1e-9 ? "Half size" : `${Math.round(mult * 100)}% size`;
  const capped = pl.short ? ", capped by your buying power" : "";
  const size = pl.shares < 1 ? "Your buying power can't cover a share right now."
    : pl.ext ? `${half} (my extended-hours rule): about ${pl.shares} shares (${usd(pl.dollars)})${capped}, risking about ${usd(pl.riskUsd)}.`
    : `About ${pl.shares} shares (${usd(pl.dollars)})${capped}; the stop costs about ${usd(pl.riskUsd)}.`;
  const exit = `Sell half at ${p4(pl.target)} (+${fmtR(o.burstPartR)}R), then I'll trail the rest and ping you to sell.`;
  const vx = chk.volX ?? 0, vol = vx >= 999 ? "Volume out of nowhere (nothing traded in the half hour before)" : `${Math.round(vx)}x its normal volume`;
  const why = `${p4(x.c1)}${x.chg !== null ? `, up ${Math.round(x.chg * 100)}% today` : ""}. ${vol}: ${usdCompact(chk.dollars ?? 0)} traded in the last ${w} minutes.${x.float ? ` Float ${compact(x.float)}.` : ""}`;
  const news = x.catalyst ? ` News: ${x.catalyst}${x.catalystSrc ? ` (${x.catalystSrc}${x.catalystAge !== null && x.catalystAge !== undefined ? ", " + ago(x.catalystAge) : ""})` : ""}.` : x.newsChecked ? " No fresh news found: be careful, this may be pure hype." : "";
  const warn = x.dilution ? ` Warning: recent share-offering news (${x.dilution}); offerings often cap or sink these moves.` : "";
  const tail = (pl.tied ? " " + cashLine(pl.tied) : "") + (pl.paper ? " Paper trade only: your account is under $10." : "");
  return { t: x.t, kind: "burst", priority: pl.paper ? 2 : 5, tags: ["rocket", "zap"], price: x.c1, entry: pl.limit, stop: pl.stop, target: pl.target, title,
    body: `${lead} ${stopTxt} ${size} ${exit} ${why}${news}${warn}${tail}`,
    extra: { rv: chk.volX === null ? null : Math.round(chk.volX * 10) / 10, chg: chk.pct === null ? null : Math.round(chk.pct * 10000) / 10000, dollars: chk.dollars, paper: pl.paper, mode: "burst", sess: pl.sess } };
}
// Saved with the day's armed setups (state "triggered": no breakout ping) so a fill picks up the plan through planFor(); fills count
// toward maxBuysPerDay like any entry, and the trade is managed with burstExit.
export function burstArmed(pl: BurstPlan, now: number): Armed {
  return { t: pl.t, kind: "burst", entry: pl.limit, stop: pl.stop, target: pl.target, at: now, state: "triggered", paper: pl.paper, mode: "burst", risk: pl.riskUsd, dollars: pl.dollars, shares: pl.shares };
}
// Burst exits for newTrade/dayTradeSignals: no breakeven move before the partial (be far out), half at +burstPartR, the rest's stop at
// +burstKeepR, then trailed burstTrailAtr x ATR(14, 5m) under the high from +burstPartR.
export function burstExit(o: BurstCfg = BURST_DEFAULTS): RunnerExit { return { be: 99, part: o.burstPartR, keep: o.burstKeepR, trailFrom: o.burstPartR, trailAtr: o.burstTrailAtr }; }
// Grading a burst ping or logged burst on 1-minute bars, as if he placed the limit exactly as pinged: filled when a bar in the first
// burstFillMins full minutes after the signal trades at or below the limit (at the limit, or the open if lower); the stop is checked on
// the fill bar too and before targets in every bar; half at +burstPartR, the rest kept at +burstKeepR and trailed; out 15 minutes before
// the regular close (pre-market and regular entries) or the after-hours end (after-hours entries).
// v17 g.endAt: an explicit exit time (overnight plans, whose bars cross midnight) instead of the session's end on the CT clock.
export function gradeBurst(bars: Bar[], g: { entry: number; stop: number; at: number; sess?: BurstSess | null; endAt?: number }, closeMins = 900, o: BurstCfg = BURST_DEFAULTS): PingGrade {
  if (!bars.length) return { outcome: "no_data", r: null, why: "no bars" };
  if (!(g.entry > g.stop)) return { outcome: "no_data", r: null, why: "bad levels" };
  const mm = dayClock(bars), ctHm = (at: number) => hmOf(mm(at)), pm = mm(g.at);
  const sess = g.sess ?? (pm < 510 ? "pre" : pm < closeMins ? "reg" : "post"), end = (sess === "post" ? closeMins + 240 : closeMins) - 15;
  const start = Math.floor(g.at / 60000) * 60000 + 60000, fillBy = start + Math.max(1, o.burstFillMins) * 60000, trs: number[] = [];
  let prevC: number | null = null, tr: { entry: number; r: number; hi: number; trail: number; partial: boolean; fillAt: string; fillP: number } | null = null;
  const done = (b: Bar, exitP: number, why: string): PingGrade => {
    const t = tr!, rr = (exitP - t.entry) / t.r, r = Math.round((t.partial ? 0.5 * o.burstPartR + 0.5 * rr : rr) * 100) / 100;
    return { outcome: r > 0.05 ? "win" : r < -0.05 ? "loss" : "scratch", r, why, fillAt: t.fillAt, fillP: rnd(t.fillP), exitAt: ctHm(b.at), exitP: rnd(exitP), mfeR: Math.round((t.hi - t.entry) / t.r * 100) / 100, partial: t.partial };
  };
  for (const b of bars) {
    trs.push(prevC === null ? b.h - b.l : Math.max(b.h - b.l, Math.abs(b.h - prevC), Math.abs(b.l - prevC))); if (trs.length > 14) trs.shift();
    prevC = b.c;
    if (b.at < start) continue;
    const m = mm(b.at), atr = Math.max(trs.reduce((a, q) => a + q, 0) / trs.length * 2.24, b.c * 0.004);
    if (!tr) {
      if (b.at >= fillBy) return { outcome: "no_fill", r: null, why: `limit not reached within ${o.burstFillMins} minutes` };
      if (b.l > g.entry) continue;
      const fillP = Math.min(g.entry, b.o);
      tr = { entry: fillP, r: fillP - g.stop, hi: fillP, trail: g.stop, partial: false, fillAt: ctHm(b.at), fillP };
      if (!(tr.r > 0)) return { outcome: "no_data", r: null, why: "filled under the stop" };
      if (b.l <= g.stop) return done(b, g.stop, "stop");
      continue;
    }
    const lvl = Math.max(g.stop, tr.trail);
    if (b.l <= lvl) return done(b, Math.min(lvl, b.o), lvl > g.stop + 1e-9 ? "trail" : "stop");
    tr.hi = Math.max(tr.hi, b.h);
    if (!tr.partial && tr.hi >= tr.entry + o.burstPartR * tr.r) tr.partial = true;
    let t = tr.trail;
    if (tr.partial) t = Math.max(t, tr.entry + o.burstKeepR * tr.r, tr.hi - o.burstTrailAtr * atr);
    tr.trail = t;
    if (g.endAt !== undefined ? b.at >= g.endAt : m >= end) return done(b, b.c, "close");
  }
  if (tr) return done(bars[bars.length - 1], bars[bars.length - 1].c, "end of data");
  return { outcome: "no_fill", r: null, why: "no bars after the signal" };
}

// ---------- v16 halal gate (Dec 1): Aabid only trades Shariah-compliant stocks, so every buy ping needs a halal verdict first ----------
// Sources, strongest first: his own Musaffa checks (overrides, never expire) > the leveraged-ETF rule and the core-business veto >
// Halal Terminal's AAOIFI screen (the standard Musaffa follows). Anything short of a clear halal verdict (not halal, doubtful, unknown,
// no key, API down, out of checks) blocks the ping. Musaffa's terms forbid automated access, so nothing here touches Musaffa.
export type HalalStatus = "halal" | "not_halal" | "doubtful" | "unknown";
export type HalalVerdict = { t: string; status: HalalStatus; source: string; reason: string; ok: boolean; checkedAt: string | null };
export type HalalRow = { t: string; status: HalalStatus; source: string; reason: string | null; checked_at: string | Date; override: boolean };
export type HalalUsage = { month: string; n: number; day: string; dayN: number; stop?: string | null };
// Buy pings are gated; stop, sell and tracking pings on what he already holds always go out.
export const HALAL_KINDS = new Set(["breakout", "pullback", "pm_open", "pm_runner", "ah_runner", "burst", "triggered"]);
const LEVERAGED = new Set(["TQQQ", "SQQQ", "SOXL", "SOXS", "UPRO", "SPXU", "SPXL", "SPXS", "SSO", "SDS", "QLD", "QID", "TNA", "TZA", "LABU", "LABD", "TECL", "TECS", "FAS", "FAZ", "NUGT", "DUST", "UVXY", "SVXY", "TSLL", "NVDL", "NVDU", "CONL", "MSTU", "MSTX"]);
const pct0 = (x: unknown) => typeof x === "number" && Number.isFinite(x) ? `${Math.round(x * 100)}%` : null;

// Halal Terminal /api/screen/{symbol} -> AAOIFI verdict. Never the top-level is_compliant: it is true when ANY of its 5 methodologies passes.
// v16.2: a failed business screen is decisive, and the AAOIFI ratios are judged on the trailing 12-month market cap when the screen has it.
// Dec 1 calibration against his Musaffa screenshots: RETO fails on today's crashed market cap (debt 101%) but passes on the 12-month
// average (debt 23%), and Musaffa calls it halal; JEM passes both; GLAS fails the business screen (cannabis). The trailing basis matched 3/3.
export function parseHalalTerminal(j: any): { status: HalalStatus; reason: string } {
  if (!j || typeof j !== "object") return { status: "unknown", reason: "empty response" };
  if (j.error || j.error_message) return { status: "unknown", reason: "screen error: " + String(j.error_message || j.error).slice(0, 80) };
  const why = (x: unknown) => String(x || "").slice(0, 120);
  if (j.business_screen_pass === false) return { status: "not_halal", reason: why(j.business_screen_reason) || "fails the business screen" };
  const bm = j.by_methodology && typeof j.by_methodology === "object" ? j.by_methodology : {};
  const a = bm.AAOIFI ?? bm.aaoifi ?? bm.Aaoifi ?? null;
  const ms = j.methodology_summary && typeof j.methodology_summary === "object" ? j.methodology_summary : {};
  const bool = (x: unknown) => typeof x === "boolean" ? x : null;
  const disp = String(a?.disposition ?? "").toLowerCase();
  if (disp === "questionable") return { status: "doubtful", reason: why(a?.reason) || "AAOIFI: questionable" };
  if (disp === "insufficient_data") return { status: "unknown", reason: "not enough data to screen" };
  const flag = bool(a?.is_compliant) ?? bool(j.aaoifi_compliant) ?? bool(ms.aaoifi) ?? bool(ms.AAOIFI);
  const cur = disp === "non_compliant" || flag === false ? false : disp === "compliant" || flag === true ? true : null;
  const mt = a?.mc_trailing_basis && typeof a.mc_trailing_basis === "object" ? a.mc_trailing_basis : null;
  const dis = a?.mc_trailing_disagrees;
  const trail = bool(mt?.is_compliant) ?? (cur === null ? null : dis === true ? !cur : dis === false ? cur : null);
  const v = trail ?? cur;
  if (v === null) return { status: "unknown", reason: j.shariah_compliance_status === "insufficient_data" ? "not enough data to screen" : "no AAOIFI verdict" };
  if (!v) return { status: "not_halal", reason: trail === false && cur !== false ? why(mt?.reason) || "fails AAOIFI on the trailing 12-month market cap" : why(a?.reason || mt?.reason || j.compliance_explanation) || "fails the AAOIFI screen" };
  if (trail !== null && pct0(mt?.debt_ratio)) return { status: "halal", reason: `debt ${pct0(mt.debt_ratio)} of the 12-month average market cap` };
  const parts = [pct0(j.debt_to_market_cap_ratio) ? `debt ${pct0(j.debt_to_market_cap_ratio)}` : "", pct0(j.cash_to_market_cap_ratio) ? `cash ${pct0(j.cash_to_market_cap_ratio)}` : ""].filter(Boolean);
  return { status: "halal", reason: parts.length ? `${parts.join(", ")} of market cap` : "passes the AAOIFI screen" };
}

// Core-business veto from the Robinhood profile, before spending an API check. Only unambiguous primary businesses: a passing
// mention doesn't count (RETO's craft-beer machines are halal per Musaffa; AAOIFI allows under 5% impermissible revenue).
const VETO_INDUSTRY: Record<string, string> = {
  "Major Banks": "conventional bank", "Regional Banks": "conventional bank", "Savings Banks": "conventional bank",
  "Life/Health Insurance": "conventional insurance", "Multi-Line Insurance": "conventional insurance", "Property/Casualty Insurance": "conventional insurance", "Specialty Insurance": "conventional insurance",
  "Beverages: Alcoholic": "alcohol", "Tobacco": "tobacco", "Casinos/Gaming": "gambling",
};
const CANNA = "(?:cannabis|marijuana)", CANNA_BIZ = "(?:company|products?|brands?|cultivation|dispensar(?:y|ies)|retail(?:er|ers|ing)?)";
const VETO_TEXT: [RegExp, string][] = [
  [new RegExp(`\\b${CANNA}\\b[^.]*\\b${CANNA_BIZ}\\b|\\b${CANNA_BIZ}\\b[^.]*\\b${CANNA}\\b`, "i"), "cannabis"],
  [/\b(casinos?|sportsbooks?|sports betting|online gambling|igaming|lotter(?:y|ies))\b/i, "gambling"],
  [/\b(bank holding company|savings bank|insurance company|reinsurance|payday loans?|pawn ?shops?)\b/i, "conventional finance"],
  [/\badult entertainment\b/i, "adult entertainment"],
];
export function halalVeto(p: { description?: string | null; sector?: string | null; industry?: string | null } | null): string | null {
  if (!p) return null;
  const ind = VETO_INDUSTRY[String(p.industry || "").trim()];
  if (ind) return ind;
  const d = String(p.description || "");
  for (const [re, why] of VETO_TEXT) if (re.test(d)) return why;
  return null;
}
export function halalRule(t: string): string | null { return ETFS[t] || LEVERAGED.has(t) ? "leveraged/inverse ETF (swaps and interest-bearing collateral)" : null; }

// Cached verdicts: his overrides never expire; API verdicts 30 days (doubtful 7, unknown 3). Source none: no key yet or out of checks is
// rechecked hourly (v16.1, fewer Robinhood profile reads); a failed screen after 10 minutes.
const HALAL_TTL_H: Record<string, number> = { halal: 720, not_halal: 720, doubtful: 168, unknown: 72 };
export function halalFresh(r: HalalRow, now: number): boolean {
  if (r.override) return true;
  const age = (now - new Date(r.checked_at as string).getTime()) / 3600000;
  if (!Number.isFinite(age)) return false;
  const ttl = r.source === "none" ? (/^(no screening key|out of checks)/.test(r.reason || "") ? 1 : 1 / 6) : HALAL_TTL_H[r.status] ?? 0;
  return age < ttl;
}
export function halalFromRow(r: HalalRow): HalalVerdict {
  const at = r.checked_at instanceof Date ? r.checked_at.toISOString() : r.checked_at ? String(r.checked_at) : null;
  return { t: r.t, status: r.status, source: r.source, reason: r.reason || "", ok: r.status === "halal", checkedAt: at };
}
export function halalBadge(v: HalalVerdict): string {
  if (!v.ok || v.source === "gate_off") return "";
  if (v.source === "aabid_musaffa") return "✅ Halal: Musaffa (your check)";
  if (v.source === "halal_terminal") return `✅ Halal: AAOIFI screen${v.reason ? ` (${v.reason})` : ""}`;
  return "✅ Halal";
}
// API checks per day and per month (the free tier is 500 tokens = 100 screens a month); a quota or key error stops calls for the day.
export function halalBudget(u: HalalUsage | null, today: string, maxDay: number, maxMonth: number): { ok: boolean; why: string | null; u: HalalUsage } {
  const month = today.slice(0, 7);
  let x: HalalUsage = u && typeof u === "object" ? { ...u } : { month, n: 0, day: today, dayN: 0, stop: null };
  if (x.month !== month) x = { ...x, month, n: 0 };
  if (x.day !== today) x = { ...x, day: today, dayN: 0, stop: null };
  const why = x.stop ? String(x.stop) : x.dayN >= maxDay ? "daily cap" : x.n >= maxMonth ? "monthly cap" : null;
  return { ok: !why, why, u: x };
}

// ---------- v17 overnight: 24/5 coverage (Dec 8 2026) ----------
// Aabid (chat, Dec 8): the scanner online whenever he can trade, every profit opportunity at any hour. Overnight (7:00 PM-3:00 AM CT,
// Sunday-Thursday nights, never into a holiday) Robinhood trades only its 24 Hour Market list: whole-share limit orders inside ATS price bands
// of about +/-20% of a reference price, no market or stop orders. 3:00-6:00 AM is pre-market for the same list. The night run (index.ts
// runNight) covers both windows: it manages his 24 Hour Market holdings like after-hours (SELL pings carry a limit a few ticks under the bid;
// the SELL ping is his only stop; holdings he can't trade overnight get nothing until they can trade) and pings overnight movers and bursts
// on that list with a whole-share limit plan at half his normal risk (xhRiskMult), at most overnightMax a night, labelled Overnight and
// "untested so far" until the Lab has graded overnightTestedN of them. Every candidate is logged: ledger.candidates under the night's trading
// date with night_* reasons (never 'candidate' or 'pinged', so day-session first_ok_ts and pinged_ts stay clean) and ledger.bursts with
// session 'overnight' or 'early24'.
export type NightCfg = { overnight: boolean; overnightPing: boolean; overnightEarlyPing: boolean; overnightMax: number; overnightEvery: number; overnightMinChg: number;
  overnightMinDollarVol: number; overnightMinPrice: number; overnightMaxPrice: number; overnightMaxSpread: number; overnightFreshMin: number; overnightGapMin: number;
  overnightRealertPct: number; overnightBurstPct: number; overnightBurstVolX: number; overnightBurstDollarVol: number; overnightBurstScanPct: number;
  overnightBurstScanDollarVol: number; overnightBurstNearHigh: number; overnightBurstPing: boolean; overnightBurstEarlyPing: boolean; overnightFillMins: number;
  overnightTestedN: number; overnightTradTtlH: number; overnightCalls: number; overnightDropPct: number };
// overnight: the master switch (off = the night is skipped and 3:00-6:00 AM is the v14 silent early watch again). overnightPing: opportunity
// pings at all (off = log-only). overnightEarlyPing: mover pings 3:00-6:00 AM. overnightBurstPing / overnightBurstEarlyPing: burst pings in
// the overnight session / 3:00-6:00 AM (pre-market bursts stay log-only, like the 6:00 AM pre-market rule). overnightEvery: minutes between
// mover scans (the burst scan runs every minute). overnightCalls: Robinhood calls a night run may make (the scans are skipped past it).
export const NIGHT_DEFAULTS: NightCfg = { overnight: true, overnightPing: true, overnightEarlyPing: true, overnightMax: 6, overnightEvery: 2, overnightMinChg: 0.10,
  overnightMinDollarVol: 100_000, overnightMinPrice: 1, overnightMaxPrice: 500, overnightMaxSpread: 0.02, overnightFreshMin: 20, overnightGapMin: 60,
  overnightRealertPct: 0.10, overnightBurstPct: 0.08, overnightBurstVolX: 5, overnightBurstDollarVol: 50_000, overnightBurstScanPct: 0.05,
  overnightBurstScanDollarVol: 20_000, overnightBurstNearHigh: 0.7, overnightBurstPing: true, overnightBurstEarlyPing: false, overnightFillMins: 5,
  overnightTestedN: 10, overnightTradTtlH: 20, overnightCalls: 8, overnightDropPct: 0.04 };
const clampN = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);
// The night keys of the merged config; a value of the wrong type keeps the default, and floors and ceilings keep a typo in ledger.kv
// 'config' from flooding his phone at night or Robinhood's rate limit.
export function nightCfgOf(cfg: Record<string, unknown> = {}): NightCfg {
  const o: Record<string, unknown> = { ...NIGHT_DEFAULTS };
  for (const k of Object.keys(NIGHT_DEFAULTS)) {
    const v = cfg[k], d = (NIGHT_DEFAULTS as Record<string, unknown>)[k];
    if (typeof d === "boolean") { if (typeof v === "boolean") o[k] = v; } else { const n = num(v); if (n !== null) o[k] = n; }
  }
  const c = o as NightCfg;
  c.overnightMax = clampN(Math.round(c.overnightMax), 0, 12);
  c.overnightEvery = clampN(Math.round(c.overnightEvery), 1, 10);
  c.overnightCalls = clampN(Math.round(c.overnightCalls), 3, 12);
  c.overnightMaxSpread = clampN(c.overnightMaxSpread, 0.002, 0.05);
  c.overnightMinPrice = Math.max(c.overnightMinPrice, 0.5);
  c.overnightMinChg = Math.max(c.overnightMinChg, 0.03);
  c.overnightMinDollarVol = Math.max(c.overnightMinDollarVol, 25_000);
  c.overnightBurstPct = Math.max(c.overnightBurstPct, 0.03);
  c.overnightBurstDollarVol = Math.max(c.overnightBurstDollarVol, 20_000);
  c.overnightFreshMin = clampN(c.overnightFreshMin, 1, 120);
  c.overnightGapMin = Math.max(c.overnightGapMin, 5);
  c.overnightFillMins = clampN(Math.round(c.overnightFillMins), 1, 30);
  c.overnightTradTtlH = clampN(c.overnightTradTtlH, 1, 168);
  c.overnightDropPct = clampN(c.overnightDropPct, 0.02, 0.5);
  return c;
}
// Hourly candles since 7:00 PM CT, counting the hour in progress: 1 at 7:00-7:59 PM, 8 at 2:00-2:59 AM, 11 at 5:00-5:59 AM.
export function nightHours(mins: number) { const since = mins >= NIGHT_START ? mins - NIGHT_START : mins + 1440 - NIGHT_START; return clampN(Math.floor(since / 60) + 1, 1, 12); }
const ON_CHG = 'tradeAllDay.price / price(session="regular") - 1';
// Overnight movers: one preview_scan for stocks up overnightMinChg from the regular close with overnightMinDollarVol traded since 7:00 PM CT.
// The move is tradeAllDay.price against price(session="regular") (the after-hours scan's expression), the dollars the hourly turnover since
// 7:00 PM. tradeAllDay.price can be days old on a quiet name (MODD Dec 8: a Dec 7 pre-market print showed +33%), so the time of that trade
// comes back too (nightCheck: overnightFreshMin). The scanner's quote fields are stale outside regular hours (AVAV Dec 8 after-hours: scanner
// bid $104.64, live bid $114.75), so spreads come from get_equity_quotes right before a ping (nightLive).
export function nightScan(o: NightCfg = NIGHT_DEFAULTS, hours = 1) {
  const h = clampN(Math.round(hours), 1, 12);
  return {
    filters: [
      { filter_type: "FILTER_TYPE_INSTRUMENT_TYPE", predicate: "=", values: ["STOCK"] },
      { filter_type: "FILTER_TYPE_LAST", predicate: "BETWEEN", values: [String(o.overnightMinPrice), String(o.overnightMaxPrice)] },
      { expression: ON_CHG, predicate: ">=", values: [String(o.overnightMinChg)], display_title: "ON chg" },
      { expression: `turnover(candleCount=${h}, candlePeriod="1h", session="all")`, predicate: ">=", values: [String(o.overnightMinDollarVol)], display_title: "ON $" },
    ],
    columns: [
      { display_name: "Reg close", expression: 'price(session="regular")' },
      { display_name: "ON vol", expression: `volume(candleCount=${h}, candlePeriod="1h", session="all")` },
      { display_name: "Low 15m", expression: LOW15 },
      { display_name: "High 15m", expression: HI15 },
      { display_name: "Last at", expression: "tradeAllDay.time" },
      { display_name: "Float", expression: "fundamental.sharesFloat" },
      ...HALT_COLS,
    ],
  };
}
export type NightRow = Row & { onChg: number | null; onDollars: number | null; regClose: number | null; onVol: number | null };
export function toNightRow(r: any): NightRow {
  const c = (r && r.columns) || {};
  return { ...toRow(r), onChg: num(c["ON chg"]), onDollars: num(c["ON $"]), regClose: num(c["Reg close"]), onVol: num(c["ON vol"]), lastAt: haltMs(num(c["Last at"])) };
}
export function toNightRows(res: any): NightRow[] { const d = scanResult(res); return (Array.isArray(d.results) ? d.results : []).map(toNightRow).filter((x: NightRow) => x.t); }
// The mover rule on one scan row: "" qualifies, otherwise the first failing rule (logged as night_<why>).
export function nightCheck(x: NightRow, o: NightCfg, now: number): string {
  if (noCall(x.t, x.name)) return "nocall";
  if (halted(x)) return "halt";
  if (!x.p || !x.regClose || !(x.regClose > 0)) return "no_data";
  if (x.lastAt === null || x.lastAt === undefined || now - x.lastAt > o.overnightFreshMin * 60000) return "stale";
  if (!freshPrice(x)) return "bad_print";
  if (x.p < o.overnightMinPrice || x.p > o.overnightMaxPrice) return "price";
  const chg = x.p / x.regClose - 1;
  if (chg > 3) return "bad_print";
  if (chg < o.overnightMinChg) return "chg";
  if ((x.onDollars ?? 0) < o.overnightMinDollarVol) return "dollars";
  return "";
}
// get_equity_quotes for the night: the live price (the newer of the regular and the extended/overnight trade), a two-sided spread as a share
// of the mid, the regular session's last trade (rc: the regular close overnight) and the time of the price.
export type LiveQ = { p: number | null; bid: number | null; ask: number | null; spread: number | null; halted: boolean; rc: number | null; at: number | null };
export function nightQuotes(res: any): Record<string, LiveQ> {
  const out: Record<string, LiveQ> = {};
  for (const x of quoteRows(res)) {
    const ok = !!x.bid && !!x.ask && (x.ask as number) >= (x.bid as number);
    out[x.t] = { p: x.p, bid: x.bid ?? null, ask: x.ask ?? null, spread: ok ? ((x.ask as number) - (x.bid as number)) / (((x.ask as number) + (x.bid as number)) / 2) : null, halted: !!x.status, rc: x.rc ?? null, at: x.lastAt ?? null };
  }
  return out;
}
// The live check right before an overnight ping: a two-sided quote, the spread at most overnightMaxSpread, a trade within overnightFreshMin,
// and (movers, minChg set) still up minChg from the regular close at the live price.
export function nightLive(q: LiveQ | undefined, o: NightCfg, now: number, regClose: number | null, minChg: number | null): { why: string; p: number | null; chg: number | null } {
  if (!q) return { why: "no_quote", p: null, chg: null };
  if (q.halted) return { why: "halt", p: q.p, chg: null };
  if (q.spread === null) return { why: "no_quote", p: q.p, chg: null };
  if (q.spread > o.overnightMaxSpread) return { why: "spread", p: q.p, chg: null };
  if (!q.p || q.at === null || now - q.at > o.overnightFreshMin * 60000) return { why: "stale", p: q.p, chg: null };
  const rc = regClose && regClose > 0 ? regClose : q.rc, chg = rc && rc > 0 ? q.p / rc - 1 : null;
  if (minChg !== null && (chg === null || chg < minChg)) return { why: "faded", p: q.p, chg };
  return { why: "", p: q.p, chg };
}
// Overnight bursts: the v15 rule adapted to overnight liquidity. The burst scan with the overnight thresholds and price range (plus the time
// of the last trade), then up overnightBurstPct over the last 5 one-minute candles on overnightBurstVolX its normal volume with
// overnightBurstDollarVol traded, near the window high, the last trade matching the candle and under 3 minutes old. No float rule (the 24 Hour
// Market list is mostly larger companies) and no prior-close rule. Quiet names' 1-minute candles can sit minutes apart overnight, so a
// "5-minute" window may span longer: the Lab grades these before they are trusted.
export function nightBurstCfg(o: NightCfg, bc: BurstCfg = BURST_DEFAULTS): BurstCfg {
  return { ...bc, burstScanPct: o.overnightBurstScanPct, burstScanDollarVol: o.overnightBurstScanDollarVol, burstMinPrice: o.overnightMinPrice, burstMaxPrice: o.overnightMaxPrice,
    burstPct: o.overnightBurstPct, burstVolX: o.overnightBurstVolX, burstMinDollarVol: o.overnightBurstDollarVol, burstNearHigh: o.overnightBurstNearHigh,
    burstMaxSpread: o.overnightMaxSpread, burstFillMins: o.overnightFillMins };
}
export function nightBurstScan(nbc: BurstCfg, band?: [number, number]) {
  const q = burstScan(nbc, band);
  return { filters: q.filters, columns: [...q.columns, { display_name: "Last at", expression: "tradeAllDay.time" }] };
}
export function toNightBurstRows(res: any): BurstRow[] {
  const d = scanResult(res);
  return (Array.isArray(d.results) ? d.results : []).map((r: any) => ({ ...toBurstRow(r), lastAt: haltMs(num(r?.columns?.["Last at"])) })).filter((x: BurstRow) => x.t);
}
export function nightBurstCheck(x: BurstRow, nbc: BurstCfg, now: number): BurstCheck {
  const c1 = x.c1, c6 = x.c6, w = Math.max(1, Math.round(nbc.burstWindow)), k = Math.max(1, Math.round(nbc.burstBaseCandles));
  const pct = c1 && c6 ? c1 / c6 - 1 : null;
  const prior = x.v5 !== null && x.v35 !== null ? Math.max(0, x.v35 - x.v5) / k : null;
  const volX = prior === null || x.v5 === null ? null : prior > 0 ? x.v5 / (w * prior) : x.v5 > 0 ? 999 : 0;
  const he = haltMs(x.haltEnd);
  const res = (why: string): BurstCheck => ({ ok: !why, why, pct, volX, dollars: x.dollars5, base: x.lo6 });
  if (noCall(x.t, x.name)) return res("nocall");
  if (halted(x) || (he !== null && now - he < nbc.burstHaltMins * 60000)) return res("halt");
  if (!c1 || !c6 || x.hi6 === null || x.v5 === null || x.v35 === null) return res("no_data");
  if (x.lastAt === null || x.lastAt === undefined || now - x.lastAt > 3 * 60000) return res("stale");
  if (pct === null || pct < nbc.burstPct) return res("pct");
  if (pct > nbc.burstMaxPct) return res("bad_print");
  if (volX === null || volX < nbc.burstVolX) return res("volx");
  if ((x.dollars5 ?? 0) < nbc.burstMinDollarVol) return res("dollars");
  if (c1 < nbc.burstMinPrice || c1 > nbc.burstMaxPrice) return res("price");
  if (c1 < nbc.burstNearHigh * x.hi6) return res("fading");
  if (x.p === null || Math.abs(x.p - c1) / c1 > nbc.burstLastTol) return res("last_mismatch");
  return res("");
}
// get_equity_tradability (read-only): all_day_tradability "tradable" = on the 24 Hour Market list. Dec 8: AAPL tradable; JEM and RETO not,
// though both print overnight on other venues (their overnight_volume in get_equity_fundamentals is not eligibility). Cached in
// ledger.tradability for overnightTradTtlH hours.
export type Trad = { t: string; allDay: boolean; tradeable: boolean; state: string | null; halts: string[] };
export function parseTradability(res: any): Trad[] {
  const list = res?.data?.results || res?.results || [];
  const out: Trad[] = [];
  for (const it of Array.isArray(list) ? list : []) {
    const t = String(it?.symbol || "").toUpperCase();
    if (!t) continue;
    const halts = Array.isArray(it.internal_halt_sessions) ? it.internal_halt_sessions.map((z: unknown) => String(z)) : [];
    out.push({ t, allDay: it.all_day_tradability === "tradable", tradeable: it.tradeable !== false, state: it.state ? String(it.state) : null, halts });
  }
  return out;
}
export function eligible24(z: Trad | null | undefined): boolean { return !!z && z.allDay && z.tradeable && (z.state ?? "active") === "active" && !z.halts.some((h) => /all.?day|overnight|24/i.test(h)); }
// The night's state (ledger.kv 'night'), keyed by its trading date. base: what he held when the night started (a ticker missing from it is
// a trade opened tonight); trades: managed overnight like after-hours day trades; n: opportunity pings sent; losses/entries count toward the
// trading day's limits (nightCarry hands them to the day session at 6:00 AM).
export type Night = { date: string; trades: Record<string, Trade>; armed: Armed[]; base: Record<string, number>; losses: number; entries: number; stopped: boolean; n: number;
  pinged?: Record<string, BurstMark>; burstLog?: Record<string, BurstMark>; lastMovers?: number; closed?: Record<string, number>; seeded?: string[]; started?: number;
  atr?: Record<string, number>; atrAt?: number };
// A new night: what he holds now, and the day trades still open from the session that just ended (day.date = the calendar day before the
// night's trading date) on stocks that trade overnight, so their stops, targets and trails carry on. A Sunday night seeds nothing: Friday's
// positions are swing holdings by then.
export function newNight(date: string, held: Pos[], day: { date?: string; trades?: Record<string, Trade> } | null, ok: (t: string) => boolean, now: number): Night {
  const trades: Record<string, Trade> = {}, seeded: string[] = [];
  if (day && day.date === addDays(date, -1)) for (const p of held) { const tr = day.trades?.[p.t]; if (tr && ok(p.t)) { trades[p.t] = { ...tr, xh: "night" }; seeded.push(p.t); } }
  return { date, trades, armed: [], base: Object.fromEntries(held.map((p) => [p.t, p.qty])), losses: 0, entries: 0, stopped: false, n: 0, seeded, started: now };
}
// 6:00 AM: the trading day's first run takes over the night's open trades (still held) with a fresh closeout state, the night's mover plans
// (planFor uses them for a pre-market fill; overnight burst plans are session-bound) and the night's stops and entries, which count toward the
// day's limits (the overnight session is part of that trading day). Nothing happened overnight: null, and the day starts exactly as before.
export function nightCarry(nt: Night | null | undefined, today: string, held: Set<string>): { trades: Record<string, Trade>; armed: Armed[]; losses: number; entries: number; stopped: boolean } | null {
  if (!nt || nt.date !== today) return null;
  const trades: Record<string, Trade> = {};
  for (const [t, tr] of Object.entries(nt.trades || {})) if (held.has(t)) trades[t] = { ...tr, xh: "night", closeWarned: false, postWarned: false, stopTold: false };
  const armed = (nt.armed || []).filter((a) => a.mode === "xh");
  if (!Object.keys(trades).length && !armed.length && !((nt.losses ?? 0) > 0) && !((nt.entries ?? 0) > 0)) return null;
  return { trades, armed, losses: nt.losses ?? 0, entries: nt.entries ?? 0, stopped: !!nt.stopped };
}
export type NightKind = "mover" | "burst";
// Ping-time gates on a qualifying overnight move: log-only switches, his daily loss limit and entry cap (counted for the night), the per-night cap.
export function nightGate(phase: NightPhase, kind: NightKind, nt: { stopped?: boolean; entries?: number; n?: number }, o: NightCfg, maxBuys: number): string | null {
  if (!o.overnightPing) return "log_only";
  if (kind === "mover" && phase === "early24" && !o.overnightEarlyPing) return "log_only";
  if (kind === "burst" && (phase === "early24" ? !o.overnightBurstEarlyPing : !o.overnightBurstPing)) return "log_only";
  if (nt.stopped) return "daily_stop";
  if ((nt.entries ?? 0) >= maxBuys) return "max_buys";
  if ((nt.n ?? 0) >= o.overnightMax) return "cap";
  return null;
}
// One overnight ping per move: the same ticker again only after overnightGapMin and overnightRealertPct higher; never on an open trade or a holding.
export function nightDedupe(nt: { trades?: Record<string, unknown>; pinged?: Record<string, BurstMark> }, t: string, now: number, p: number, o: NightCfg, held: Set<string>): string | null {
  if (nt.trades?.[t]) return "open_trade";
  if (held.has(t)) return "held";
  const b = nt.pinged?.[t];
  if (b && now - b.at < o.overnightGapMin * 60000) return "gap";
  if (b && p < (1 + o.overnightRealertPct) * b.p) return "not_higher";
  return null;
}
export function nightNote(nt: { pinged?: Record<string, BurstMark>; n: number }, t: string, now: number, p: number) { (nt.pinged ??= {})[t] = { at: now, p }; nt.n = (nt.n ?? 0) + 1; }
// Overnight orders are whole shares: with a fractional position the SELL ping says how many can go now.
export function wholeNote(qty: number): string {
  const w = Math.floor(qty + 1e-9), f = Math.round((qty - w) * 10000) / 10000;
  return f > 0 && w >= 1 ? ` Overnight orders are whole shares: sell ${w} now; the last ${f} of a share can only be sold in regular hours.` : "";
}
// Sell warnings overnight on a 24 Hour Market holding he carried in (not a managed trade), only on news since the close: the loss line crossed
// overnight, or overnightDropPct under the regular close. Each fires once a night (the caller dedupes).
export function nightHoldSignals(p: Pos, x: Row | undefined, regClose: number | null, lossPct: number, dropPct = 0.04): Ping[] {
  if (noCall(p.t, x?.name) || !x || !x.p) return [];
  const price = x.p, out: Ping[] = [], lim = sellLimit(x.bid, price);
  const line = p.avg ? rnd(p.avg * (1 - lossPct / 100)) : null, fromCost = p.avg ? (price / p.avg - 1) * 100 : null;
  const costTxt = fromCost !== null ? ` You're ${fromCost >= 0 ? "up" : "down"} ${Math.abs(fromCost).toFixed(1)}% from your ${money(p.avg)} cost.` : "";
  const how = ` Overnight (24 Hour Market): only limit orders for whole shares run now; to sell, use a limit at ${px(lim)}${x.bid ? `, just under the ${px(x.bid)} bid` : ""}.`;
  if (line && price <= line && (regClose === null || regClose > line)) {
    out.push({ t: p.t, kind: "loss_line", priority: 5, tags: ["rotating_light"], price, title: `Loss line hit overnight: ${p.t} down ${Math.abs(fromCost ?? 0).toFixed(1)}%`,
      body: `${p.t} is ${px(price)}, under your ${money(line)} loss line (${lossPct}% below your ${money(p.avg)} cost). Sell, or decide your exit now. Don't average down.${how}` });
  }
  if (regClose && regClose > 0 && price <= regClose * (1 - dropPct)) {
    out.push({ t: p.t, kind: "night_drop", priority: 4, tags: ["chart_with_downwards_trend"], price, title: `${p.t} down ${((1 - price / regClose) * 100).toFixed(1)}% overnight`,
      body: `${p.t} ${px(price)}, ${((1 - price / regClose) * 100).toFixed(1)}% under its ${px(regClose)} regular close.${costTxt} Overnight prices are thin and can snap back, so decide your exit now.${how}` });
  }
  return out;
}
export type NightTxt = { graded: number; need: number; phase: NightPhase };
function nightWhere(phase: NightPhase) { return phase === "early24" ? "24 Hour Market pre-market (only 24 Hour Market stocks trade until 6:00 AM)" : "the 24 Hour Market overnight session"; }
// "Untested so far" until the Lab has graded o.need overnight pings, and the thin-market warning.
export function nightTail(o: NightTxt) { return (o.graded >= o.need ? "" : ` Untested so far: the Lab has graded ${o.graded} of the ${o.need} overnight pings it wants before trusting these.`) + " Overnight trading is thin: spreads run wide and moves fade fast."; }
function nightNews(x: NewsFields) {
  const news = x.catalyst ? ` News: ${x.catalyst}${x.catalystSrc ? ` (${x.catalystSrc}${x.catalystAge !== null && x.catalystAge !== undefined ? ", " + ago(x.catalystAge) : ""})` : ""}.` : x.newsChecked ? " No fresh news found: be careful, this may be pure hype." : "";
  return news + (x.dilution ? ` Warning: recent share-offering news (${x.dilution}); offerings often cap or sink these moves.` : "");
}
export function nightMoverPing(x: NightRow & NewsFields, p: number, chg: number, plan: XhPlan | null, planTxt: string, o: NightTxt): Ping {
  const bits = [`up ${pctTxt(chg)}% from its ${px(x.regClose)} regular close`];
  if (x.onDollars) bits.push(`${usdCompact(x.onDollars)} traded since 7:00 PM`);
  if (x.float) bits.push(`${compact(x.float)}-share float`);
  return { t: x.t, kind: "night_mover", priority: 4, tags: ["crescent_moon", "rocket"], price: p, ...(plan ? { entry: plan.entry, stop: plan.stop, target: plan.target } : {}),
    title: `Overnight mover: ${x.t} +${pctTxt(chg)}% at ${px(p)}`,
    body: `${x.t} ${px(p)}, ${bits.join(", ")}, in ${nightWhere(o.phase)}.${nightNews(x)} ${planTxt}${nightTail(o)}`,
    extra: { chg: Math.round(chg * 10000) / 10000, dollars: x.onDollars, mode: "night", sess: o.phase } };
}
export function nightBurstPing(x: BurstRow & NewsFields, chk: BurstCheck, pl: BurstPlan, nbc: BurstCfg, mult: number, o: NightTxt): Ping {
  const usd = (v: number) => money(v, Math.abs(v) < 10 ? 2 : 0), w = Math.max(1, Math.round(nbc.burstWindow));
  const half = Math.abs(mult - 0.5) < 1e-9 ? "Half size" : `${Math.round(mult * 100)}% size`;
  const size = pl.shares < 1 ? "Your buying power can't cover a share right now."
    : `${half} (your extended-hours rule): ${pl.shares} shares (${usd(pl.dollars)})${pl.short ? ", capped by your buying power" : ""}, risking about ${usd(pl.riskUsd)}.`;
  const vx = chk.volX ?? 0, vol = vx >= 999 ? "Volume out of nowhere (nothing traded in the half hour before)" : `${Math.round(vx)}x its normal volume`;
  const tail = (pl.tied ? " " + cashLine(pl.tied) : "") + (pl.paper ? " Paper trade only: your account is under $10." : "");
  return { t: x.t, kind: "night_burst", priority: pl.paper ? 2 : 4, tags: ["crescent_moon", "zap"], price: x.c1, entry: pl.limit, stop: pl.stop, target: pl.target,
    title: (pl.paper ? "Paper " : "") + `Overnight burst: ${x.t} +${Math.round((chk.pct ?? 0) * 100)}% in ${w} min at ${p4(x.c1)}`,
    body: `Buy limit ${p4(pl.limit)}, no higher (limit orders for whole shares only): don't chase above it, cancel if not filled in ${nbc.burstFillMins} minutes. ` +
      `Stop ${p4(pl.stop)} (-${Math.round(pl.stopPct * 100)}%): Robinhood won't run a stop order overnight, so my SELL ping is your stop: sell the moment I ping. ${size} ` +
      `Sell half at ${p4(pl.target)} (+${fmtR(nbc.burstPartR)}R), then I'll trail the rest and ping you to sell. ${vol}: ${usdCompact(chk.dollars ?? 0)} traded in the last ${w} minutes in ${nightWhere(o.phase)}.` +
      `${nightNews(x)}${tail}${nightTail(o)}`,
    extra: { rv: chk.volX === null ? null : Math.round(chk.volX * 10) / 10, chg: chk.pct === null ? null : Math.round(chk.pct * 10000) / 10000, dollars: chk.dollars, paper: pl.paper, mode: "night_burst", sess: o.phase } };
}
// The daily limit, overnight: after maxLossesPerDay stops tonight, no more overnight buy pings (the stops also count toward the trading day).
export function nightStopPing(losses: number, max: number): Ping {
  return { t: "", kind: "daily_stop", priority: 4, tags: ["no_entry"], title: "Overnight limit hit: no more overnight buys",
    body: `${losses} stops hit tonight. Your rule is to stop after ${max} losses, so overnight buy pings are paused, and they count toward the coming trading day's limit. Sell warnings keep coming.` };
}
// Grading horizon for an overnight plan: the next 8:15 AM CT (before the regular open), from the CT clock at the signal.
export function nightEndAt(at: number): number { const m = ctNow(new Date(at)).mins; return at + ((m >= 495 ? 1440 - m + 495 : 495 - m) * 60000); }
