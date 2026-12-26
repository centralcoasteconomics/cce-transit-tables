// Each feed's own service dates (2026-12-25). When a feed has no service on the coming Wednesday
// the reader counts another weekday, so an expired timetable still yields stops, and the county's
// one `refDate` hides it. Each table now says, per feed label, which days the feed covers:
//   service: { "<label>": { first, last, ref, weekFrom, inWeek } }
// first and last are the first and last days with any service, ref the weekday counted, weekFrom
// the first of the seven days read tonight, inWeek whether any of them has service. All dates are
// YYYYMMDD; first and last are null and ref is 'none' when the feed lists no service at all.
// The app decides what is out of date from `last` and its own day, so a held table ages correctly.
// A reader that does not know `service` ignores it.

const DAY = 86400000
const toMs = (key) => { const s = String(key); return Date.UTC(+s.slice(0, 4), +s.slice(4, 6) - 1, +s.slice(6, 8)) }
const toKey = (ms) => new Date(ms).toISOString().slice(0, 10).replace(/-/g, '')
/** How far in from a calendar edge to look for a day that really runs. */
const EDGE_DAYS = 400

/**
 * @param {Array<{service_id: string, days: boolean[], start: number, end: number}>} calendar
 * @param {Map<string, {add: Set<string>, remove: Set<string>}>} calendarDates
 * @param {Set<string>} tripServices service ids that have trips; a service with no trips is not service
 * @param {string} ref the weekday the reader counted, or 'none'
 * @param {string} today YYYYMMDD
 */
export function feedService(calendar, calendarDates, tripServices, ref, today) {
  const rows = calendar.filter((c) => tripServices.has(c.service_id) && c.days.some(Boolean) && Number.isFinite(toMs(c.start)) && Number.isFinite(toMs(c.end)))
  const runs = (ms) => {
    const key = toKey(ms), n = Number(key), dow = new Date(ms).getUTCDay(), ex = calendarDates.get(key)
    for (const id of ex?.add ?? []) if (tripServices.has(id)) return true
    return rows.some((c) => n >= c.start && n <= c.end && c.days[dow] && !ex?.remove.has(c.service_id))
  }
  const added = [...calendarDates].filter(([k, e]) => /^\d{8}$/.test(k) && [...e.add].some((id) => tripServices.has(id))).map(([k]) => toMs(k))
  const edge = (from, step) => { for (let i = 0; i <= EDGE_DAYS; i++) if (runs(from + i * step * DAY)) return toKey(from + i * step * DAY); return null }
  const starts = [...rows.map((c) => toMs(c.start)), ...added], ends = [...rows.map((c) => toMs(c.end)), ...added]
  const min = (a) => a.reduce((x, y) => Math.min(x, y), Infinity), max = (a) => a.reduce((x, y) => Math.max(x, y), -Infinity)
  const t = toMs(today)
  return {
    first: starts.length ? edge(min(starts), 1) : null,
    last: ends.length ? edge(max(ends), -1) : null,
    ref,
    weekFrom: today,
    inWeek: [0, 1, 2, 3, 4, 5, 6].some((i) => runs(t + i * DAY))
  }
}

/** A carried feed keeps the dates it was last read with; a previous table without them has none to keep. */
export function carriedService(prev, labels) {
  return Object.fromEntries(labels.filter((l) => prev?.service?.[l]).map((l) => [l, prev.service[l]]))
}

/** The log line for a feed whose timetable has ended or has no service this week, or null. */
export function serviceWarning(s, today) {
  if (s.last && s.last < today) return `TIMETABLE ENDED ${s.last}: look for the agency's newer file`
  if (!s.inWeek) return `no service in the week of ${s.weekFrom} (runs ${s.first ?? 'never'} to ${s.last ?? 'never'}; counted ${s.ref})`
  return null
}
