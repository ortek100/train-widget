import test from 'node:test'
import assert from 'node:assert/strict'
import { expandRuns, findJourneys, estimateDelay, sameRun, guessDirection } from '../lib.js'
import { keepRecent } from '../build/keep-recent.mjs'

const MIN = 60_000
const at = s => Date.parse(s)
const stops = { A: ['A', 32.0, 34.8], M: ['M', 32.1, 34.8], B: ['B', 32.2, 34.8], C: ['C', 32.1, 35.0] }
const daily = [127, '2026-01-01', '2027-12-31']
const table = (...trips) => ({ stops, trips: trips.map(([n, s, svc = daily]) => [n, svc, s]) })
const find = (t, from, to, now) => findJourneys(expandRuns(t, now), from, to, now)

test('uses Israel time in winter and in summer', () => {
  const t = table(['1', [['A', 480, 480], ['B', 540, 540]]])
  assert.equal(find(t, 'A', 'B', at('2026-12-27T05:00Z'))[0].dep, at('2026-12-27T08:00+02:00'))
  assert.equal(find(t, 'A', 'B', at('2026-07-05T03:00Z'))[0].dep, at('2026-07-05T08:00+03:00'))
})
test('stays right on the day the clock changes', () => {
  const t = table(['1', [['A', 480, 480], ['B', 540, 540]]])
  assert.equal(find(t, 'A', 'B', at('2027-03-26T00:30+02:00'))[0].dep, at('2027-03-26T08:00+03:00'))
})
test('finds a run that started before midnight', () => {
  const t = table(['1', [['A', 1430, 1430], ['M', 1450, 1450], ['B', 1470, 1470]]])
  assert.equal(find(t, 'M', 'B', at('2026-12-28T00:05+02:00'))[0].dep, at('2026-12-28T00:10+02:00'))
})
test('skips days without service', () => {
  const t = table(['1', [['A', 480, 480], ['B', 540, 540]], [0b0011111, '2026-01-01', '2027-12-31']])
  assert.equal(find(t, 'A', 'B', at('2026-12-25T07:00+02:00'))[0].dep, at('2026-12-27T08:00+02:00'))
})
test('changes trains only when there is time to', () => {
  const t = table(['1', [['A', 480, 480], ['M', 500, 500]]], ['2', [['M', 502, 502], ['C', 520, 520]]], ['3', [['M', 505, 505], ['C', 530, 530]]])
  const [j] = find(t, 'A', 'C', at('2026-12-27T07:00+02:00'))
  assert.deepEqual(j.legs.map(l => l.run.train), ['1', '3'])
})
test('drops a train that a later one overtakes', () => {
  const t = table(['slow', [['A', 480, 480], ['B', 560, 560]]], ['fast', [['A', 490, 490], ['B', 520, 520]]])
  assert.equal(find(t, 'A', 'B', at('2026-12-27T07:00+02:00'))[0].legs[0].run.train, 'fast')
})
test('never travels backwards on a run', () => {
  const t = table(['1', [['A', 480, 480], ['B', 540, 540]]])
  assert.equal(find(t, 'B', 'A', at('2026-12-27T07:00+02:00')).length, 0)
})

const run = { stops: [['A', 0], ['M', 20], ['B', 40]].map(([id, m]) => ({ id, arr: m * MIN, dep: m * MIN })) }
const delay = (lat, lon, m) => { const d = estimateDelay(run, { lat, lon, time: m * MIN }, stops); return d === null ? null : Math.round(d / MIN) }
test('estimates delay from a position', () => {
  assert.equal(delay(32.0, 34.8, -5), 0, 'waiting at the origin is on time')
  assert.equal(delay(32.0, 34.8, 7), 7, 'still at the origin 7 minutes late')
  assert.equal(delay(32.05, 34.8, 10), 0, 'halfway at half time')
  assert.equal(delay(32.05, 34.8, 16), 6, 'halfway, 6 minutes late')
  assert.equal(delay(31.2, 34.8, 10), null, 'far from the route')
})
test('guesses direction by clock, and by position when it is clear', () => {
  const [am, pm] = [at('2026-12-27T07:00+02:00'), at('2026-12-27T17:00+02:00')]
  assert.equal(guessDirection(am, null, stops.A, stops.B), 0)
  assert.equal(guessDirection(pm, null, stops.A, stops.B), 1)
  assert.equal(guessDirection(am, [32.19, 34.8], stops.A, stops.B), 1)
  assert.equal(guessDirection(am, [32.1, 34.8], stops.A, stops.B), 0)
})
test('ignores a live report from another train with the same number', () => {
  assert.equal(sameRun(run, 10 * MIN), true)
  assert.equal(sameRun(run, 300 * MIN), false)
})
test('keeps the days that a newly published feed no longer covers', () => {
  const trip = (n, from, to, mask = 127) => [n, [mask, from, to], []]
  const old = { trips: [trip('a', '2026-12-20', '2027-01-20'), trip('b', '2026-12-10', '2026-12-20'), trip('c', '2026-12-25', '2027-01-20')] }
  const kept = keepRecent(old, [trip('a', '2026-12-25', '2027-01-24')])
  assert.deepEqual(kept.map(t => [t[0], t[1][1], t[1][2]]), [['a', '2026-12-23', '2026-12-24']])
  assert.deepEqual(keepRecent(null, [trip('a', '2026-12-25', '2027-01-24')]), [])
})
test('direct only leaves out journeys with a change', () => {
  const t = table(['1', [['A', 480, 480], ['M', 500, 500]]], ['2', [['M', 505, 505], ['B', 520, 520]]], ['3', [['A', 600, 600], ['B', 640, 640]]])
  const now = at('2026-12-27T07:00+02:00')
  assert.equal(findJourneys(expandRuns(t, now), 'A', 'B', now)[0].legs.length, 2)
  const direct = findJourneys(expandRuns(t, now), 'A', 'B', now, 12, 0)
  assert.ok(direct.length > 0 && direct.every(j => j.legs.length === 1 && j.legs[0].run.train === '3'))
})
