// Where sankirtan happens. Sessions and events become places (out in the world,
// at the temple, or online) and outings: one place, consecutive days = one outing.

const unaccent = t => (t || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()

// Spelling noise only: case, accents, punctuation, "day 2", trailing numbers, plural s.
// Aliases and the place directory are stored under this key.
export function spellKey(loc) {
  return unaccent(loc)
    .replace(/[^a-z0-9]+/g, ' ').trim()
    .replace(/\b(day|jour)\s*\d+$/, '').trim()
    .replace(/(\s+\d+)+$/, '').trim()
    .replace(/\b([a-z]{4,})s\b/g, '$1')
}

const ONLINE = /\b(online|en ligne|website|site web|whatsapp|sms|texto|e ?mail|courriel|zoom|facebook|instagram|messenger|telegram|phone|telephone)\b/
const TEMPLE = /\b(temple|mandir|sunday feast|feast|festin|go(sthi|shti|sti))\b/
const STOP = new Set('de du des la le les d l the of at a au aux en et and'.split(' '))
const NOISE = new Set('station metro town city ville'.split(' '))
// Words that say how, not where: a location made only of these has no place.
const NOPLACE = new Set('street rue distribution sankirtan harinam harinama university universite book livre'.split(' '))
// Words too common to make two spellings the same place on their own.
const GENERIC = new Set([...NOPLACE, ...'parc park bibliotheque library cpe ecole school centre center marche market national salon festival hotel saint sainte'.split(' ')])

export function classify(key) {
  if (ONLINE.test(key)) return 'online'
  if (TEMPLE.test(key)) return 'temple'
  return 'out'
}

const tokens = key => key.split(' ').filter(t => t && !STOP.has(t) && !NOISE.has(t) && !/^(19|20)\d\d$/.test(t))

function lev(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    prev = row
  }
  return prev[b.length]
}
const near = (x, y) => x === y || (x.length >= 4 && y.length >= 4 && lev(x, y) <= 1)

// Same spot: every word of the shorter name is in the longer one (typos of one
// letter allowed), and the shorter one says enough to be specific.
export function sameSpot(a, b) {
  const [s, l] = a.length <= b.length ? [a, b] : [b, a]
  if (!s.length || !s.every(t => l.some(u => near(t, u)))) return false
  if (s.length === l.length) return true
  return s.length >= 2 && s.some(t => t.length >= 4 && !GENERIC.has(t))
}

// A session belongs to an event it names, or to one held that day whose title or place shares a word.
function eventFor(session, day, events, byId) {
  if (session.event_id && byId[session.event_id]) return byId[session.event_id]
  const words = tokens(spellKey(session.location)).filter(t => t.length >= 4 && !NOPLACE.has(t))
  if (!words.length) return null
  return events.find(e => day >= e.starts_on && day <= (e.ends_on || e.starts_on) &&
    tokens(spellKey((e.title_en || '') + ' ' + (e.place_en || ''))).some(t => words.some(w => near(w, t)))) || null
}

const nextDay = d => new Date(Date.parse(d + 'T12:00:00Z') + 864e5).toISOString().slice(0, 10)

// aliases: { spellKey: 'Canonical name' } from admin merges and renames; a key follows its alias.
function resolver(aliases) {
  const canonByKey = {}
  for (const k of Object.keys(aliases)) canonByKey[spellKey(aliases[k])] = aliases[k]
  const resolve = key => {
    for (let hop = 0; hop < 5 && Object.prototype.hasOwnProperty.call(aliases, key); hop++) {
      const next = spellKey(aliases[key])
      if (next === key) break
      key = next
    }
    return key
  }
  return { resolve, canonByKey }
}

const AUTO_TITLE = /^(book distribution|book box|distribution de livres|boite a livres)\b/i

export const SPECIAL = { temple: '@temple', online: '@online', street: '@street' }

/**
 * sessions, events: as goloka returns them. aliases: merges. directory: { key: { lat, lng, town, region, kind } }.
 * Returns { places, totals, noPlace } — places sorted most visited first; kind is out | temple | online | street.
 */
