// Pure logic: Israel time, journey search and delay estimation. No DOM, no network.
const TZ = 'Asia/Jerusalem'
const MIN = 60_000
const TRANSFER_MIN = 4
const MAX_TRANSFERS = 2

const parts = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
})
export function israel(ms) {
  const p = Object.fromEntries(parts.formatToParts(ms).map(x => [x.type, x.value]))
  return { date: `${p.year}-${p.month}-${p.day}`, hour: +p.hour, minute: +p.minute, second: +p.second }
}
export const addDays = (date, n) => new Date(Date.parse(date) + n * 86_400_000).toISOString().slice(0, 10)
const weekday = date => new Date(date).getUTCDay()

// GTFS counts minutes from "noon minus 12 hours", which stays right on clock-change days.
function serviceDayStart(date) {
  const noonUtc = Date.parse(`${date}T12:00:00Z`)
  return noonUtc - (israel(noonUtc).hour - 12) * 3_600_000 - 12 * 3_600_000
}

/** Every train run around `now`, with absolute times: from yesterday (runs past midnight) to 3 days ahead. */
export function expandRuns(timetable, now) {
  const today = israel(now).date
  const runs = []
  for (let offset = -1; offset <= 3; offset++) {
    const date = addDays(today, offset)
    const start = serviceDayStart(date)
    const bit = 1 << weekday(date)
    for (const [train, [mask, from, to], stops] of timetable.trips) {
      if (!(mask & bit) || date < from || date > to) continue
      runs.push({ train, stops: stops.map(([id, arr, dep]) => ({ id, arr: start + arr * MIN, dep: start + dep * MIN })) })
    }
  }
  return runs
}

/** Journeys leaving `from` at or after `since`, best first: later-or-equal departure never arrives later. */
export function findJourneys(runs, from, to, since, limit = 12, maxTransfers = MAX_TRANSFERS) {
  const boardings = new Map()
  for (const run of runs) run.stops.forEach((s, i) => {
    if (i === run.stops.length - 1) return
    if (!boardings.has(s.id)) boardings.set(s.id, [])
    boardings.get(s.id).push({ run, i, dep: s.dep })
  })
  for (const list of boardings.values()) list.sort((a, b) => a.dep - b.dep)

  const found = []
  for (const first of boardings.get(from) ?? []) {
    if (first.dep < since) continue
    if (found.length >= limit * 12) break
    const best = new Map([[from, -Infinity]])
    let frontier = [{ ...first, legs: [] }]
    for (let round = 0; round <= maxTransfers && frontier.length; round++) {
      const reached = new Map()
      for (const { run, i, legs } of frontier) {
        for (let k = i + 1; k < run.stops.length; k++) {
          const stop = run.stops[k]
          if (stop.arr >= (best.get(stop.id) ?? Infinity)) continue
          if (stop.arr >= (best.get(to) ?? Infinity)) break
          best.set(stop.id, stop.arr)
          reached.set(stop.id, [...legs, { run, i, k }])
          if (stop.id === to) break
        }
      }
      if (reached.has(to)) found.push(toJourney(reached.get(to)))
      reached.delete(to)
      frontier = []
      const boarded = new Set()
      for (const [id, legs] of reached) {
        const ready = best.get(id) + TRANSFER_MIN * MIN
        for (const b of boardings.get(id) ?? []) {
          if (b.dep < ready) continue
          if (b.dep > ready + 90 * MIN) break
          const key = `${b.run.train}@${b.run.stops[0].dep}@${id}`
          if (!boarded.has(key)) { boarded.add(key); frontier.push({ ...b, legs }) }
        }
      }
    }
  }
  const better = (a, b) => a.dep >= b.dep && a.arr <= b.arr && a.legs.length <= b.legs.length
  return found
    .filter((j, n) => !found.some((o, m) => o !== j && better(o, j) && (!better(j, o) || m < n)))
    .sort((a, b) => a.dep - b.dep || a.arr - b.arr)
    .slice(0, limit)
}
function toJourney(legs) {
  const last = legs.at(-1)
  return { legs, dep: legs[0].run.stops[legs[0].i].dep, arr: last.run.stops[last.k].arr }
}

const km = (a, b) => Math.hypot((a[0] - b[0]) * 111, (a[1] - b[1]) * 94)
const AT_STATION_KM = 0.6
const MAX_OFF_ROUTE_KM = 6

/**
 * How late a run is, in ms, judged from one position fix; null when the fix can't be placed on the route.
 * The fix is placed between two neighbouring stops, and compared with when the timetable has the train there.
 */
export function estimateDelay(run, fix, stations) {
  const at = [fix.lat, fix.lon]
  const place = s => stations[s.id].slice(1)
  let atStop = null
  run.stops.forEach((s, i) => {
    const d = km(at, place(s))
    if (d < AT_STATION_KM && (!atStop || d < atStop.d)) atStop = { i, d }
  })
  if (atStop) {
    const s = run.stops[atStop.i]
    // Standing before its departure time is on time; at the last stop only the arrival counts.
    return Math.max(0, fix.time - (atStop.i === run.stops.length - 1 ? s.arr : s.dep))
  }
  let best = null
  for (let i = 0; i < run.stops.length - 1; i++) {
    const [a, b] = [place(run.stops[i]), place(run.stops[i + 1])]
    const [da, db, gap] = [km(at, a), km(at, b), km(a, b)]
    const detour = da + db - gap
    if (!best || detour < best.detour) best = { i, detour, share: da / (da + db) }
  }
  if (!best || best.detour > MAX_OFF_ROUTE_KM) return null
  const [a, b] = [run.stops[best.i], run.stops[best.i + 1]]
  return Math.max(0, fix.time - (a.dep + best.share * (b.arr - a.dep)))
}

/** Whether a live report is about this run, and not about another train that carries the same number. */
export const sameRun = (run, scheduledStart) => Math.abs(run.stops[0].dep - scheduledStart) <= 30 * MIN

/** 0 = first station to second, 1 = the way back. */
export function guessDirection(now, position, stationA, stationB) {
  if (position) {
    const [a, b] = [km(position, stationA.slice(1)), km(position, stationB.slice(1))]
    // Halfway between the stations proximity says nothing; the clock knows better.
    if (Math.min(a, b) < 0.6 * Math.max(a, b)) return a < b ? 0 : 1
  }
  const { hour } = israel(now)
  return hour >= 3 && hour < 12 ? 0 : 1
}
