import { expandRuns, findJourneys, estimateDelay, sameRun, guessDirection, israel, addDays } from './lib.js'

const ROOT = new URL('.', import.meta.url)
const DATA = new URL('data/timetable.json', ROOT)
const LIVE = 'https://open-bus-stride-api.hasadna.org.il/siri_vehicle_locations/list'
const MIN = 60_000
const LIVE_EVERY = 45_000
const LIVE_MAX_AGE = 5 * MIN
const SHOW_DELAY_FROM = 3 * MIN // below this the estimate is within its own error
const LATE_LOOKBACK = 40 * MIN // a train this overdue may still be on its way
const RESET_AFTER = 30 * MIN
const FAR = 180 * MIN // from here on a countdown says less than the hour itself

const $ = id => document.getElementById(id)
const mode = document.documentElement.dataset.mode // 'a', 'b' or 'auto'
const store = { get: k => { try { return localStorage.getItem(k) } catch { return null } }, set: (k, v) => { try { localStorage.setItem(k, v) } catch {} } }

let timetable, runs, runsFor, pair, directOnly, direction, journeys = []
let position = null, manual = false, hiddenAt = 0, liveAt = 0, liveFailed = false
const delays = new Map() // train number -> { delay, time }

// ---------- settings ----------
// The stations also travel in the URL: on iOS every home-screen icon has its own empty storage.
function readPair() {
  const text = new URLSearchParams(location.search).get('s') ?? store.get('pair') ?? ''
  const ids = text.split('-')
  return ids.length === 2 && ids[0] !== ids[1] && ids.every(id => timetable.stops[id]) ? ids : null
}
const readDirectOnly = () => (new URLSearchParams(location.search).get('d') ?? store.get('direct')) !== '0'
const query = () => `?s=${pair.join('-')}&d=${directOnly ? 1 : 0}`
function save(ids, direct) {
  pair = ids
  directOnly = direct
  store.set('pair', ids.join('-'))
  store.set('direct', direct ? '1' : '0')
  history.replaceState(null, '', query())
}
const name = id => timetable.stops[id][0]

function openSettings() {
  const ids = Object.keys(timetable.stops).sort((x, y) => name(x).localeCompare(name(y), 'he'))
  for (const [el, chosen] of [[$('home'), pair?.[0]], [$('work'), pair?.[1]]]) {
    el.replaceChildren(new Option('בחירת תחנה', ''), ...ids.map(id => new Option(name(id), id)))
    el.value = chosen ?? ''
  }
  $('direct').checked = pair ? directOnly : true
  $('near').checked = store.get('near') === '1'
  $('links').hidden = !pair
  if (pair) for (const a of $('links').querySelectorAll('a')) a.href = new URL(`${a.dataset.dir}/${query()}`, ROOT)
  $('settings').showModal()
}
$('gear').onclick = openSettings
$('settings').addEventListener('cancel', e => { if (!pair) e.preventDefault() })
$('settings').addEventListener('click', e => { if (e.target === $('settings') && pair) $('settings').close() })
$('form').onsubmit = e => {
  e.preventDefault()
  const same = $('home').value === $('work').value
  $('work').setCustomValidity(same ? 'יש לבחור שתי תחנות שונות' : '')
  if (!$('form').reportValidity()) return
  const changed = pair?.join('-') !== `${$('home').value}-${$('work').value}`
  save([$('home').value, $('work').value], $('direct').checked)
  store.set('near', $('near').checked ? '1' : '0')
  $('settings').close()
  if (changed) manual = false
  start()
}
$('work').onchange = $('home').onchange = () => $('work').setCustomValidity('')

// ---------- direction ----------
function chooseDirection() {
  if (manual) return
  direction = mode === 'a' ? 0 : mode === 'b' ? 1
    : guessDirection(Date.now(), position, timetable.stops[pair[0]], timetable.stops[pair[1]])
}
function locate() {
  if (mode !== 'auto' || store.get('near') !== '1' || !navigator.geolocation) return
  navigator.geolocation.getCurrentPosition(p => {
    position = [p.coords.latitude, p.coords.longitude]
    const before = direction
    chooseDirection()
    if (direction !== before) refresh()
  }, () => {}, { timeout: 8000, maximumAge: 5 * MIN })
}
$('flip').onclick = () => { manual = true; direction = 1 - direction; refresh() }