export function buildPlaces({ sessions = [], events = [], aliases = {}, directory = {}, today = new Date().toISOString().slice(0, 10) } = {}) {
  const { resolve, canonByKey } = resolver(aliases || {})
  const dir = directory || {}
  const own = (o, k) => o && Object.prototype.hasOwnProperty.call(o, k) ? o[k] : undefined
  const byId = {}
  for (const e of events) byId[e.id] = e
  const past = events.filter(e => e.starts_on && e.starts_on <= today)

  const visits = [], byEvent = {}
  const eventVisit = e => byEvent[e.id] || (byEvent[e.id] = visits[visits.push({
    raw: (e.place_en || e.place_fr || e.title_en || '').trim(), title: (e.title_en || '').trim(),
    from: e.starts_on, to: e.ends_on || e.starts_on, books: 0, sessions: 0,
  }) - 1])
  past.forEach(eventVisit)
  let noPlace = 0
  for (const s of sessions) {
    const day = (s.occurred_at || '').slice(0, 10)
    const ev = eventFor(s, day, past, byId)
    const raw = (s.location || '').trim()
    let v
    if (ev) v = eventVisit(ev)
    else if (raw) visits.push(v = { raw, title: raw, from: day, to: day, books: 0, sessions: 0 })
    else { noPlace++; continue }
    v.books += s.total_books || 0
    v.sessions += 1
    if (raw && raw !== v.raw) v.typed = raw
  }

  // Each visit gets a resolved key and a kind; out-in-the-world keys are then clustered.
  const outKeys = new Map()
  for (const v of visits) {
    v.typedKey = spellKey(v.raw)
    if (!v.typedKey) continue
    v.key = resolve(v.typedKey)
    const kind = own(dir[v.typedKey], 'kind') || own(dir[v.key], 'kind') || classify(v.typedKey + ' ' + v.key)
    if (kind === 'street' || (kind === 'out' && tokens(v.key).every(t => NOPLACE.has(t)))) v.group = SPECIAL.street
    else if (kind === 'temple' || kind === 'online') v.group = SPECIAL[kind]
    else outKeys.set(v.key, tokens(v.key))
  }
  const keys = [...outKeys.keys()]
  const parent = Object.fromEntries(keys.map(k => [k, k]))
  const find = k => parent[k] === k ? k : (parent[k] = find(parent[k]))
  for (let i = 0; i < keys.length; i++)
    for (let j = i + 1; j < keys.length; j++)
      if (find(keys[i]) !== find(keys[j]) && sameSpot(outKeys.get(keys[i]), outKeys.get(keys[j]))) parent[find(keys[j])] = find(keys[i])

  const groups = {}
  for (const v of visits) {
    if (!v.key) continue
    const g = v.group || find(v.key)
    ;(groups[g] || (groups[g] = [])).push(v)
  }

  const places = Object.entries(groups).map(([gkey, vs]) => {
    const kind = gkey === SPECIAL.temple ? 'temple' : gkey === SPECIAL.online ? 'online' : gkey === SPECIAL.street ? 'street' : 'out'
    const count = {}, members = new Set(), spellings = new Set()
    for (const v of vs) {
      count[v.raw] = (count[v.raw] || 0) + 1
      members.add(v.key); members.add(v.typedKey)
      spellings.add(v.raw); if (v.typed) spellings.add(v.typed)
    }
    const ranked = Object.keys(count).sort((a, b) => count[b] - count[a] || a.length - b.length)
    const canonKey = kind === 'out' ? [...members].find(k => canonByKey[k]) : null
    // The place is stored under its most used spelling; a pin saved under any member still counts.
    const key = kind !== 'out' ? gkey : canonKey || spellKey(ranked[0])
    const pinKey = [key, ...members].find(k => own(dir[k], 'lat') != null)
    const pin = pinKey ? dir[pinKey] : null

    const sorted = vs.slice().sort((a, b) => a.from.localeCompare(b.from))
    const outings = []
    for (const v of sorted) {
      const last = outings[outings.length - 1]
      if (last && v.from <= nextDay(last.to)) {
        if (v.to > last.to) last.to = v.to
        last.books += v.books
        last.sessions += v.sessions
        if (v.title && !last.titles.includes(v.title)) last.titles.push(v.title)
      } else outings.push({ from: v.from, to: v.to, books: v.books, sessions: v.sessions, titles: v.title ? [v.title] : [] })
    }
    const label = canonKey ? canonByKey[canonKey] : ranked[0]
    const said = [...new Set(outings.flatMap(o => o.titles))]
      .filter(t => !AUTO_TITLE.test(t) && !members.has(spellKey(t)) && !spellKey(label).startsWith(spellKey(t)))
    const dashed = !label.includes(',') && label.split(' - ').length === 2
    const [head, ...rest] = label.split(dashed ? ' - ' : /,|\s-\s(?=\d)/).map(x => x.trim())
    // A short name: no street address or postal code; an address alone gives way to the event's title.
    const name = /^\d/.test(head) && said.length ? said[0] : head
    return {
      key, kind, members: [...members], variants: [...spellings], label, name,
      titles: said.filter(t => t !== name),
      area: rest.filter(x => x && !/\d/.test(x)).pop() || '',
      lat: pin ? pin.lat : null, lng: pin ? pin.lng : null,
      town: pin && pin.town || '', region: pin && pin.region || '', precise: !!(pin && pin.precise),
      outings: outings.reverse(), visits: outings.length,
      books: outings.reduce((n, o) => n + o.books, 0),
      first: sorted[0].from, last: outings[0].to,
    }
  }).sort((a, b) => b.visits - a.visits || b.last.localeCompare(a.last) || a.label.localeCompare(b.label))

  const out = places.filter(p => p.kind === 'out')
  const towns = new Set(out.map(p => unaccent(p.town)).filter(Boolean))
  const kindOutings = k => places.filter(p => p.kind === k).reduce((n, p) => n + p.visits, 0)
  return {
    places, noPlace,
    totals: {
      places: out.length,
      towns: towns.size,
      outings: kindOutings('out') + kindOutings('street'),
      temple: kindOutings('temple'),
      online: kindOutings('online'),
      unlocated: out.filter(p => p.lat == null).length,
    },
  }
}

