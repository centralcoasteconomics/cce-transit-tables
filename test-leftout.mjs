// The whole nightly build over made up feeds, with one agency left out (leftout.mjs). Run with `npm test`. No network.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleaned, splitLeftOut } from './leftout.mjs'

let fail = 0
const ok = (name, cond, detail = '') => { if (cond) console.log(`  ok   ${name}`); else { fail++; console.log(`  FAIL ${name}${detail ? `: ${detail}` : ''}`) } }
const HERE = dirname(fileURLToPath(import.meta.url))
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}` }

const dir = mkdtempSync(join(tmpdir(), 'leftout-run-'))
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
  const before = '2026-01-02T10:30:00.000Z'
  const read = (county) => readFileSync(join(dir, `tables/${county}.json`), 'utf8')
  // Bus B has most of the county's stops, so the collapse guard would hold the county if it still counted them.
  const night = ({ leftOut, down = '', bStops = 20 }) => {
    mkdirSync(join(dir, 'tables'), { recursive: true })
    rmSync(join(dir, 'state'), { recursive: true, force: true })
    writeFileSync(join(dir, 'transitFeeds.json'), JSON.stringify({ counties: { 'two feeds': [A, B], alone: [B] }, leftOut }))
    const feeds = [A.label, B.label]
    writeFileSync(join(dir, 'tables/two-feeds.json'), JSON.stringify({ generatedAt: before, county: 'two-feeds', refDate: day(-1), feeds, service: { [A.label]: dates, [B.label]: dates }, routeCounts: feeds, stops: [old('Old A1', A.label), old('Old A2', A.label), ...Array.from({ length: bStops }, (_, i) => old(`Old B${i}`, B.label))], carried: { [B.label]: day(-9) }, carriedPastLimit: [B.label], fallback: { [B.label]: day(-3) } }))
    writeFileSync(join(dir, 'tables/alone.json'), JSON.stringify({ generatedAt: before, county: 'alone', refDate: day(-1), feeds: [B.label], stops: [old('Old B', B.label)] }))
    const r = spawnSync(process.execPath, ['--import', './stub.mjs', 'preprocess.mjs'], { cwd: dir, encoding: 'utf8', env: { ...process.env, DOWN: down, ONLY: '' } })
    return { code: r.status, log: r.stdout + r.stderr, two: JSON.parse(read('two-feeds')), alone: JSON.parse(read('alone')), text: read('two-feeds') + read('alone') + readFileSync(join(dir, 'state/tables-index.json'), 'utf8'), index: JSON.parse(readFileSync(join(dir, 'state/tables-index.json'), 'utf8')) }
  }
  const off = night({ leftOut: [], bStops: 2 })
  ok('with an empty list every feed is read', off.code === 0 && off.two.feeds.join() === 'Bus A,Bus B' && off.alone.stops.length === 2, off.log.slice(-600))
  const on = night({ leftOut: ['b'] })
  ok('left out: the other feed is fresh, and nothing of the agency is in either table', on.code === 0 && on.two.generatedAt > before && on.two.stops.length === 2 && on.two.stops[0].name === 'New One' && !/Bus B|Old B/.test(on.text), on.log.slice(-900))
  ok('it is not downloaded', !on.log.includes(B.url) && off.log.includes(B.url))
  ok('a county with no other feed keeps a table with no stops, and is not a failure', on.alone.stops.length === 0 && on.alone.feeds.length === 0 && /alone: every feed is left out/.test(on.log))
  const held = night({ leftOut: ['b'], down: A.url })
  ok('a night the other feed fails: its own stops stay as they were, and none of the agency left out come back', held.two.generatedAt === before && held.two.stops.map((s) => s.name).join() === 'Old A1,Old A2' && !/Bus B|Old B/.test(held.text), held.log.slice(-900))
  ok('the index does not date a county whose every feed is left out, and names the agency nowhere', !('alone' in on.index.counties) && 'two-feeds' in on.index.counties && 'alone' in off.index.counties && !Object.keys(held.index.fallback).length && !Object.keys(held.index.late).length)
  ok('the marks of the agency go too', !Object.keys(held.two.fallback).length && !Object.keys(held.two.carried).length && !held.two.carriedPastLimit.length && !('Bus B' in held.two.service) && held.two.routeCounts.join() === 'Bus A')
} finally { rmSync(dir, { recursive: true, force: true }) }
ok('one id of an agency with an id per county leaves it out in all of them', (() => { const r = splitLeftOut({ x: [{ id: 'm', label: 'Rail' }, { id: 'a', label: 'A' }], y: [{ id: 'm_y', label: 'Rail' }] }, ['m_y']); return r.feeds.x.length === 1 && r.feeds.y.length === 0 && r.labels.x.join() === 'Rail' })())
ok('an id that is no feed stops the run, so a typing mistake cannot pass for a removal', (() => { try { splitLeftOut({ x: [{ id: 'a', label: 'A' }] }, ['c']); return false } catch (e) { return /names no feed: c/.test(e.message) } })())
ok('a table without the agency is not written again', cleaned({ feeds: ['A'], stops: [] }, ['B']) === null && cleaned(null, ['B']) === null)
console.log(`\ntest-leftout ${fail ? `${fail} FAILED` : 'all passed'}`)
process.exit(fail ? 1 : 0)
