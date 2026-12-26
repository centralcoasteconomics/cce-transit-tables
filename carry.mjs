// Per-feed hold (2026-10-21). Before this, one failing feed held its whole county: a bad
// Metrolink night kept six counties' tables at last night's data, every other operator in them
// included. Now a feed that contributed last night and failed tonight keeps ITS OWN stops from
// the previous table (each stop carries `feedSource` = the feed's label), and every feed that
// answered publishes fresh. The carried feed is written down in the table (`carried`, label to
// the first night it was carried) so the data says how old it is.
//
// Past MAX_CARRY_NIGHTS (2026-12-26). The county used to be held whole, which froze every other
// operator and still served the same old stops of the failing feed. Now only that feed is marked:
// its stops stay, the table lists it in `carriedPastLimit`, the run goes red unless the outage is
// acknowledged, and the county's other feeds go on publishing. The stops are not left out: a report
// beside one would then say there is no stop, which nobody has read. Their own service dates, where
// the feed was read with them, stay in `service`, so a reader still sees the day its timetable ends.

export const MAX_CARRY_NIGHTS = 7

const dayNum = (ymd) => Date.UTC(+ymd.slice(0, 4), +ymd.slice(4, 6) - 1, +ymd.slice(6, 8)) / 86400000

/**
 * @param {{feeds?: string[], stops: Array<{feedSource?: string}>, carried?: Record<string, string>, generatedAt?: string} | null} prev
 * @param {string[]} dropped labels that contributed to `prev` and failed tonight
 * @param {string} today YYYYMMDD
 * @returns {{ ok: boolean, stops: object[], carried: Record<string, string>, pastLimit: string[], reason: string }}
 *   pastLimit: the carried labels that have reached MAX_CARRY_NIGHTS
 */
export function carryDropped(prev, dropped, today) {
  const carried = {}
  const pastLimit = []
  const stops = []
  for (const label of dropped) {
    const own = (prev?.stops ?? []).filter((s) => s.feedSource === label)
    // Listed last night with no stops of its own (no peak service that week, say): there is nothing to lose, so it
    // is written down as carried and holds nobody. A label the last table does not list is still refused.
    if (own.length === 0 && !prev?.feeds?.includes(label)) return { ok: false, stops: [], carried: {}, pastLimit: [], reason: `${label} has no stops of its own in the previous table` }
    // A table that was itself held is as old as its generatedAt: count from there, never from tonight.
    const built = typeof prev?.generatedAt === 'string' ? prev.generatedAt.slice(0, 10).replace(/-/g, '') : null
    const since = prev?.carried?.[label] ?? (built && built < today ? built : today)
    if (dayNum(today) - dayNum(since) >= MAX_CARRY_NIGHTS) pastLimit.push(label)
    carried[label] = since
    stops.push(...own)
  }
  return { ok: true, stops, carried, pastLimit, reason: '' }
}
