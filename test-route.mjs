// The best single route at each stop (route.mjs). Run with `npm test`. No network.
import { readFileSync } from 'node:fs'
import { addRoute, bestRoute, routeCountFeeds, routesToConfirm } from './route.mjs'
import { carryDropped } from './carry.mjs'

let fail = 0
const ok = (name, cond, detail = '') => { if (cond) console.log(`  ok   ${name}`); else { fail++; console.log(`  FAIL ${name}${detail ? `: ${detail}` : ''}`) } }
const j = JSON.stringify
const of = (...rows) => { const m = new Map(); for (const [id, am, pm] of rows) addRoute(m, id, am, pm); return bestRoute(m) }

ok('three routes that call once or twice are never added up', j(of(['1', 2, 1], ['2', 1, 1], ['3', 1, 0])) === j({ rAm: 2, rPm: 1 }))
ok('one route called trip by trip adds up', j(of(['1', 1, 0], ['1', 1, 0], ['1', 0, 1], ['1', 0, 1])) === j({ rAm: 2, rPm: 2 }))
ok('the thinner window decides, not the total', j(of(['express', 9, 0], ['local', 2, 2])) === j({ rAm: 2, rPm: 2 }))
ok('morning of one route and evening of another are never joined', j(of(['in', 5, 0], ['out', 0, 5])) === j({ rAm: 5, rPm: 0 }))
ok('the order of the rows does not change the answer', j(of(['a', 3, 2], ['b', 2, 3])) === j(of(['b', 2, 3], ['a', 3, 2])))
ok('a trip that names no route is not counted', j(of(['', 4, 4], [undefined, 4, 4], ['1', 1, 1])) === j({ rAm: 1, rPm: 1 }))
ok('no route at all reads 0 and 0', j(of()) === j({ rAm: 0, rPm: 0 }))
{
  const fresh = { feedSource: 'New', am: 4, pm: 4, rAm: 0, rPm: 4 }
  const prev = { feeds: ['Old', 'Kept'], stops: [{ feedSource: 'Old', am: 4, pm: 4 }, { feedSource: 'Kept', am: 4, pm: 4, rAm: 2, rPm: 2 }] }
  const c = carryDropped(prev, ['Old', 'Kept'], '20261226')
  const stops = [fresh, ...c.stops]
  ok('stops carried from an older table keep their feed out of the mark', j(routeCountFeeds(stops, ['New', 'Old', 'Kept', 'Silent'])) === j(['New', 'Kept']), j(routeCountFeeds(stops, ['New', 'Old', 'Kept'])))
  ok('a carried stop without the numbers is left without them', !('rAm' in c.stops[0]) && c.stops[1].rAm === 2)
  ok('one stop without them takes the whole feed out', routeCountFeeds([fresh, { feedSource: 'New' }], ['New']).length === 0)
}
{
  const by = (...rows) => { const m = new Map(); for (const [id, am, pm] of rows) addRoute(m, id, am, pm); return m }
  const names = new Map([['r1', '10S'], ['r2', '10N'], ['r3', '9N'], ['r4', ''], ['r5', '10N'], ['r6', 'x'.repeat(80)]])
  const ask = (am, pm, ...rows) => j(routesToConfirm(by(...rows), am, pm, names))
  ok('one line under two ids: the names are given, in one order', ask(3, 3, ['r1', 1, 1], ['r2', 1, 1], ['r3', 1, 1]) === j({ routes: ['9N', '10N', '10S'] }) && ask(3, 3, ['r3', 1, 1], ['r2', 1, 1], ['r1', 1, 1]) === j({ routes: ['9N', '10N', '10S'] }))
  ok('a stop where one id has two in each peak gets no names', ask(3, 3, ['r1', 2, 2], ['r2', 1, 1]) === '{}')
  ok('a stop whose totals are below two in a peak gets no names', ask(2, 1, ['r1', 1, 1], ['r2', 1, 0]) === '{}')
  ok('two and two only in different peaks still asks', ask(5, 5, ['r1', 5, 0], ['r2', 0, 5]) === j({ routes: ['10N', '10S'] }))
  ok('a route with no name goes by its id, the same name is said once, a long one is cut', ask(4, 4, ['r4', 1, 1], ['r2', 1, 1], ['r5', 1, 1], ['r6', 1, 1]) === j({ routes: ['10N', 'r4', 'x'.repeat(30)] }))
  const odd = new Map([['a', '<img src=x onerror=alert(1)>'], ['b', '\u202E01\u0000N\u200B'], ['c', '\u{1F68C}'.repeat(40)], ['d', '\uD83D'], ['e', ' 9\n\tN ']])
  const got = routesToConfirm(by(['a', 1, 1], ['b', 1, 1], ['c', 1, 1], ['d', 1, 1], ['e', 1, 1]), 5, 5, odd).routes
  ok('control, zero width and direction characters go; a name that is left empty goes by its id; a cut never splits a character', j([...got].sort()) === j(['<img src=x onerror=alert(1)>', '01N', '\u{1F68C}'.repeat(30), 'd', '9 N'].sort()), j(got))
  const flood = routesToConfirm(by(...Array.from({ length: 20000 }, (_, i) => [`t${i + 1}`, 1, 1])), 20000, 20000, new Map())
  ok('a flood of routes keeps the first 12 and says how many more', flood.routes.length === 12 && flood.routes[0] === 't1' && flood.routesMore === 19988 && j(flood).length < 600)
  const twelve = routesToConfirm(by(...Array.from({ length: 12 }, (_, i) => [`t${i + 1}`, 1, 1])), 12, 12, new Map())
  ok('twelve names are all kept, with nothing more to say', twelve.routes.length === 12 && !('routesMore' in twelve))
  ok('trips that name no route give no names', ask(4, 4, ['', 4, 4]) === '{}')
  const kept = carryDropped({ feeds: ['Old'], stops: [{ feedSource: 'Old', am: 2, pm: 2, rAm: 1, rPm: 1, routes: ['10N', '10S'] }] }, ['Old'], '20261226')
  ok('a carried stop keeps its names', j(kept.stops[0].routes) === j(['10N', '10S']))
}
{
  const src = readFileSync(new URL('./preprocess.mjs', import.meta.url), 'utf8')
  ok('the builder writes the numbers and the mark', src.includes('...bestRoute(a.byRoute)') && src.includes('...routesToConfirm(a.byRoute, a.am, a.pm, routeName)') && src.includes('routeCounts: routeCountFeeds(stops, labels)'))
}
console.log(`\ntest-route ${fail ? `${fail} FAILED` : 'all passed'}`)
process.exit(fail ? 1 : 0)
