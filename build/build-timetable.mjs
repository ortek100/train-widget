// Turns the Ministry of Transport's GTFS feed into data/timetable.json (Israel Railways only).
// Usage: node build/build-timetable.mjs [path/to/feed.zip]   (downloads the feed when no path is given)
import { spawn, execFileSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { keepRecent } from './keep-recent.mjs'

const FEED = 'https://gtfs.mot.gov.il/gtfsfiles/israel-public-transportation.zip'
// The Ministry's server is unreachable from some of GitHub's machines. A later run usually gets through, so a
// failed download only matters once the published timetable has gone this long without an update.
const MAX_AGE_DAYS = 3
const RAIL_AGENCY = '2'
// One station that the feed lists as two stops, one per track pair.
const MERGE = { 42507: '37388' }
const RENAME = { 37388: 'מרכזית המפרץ' }

const file = new URL('../data/timetable.json', import.meta.url)
const previous = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null

let zip = process.argv[2]
if (!zip) {
  zip = join(mkdtempSync(join(tmpdir(), 'gtfs-')), 'feed.zip')
  try {
    execFileSync('curl', ['-fsS', '--connect-timeout', '20', '--retry', '3', '--retry-all-errors', '-m', '600', '-o', zip, FEED], { stdio: 'inherit' })
  } catch (error) {
    const age = previous ? (Date.now() - Date.parse(previous.built)) / 86_400_000 : Infinity
    if (age > MAX_AGE_DAYS) throw error
    console.log(`::warning::Feed unreachable; keeping the timetable from ${previous.built}`)
    process.exit(0)
  }
}

// Rail rows contain no quoted commas, so a plain split is enough; the column check guards that.
async function rows(name, keep) {
  const unzip = spawn('unzip', ['-p', zip, name])
  const exit = new Promise(r => unzip.on('close', r))
  let header
  const out = []
  for await (const raw of createInterface({ input: unzip.stdout })) {
    const cells = raw.replace(/^\uFEFF/, '').split(',')
    if (!header) { header = cells; continue }
    const row = keep(cells, header)
    if (!row) continue
    if (cells.length !== header.length) throw new Error(`${name}: unexpected row: ${raw}`)
    out.push(Object.fromEntries(header.map((h, i) => [h, cells[i]])))
  }
  if (await exit) throw new Error(`Could not read ${name}`)
  return out
}
const where = (column, test) => (cells, header) => test(cells[header.indexOf(column)])
const minutes = t => { const [h, m] = t.split(':').map(Number); return h * 60 + m }
const day = d => `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`

const routes = new Set((await rows('routes.txt', where('agency_id', v => v === RAIL_AGENCY))).map(r => r.route_id))
const trips = await rows('trips.txt', where('route_id', v => routes.has(v)))
const tripIds = new Set(trips.map(t => t.trip_id))
const serviceIds = new Set(trips.map(t => t.service_id))
const [times, services] = await Promise.all([
  rows('stop_times.txt', where('trip_id', v => tripIds.has(v))),
  rows('calendar.txt', where('service_id', v => serviceIds.has(v))),
])
const stopIds = new Set(times.map(t => t.stop_id))
const stopRows = await rows('stops.txt', where('stop_id', v => stopIds.has(v)))

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
const service = Object.fromEntries(services.map(s => [s.service_id,
  [DAYS.reduce((mask, d, i) => mask | (s[d] === '1' ? 1 << i : 0), 0), day(s.start_date), day(s.end_date)]]))

const stopsByTrip = Map.groupBy(times, t => t.trip_id)
const stops = {}
for (const s of stopRows) {
  if (MERGE[s.stop_id]) continue
  const name = (RENAME[s.stop_id] ?? s.stop_name).replace(/''/g, '״').replace(/\s+/g, ' ').trim()
  stops[s.stop_id] = [name, +s.stop_lat, +s.stop_lon]
}
const result = trips.filter(t => service[t.service_id]).map(t => [
  t.trip_headsign, // Israel Railways publishes the train number here
  service[t.service_id],
  stopsByTrip.get(t.trip_id).sort((a, b) => a.stop_sequence - b.stop_sequence)
    .map(s => [MERGE[s.stop_id] ?? s.stop_id, minutes(s.arrival_time), minutes(s.departure_time)]),
])

// A truncated or reshaped feed must fail the job, so the last good file stays published.
if (result.length < 500 || Object.keys(stops).length < 50) {
  throw new Error(`Suspicious feed: ${result.length} trips, ${Object.keys(stops).length} stations`)
}
writeFileSync(file, JSON.stringify({
  built: new Date().toISOString(),
  until: result.map(t => t[1][2]).sort().at(-1),
  stops,
  trips: [...keepRecent(previous, result), ...result],
}))
console.log(`${result.length} trips, ${Object.keys(stops).length} stations`)
