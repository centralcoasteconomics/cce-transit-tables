// The feed registry reads no 511.org file (2026-12-26). Run with `npm test`. No network.
// 511.org's terms allow personal, non-commercial use only, unless MTC agrees in writing. The
// Mobility Database serves copies of 511.org files too, and its address does not say so: these are
// the California ones in its catalog on 2026-12-26. Check a new catalog address there first.
import { readFileSync } from 'node:fs'

const COPIES_OF_511 = ['mdb-1843', 'mdb-1844', 'mdb-1845', 'mdb-1974', 'mdb-1975', 'mdb-1976', 'mdb-1977', 'mdb-2684', 'mdb-2708', 'mdb-2947', 'mdb-2948', 'mdb-3053', 'mdb-3054', 'mdb-3055', 'mdb-3222', 'mdb-3223', 'mdb-3224']
const from511 = (url) => /(^|\.)511\.org$/.test(new URL(url).hostname) || COPIES_OF_511.some((id) => url.split(/[/?&=]/).includes(id))

let fail = 0
const ok = (name, cond, detail = '') => { if (cond) console.log(`  ok   ${name}`); else { fail++; console.log(`  FAIL ${name}${detail ? `: ${detail}` : ''}`) } }

ok('the check knows 511.org and a catalog copy of it', from511('https://api.511.org/transit/datafeeds?operator_id=SM') && from511('https://files.mobilitydatabase.org/mdb-2708/latest.zip'))
ok('it passes an agency address and any other catalog copy', !from511('https://www.samtrans.com/Assets/GTFS/samtrans/ST-GTFS.zip') && !from511('https://files.mobilitydatabase.org/mdb-13/latest.zip'))
const registry = JSON.parse(readFileSync(new URL('./transitFeeds.json', import.meta.url), 'utf8'))
const bad = Object.entries(registry.counties).flatMap(([county, feeds]) => feeds.flatMap((f) => [f.url, f.fallbackUrl].filter((u) => u && from511(u)).map((u) => `${county}/${f.id} ${u}`)))
ok('no feed or fallback reads a 511.org file or a copy of one', bad.length === 0, bad.join(', '))

if (fail) { console.log(`\n${fail} registry check(s) failed`); process.exit(1) }
console.log('\nregistry: all checks passed')