// ---------- data ----------
async function loadTimetable() {
  const cache = await globalThis.caches?.open('timetable').catch(() => null)
  const cached = await cache?.match(DATA)
  const fresh = fetch(DATA, { cache: 'no-cache' }).then(async r => {
    if (!r.ok) throw new Error(`timetable ${r.status}`)
    const copy = r.clone()
    const json = await r.json()
    await cache?.put(DATA, copy).catch(() => {})
    return json
  })
  if (!cached) return fresh
  // Show the saved timetable now; swap in a newer one when it arrives.
  fresh.then(t => { if (t.built !== timetable.built) { timetable = t; runsFor = null; if (pair && readPair()) refresh() } }).catch(() => {})
  return cached.json()
}

function search() {
  const now = Date.now()
  const today = israel(now).date
  if (runsFor !== today) { runs = expandRuns(timetable, now); runsFor = today }
  const [from, to] = direction ? [pair[1], pair[0]] : pair
  journeys = findJourneys(runs, from, to, now - LATE_LOOKBACK, 14, directOnly ? 0 : undefined)
}

async function loadLive() {
  const now = Date.now()
  if (now - liveAt < LIVE_EVERY - 1000 || document.hidden) return
  liveAt = now
  const wanted = new Map()
  for (const j of journeys) for (const leg of j.legs) {
    const { stops, train } = leg.run
    // Only trains already on the move (or due to be) can be reporting.
    if (stops[0].dep < now + 5 * MIN && stops.at(-1).arr > now - 60 * MIN && j.dep < now + 90 * MIN) wanted.set(train, leg.run)
  }
  const since = new Date(now - LIVE_MAX_AGE).toISOString().slice(0, 19) + 'Z'
  const results = await Promise.allSettled([...wanted].slice(0, 8).map(async ([train, run]) => {
    const url = `${LIVE}?limit=1&order_by=recorded_at_time%20desc&siri_routes__operator_ref=2&siri_ride__vehicle_ref=${train}&recorded_at_time_from=${since}`
    const r = await fetch(url, { signal: AbortSignal.timeout(12_000) })
    if (!r.ok) throw new Error(`live ${r.status}`)
    const [fix] = await r.json()
    const time = fix && Date.parse(fix.recorded_at_time)
    const delay = fix && sameRun(run, Date.parse(fix.siri_ride__scheduled_start_time)) ? estimateDelay(run, { lat: fix.lat, lon: fix.lon, time }, timetable.stops) : null
    if (delay === null) delays.delete(train)
    else delays.set(train, { delay, time })
  }))
  liveFailed = results.length > 0 && results.every(r => r.status === 'rejected')
  render()
}

// ---------- view ----------
const clock = ms => { const t = israel(ms); return `${String(t.hour).padStart(2, '0')}:${String(t.minute).padStart(2, '0')}` }
const span = (cls, text) => { const e = document.createElement('span'); e.className = cls; e.textContent = text; return e }
const el = (tag, cls, ...kids) => { const e = document.createElement(tag); e.className = cls; e.append(...kids); return e }
const lasting = ms => { const m = Math.round(ms / MIN); return m < 60 ? `${m} דק׳` : `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')} שע׳` }

function live(run) {
  const d = delays.get(run.train)
  if (!d || Date.now() - d.time > LIVE_MAX_AGE + MIN) return null
  return d.delay >= SHOW_DELAY_FROM ? Math.round(d.delay / MIN) * MIN : 0
}
function view(j) {
  const first = live(j.legs[0].run)
  const last = live(j.legs.at(-1).run)
  const risky = j.legs.some((leg, n) => {
    const next = j.legs[n + 1]
    return next && leg.run.stops[leg.k].arr + (live(leg.run) ?? 0) > next.run.stops[next.i].dep + (live(next.run) ?? 0) - MIN
  })
  return { ...j, late: first, leaves: j.dep + (first ?? 0), lands: j.arr + (last ?? 0), risky }
}
function wait(ms) {
  const m = Math.max(0, Math.floor(ms / MIN))
  return m < 1 ? ['עכשיו', ''] : [m, ' דק׳']
}
function dayLabel(ms) {
  const [today, date] = [israel(Date.now()).date, israel(ms).date]
  if (date === today) return ''
  return date === addDays(today, 1) ? 'מחר ' : new Intl.DateTimeFormat('he-IL', { weekday: 'long', timeZone: 'Asia/Jerusalem' }).format(ms) + ' '
}
const changes = j => j.legs.length === 1 ? 'ישיר'
  : 'החלפה ב' + j.legs.slice(0, -1).map(l => name(l.run.stops[l.k].id)).join(' וב')
