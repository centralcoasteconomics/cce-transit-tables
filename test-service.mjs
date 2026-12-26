// Per-feed service dates (service.mjs). Run with `npm test`. No network.
import { feedService, carriedService, serviceWarning } from './service.mjs'

let fail = 0
const ok = (name, cond, detail = '') => { if (cond) console.log(`  ok   ${name}`); else { fail++; console.log(`  FAIL ${name}${detail ? `: ${detail}` : ''}`) } }
const wk = [false, true, true, true, true, true, false]
const row = (service_id, start, end, days = wk) => ({ service_id, start, end, days })
const ex = (o) => new Map(Object.entries(o).map(([d, [add = [], remove = []]]) => [d, { add: new Set(add), remove: new Set(remove) }]))
const T = '20261225' // a Friday
const j = JSON.stringify

{
  const s = feedService([row('a', 20260801, 20261031)], ex({}), new Set(['a']), '20260819', T)
  ok('an ended feed gives its last day with service, not its calendar edge', s.last === '20261030' && !s.inWeek, j(s)) // Oct 31 is a Saturday
  ok('its first day with service', s.first === '20260803', j(s))
  ok('the log says it ended', /ENDED 20261030/.test(serviceWarning(s, T)))
}
{
  const s = feedService([row('a', 20260801, 20270131)], ex({}), new Set(['a']), '20261230', T)
  ok('a current feed is in the week and quiet', s.inWeek && s.last === '20270129' && serviceWarning(s, T) === null, j(s))
}
{
  const s = feedService([row('a', 20270111, 20270601)], ex({}), new Set(['a']), '20270120', T)
  ok('a feed that has not started: no service this week, not ended', !s.inWeek && s.first === '20270111' && /no service in the week/.test(serviceWarning(s, T)), j(s))
}
{
  const s = feedService([row('a', 20260801, 20261031), row('stub', 20260801, 20991231)], ex({}), new Set(['a']), '20260819', T)
  ok('a service with no trips does not keep an ended feed alive', s.last === '20261030', j(s))
}
{
  const s = feedService([], ex({ 20261228: [['x']], 20261230: [['x']] }), new Set(['x']), '20261230', T)
  ok('a feed of added dates only', s.first === '20261228' && s.last === '20261230' && s.inWeek, j(s))
}
{
  const s = feedService([row('a', 20260801, 20270101)], ex({ 20270101: [[], ['a']] }), new Set(['a']), '20261230', T)
  ok('a removed last day is not service', s.last === '20261231', j(s))
}
{
  const s = feedService([row('a', 20261201, 20991231, [true, true, true, true, true, true, true])], ex({}), new Set(['a']), '20261230', T)
  ok('an open ended calendar', s.last === '20991231' && s.inWeek, j(s))
}
{
  const s = feedService([], ex({}), new Set(), 'none', T)
  ok('a feed with no service at all', s.first === null && s.last === null && !s.inWeek && typeof serviceWarning(s, T) === 'string', j(s))
}
{
  const prev = { service: { A: { last: '20270101' } } }
  ok('a carried feed keeps its dates', j(carriedService(prev, ['A', 'B'])) === j({ A: { last: '20270101' } }))
  ok('a previous table without the field carries none', j(carriedService({}, ['A'])) === '{}')
}
console.log(`\ntest-service ${fail ? `${fail} FAILED` : 'all passed'}`)
process.exit(fail ? 1 : 0)
