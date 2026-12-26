// The feed registry reads no 511.org file (2026-12-26). Run with `npm test`, and by the nightly job
// before it builds. No network. 511.org's terms allow personal, non-commercial use only, unless MTC
// agrees in writing, and the Mobility Database serves copies of 511.org files at addresses that do
// not say so. So the catalog is closed by default: a copy may be read only at the one address form
// below, and only when its number is on this list. Before adding a number, open its catalog entry
// and see that its source is the agency's own file.
import { readFileSync } from 'node:fs'

const CATALOG_COPIES = { 13: 'San Diego MTS', 90: 'FAX', 886: 'San Joaquin RTD', 1198: 'Long Beach Transit', 3093: 'North County Transit District' }

/** Why this address may not be read, or null. */
export function refused(url) {
  let text = String(url)
  try { for (let i = 0; i < 3; i++) text = decodeURIComponent(text) } catch { /* not encoded further */ }
  text = text.toLowerCase()
  if (/(^|[^a-z0-9-])511\.org\b/.test(text)) return '511.org'
  const copy = /^https:\/\/files\.mobilitydatabase\.org\/mdb-(\d+)\/latest\.zip$/.exec(String(url))
  if (copy && Object.hasOwn(CATALOG_COPIES, copy[1])) return null
  return /mobility-?(database|data)|(^|[^a-z0-9])mdb([^a-z0-9]|$)|gtfs-\d+\.zip/.test(text) ? 'a catalog address that is not on the list' : null
}

let fail = 0
const ok = (name, cond, detail = '') => { if (cond) console.log(`  ok   ${name}`); else { fail++; console.log(`  FAIL ${name}${detail ? `: ${detail}` : ''}`) } }

const NO = ['https://api.511.org/transit/datafeeds?operator_id=SM', 'http://511.org/x.zip', 'https://API.511.ORG./x', 'https://example.org/get?u=https%3A%2F%2Fapi.511.org%2Fx',
  'https://files.mobilitydatabase.org/mdb-2708/latest.zip', 'https://files.mobilitydatabase.org/mdb-9999/latest.zip', 'https://files.mobilitydatabase.org/mdb-2708/mdb-2708-202612010000/mdb-2708-202612010000.zip',
  'https://storage.googleapis.com/storage/v1/b/mdb-latest/o/us-california-samtrans-gtfs-2708.zip?alt=media', 'https://storage.googleapis.com/mdb-latest/us-california-samtrans-gtfs-2708.zip', 'https://example.org/us-california-samtrans-gtfs-2708.zip',
  'https://files.mobilitydatabase.org/mdb-13/latest.zip?x=mdb-2708', 'https://files.mobilitydatabase.org/MDB-2708/latest.zip', 'http://files.mobilitydatabase.org/mdb-2708/latest.zip']
const YES = ['https://www.samtrans.com/Assets/GTFS/samtrans/ST-GTFS.zip', ...Object.keys(CATALOG_COPIES).map((n) => `https://files.mobilitydatabase.org/mdb-${n}/latest.zip`)]
ok('511.org, and every catalog address off the list, is refused in every form', NO.every(refused), NO.filter((u) => !refused(u)).join(', '))
ok('an agency address and the listed copies pass', !YES.some(refused), YES.filter(refused).join(', '))
const registry = JSON.parse(readFileSync(new URL('./transitFeeds.json', import.meta.url), 'utf8'))
const urls = Object.entries(registry.counties).flatMap(([county, feeds]) => feeds.flatMap((f) => [f.url, f.fallbackUrl].filter(Boolean).map((u) => [`${county}/${f.id}`, u])))
const bad = urls.filter(([, u]) => refused(u)).map(([k, u]) => `${k} ${u}: ${refused(u)}`)
ok(`no feed or fallback of the ${urls.length} addresses reads a 511.org file or an unlisted copy`, urls.length > 100 && bad.length === 0, bad.join(', '))
const idle = Object.keys(CATALOG_COPIES).filter((n) => !urls.some(([, u]) => u.includes(`/mdb-${n}/`)))
ok('every number on the list is in use', idle.length === 0, idle.join(', '))

if (fail) { console.log(`\n${fail} registry check(s) failed`); process.exit(1) }
console.log('\nregistry: all checks passed')
