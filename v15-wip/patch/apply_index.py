import sys, re
src, dst = sys.argv[1], sys.argv[2]
s = open(src).read()
P = '/home/claude/v15work/patch/'
def rep(old, new, n=1):
    global s
    c = s.count(old)
    if c != n: raise SystemExit(f"anchor count {c} != {n}: {old[:90]!r}")
    s = s.replace(old, new)
def after_line(anchor, add):
    global s
    i = s.index(anchor); j = s.index("\n", i) + 1
    s = s[:j] + add + s[j:]
# header
after_line("GET /dry?k=&xh=1[&at=ISO time]",
 "//         GET /dry?k=&burst=1[&at=ISO time] (v15: the burst scan with every row's verdict and the pings it would send; nothing sent or saved)\n"
 "//         GET /grade?k=&d=YYYY-MM-DD&bursts=1[&write=1] (v15: every logged burst of a day, pinged or not, graded from its plan; write=1 saves outcome and r)\n"
 "// v15 burst detector (Nov 29): a ping the moment a runner-universe stock explodes (up 15%+ over 5 one-minute candles on 10x its normal\n"
 "// volume with $750K+ traded) in pre-market, regular hours or after-hours, led by a limit anchored to the signal candle; ledger.bursts logs every burst.\n")
# imports
rep("import { acctFresh, armOf,", "import { BURST_DEFAULTS, burstArmed, burstCfgOf, burstCheck, burstDedupe, burstDue, burstEvery, burstExit, burstGate, burstLogDue, burstNote, burstOn, burstPing, burstPlan, burstQuotes, burstScan, burstSessOf, burstSplit, gradeBurst, scanTotal, toBurstRows, uniqRows, type BurstCfg, type BurstCheck, type BurstPlan, type BurstRow, type BurstSess, acctFresh, armOf,")
# Day and Cfg types, defaults
rep("closed?: Record<string, number> };", "closed?: Record<string, number>;\n  bursts?: Record<string, { at: number; p: number }>; burstN?: number; burstLog?: Record<string, { at: number; p: number }>; lastBurstScan?: number }; // v15 burst state")
rep("type Cfg = Risk & {", "type Cfg = Risk & BurstCfg & {")
rep("const CFG_DEFAULTS: Cfg = { ...DEFAULT_RISK, lossPct: 8,", "// v15: the burst detector's keys (BURST_DEFAULTS in logic.ts: burst on/off, burstPct, burstVolX, burstMinDollarVol, burstMax, burstGapMin, ...) are\n// tunable here too. The sizing keys above stay his rules.\nconst CFG_DEFAULTS: Cfg = { ...DEFAULT_RISK, ...BURST_DEFAULTS, lossPct: 8,")
# setups: a burst plan blocks a same-ticker setup ping for burstGapMin; the 8:35 plan load ignores pre-market and burst plans
rep("const recent = new Set(day.armed.filter((a) => a.mode !== \"xh\" && now - a.at < 90 * 60000).map((a) => a.t));",
    "const recent = new Set(day.armed.filter((a) => a.mode !== \"xh\" && now - a.at < (a.mode === \"burst\" ? cfg.burstGapMin : 90) * 60000).map((a) => a.t)); // v15: a burst plan blocks it for burstGapMin")
if "|| day.armed.some((a) => a.t === t)) continue;" in s:
    rep("|| day.armed.some((a) => a.t === t)) continue;", "|| hasDayPlan(day.armed, t)) continue; // v15 (v14 backlog 00): pre-market and burst plans don't block the watch list")
# burst functions
rep("// ---------- the minute-by-minute scan ----------", open(P + "burst_block.ts").read() + "// ---------- the minute-by-minute scan ----------")
# scan(): pre-market and after-hours run every minute while the burst scan is on
rep("if (!scanDue(s, cfg, holding)) return json({ skipped: `${phaseOf(s)}: not due this minute` });",
    "if (!scanDue(s, cfg, holding) && !((s.pre || s.post) && burstOn(burstCfgOf(cfg), burstSessOf(s), s.c.mins, s.close))) return json({ skipped: `${phaseOf(s)}: not due this minute` }); // v15: bursts every minute")
# runScan: the burst step before the pre-market alerts
rep("    // 0a) pre-market runner alerts",
"""    // 0') v15 burst detector, every session he can trade, on the burstDue cadence (this loop: every minute; the 15-second loop takes the faster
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
    // 0a) pre-market runner alerts""")
rep("const counts = { held: held.length, watched: syms.length, rows: rows.length, setups: setupsFound, pings: pings.length, sent, paper };",
    "const counts = { held: held.length, watched: syms.length, rows: rows.length, setups: setupsFound, pings: pings.length, sent, paper, bursts: burstInfo };")
rep("planFor(day.armed, p.t, day.closed?.[p.t], { open: phase === \"open\", fill: p.avg })", "planFor(day.armed, p.t, day.closed?.[p.t], { open: phase === \"open\", fill: p.avg, now })")
open(dst, 'w').write(s)
print("phase 1 ok")
