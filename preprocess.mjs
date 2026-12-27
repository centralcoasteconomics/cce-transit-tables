#!/usr/bin/env node
/**
 * GTFS → compact peak-headway tables for Site Due Diligence (cloud engine).
 *
 * For every stop in every county feed: AM (7–9a) and PM (4–6p) peak departure counts
 * on a representative weekday, plus the best route type serving it. The cloud engine
 * filters these by radius and applies the same headway math as the desktop engine
 * (headway = 120min / departures; frequency test = both windows ≤ 30min) — so the
 * heavy 20MB+ feed parsing happens here (GitHub Actions, nightly), not in the Worker.
 *
 * Each stop also carries its best single route's own counts, rAm and rPm (route.mjs).
 * Output: tables/<county>.json
 * Parity source: app src/main/connectors/transit/gtfs.ts (2026-08; keep in sync).
 */
import { readFile } from 'node:fs/promises'
import { unzipSync, strFromU8 } from 'fflate'
import { parse } from 'csv-parse/sync'
import { writeFileSync, mkdirSync, readFileSync, existsSync } from 'node:fs'
import { recordNight, flapStatus } from './flap.mjs'
import { carryDropped, MAX_CARRY_NIGHTS } from './carry.mjs'
import { downloadWithFallback, fallbackBehind } from './fallback.mjs'
import { feedService, carriedService, serviceWarning } from './service.mjs'
import { addRoute, bestRoute, routeCountFeeds } from './route.mjs'
import { splitLeftOut, cleaned } from './leftout.mjs'

const AM_START = 7 * 3600, AM_END = 9 * 3600
const PM_START = 16 * 3600, PM_END = 18 * 3600

// Feeds come from the app's shared registry so the two can never drift. If that file is
// unreachable (a standalone CI checkout), fail loudly rather than silently building
// tables for fewer counties than the app believes are covered.
const REGISTRY_URL = new URL('./transitFeeds.json', import.meta.url)
const registry = JSON.parse(await readFile(REGISTRY_URL, 'utf8'))
// Canonical keys are lowercase-with-spaces; table filenames are hyphenated.
// Feeds named in the registry's `leftOut` are not read, and their stops leave the tables (leftout.mjs).
const split = splitLeftOut(registry.counties, registry.leftOut)
const COUNTY_FEEDS = Object.fromEntries(
  Object.entries(split.feeds).map(([k, v]) => [k.replace(/\s+/g, '-'), v])
)
const LEFT_OUT = Object.fromEntries(Object.entries(split.labels).map(([k, v]) => [k.replace(/\s+/g, '-'), v]))