// Within reach of a Québec map; farther places are listed apart.
export const inQuebecView = p => p.lat != null && p.lat > 44 && p.lat < 53 && p.lng > -80 && p.lng < -57

// Geocoding through OpenStreetMap's Nominatim. Its policy: at most one request a
// second, results cached (we store them in org settings), never bulk or autocomplete.
// https://operations.osmfoundation.org/policies/nominatim/
const NOMINATIM = 'https://nominatim.openstreetmap.org/search'
let nextAt = 0
async function nominatim(params) {
  const wait = nextAt - Date.now()
  if (wait > 0) await new Promise(r => setTimeout(r, wait))
  nextAt = Date.now() + 1100
  const qs = new URLSearchParams({ format: 'jsonv2', addressdetails: '1', limit: '5', 'accept-language': 'fr',
    viewbox: '-74.6,46.1,-72.8,45.0', ...params })
  const res = await fetch(NOMINATIM + '?' + qs, { headers: { Accept: 'application/json' } })
  if (!res.ok) throw new Error('The map search answered ' + res.status)
  return res.json()
}

const SETTLEMENT = new Set(['city', 'town', 'village', 'municipality', 'hamlet', 'suburb'])
const townOf = a => a.city || a.town || a.village || a.municipality || a.hamlet || a.county || ''
const sameName = (a, b) => spellKey(a).replace(/\bste?\b/g, m => m === 'st' ? 'saint' : 'sainte') === spellKey(b).replace(/\bste?\b/g, m => m === 'st' ? 'saint' : 'sainte')

// Most known first, then Québec over elsewhere, towns over rivers and streets.
const best = hits => hits.map(h => ({ h, score: (+h.importance || 0) +
  (h.address?.state === 'Québec' ? 0.25 : 0) + (h.address?.country_code === 'ca' ? 0.1 : 0) +
  (SETTLEMENT.has(h.addresstype) ? 0.15 : 0) })).sort((a, b) => b.score - a.score)[0]?.h || null

// A place name to a suggested { lat, lng, town, region, precise }, for a person to confirm.
// precise is false when only the town was found.
export async function locate(query) {
  const q = (query || '').replace(/\s+-\s+/g, ', ').replace(/\b[A-Z]\d[A-Z] ?\d[A-Z]\d\b/gi, '')
    .replace(/\b(town|city)\b/gi, '').replace(/\s*,(\s*,)+/g, ',').replace(/\s+/g, ' ').replace(/^[\s,]+|[\s,]+$/g, '')
  if (!q) return null
  const parts = q.split(',').map(x => x.trim()).filter(x => x && !/^\d+$/.test(x))
  const named = parts.filter(x => !/\d/.test(x))
  const town = named.length > 1 ? named[named.length - 1] : ''
  let hit = best(await nominatim({ q }))
  // In Canada, a named town the answer is not in means a namesake elsewhere: fall back to the town.
  if (hit && town && hit.address?.country_code === 'ca' && !sameName(townOf(hit.address), town)) hit = null
  const precise = !!hit
  // Otherwise one part alone, a town first: "Brossard, Dix 30, Solar Uniquartier".
  let backup = null
  for (const part of hit ? [] : parts.slice().reverse()) {
    if (part === q) continue
    const h = best(await nominatim({ q: part, countrycodes: 'ca' }))
    if (h && SETTLEMENT.has(h.addresstype)) { hit = h; break }
    backup = backup || h
  }
  hit = hit || backup
  if (!hit) return null
  const a = hit.address || {}
  return {
    lat: Math.round(+hit.lat * 1e5) / 1e5,
    lng: Math.round(+hit.lon * 1e5) / 1e5,
    town: SETTLEMENT.has(hit.addresstype) && hit.name ? hit.name : townOf(a),
    region: a.country_code === 'ca' ? a.state || '' : a.country || a.state || '',
    precise,
  }
}
