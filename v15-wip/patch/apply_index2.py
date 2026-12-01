import sys, re
src, dst = sys.argv[1], sys.argv[2]
s = open(src).read()
P = '/home/claude/v15work/patch/'
def rep(old, new, n=1):
    global s
    c = s.count(old)
    if c != n: raise SystemExit(f"anchor count {c} != {n}: {old[:100]!r}")
    s = s.replace(old, new)
# a burst fill is managed with the burst exits
rep("newTrade(p, x, pf.plan, exitOf(cfg), {", "newTrade(p, x, pf.plan, pf.mode === \"burst\" ? burstExit(burstCfgOf(cfg)) : exitOf(cfg), {")
# fast(): the burst scan rides the 15-second loop on its cadence
rep("  if (!watching && !hotOk(peek)) return json({ skipped: \"nothing to watch\" });",
    "  // v15: the burst scan rides this loop on its own cadence (15 s 8:30-9:00, 30 s to 10:30, 60 s otherwise; the minute scan covers the rest).\n"
    "  const bc = burstCfgOf(cfg), burstOk = (d: Day) => burstOn(bc, burstSessOf(s), s.c.mins, s.close) && burstDue(s.c.mins, d.lastBurstScan, now);\n"
    "  if (!watching && !hotOk(peek) && !burstOk(peek)) return json({ skipped: \"nothing to watch\" });")
m = re.search(r"    let hot = false;\n    if \(hotOk\(day\)\) \{\n.*?      if \(r\.ping\) pings\.push\(r\.ping\);\n    \}\n", s, re.S)
if not m: raise SystemExit("fast hot block not found")
old = m.group(0)
assert "runnersOnly: true" in old and "pickSetup(" in old
call = re.search(r"const r = await pickSetup\(m, cfg, s, day, \{(.*?)\}, now\);", old, re.S).group(1)
new_call = re.sub(r"heldSet: [^,]*?\)\)\)?,", "heldSet: heldNow,", call, count=1)
new_call = re.sub(r"tied: tiedOf\(heldList, \{\}\)", "tied: tiedNow", new_call)
assert "heldSet: heldNow," in new_call and "tied: tiedNow" in new_call, new_call
new = ("    let hot = false, bursts: Record<string, unknown> | null = null;\n"
       "    const heldList = (((await kvGet(\"positions\"))?.list || []) as Pos[]).filter((p) => p.qty > 0 && !NO_CALLS.has(p.t));\n"
       "    const heldNow = new Set(heldList.map((p) => p.t)), tiedNow = tiedOf(heldList, {});\n"
       "    if (burstOk(day)) {\n"
       "      try { const b = await burstStep(m, cfg, s, day, now, { acct, heldSet: heldNow, tied: tiedNow, notes, marks }); pings.push(...b.pings); bursts = { rows: b.rows, bursts: b.evs.length, pinged: b.pings.length, splits: b.splits }; }\n"
       "      catch (e) { if (isRateLimit(e)) throw e; notes.push(\"bursts: \" + String(e).slice(0, 140)); }\n"
       "    }\n"
       "    if (hotOk(day)) {\n"
       "      hot = true;\n"
       "      const r = await pickSetup(m, cfg, s, day, {" + new_call + "}, now);\n"
       "      if (r.ping) pings.push(r.ping);\n"
       "    }\n")
s = s.replace(old, new)
rep("{ watched: syms.length, pings: pings.length, sent, hot });\n    return json({ ok: true, watched: syms.length, pings: pings.length, sent, hot });",
    "{ watched: syms.length, pings: pings.length, sent, hot, bursts });\n    return json({ ok: true, watched: syms.length, pings: pings.length, sent, hot, bursts });")
# /dry?burst=1
rep("  if (url.searchParams.get(\"xh\")) return json(await dryXh(m, cfg, url, notes));",
    "  if (url.searchParams.get(\"xh\")) return json(await dryXh(m, cfg, url, notes));\n  if (url.searchParams.get(\"burst\")) return json(await dryBurst(m, cfg, url, notes));")
