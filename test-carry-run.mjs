// The whole nightly build over made up feeds, for the carry limit (carry.mjs). Run with `npm test`. No network.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

let fail = 0
const ok = (name, cond, detail = '') => { if (cond) console.log(`  ok   ${name}`); else { fail++; console.log(`  FAIL ${name}${detail ? `: ${detail}` : ''}`) } }
const HERE = dirname(fileURLToPath(import.meta.url))
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}` }
const iso = (key) => `${key.slice(0, 4)}-${key.slice(4, 6)}-${key.slice(6)}`

const dir = mkdtempSync(join(tmpdir(), 'carry-run-'))
try {
  for (const f of readdirSync(HERE).filter((f) => f.endsWith('.mjs') && !f.startsWith('test-'))) cpSync(join(HERE, f), join(dir, f))
  symlinkSync(join(HERE, 'node_modules'), join(dir, 'node_modules'))
  // One small feed: two stops with four departures in each peak. DOWN names the addresses that answer 503; retries do not wait.
  writeFileSync(join(dir, 'stub.mjs'), `
import { zipSync, strToU8 } from 'fflate'
const times = ['07:00:00', '07:30:00', '08:00:00', '08:30:00', '16:00:00', '16:30:00', '17:00:00', '17:30:00']
const zip = zipSync(Object.fromEntries(Object.entries({
  'stops.txt': 'stop_id,stop_name,stop_lat,stop_lon\\n1,New One,34,-118\\n2,New Two,34.01,-118\\n',
  'routes.txt': 'route_id,route_type\\nR,3\\n',
  'trips.txt': 'route_id,service_id,trip_id\\n' + times.map((_, i) => 'R,W,T' + i).join('\\n') + '\\n',
  'calendar.txt': 'service_id,monday,tuesday,wednesday,thursday,friday,saturday,sunday,start_date,end_date\\nW,1,1,1,1,1,1,1,20260101,20991231\\n',
  'stop_times.txt': 'trip_id,arrival_time,departure_time,stop_id,stop_sequence\\n' + times.flatMap((t, i) => [1, 2].map((s) => ['T' + i, t, t, s, s].join(','))).join('\\n') + '\\n'
}).map(([k, v]) => [k, strToU8(v)])))
globalThis.fetch = async (url) => (process.env.DOWN ?? '').split(' ').includes(String(url)) ? new Response('', { status: 503 }) : new Response(zip, { status: 200 })
const later = globalThis.setTimeout
globalThis.setTimeout = (f, ms, ...a) => later(f, 0, ...a)
`)
  const A = { id: 'a', url: 'https://feeds.example.test/a.zip', label: 'Bus A' }, B = { id: 'b', url: 'https://feeds.example.test/b.zip', label: 'Bus B' }
  const old = (name, feedSource) => ({ name, lat: 34, lng: -118, am: 4, pm: 4, stopType: 'bus_stop', feedSource, rAm: 4, rPm: 4 })
  const dates = { first: '20260101', last: day(20), ref: day(-10), weekFrom: day(-10), inWeek: true }
  const table = (county) => JSON.parse(readFileSync(join(dir, `tables/${county}.json`), 'utf8'))
  const night = ({ since, down = B.url, outages = {} }) => {
    mkdirSync(join(dir, 'tables'), { recursive: true })
    rmSync(join(dir, 'state'), { recursive: true, force: true })
    writeFileSync(join(dir, 'transitFeeds.json'), JSON.stringify({ counties: { 'two feeds': [A, B], other: [A] }, _expectedOutages: outages }))
    const feeds = [A.label, B.label], generatedAt = `${iso(day(-1))}T10:30:00.000Z`
    writeFileSync(join(dir, 'tables/two-feeds.json'), JSON.stringify({ generatedAt, county: 'two-feeds', refDate: day(-1), feeds, service: { [A.label]: dates, [B.label]: dates }, stops: [old('Old A1', A.label), old('Old A2', A.label), old('Old B', B.label)], ...(since ? { carried: { [B.label]: since } } : {}) }))
    writeFileSync(join(dir, 'tables/other.json'), JSON.stringify({ generatedAt, county: 'other', refDate: day(-1), feeds: [A.label], stops: [old('Old A1', A.label), old('Old A2', A.label)] }))
    const r = spawnSync(process.execPath, ['--import', './stub.mjs', 'preprocess.mjs'], { cwd: dir, encoding: 'utf8', env: { ...process.env, DOWN: down, ONLY: '' } })
    return { code: r.status, log: r.stdout + r.stderr, two: table('two-feeds'), other: table('other'), generatedAt }
  }
  const names = (t, label) => t.stops.filter((s) => s.feedSource === label).map((s) => s.name).join()

  const late = night({ since: day(-9) })
  ok('past the limit: the other feed of the county is fresh', late.two.generatedAt > late.generatedAt && names(late.two, A.label) === 'New One,New Two', late.log.slice(-600))
  ok('the failing feed keeps its own stops, its first night and its service dates, and is the only one marked', names(late.two, B.label) === 'Old B' && late.two.carried[B.label] === day(-9) && late.two.service[B.label].last === dates.last && JSON.stringify(late.two.carriedPastLimit) === JSON.stringify([B.label]))
  ok('the next county is published too', names(late.other, A.label) === 'New One,New Two' && !late.other.carriedPastLimit)
  ok('the run is red, and its summary names the feed and since when', late.code === 1 && late.log.split('\n').some((l) => l.startsWith('two-feeds: 3 stops') && l.includes(`PAST THE 7 NIGHT LIMIT: Bus B since ${day(-9)}`)) && /did not publish cleanly[\s\S]*two-feeds: feed carried forward: Bus B; past the 7 night limit/.test(late.log), late.log.slice(-600))

  const known = night({ since: day(-9), outages: { 'two feeds/b': { reviewBy: iso(day(5)) } } })
  ok('an acknowledged outage past the limit is still marked and said, and the run is green', known.code === 0 && known.two.carriedPastLimit?.join() === B.label && /KNOWN outage[\s\S]*past the 7 night limit/.test(known.log), known.log.slice(-600))
  const lapsed = night({ since: day(-9), outages: { 'two feeds/b': { reviewBy: iso(day(-1)) } } })
  ok('once the acknowledgement lapses it is red again', lapsed.code === 1 && lapsed.two.generatedAt > lapsed.generatedAt)

  const early = night({ since: day(-6) })
  ok('the night before the limit: carried and not marked', early.two.carried[B.label] === day(-6) && !('carriedPastLimit' in early.two) && !/NIGHT LIMIT/.test(early.log))
  const back = night({ since: day(-9), down: '' })
  ok('the night the feed answers, both marks go and its stops are fresh', back.code === 0 && !('carried' in back.two) && !('carriedPastLimit' in back.two) && names(back.two, B.label) === 'New One,New Two', back.log.slice(-600))
} finally { rmSync(dir, { recursive: true, force: true }) }
console.log(`\ntest-carry-run ${fail ? `${fail} FAILED` : 'all passed'}`)
process.exit(fail ? 1 : 0)
