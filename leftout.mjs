// An agency left out (2026-12-26). `leftOut` in transitFeeds.json lists feed ids that are not to be read,
// for an agency that does not allow this use of its feed. Their stops leave the public table the same
// night, whatever else happens: they are taken out of the previous table before anything is compared with
// it or carried from it, and that cleaned table is written first, so a county held back that night
// is held without them. The table says nothing of the agency; the app knows its region (its
// src/shared/transitLeftOut.ts) and tells a reader that the timetable is not included.

/** The registry's feeds by county, without the ones left out, and the labels left out per county. */
export function splitLeftOut(counties, leftOut = []) {
  const all = Object.values(counties).flat()
  const wrong = leftOut.filter((id) => !all.some((f) => f.id === id))
  if (wrong.length) throw new Error(`leftOut names no feed: ${wrong.join(', ')}`)
  // By label: one agency has an id per county it is registered in, and naming one of them names the agency.
  const out = new Set(all.filter((f) => leftOut.includes(f.id)).map((f) => f.label))
  return {
    feeds: Object.fromEntries(Object.entries(counties).map(([c, fs]) => [c, fs.filter((f) => !out.has(f.label))])),
    labels: Object.fromEntries(Object.entries(counties).map(([c, fs]) => [c, fs.filter((f) => out.has(f.label)).map((f) => f.label)]))
  }
}

/** A table without those labels, or null when it holds none of them. */
export function cleaned(table, labels) {
  const out = new Set(labels)
  const keep = (l) => !out.has(l)
  const held = table && (table.stops.some((s) => out.has(s.feedSource)) || (table.feeds ?? []).some((l) => out.has(l)))
  if (!held) return null
  const t = { ...table, stops: table.stops.filter((s) => keep(s.feedSource)) }
  for (const k of ['feeds', 'routeCounts', 'carriedPastLimit']) if (Array.isArray(t[k])) t[k] = t[k].filter(keep)
  for (const k of ['service', 'carried', 'fallback']) if (t[k]) t[k] = Object.fromEntries(Object.entries(t[k]).filter(([l]) => keep(l)))
  return t
}
