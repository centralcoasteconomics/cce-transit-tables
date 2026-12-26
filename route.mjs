// The best single route at each stop (2026-12-26). A stop's `am` and `pm` add up every route that
// calls there. The AHSC proximity rule (§33004(a)(1)(H)(1)) asks for service "two or more times on
// the same route" in 7 to 9 a.m. and in 4 to 6 p.m., so a stop where three routes call once each
// must not read as met. Each stop now also carries:
//   rAm, rPm: the departures of ONE route in the two windows, the route with the most in its
//             thinner window. Both numbers are always the same route's.
// and each table carries the mark:
//   routeCounts: [ "<label>", ... ]  the feeds whose every stop here has rAm and rPm.
// A stop copied from a table built before this (carry.mjs) has neither number, and its feed is left
// out of the mark. The numbers are never filled in from `am` and `pm`: a stop without them is
// unknown, not met. A reader that does not know these fields ignores them.

/** Adds one trip's departures at one stop to its route. A trip that names no route is not counted. */
export function addRoute(byRoute, routeId, am, pm) {
  if (!routeId || (!am && !pm)) return
  const r = byRoute.get(routeId)
  if (r) { r.am += am; r.pm += pm } else byRoute.set(routeId, { am, pm })
}

/** One route's counts: the most in the thinner window, then the most in all. Never a mix of two routes. */
export function bestRoute(byRoute) {
  let best = { am: 0, pm: 0 }
  for (const r of byRoute.values()) {
    const d = Math.min(r.am, r.pm) - Math.min(best.am, best.pm)
    // The last step (more in the morning) only keeps the file the same when the feed's rows change order.
    if (d > 0 || (d === 0 && (r.am + r.pm > best.am + best.pm || (r.am + r.pm === best.am + best.pm && r.am > best.am)))) best = r
  }
  return { rAm: best.am, rPm: best.pm }
}

// What prints as nothing, breaks a line or turns the reading direction, and half characters: never part of a name.
const NOT_IN_A_NAME = /[\p{Cc}\p{Cf}\p{Cs}\p{Default_Ignorable_Code_Point}\u2028\u2029]/gu
/** A feed's own route name as plain text: cleaned, spaces joined, at most 30 whole characters. The app's bestRoute.ts does the same. */
export const cleanName = (raw) => Array.from(String(raw ?? '').slice(0, 400).replace(/[\t\r\n\u2028\u2029]+/g, ' ').replace(NOT_IN_A_NAME, '').replace(/\s+/g, ' ').trim()).slice(0, 30).join('').trim()
const MAX_NAMES = 12

/**
 * The names of the routes seen in the two windows, only for a stop whose totals reach two in each while no single route
 * id does. An agency can list one line under two ids (10N and 10S), so there the app asks the member to confirm, and
 * the names say which routes to look at. Ids are never joined. `names` maps a route id to its name; a route without one
 * goes by its id. Any other stop gets nothing. The first 12 names are kept, and `routesMore` says how many more there are.
 */
export function routesToConfirm(byRoute, am, pm, names) {
  const { rAm, rPm } = bestRoute(byRoute)
  if (am < 2 || pm < 2 || (rAm >= 2 && rPm >= 2)) return {}
  const list = [...new Set([...byRoute.keys()].map((id) => cleanName(names.get(id)) || cleanName(id)).filter(Boolean))]
  // Always in one order, so the file does not change when the feed's rows do.
  list.sort((a, b) => a.localeCompare(b, 'en', { numeric: true }) || (a < b ? -1 : 1))
  if (!list.length) return {}
  return { routes: list.slice(0, MAX_NAMES), ...(list.length > MAX_NAMES ? { routesMore: list.length - MAX_NAMES } : {}) }
}

/** The feeds whose every stop in this table carries both numbers. A feed with no stops here is left out. */
export function routeCountFeeds(stops, labels) {
  const has = new Map()
  for (const s of stops) has.set(s.feedSource, (has.get(s.feedSource) ?? true) && Number.isInteger(s.rAm) && Number.isInteger(s.rPm))
  return labels.filter((l) => has.get(l) === true)
}
