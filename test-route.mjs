// The best single route at each stop (route.mjs). Run with `npm test`. No network.
import { readFileSync } from 'node:fs'
import { addRoute, bestRoute, routeCountFeeds } from './route.mjs'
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
  const src = readFileSync(new URL('./preprocess.mjs', import.meta.url), 'utf8')
  ok('the builder writes the numbers and the mark', src.includes('...bestRoute(a.byRoute)') && src.includes('routeCounts: routeCountFeeds(stops, labels)'))
}
console.log(`\ntest-route ${fail ? `${fail} FAILED` : 'all passed'}`)
process.exit(fail ? 1 : 0)
