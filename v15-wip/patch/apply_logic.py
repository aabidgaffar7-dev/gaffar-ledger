import sys
src, dst = sys.argv[1], sys.argv[2]
s = open(src).read()
def rep(old, new, n=1):
    global s
    c = s.count(old)
    if c != n: raise SystemExit(f"anchor count {c} != {n}: {old[:100]!r}")
    s = s.replace(old, new)
# no calls on ANT-linked funds whose names say "ANT" rather than "Anthropic" (Defiance 2X ANT Long, ANTC, was +30% on Nov 30)
rep('export function noCall(t: string, name?: string | null) { return NO_CALLS.has(t) || /\\banthropic\\b/i.test(name || "");',
    'export function noCall(t: string, name?: string | null) { return NO_CALLS.has(t) || /\\banthropic\\b/i.test(name || "") || /\\bANT\\b/.test(name || ""); /* v15: "2X ANT Long" funds too */')
rep('export type Mode = "std" | "runner" | "etf" | "xh";', 'export type Mode = "std" | "runner" | "etf" | "xh" | "burst";')
rep("stopTold?: boolean; postWarned?: boolean };", "stopTold?: boolean; postWarned?: boolean; burst?: boolean };")
old_nt = s[s.index("  // v14: an extended-hours plan (mode \"xh\") is managed with the runner exits.\n"):s.index("export function planFor") ]
assert old_nt.count("...(rx ? { ex: rx } : {}), ...(opts.re ? { re: true } : {}) };") == 1
new_nt = old_nt.replace('  // v14: an extended-hours plan (mode "xh") is managed with the runner exits.\n',
  '  // v14: an extended-hours plan (mode "xh") is managed with the runner exits. v15: so is a burst plan (mode "burst"), with the\n  // burst exits the caller passes as ex (burstExit: no breakeven before +2R, half at +2R, the rest kept at +0.5R and trailed).\n')
new_nt = new_nt.replace('mode: Mode = m0 === "xh" ? "runner" : m0;', 'mode: Mode = m0 === "xh" || m0 === "burst" ? "runner" : m0, bt = m0 === "burst" ? { burst: true } : {};')
new_nt = new_nt.replace("lastTrail: plan.stop, ...(rx ? { ex: rx } : {}) };", "lastTrail: plan.stop, ...(rx ? { ex: rx } : {}), ...bt };")
new_nt = new_nt.replace("...(rx ? { ex: rx } : {}), ...(opts.re ? { re: true } : {}) };", "...(rx ? { ex: rx } : {}), ...(opts.re ? { re: true } : {}), ...bt };")
assert new_nt.count("...bt") == 2 and "bt = m0" in new_nt, "newTrade patch failed"
s = s.replace(old_nt, new_nt)
# planFor: burst plans only for a fill near their entry, in the session they were made in, within BURST_PLAN_MINS
rep("export function planFor(armed: Armed[], t: string, closedAt?: number | null, o: { open?: boolean; fill?: number | null } = {}): { plan: { stop: number; target: number; mode?: Mode } | null; mode?: Mode; re: boolean } {\n  const a = armed.filter((z) => z.t === t && !(o.open && z.mode === \"xh\")).pop();",
    "// v15 (o.now): a burst plan (a limit \"no higher\", cancelled after 2 minutes) applies only in the session it was made in and within\n"
    "// BURST_PLAN_MINS of the ping, and only to a fill within BURST_PLAN_GAP of its entry; otherwise the fill gets fresh levels.\n"
    "export const BURST_PLAN_GAP = 0.05, BURST_PLAN_MINS = 20;\n"
    "export function planFor(armed: Armed[], t: string, closedAt?: number | null, o: { open?: boolean; fill?: number | null; now?: number } = {}): { plan: { stop: number; target: number; mode?: Mode } | null; mode?: Mode; re: boolean } {\n"
    "  const stale = (z: Armed) => z.mode === \"burst\" && o.now !== undefined && (o.now - z.at > BURST_PLAN_MINS * 60000 || burstSession(new Date(z.at)) !== burstSession(new Date(o.now)));\n"
    "  const a = armed.filter((z) => z.t === t && !(o.open && z.mode === \"xh\") && !stale(z)).pop();")
rep("  if (o.fill && o.fill > 0 && Math.abs(a.entry - o.fill) > PLAN_MAX_GAP * o.fill) return { plan: null, mode: a.mode, re: false };",
    "  if (o.fill && o.fill > 0 && Math.abs(a.entry - o.fill) > (a.mode === \"burst\" ? BURST_PLAN_GAP : PLAN_MAX_GAP) * o.fill) return { plan: null, mode: a.mode, re: false };")
rep('// v14.1: an extended-hours plan doesn\'t keep the 8:35 morning plan from arming (LAB_NOTES backlog 00).\nexport function hasDayPlan(armed: Armed[], t: string) { return armed.some((a) => a.t === t && a.mode !== "xh"); }',
    '// v14.1: an extended-hours plan doesn\'t keep the 8:35 morning plan from arming (LAB_NOTES backlog 00); v15: nor does a burst plan.\nexport function hasDayPlan(armed: Armed[], t: string) { return armed.some((a) => a.t === t && a.mode !== "xh" && a.mode !== "burst"); }')