const toSec = (t) => {
  if (!t) return null
  const p = t.split(':')
  if (p.length < 3) return null
  const s = Number(p[0]) * 3600 + Number(p[1]) * 60 + Number(p[2])
  return Number.isFinite(s) ? s : null
}
const csv = (buf) => buf ? parse(strFromU8(buf), { columns: true, skip_empty_lines: true, bom: true, relax_column_count: true, trim: true }) : []
const ymd = (d) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`

// Representative-weekday service selection — ported verbatim in behavior from gtfs.ts.
function computeActiveServices(calendar, calendarDates) {
  const minStart = calendar.reduce((m, c) => Math.min(m, c.start), Infinity)
  const activeFor = (d) => {
    const key = Number(ymd(d)), dow = d.getDay(), ids = new Set()
    for (const c of calendar) if (key >= c.start && key <= c.end && c.days[dow]) ids.add(c.service_id)
    const ex = calendarDates.get(String(key))
    if (ex) { for (const s of ex.add) ids.add(s); for (const s of ex.remove) ids.delete(s) }
    return ids
  }
  const base = new Date()
  const wed = new Date(base); wed.setDate(base.getDate() + ((3 - base.getDay() + 7) % 7))
  const candidates = [wed]
  if (Number.isFinite(minStart)) {
    const s = String(minStart)
    const mid = new Date(Number(s.slice(0, 4)), Number(s.slice(4, 6)) - 1, Number(s.slice(6, 8)))
    mid.setDate(mid.getDate() + ((3 - mid.getDay() + 7) % 7) + 7)
    candidates.push(mid)
  }
  for (const c of candidates) { const ids = activeFor(c); if (ids.size > 0) return { ids, label: ymd(c) } }
  const scanStart = Number.isFinite(minStart)
    ? new Date(Number(String(minStart).slice(0, 4)), Number(String(minStart).slice(4, 6)) - 1, Number(String(minStart).slice(6, 8)))
    : new Date()
  for (let i = 0; i < 400; i++) {
    const d = new Date(scanStart); d.setDate(scanStart.getDate() + i)
    if (d.getDay() === 0 || d.getDay() === 6) continue
    const ids = activeFor(d)
    if (ids.size > 0) return { ids, label: ymd(d) }
  }
  return { ids: new Set(), label: 'none' }
}

const freqCountInWindow = (f, ws, we) => {
  const a = Math.max(f.start, ws), b = Math.min(f.end, we)
  return b <= a ? 0 : Math.floor((b - a) / f.headway) + 1
}
const routeTypeToStop = (rt) => rt === 0 ? 'light_rail' : rt === 1 ? 'rail' : rt === 2 ? 'commuter_rail' : rt === 4 ? 'ferry' : 'bus_stop'
const RANK = ['bus_stop', 'bus_station', 'brt', 'light_rail', 'commuter_rail', 'rail', 'ferry']

function unquote(v) {
  if (v.length >= 2 && v.charCodeAt(0) === 34 && v.charCodeAt(v.length - 1) === 34) {
    return v.slice(1, -1).replace(/""/g, '"')
  }
  return v
}

/**
 * Extract the values at the given (ascending) column indices in one pass.
 *
 * Quote-aware, matching pick() in the app's connectors/transit/gtfs.ts: a comma inside a
 * quoted field (a stop_headsign like "Main St, Anaheim" is the common case) must not be
 * counted as a separator, or every column after it shifts and the wrong values are read —
 * silently, with plausible-looking output.
 */
function pick(line, start, end, wanted) {
  const res = new Array(wanted.length).fill('')
  const maxCol = wanted[wanted.length - 1]
  let col = 0, fieldStart = start, inQuotes = false
  for (let i = start; i <= end; i++) {
    const ch = i < end ? line.charCodeAt(i) : 0
    if (i < end && ch === 34 /* " */) { inQuotes = !inQuotes; continue }
    if (i === end || (ch === 44 /* , */ && !inQuotes)) {
      const wi = wanted.indexOf(col)
      if (wi >= 0) res[wi] = unquote(line.slice(fieldStart, i))
      col++; fieldStart = i + 1
      if (col > maxCol) break
    }
  }
  return res
}

// Download a feed and open the zip, trying twice. Between 9/8 and 9/12 four of six
// nightly runs went red on `invalid zip data` / `fetch failed` from feeds that answered
// 200 with a real zip on every probe from a Mac, and always came back the next night —
// transient runner-side failures (a challenge page or a reset mid-download), the same
// class as the retry-once rule for ArcGIS and Cloudflare. The collapse alarm already
// keeps a bad download from corrupting a table; this keeps a transient one from turning
// the run red. When the bytes are not a zip, log what they were, so a real block (an
// HTML challenge page, 403, wrong content-type) is diagnosable from the run log instead
// of guessed at — see the misdiagnosis of 2026-09-07.
const DOWNLOAD_ATTEMPTS = 2
const RETRY_DELAY_MS = 20_000
async function downloadZipFrom(feed, url) {
  let lastErr
  for (let attempt = 1; attempt <= DOWNLOAD_ATTEMPTS; attempt++) {
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'cce-transit-tables (Central Coast Economics; nightly GTFS preprocessing)' }, redirect: 'follow' })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const bytes = new Uint8Array(await res.arrayBuffer())
      try {
        return unzipSync(bytes)
      } catch (e) {
        const ct = res.headers.get('content-type') ?? '?'
        const head = strFromU8(bytes.subarray(0, 80)).replace(/\s+/g, ' ').trim()
        throw new Error(`${e.message} (content-type ${ct}, ${bytes.length} bytes, starts "${head.slice(0, 60)}")`)
      }
    } catch (e) {
      lastErr = e
      if (attempt < DOWNLOAD_ATTEMPTS) {
        console.warn(`  ${feed.id}: attempt ${attempt} failed — ${e.message}; retrying in ${RETRY_DELAY_MS / 1000}s`)
        await new Promise((r) => setTimeout(r, RETRY_DELAY_MS))
      }
    }
  }
  throw lastErr
}
// `url` first (with its retries), then `fallbackUrl` when the feed has one (fallback.mjs).
async function downloadZip(feed) {
  const r = await downloadWithFallback(feed, (url) => downloadZipFrom(feed, url), (m) => console.warn(m))
  if (r.usedFallback) console.warn(`  ${feed.id}: built from fallbackUrl ${r.url}`)
  return r
}

async function processFeed(feed) {
  console.log(`  ${feed.id}: downloading ${feed.url}${feed.fallbackUrl ? ` (fallback ${feed.fallbackUrl})` : ''}`)
  const { zip, usedFallback } = await downloadZip(feed)
  const stops = new Map()
  for (const r of csv(zip['stops.txt'])) {
    const lat = Number(r.stop_lat), lng = Number(r.stop_lon)
    if (Number.isFinite(lat) && Number.isFinite(lng)) stops.set(r.stop_id, { lat, lng, name: r.stop_name ?? '' })
  }
  const routeType = new Map(csv(zip['routes.txt']).map((r) => [r.route_id, Number(r.route_type ?? 3)]))
  const trips = new Map(csv(zip['trips.txt']).map((r) => [r.trip_id, { serviceId: r.service_id, routeId: r.route_id, routeType: routeType.get(r.route_id) ?? 3 }]))
  const freqByTrip = new Map()
  for (const r of csv(zip['frequencies.txt'])) {
    const s = toSec(r.start_time), e = toSec(r.end_time), h = Number(r.headway_secs)
    if (s == null || e == null || !Number.isFinite(h) || h <= 0) continue
    const arr = freqByTrip.get(r.trip_id) ?? []
    arr.push({ start: s, end: e, headway: h }); freqByTrip.set(r.trip_id, arr)
  }
  const calendar = csv(zip['calendar.txt']).map((r) => ({
    service_id: r.service_id,
    days: [r.sunday, r.monday, r.tuesday, r.wednesday, r.thursday, r.friday, r.saturday].map((v) => v === '1'),
    start: Number(r.start_date), end: Number(r.end_date)
  }))
  const calendarDates = new Map()
  for (const r of csv(zip['calendar_dates.txt'])) {
    const e = calendarDates.get(r.date) ?? { add: new Set(), remove: new Set() }
    if (r.exception_type === '1') e.add.add(r.service_id); else e.remove.add(r.service_id)
    calendarDates.set(r.date, e)
  }
  const { ids: active, label: refDate } = computeActiveServices(calendar, calendarDates)

  // Single pass over stop_times for ALL stops (the desktop engine does this point-aware;
  // here we accumulate everything so the Worker never has to touch the raw feed).
  const stBuf = zip['stop_times.txt']
  if (!stBuf) throw new Error('no stop_times.txt')
  const text = strFromU8(stBuf)
  // GTFS permits quoted CSV and a UTF-8 BOM. Everything else in the feed goes through a
  // real CSV parser, but stop_times.txt is scanned by hand because it is tens of
  // megabytes — so the header must be de-BOM'd and unquoted here too. OCTA publishes
  // `\ufeff"trip_id","arrival_time",...`, which made every column index -1 and skipped
  // the whole feed: Orange County reported no transit at all. Fixed in the app engine
  // (connectors/transit/gtfs.ts) 2026-08; ported here 2026-08-31 to restore parity.
  const header = text
    .slice(0, text.indexOf('\n'))
    .replace(/\r$/, '')
    .replace(/^\ufeff/, '')
    .split(',')
    .map((h) => unquote(h.trim()))
  const colTrip = header.indexOf('trip_id'), colStop = header.indexOf('stop_id')
  const colDep = header.indexOf('departure_time') >= 0 ? header.indexOf('departure_time') : header.indexOf('arrival_time')
  if (colTrip < 0 || colDep < 0 || colStop < 0) throw new Error('stop_times missing columns')
  const wanted = [colTrip, colDep, colStop].slice().sort((a, b) => a - b)
  const iTrip = wanted.indexOf(colTrip), iDep = wanted.indexOf(colDep), iStop = wanted.indexOf(colStop)

  const acc = new Map()
  let pos = text.indexOf('\n') + 1
  const len = text.length
  while (pos < len) {
    let nl = text.indexOf('\n', pos)
    if (nl < 0) nl = len
    const f = pick(text, pos, nl, wanted)
    pos = nl + 1
    const tripId = f[iTrip].trim()
    const trip = trips.get(tripId)
    if (!trip || !active.has(trip.serviceId)) continue
    const stopId = f[iStop].trim()
    const a = acc.get(stopId) ?? { am: 0, pm: 0, bestRt: 3, byRoute: new Map() }
    const freqs = freqByTrip.get(tripId)
    let am = 0, pm = 0
    if (freqs && freqs.length) {
      for (const fr of freqs) { am += freqCountInWindow(fr, AM_START, AM_END); pm += freqCountInWindow(fr, PM_START, PM_END) }
    } else {
      const sec = toSec(f[iDep].trim())
      if (sec != null) {
        if (sec >= AM_START && sec < AM_END) am++
        if (sec >= PM_START && sec < PM_END) pm++
      }
    }
    a.am += am; a.pm += pm
    addRoute(a.byRoute, trip.routeId, am, pm)
    if (RANK.indexOf(routeTypeToStop(trip.routeType)) > RANK.indexOf(routeTypeToStop(a.bestRt))) a.bestRt = trip.routeType
    acc.set(stopId, a)
  }

  const out = []
  for (const [id, a] of acc) {
    if (a.am === 0 && a.pm === 0) continue
    const s = stops.get(id)
    if (!s) continue
    out.push({
      name: s.name, lat: s.lat, lng: s.lng,
      am: a.am, pm: a.pm, stopType: routeTypeToStop(a.bestRt), feedSource: feed.label,
      ...bestRoute(a.byRoute) // rAm, rPm: one route's own departures (route.mjs)
    })
  }
  console.log(`  ${feed.id}: ${out.length} stops with peak service (ref weekday ${refDate})`)
  // Which days this feed's own timetable covers (service.mjs), written per feed into the table.
  const service = feedService(calendar, calendarDates, new Set([...trips.values()].map((t) => t.serviceId)), refDate, TODAY)
  const warning = serviceWarning(service, TODAY)
  if (warning) console.warn(`  ${feed.id}: ${warning}`)
  return { refDate, stops: out, service, usedFallback }
}

// EXPECTED-OUTAGE REGISTER (2026-09-25). The guards below are correct and must never be
// weakened: a held table always beats a partial one. But a guard that cannot tell "the
// outage we already know about" from "something new broke tonight" goes red every night
// and stops being read — Sacramento had been red five nights running when this was
// written, and a second county failing would have looked exactly the same in the run list.
// An entry NEVER publishes anything and NEVER lifts a hold. It only records that a human
// has already seen this failure, so the exit code can stay green while the table stays
// held. Every entry carries a reviewBy date and STOPS COUNTING the day after it, because a
// suppression that never expires is how a county goes missing for a year.
const EXPECTED_OUTAGES = Object.fromEntries(
  Object.entries(registry._expectedOutages ?? {})
    .filter(([k]) => !k.startsWith('_'))
    .map(([k, v]) => [k.replace(/\s+/g, '-'), v])
)

/**
 * The acknowledgement covering this feed's failure, or null if it is unexpected — or if
 * its acknowledgement has lapsed, which is deliberately loud: a stale entry must turn the
 * run red again rather than keep hiding a county nobody has looked at in weeks.
 */
function acknowledgedOutage(county, feed, today) {
  const entry = EXPECTED_OUTAGES[`${county}/${feed.id}`]
  if (!entry) return null
  const reviewBy = (entry.reviewBy ?? '').replace(/-/g, '')
  if (!reviewBy || reviewBy < today) {
    console.error(
      `  ${feed.id}: the acknowledgement for this outage ${
        reviewBy ? `lapsed on ${entry.reviewBy}` : 'carries no reviewBy date'
      } — treating it as a NEW failure`
    )
    return null
  }
  return entry
}

/** Below this share of the previous run's stop count, keep the old table and shout. */
const RETAIN_THRESHOLD = 0.5
/** Below this share, publish but say so — real service changes look like this. */
const WARN_THRESHOLD = 0.9

function readTable(path) {
  try {
    const t = JSON.parse(readFileSync(path, 'utf8'))
    return Array.isArray(t?.stops) ? t : null
  } catch {
    return null
  }
}

mkdirSync('tables', { recursive: true })
const summary = []
const failures = []
// Held counties whose every failing feed is covered by an unexpired acknowledgement.
// Reported loudly, but they do not turn the run red.
const acknowledged = []
// Held counties whose every unacknowledged failing feed is FLAPPING (flap.mjs): a feed that
// fails some nights and recovers on its own. Held and reported with the rate, but green.
const flapping = []
const TODAY = ymd(new Date())
// Each feed's nightly result, kept in state/ (committed by the nightly job alongside tables/).
const HISTORY_PATH = 'state/feed-history.json'
let history = {}
try { history = JSON.parse(readFileSync(HISTORY_PATH, 'utf8')) } catch { history = {} }
// ONLY=monterey,riverside limits a local run to named counties (verification only; the
// nightly job never sets it, so it always builds every table).
const only = (process.env.ONLY ?? '').split(',').map((s) => s.trim()).filter(Boolean)
for (const [county, feeds] of Object.entries(COUNTY_FEEDS)) {
  if (only.length && !only.includes(county)) continue
  console.log(`${county}:`)
  // First of all, so that no failure below can keep or carry a stop of an agency left out.
  const without = cleaned(readTable(`tables/${county}.json`), LEFT_OUT[county])
  if (without) {
    writeFileSync(`tables/${county}.json`, JSON.stringify(without))
    console.warn(`  ${county}: ${LEFT_OUT[county].join('; ')} left out; ${without.stops.length} stops stay`)
  }
  if (!feeds.length) {
    summary.push(`${county}: every feed is left out`)
    continue
  }
  const stops = []
  const labels = []
  const failedFeeds = []
  const service = {}
  const onFallback = []
  const prevPath = `tables/${county}.json`
  const prev = existsSync(prevPath) ? readTable(prevPath) : null
  let refDate = 'none'
  for (const feed of feeds) {
    try {
      const r = await processFeed(feed)
      if (r.usedFallback) {
        onFallback.push(feed.label)
        const had = prev?.service?.[feed.label]
        if (fallbackBehind(r.service, had)) throw new Error(`the fallback copy ends ${r.service.last ?? 'on no day'}, before the ${had.last} last read`)
      }
      stops.push(...r.stops)
      labels.push(feed.label)
      service[feed.label] = r.service
      if (r.refDate !== 'none') refDate = r.refDate
    } catch (e) {
      console.error(`  ${feed.id}: FAILED — ${e.message} (keeping previous table's data absent for this feed)`)
      failedFeeds.push(feed)
      if (feed.fallbackUrl && !onFallback.includes(feed.label)) onFallback.push(feed.label)
    }
  }
  if (!only.length) for (const feed of feeds) recordNight(history, `${county}/${feed.id}`, TODAY, !failedFeeds.includes(feed))
  // The agency's own address, by itself, for a feed that has a second one: a night built from the fallback is a good
  // night for the feed and a failed one here, so an address that stays down for weeks can be seen.
  if (!only.length) for (const feed of feeds.filter((f) => f.fallbackUrl)) recordNight(history, `${county}/${feed.id} primary`, TODAY, !onFallback.includes(feed.label))
  // Classify once, before either guard fires: a county is "excused" only when at least one
  // feed failed AND every one of those failures is covered by an unexpired entry. The hold
  // itself is unaffected either way — this decides the exit code, nothing else.
  const unregistered = failedFeeds.filter((f) => !acknowledgedOutage(county, f, TODAY))
  // A feed flaps only against an intact previous table that it contributed to, so the table
  // being held is a whole one. Without that, the failure stays red.
  const prevIntact = (f) => Boolean(prev && prev.stops.length > 0 && Array.isArray(prev.feeds) && prev.feeds.includes(f.label))
  const flaps = new Map()
  for (const f of unregistered) {
    const st = flapStatus(history, `${county}/${f.id}`, TODAY)
    if (st.flapping && !prevIntact(f)) st.flapping = false, st.reason = 'the previous table does not hold this feed'
    flaps.set(f, st)
    console.warn(`  ${f.id}: ${st.flapping ? 'FLAPPING' : 'not flapping'}: ${st.reason}`)
  }
  const unexpected = unregistered.filter((f) => !flaps.get(f)?.flapping)
  const excused = failedFeeds.length > 0 && unexpected.length === 0
  const flapOnly = excused && unregistered.length > 0
  const flapText = unregistered.map((f) => `${f.id} ${flaps.get(f).failed}/${flaps.get(f).nights} nights failed`).join('; ')
  let carriedNow = {}
  let pastLimitNow = []
  let note = !excused ? '' : flapOnly ? ` (FLAPPING: ${flapText})` : ' — KNOWN OUTAGE, already acknowledged'
  const excusedList = flapOnly ? flapping : acknowledged
  // A county whose every feed failed must NOT get an empty table published. The Worker
  // treats a table it can fetch as authoritative, so `{"stops":[]}` would state "no
  // transit here" with confidence — a false negative that silently caps TCAC transit
  // points. A MISSING table makes the Worker fall back instead, which is the honest
  // answer. Leaving the previous night's table in place is better still.
  if (stops.length === 0) {
    console.error(`  ${county}: no stops from any feed — leaving the existing table untouched`)
    summary.push(`${county}: SKIPPED (0 stops, ${labels.length}/${feeds.length} feeds)${note}`)
    ;(excused ? excusedList : failures).push(`${county}: 0 stops from ${feeds.length} feed(s)${flapOnly ? `; ${flapText}` : ''}`)
    continue
  }

  // COLLAPSE GUARD. The zero case above is the loud failure; this is the quiet one. A
  // feed that starts serving a partial or malformed extract still parses, still yields
  // stops, and would overwrite a good table with a much worse one — and nothing would
  // say so, because the file is machine-generated and nobody reads the diff. Orange
  // County spent days at zero before a human noticed. Anything below RETAIN_THRESHOLD of
  // last night's count keeps the previous table and reports loudly; a smaller dip is
  // reported but still published, because real service changes do happen.
  // FEED-DROPOUT GUARD (2026-09-21). The collapse guard measures the COUNTY; a county
  // with several operators can lose one of them whole and still clear it. Sacramento
  // showed the shape: SacRT's iportal certificate expired and e-tran (446 stops, all of
  // Elk Grove) plus SCT Link failed together — a 15% dip, inside the WARN band, so the
  // table would have published with an entire city missing and every Elk Grove run
  // reporting "no transit" with confidence. Rule: a feed that contributed last night and
  // is still registered must contribute tonight, or the previous table is held and the
  // run goes red. Self-healing by design — retiring an operator means removing it from
  // transitFeeds.json, after which it is no longer "still registered" and the hold lifts.
  if (prev && Array.isArray(prev.feeds) && prev.feeds.length) {
    const dropped = feeds
      .map((f) => f.label)
      .filter((label) => prev.feeds.includes(label) && !labels.includes(label))
    // Per-feed hold (carry.mjs): keep only the dropped feeds' own stops from last night and
    // publish the rest fresh. Still reported (red unless acknowledged or flapping); the whole
    // county is held only when a dropped feed has no stops of its own to carry. A feed carried for
    // MAX_CARRY_NIGHTS or more is marked, and is red unless acknowledged; it never holds the others.
    const carry = dropped.length ? carryDropped(prev, dropped, TODAY) : null
    if (carry?.ok) {
      console.error(`  ${county}: carrying last night's stops for ${dropped.join('; ')} (failed tonight); publishing the other feeds fresh`)
      stops.push(...carry.stops)
      labels.push(...dropped)
      carriedNow = carry.carried
      Object.assign(service, carriedService(prev, dropped))
      pastLimitNow = carry.pastLimit
      const late = carry.pastLimit.map((l) => `${l} since ${carry.carried[l]}`).join('; ')
      const lateIsNew = unregistered.some((f) => carry.pastLimit.includes(f.label))
      note += ` (carried: ${Object.entries(carry.carried).map(([l, d]) => `${l} since ${d}`).join('; ')})${late ? ` (PAST THE ${MAX_CARRY_NIGHTS} NIGHT LIMIT: ${late})` : ''}`
      ;(excused && !lateIsNew ? excusedList : failures).push(`${county}: feed carried forward: ${dropped.join('; ')}${flapOnly ? `; ${flapText}` : ''}${late ? `; past the ${MAX_CARRY_NIGHTS} night limit: ${late}` : ''}`)
    } else if (dropped.length) {
      if (carry) console.error(`  ${county}: cannot carry: ${carry.reason}`)
      console.error(
        `  ${county}: ${dropped.length} feed(s) that contributed last night failed tonight (${dropped.join('; ')}) — refusing to publish, keeping the previous table`
      )
      summary.push(`${county}: HELD (${labels.length}/${feeds.length} feeds; dropped: ${dropped.join('; ')})${note}`)
      ;(excused ? excusedList : failures).push(`${county}: feed dropout — ${dropped.join('; ')}${flapOnly ? `; ${flapText}` : ''}`)
      continue
    }
  }

  if (prev && prev.stops.length > 0) {
    const ratio = stops.length / prev.stops.length
    if (ratio < RETAIN_THRESHOLD) {
      const pct = Math.round((1 - ratio) * 100)
      console.error(
        `  ${county}: stop count COLLAPSED ${prev.stops.length} -> ${stops.length} (-${pct}%) — refusing to publish, keeping the previous table`
      )
      summary.push(`${county}: HELD (${stops.length} vs ${prev.stops.length} last run, -${pct}%)`)
      failures.push(`${county}: stop count fell ${pct}% (${prev.stops.length} -> ${stops.length})`)
      continue
    }
    if (ratio < WARN_THRESHOLD) {
      const pct = Math.round((1 - ratio) * 100)
      console.warn(`  ${county}: stop count down ${pct}% (${prev.stops.length} -> ${stops.length}) — publishing, but check the feed`)
    }
  }

  const table = { generatedAt: new Date().toISOString(), county, refDate, feeds: labels, service, routeCounts: routeCountFeeds(stops, labels), stops }
  if (Object.keys(carriedNow).length) table.carried = carriedNow
  if (pastLimitNow.length) table.carriedPastLimit = pastLimitNow
  // Feeds built tonight from their second address, each with the first night of the run of such nights.
  const second = onFallback.filter((l) => labels.includes(l) && !carriedNow[l])
  if (second.length) {
    table.fallback = Object.fromEntries(second.map((l) => [l, prev?.fallback?.[l] ?? TODAY]))
    note += ` (from the fallback: ${second.map((l) => `${l} since ${table.fallback[l]}`).join('; ')})`
  }
  writeFileSync(`tables/${county}.json`, JSON.stringify(table))
  const delta = prev && prev.stops.length ? ` (was ${prev.stops.length})` : ''
  summary.push(`${county}: ${stops.length} stops${delta}, ${labels.length}/${feeds.length} feeds${note}`)
}
console.log('\n' + summary.join('\n'))
if (!only.length) {
  mkdirSync('state', { recursive: true })
  writeFileSync(HISTORY_PATH, JSON.stringify(history, null, 1) + '\n')
  // FRESHNESS PER COUNTY (2026-10-19). A green run says nothing about a county whose table has been
  // HELD for a week (a dropout, a collapse, or now a flapping feed). Each county's table age goes to
  // one small file the app's `npm run health` reads, so a held county ages visibly.
  // `late` and `fallback` name the feeds carried past the limit and the ones read from their second address, with
  // the first night of each: the county's own date stays fresh beside them, so nothing else here would show it.
  const index = {}, late = {}, fallback = {}
  for (const county of Object.keys(COUNTY_FEEDS)) {
    // Every feed left out: nothing will ever refresh this table, so its age says nothing.
    if (!COUNTY_FEEDS[county].length) continue
    const t = existsSync(`tables/${county}.json`) ? readTable(`tables/${county}.json`) : null
    index[county] = t?.generatedAt ?? null
    if (t?.carriedPastLimit?.length) late[county] = Object.fromEntries(t.carriedPastLimit.map((l) => [l, t.carried?.[l] ?? null]))
    if (Object.keys(t?.fallback ?? {}).length) fallback[county] = t.fallback
  }
  writeFileSync('state/tables-index.json', JSON.stringify({ generatedAt: new Date().toISOString(), counties: index, late, fallback }, null, 1) + '\n')
}

