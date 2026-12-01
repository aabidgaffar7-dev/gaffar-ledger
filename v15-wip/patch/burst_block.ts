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
  for (const { x, chk } of passes) {
    const g = burstGate(bs, mins, day, cfg.maxBuysPerDay, bc), d = burstDedupe(day, x.t, now, x.c1 as number, bc, ctx.heldSet);
    let reason = blocked.has(x.t) ? "blocked" : g ?? (d.ok ? "" : d.why === "cap" ? "cap" : "dupe_" + d.why);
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

