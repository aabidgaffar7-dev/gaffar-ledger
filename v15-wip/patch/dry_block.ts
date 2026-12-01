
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