i = s.index("// ---------- replay: what the current runner rules")
s = s[:i] + open(P + "dry_block.ts").read().lstrip("\n") + "\n" + s[i:]
# /grade: burst pings, and &bursts=1 for every logged burst
rep("  const write = url.searchParams.get(\"write\") === \"1\", cfg = await loadCfg(), xo: ExitOpts = { ...EXIT_DEFAULTS, ...exitOf(cfg) };\n"
    "  const sigs = await sql`select id, ts, t, kind, entry, stop, target, text from ledger.signals\n"
    "    where date = ${d}::date and kind in ('breakout', 'pullback') and entry is not null and stop is not null order by ts`;",
    "  const write = url.searchParams.get(\"write\") === \"1\", cfg = await loadCfg(), xo: ExitOpts = { ...EXIT_DEFAULTS, ...exitOf(cfg) };\n"
    "  // v15: burst pings are graded with gradeBurst (the limit within 2 minutes, then the burst exits); &bursts=1 grades every logged burst\n"
    "  // (ledger.bursts, pinged or not) from its plan, for the Lab's out-of-sample check of the rule.\n"
    "  const bursts = url.searchParams.get(\"bursts\") === \"1\", bc = burstCfgOf(cfg);\n"
    "  const sigs = bursts\n"
    "    ? await sql`select id, ts, t, 'burst' as kind, (plan->>'limit')::numeric as entry, (plan->>'stop')::numeric as stop, (plan->>'target')::numeric as target, session, '' as text\n"
    "      from ledger.bursts where date = ${d}::date and plan is not null order by ts`\n"
    "    : await sql`select id, ts, t, kind, entry, stop, target, null as session, text from ledger.signals\n"
    "      where date = ${d}::date and kind in ('breakout', 'pullback', 'burst') and entry is not null and stop is not null order by ts`;")
rep("start_time: `${d}T08:00:00Z`, end_time: `${d}T23:00:00Z`, interval: \"minute\", bounds: \"extended\" })));\n  const rows:",
    "start_time: `${d}T08:00:00Z`, end_time: new Date(Date.parse(d + \"T00:00:00Z\") + 86400000).toISOString().slice(0, 10) + \"T01:00:00Z\", interval: \"minute\", bounds: \"extended\" })));\n  const rows:")
rep("    const g = gradePing(bars[x.t] || [], { kind: x.kind,", "    const g = x.kind === \"burst\" ? gradeBurst(bars[x.t] || [], { entry: Number(x.entry), stop: Number(x.stop), at, sess: (x.session || null) as BurstSess | null }, closeMins, bc) : gradePing(bars[x.t] || [], { kind: x.kind,")
rep("    if (write && g.outcome !== \"no_data\") await sql`update ledger.signals set outcome = ${g.outcome}, r = ${g.r}, graded_at = now() where id = ${x.id}`;",
    "    if (write && g.outcome !== \"no_data\") {\n"
    "      if (bursts) await sql`update ledger.bursts set outcome = ${g.outcome}, r = ${g.r}, graded_at = now() where id = ${x.id}`;\n"
    "      else await sql`update ledger.signals set outcome = ${g.outcome}, r = ${g.r}, graded_at = now() where id = ${x.id}`;\n"
    "    }")
rep("  return json({ date: d, exits: xo, written: write,", "  return json({ date: d, exits: xo, burstExits: burstExit(bc), bursts, written: write,")
# /status
rep("pmAlerts: day.pmAlerts ?? 0 } : null", "pmAlerts: day.pmAlerts ?? 0, burstPings: day.burstN ?? 0, lastBurstScan: day.lastBurstScan ? new Date(day.lastBurstScan).toISOString() : null } : null")
open(dst, 'w').write(s)
print("phase 2 ok")
