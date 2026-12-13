import { describe, it, expect } from 'vitest'
import { buildPlaces, classify, spellKey, sameSpot } from '../../lib/places.js'

const s = (location, day, extra = {}) => ({ location, occurred_at: day + 'T00:00:00Z', total_books: 1, ...extra })
const ev = (id, place, from, to = from, title = 'Event') => ({ id, place_en: place, title_en: title, starts_on: from, ends_on: to })
const run = (sessions, events = [], opts = {}) => buildPlaces({ sessions, events, today: '2026-12-31', ...opts })
const byName = (r, name) => r.places.find(p => p.name === name)

describe('classify', () => {
  it('sorts temple, online and the world', () => {
    expect(classify(spellKey('Temple sunday feast'))).toBe('temple')
    expect(classify(spellKey('Sunday Feast'))).toBe('temple')
    expect(classify(spellKey('Istha-gosthi - temple'))).toBe('temple')
    expect(classify(spellKey('Online - Whatsapp chat'))).toBe('online')
    expect(classify(spellKey('Website'))).toBe('online')
    expect(classify(spellKey('Pie IX station'))).toBe('out')
  })
})

describe('sameSpot', () => {
  const t = x => spellKey(x).split(' ')
  it('joins a name with its longer spelling and one-letter typos', () => {
    expect(sameSpot(t('philip square'), t('philip square montreal'))).toBe(true)
    expect(sameSpot(t('rata yatra'), t('ratha yatra'))).toBe(true)
  })
  it('keeps apart places that only share common words', () => {
    expect(sameSpot(t('parc national'), t('parc national mont tremblant'))).toBe(false)
    expect(sameSpot(t('mirabel'), t('premium outlets mirabel'))).toBe(false)
    expect(sameSpot(t('parc du centenaire delson'), t('parc fernand la palme delson'))).toBe(false)
  })
})

describe('buildPlaces', () => {
  it('counts the temple and online apart from places in the world', () => {
    const r = run([s('Sunday Feast', '2026-08-02'), s('Temple sunday feast', '2026-11-01'), s('online - SMS', '2026-07-26'), s('Website', '2026-10-29'), s('Candiac town', '2026-12-07')])
    expect(r.totals).toMatchObject({ places: 1, outings: 1, temple: 2, online: 2 })
  })

  it('makes one outing of the same place on the same or the next day', () => {
    const r = run([s('Pie IX station', '2026-12-01'), s('Pie IX', '2026-12-01'), s('Crystal dream Laval', '2026-07-11'), s('Crystal Dreams Laval day 2', '2026-07-12')])
    expect(r.totals).toMatchObject({ places: 2, outings: 2 })
  })

  it('folds sessions into the event they belong to, by id or by day and name', () => {
    const events = [ev(4, 'Jeanne-Mance Park - Montreal', '2026-07-04', '2026-07-05', 'Ratha Yatra'), ev(11, 'Ottawa', '2026-09-26', '2026-09-26', 'Vedic Wedding')]
    const r = run([s('Rata Yatra 2026', '2026-07-05', { total_books: 420 }), s('Istha-gosthi - temple', '2026-09-26'), s('Somewhere', '2026-09-26', { event_id: 11 })], events)
    const park = byName(r, 'Jeanne-Mance Park')
    expect(park.books).toBe(420)
    expect(park.titles).toEqual(['Ratha Yatra'])
    expect(byName(r, 'Ottawa').books).toBe(1)
    expect(r.totals.temple).toBe(1)
  })

  it('merges duplicate events of one place and day', () => {
    const r = run([], [ev(29, 'Pie IX station', '2026-12-01'), ev(30, 'Pie IX station', '2026-12-01')])
    expect(r.totals.outings).toBe(1)
  })

  it('ignores events still to come', () => {
    const r = run([], [ev(1, 'Granby', '2027-02-01')])
    expect(r.totals.places).toBe(0)
  })

  it('keeps street sessions as outings without a place', () => {
    const r = run([s('Street', '2026-06-17'), s('Street & university', '2026-10-10'), s('', '2026-10-11')])
    expect(r.totals).toMatchObject({ places: 0, outings: 2 })
    expect(r.noPlace).toBe(1)
  })

  it('still follows aliases saved by the earlier merge tool', () => {
    const r = run([s('Mirabel', '2026-12-05'), s('Premium Outlets Montréal, Mirabel', '2026-12-12')], [], { aliases: { mirabel: 'Premium Outlets Montréal, Mirabel' } })
    expect(r.totals).toMatchObject({ places: 1, outings: 2 })
  })

  it('lets a person override the kind and finds a pin under any spelling', () => {
    const directory = { 'pie ix': { kind: 'temple' }, 'guy concordia metro': { lat: 45.49, lng: -73.57, town: 'Montréal', region: 'Québec' } }
    const r = run([s('Pie IX', '2026-10-19'), s('Guy concordia metro', '2026-12-08'), s('Guy Concordia métro', '2026-12-15')], [], { directory })
    expect(r.totals.temple).toBe(1)
    expect(byName(r, 'Guy concordia metro')).toMatchObject({ town: 'Montréal', visits: 2 })
    expect(r.totals.towns).toBe(1)
  })

  it('names a place shortly, without address or postal code', () => {
    const r = run([], [ev(3, 'Centrexpo Promutuel Assurance, 550, rue Saint-Amant, Drummondville, J2C 6Z3', '2026-10-31', '2026-11-01', 'Salon Harmonie'),
      ev(8, '2100 Blvd. le Corbusier, Laval', '2026-07-11', '2026-07-12', 'Crystal Dreams')])
    expect(r.places.map(p => [p.name, p.area])).toEqual(expect.arrayContaining([['Centrexpo Promutuel Assurance', 'Drummondville'], ['Crystal Dreams', 'Laval']]))
  })
})

describe('leave off the map', () => {
  it('marks a place the user left off', () => {
    const r = buildPlaces({ sessions: [s('Bhatki Accademy', '2026-03-01')], directory: { 'bhatki accademy': { nomap: true } }, today: '2026-12-13' })
    expect(r.places[0].nomap).toBe(true)
  })
})