// Held on a feed that fails some nights and recovers on its own (flap.mjs). Still held, still
// reported with its failure count, but green: a red run should mean something new broke.
if (flapping.length) {
  console.warn(`\n${flapping.length} county/counties held on a FLAPPING feed (previous table kept; not a new fault):`)
  for (const f of flapping) console.warn(`  - ${f}`)
}

// A county held on an outage somebody has already written down and dated. Still held,
// still reported, but it does not turn the run red — so a red run keeps meaning "something
// changed tonight", which is the only thing that makes it worth reading.
if (acknowledged.length) {
  console.warn(`\n${acknowledged.length} county/counties held on a KNOWN outage (not a new fault):`)
  for (const a of acknowledged) {
    const county = a.split(':')[0]
    const entries = Object.entries(EXPECTED_OUTAGES).filter(([k]) => k.startsWith(`${county}/`))
    const until = entries.map(([, v]) => v.reviewBy).filter(Boolean).sort()[0]
    console.warn(`  - ${a}${until ? ` (acknowledged through ${until})` : ''}`)
  }
}

// Exit non-zero so the nightly GitHub Action goes red. A pipeline that fails silently and
// commits a degraded table is exactly how Orange County sat at zero stops unnoticed.
if (failures.length) {
  console.error(`\n${failures.length} county/counties did not publish cleanly (held, or a feed carried forward):`)
  for (const f of failures) console.error(`  - ${f}`)
  process.exitCode = 1
}