old_tp = """export function trackingPing(tr: Trade): Ping {
  const exit = tr.mode === "runner" ? "No fixed target: the stop trails the move up" : `target ${money(tr.target)}, then the stop trails the move up`;"""
new_tp = """export function trackingPing(tr: Trade): Ping {
  const ex = { ...RUNNER_EXIT, ...(tr.ex || {}) };
  const exit = tr.burst ? `sell half at ${px(rnd(tr.avg + ex.part * (tr.avg - tr.stop)))} (+${fmtR(ex.part)}R), then the rest's stop moves to +${fmtR(ex.keep)}R and trails the move up`
    : tr.mode === "runner" ? "No fixed target: the stop trails the move up" : `target ${money(tr.target)}, then the stop trails the move up`;"""
rep(old_tp, new_tp)
rep(""": tr.src === "auto" ? " (levels set from today's volatility)" : " (levels from the setup)"}. I'll ping you when to sell.` };""",
    """: tr.src === "auto" ? " (levels set from today's volatility)" : tr.burst ? " (levels from the burst ping)" : " (levels from the setup)"}. I'll ping you when to sell.` };""")

# Lab addendum (Nov 30) 1: stale extended-hours fields. Right after the close tradeAllDay.price and volumePostMarket can still hold the
# previous extended session (AEHL "+52% at $19.52" at 3:00:01 PM Nov 30; it never traded above $14.01 after the close).
rep("export const LOW15 = 'low(candleCount=3, candlePeriod=\"5m\", session=\"all\")';",
    "export const LOW15 = 'low(candleCount=3, candlePeriod=\"5m\", session=\"all\")';\nexport const HI15 = 'high(candleCount=3, candlePeriod=\"5m\", session=\"all\")'; // v15 (Lab Nov 30): the stale-price guard")
rep('      { display_name: "Low 15m", expression: LOW15 },\n      { display_name: "Avg day volume", expression: AVGV },',
    '      { display_name: "Low 15m", expression: LOW15 },\n      { display_name: "High 15m", expression: HI15 },\n      { display_name: "Avg day volume", expression: AVGV },')
rep('columns: [{ display_name: "Spread $", expression: "quote.spread" }, { display_name: "Low 15m", expression: LOW15 }, ...HALT_COLS],',
    'columns: [{ display_name: "Spread $", expression: "quote.spread" }, { display_name: "Low 15m", expression: LOW15 }, { display_name: "High 15m", expression: HI15 }, ...HALT_COLS],')
rep("ahChg?: number | null; ahVol?: number | null };", "ahChg?: number | null; ahVol?: number | null; high15?: number | null };")
rep('ahChg: num(c["AH chg"]), ahVol: num(c["AH volume"]) };', 'ahChg: num(c["AH chg"]), ahVol: num(c["AH volume"]), ...(c["High 15m"] !== undefined ? { high15: num(c["High 15m"]) } : {}) };')
rep("export function premarketPick(rows: Row[], n = 3, minDollarVol = 500000): Watch[] {",
    "// v15 (Lab Nov 30): an extended-hours price must sit inside the recently traded range (15-minute high +10%, low -10%) when the scan\n"
    "// returns it; a stale price from the previous session fails (AEHL at 3:00 PM Nov 30). Burst pings have the same guard as last_mismatch.\n"
    "export function freshPrice(x: Row) { return !!x.p && !(x.high15 !== null && x.high15 !== undefined && x.p > x.high15 * 1.1) && !(x.low15 !== null && x.low15 !== undefined && x.p < x.low15 * 0.9); }\n"
    "export function premarketPick(rows: Row[], n = 3, minDollarVol = 500000): Watch[] {")
rep("    .filter((x) => x.p && x.chg !== null && x.chg >= 0.08 && !noCall(x.t, x.name) && !halted(x) && (x.pmDv ?? 0) >= minDollarVol",
    "    .filter((x) => x.p && x.chg !== null && x.chg >= 0.08 && !noCall(x.t, x.name) && !halted(x) && freshPrice(x) && (x.pmDv ?? 0) >= minDollarVol")
rep("&& x.float !== null && x.float !== undefined && x.float <= RUNNER_MAX_FLOAT && !halted(x) && !noCall(x.t, x.name)",
    "&& x.float !== null && x.float !== undefined && x.float <= RUNNER_MAX_FLOAT && !halted(x) && !noCall(x.t, x.name) && freshPrice(x)")
# Lab addendum 2: Anthropic-linked funds by ticker too
rep('export const NO_CALLS = new Set(["ANT", "ANTU"]);', 'export const NO_CALLS = new Set(["ANT", "ANTU", "ANTC", "ANTO", "AIL"]); // v15: the 2x Anthropic funds (Lab Nov 30)')

s = s.rstrip("\n") + "\n\n" + open('/home/claude/v15work/patch/logic_block.ts').read()
open(dst, 'w').write(s)
print("logic ok")