function times(j) {
  const e = document.createElement('bdi')
  e.dir = 'rtl' // digits alone would lay out left to right, leaving the arrow pointing at the departure
  if (j.leaves !== j.dep) { const s = document.createElement('s'); s.textContent = clock(j.dep); e.append(s, ' ') }
  e.append(`${clock(j.leaves)} ← ${clock(j.lands)}`)
  return e
}

function render() {
  if (!pair) return
  const now = Date.now()
  const [from, to] = direction ? [pair[1], pair[0]] : pair
  $('route').replaceChildren(el('small', '', `מ${name(from)}`), `אל ${name(to)}`)
  $('flip').setAttribute('aria-label', `מ${name(from)} אל ${name(to)}. החלפת כיוון`)
  const upcoming = journeys.map(view).filter(j => j.leaves > now - 30_000).sort((a, b) => a.leaves - b.leaves)
  const [next, ...rest] = upcoming
  $('hero').hidden = !next
  $('list').hidden = !rest.length
  const stale = timetable.until < israel(now).date
  $('note').textContent = next ? '' : stale ? 'לוח הזמנים השמור פג תוקף. יש להתחבר לרשת או לבדוק באתר הרכבת.' : directOnly ? 'אין רכבות ישירות בין התחנות בימים הקרובים. אפשר לכלול החלפות בהגדרות ⚙︎' : 'לא נמצאו רכבות בימים הקרובים.'
  if (next) {
    const [count, unit] = wait(next.leaves - now)
    const badge = next.risky ? span('badge late', 'ההחלפה בסיכון בגלל איחור')
      : next.late ? span('badge late', `איחור של כ־${next.late / MIN} דק׳`)
      : next.late === 0 ? span('badge', '● כרגע בזמן, לפי מיקום הרכבת') : ''
    $('hero').replaceChildren(
      ...(next.leaves - now > FAR
        ? [el('div', 'none', directOnly ? 'אין רכבות ישירות כרגע' : 'אין רכבות כרגע'),
          el('div', 'in', `הרכבת הבאה: ${dayLabel(next.leaves) || 'היום '}ב־${clock(next.leaves)}`)]
        : [el('div', 'in', count === 'עכשיו' ? 'הרכבת הבאה יוצאת' : `הרכבת הבאה ${dayLabel(next.leaves)}בעוד`),
          el('div', 'count', String(count), el('small', '', unit))]),
      el('div', 'times', times(next)),
      el('div', 'meta', `${lasting(next.lands - next.leaves)} · ${changes(next)}`),
      badge)
  }
  $('list').replaceChildren(...rest.slice(0, 4).map(j => {
    const [count, unit] = wait(j.leaves - now)
    const left = j.leaves - now > FAR ? '' : unit ? `בעוד ${count}${unit}` : count
    const status = j.risky ? span('late', ' · החלפה בסיכון') : j.late ? span('late', ` · איחור כ־${j.late / MIN} דק׳`)
      : j.late === 0 ? span('ok', ' · כרגע בזמן') : ''
    return el('li', '', el('div', '', el('div', 't', times(j)),
      el('div', 'm', `${dayLabel(j.leaves)}${lasting(j.lands - j.leaves)} · ${changes(j)}`, status)), el('div', 'w', left))
  }))
  const t = israel(Date.parse(timetable.built)).date.split('-')
  $('source').textContent = `לוח מעודכן ל־${+t[2]}.${+t[1]}` + (liveFailed ? ' · אין נתוני איחורים כרגע' : '')
}

function refresh() {
  search()
  render()
  liveAt = 0
  loadLive()
}
function start() { chooseDirection(); refresh(); locate() }

setInterval(() => { if (pair && !document.hidden) { search(); render(); loadLive() } }, 10_000)
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); return }
  if (!pair) return
  if (Date.now() - hiddenAt > RESET_AFTER) manual = false
  loadTimetable().then(t => { timetable = t; runsFor = null; start() }).catch(start)
})
addEventListener('pageshow', e => { if (e.persisted && pair) start() })

navigator.serviceWorker?.register(new URL('sw.js', ROOT), { scope: ROOT.pathname }).catch(() => {})

try {
  timetable = await loadTimetable()
  const saved = readPair()
  if (saved) { save(saved, readDirectOnly()); start() } else openSettings()
} catch {
  $('note').textContent = 'טעינת לוח הזמנים נכשלה. בדקו את החיבור ונסו שוב.'
}
