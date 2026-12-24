// Harta de conflicte a selectorului de masă include rândurile din AFARA zilei
// afișate (recenzia CodeRabbit pe #404). Lista zilei filtrează pe `starts_at`
// în ziua afișată, deci rezervarea de ieri 23:30–01:00 lipsea: la o rezervare
// de azi 00:30, selectorul oferea ca liberă masa pe care serverul o refuză
// (`table_unavailable`).
//   SCX1 fereastra de conflicte: de la începutul zilei până la cel mai târziu
//        `ends_at` al unei rezervări NESOSITE (azi 23:30–01:00 se ciocnește cu
//        mâine 00:15); niciodată mai scurtă decât ziua; null fără nesosite.
//        [PICĂ: fereastra = doar ziua (capătul de după miezul nopții pierdut)]
//   SCX4 un grup deja așezat FĂRĂ masă (walk-in, mig 344) mai are de primit o
//        masă, deci lărgește și el fereastra; cel așezat la o masă nu (SCX1).
//        [PICĂ: fereastra doar pe nesosite — `isUnarrived(r.status)`]
//   SCX2 la același id câștigă rândul din lista zilei (cel ținut la zi prin
//        realtime); rândurile noi se adaugă. [PICĂ: extra peste zi — un rând
//        devenit `no_show` azi ar redeveni `confirmed` din interogarea veche]
//   SCX3 cap-coadă: masa rezervării de ieri 23:30–01:00 e ocupată pentru
//        rezervarea de azi 00:30 DOAR pe lista combinată. Control pozitiv: pe
//        lista zilei singură masa apare liberă (defectul raportat).
import { describe, expect, it } from 'vitest'
import type { ReservationStatus } from '../../hooks/useReservations'
import { mergeSeatConflictRows, seatConflictWindow, takenTablesFor } from '../waiterReservations'

const row = (
  id: string,
  status: ReservationStatus,
  starts_at: string,
  ends_at: string,
  table_id: string | null,
) => ({ id, status, starts_at, ends_at, table_id })

const DAY_FROM = '2026-07-19T21:00:00.000Z' // 20 iul 00:00 la București (EEST)
const DAY_TO = '2026-07-20T20:59:59.999Z'

describe('seatConflictWindow', () => {
  it('SCX1 de la începutul zilei până la cel mai târziu ends_at nesosit; null fără nesosite', () => {
    const late = row('a', 'confirmed', '2026-07-20T20:30:00.000Z', '2026-07-20T22:00:00.000Z', null)
    const early = row('b', 'pending', '2026-07-20T10:00:00.000Z', '2026-07-20T11:30:00.000Z', 't1')
    const seatedLonger = row('c', 'seated', '2026-07-20T20:00:00.000Z', '2026-07-21T02:00:00.000Z', 't2')
    expect(seatConflictWindow(DAY_FROM, DAY_TO, [early, late, seatedLonger])).toEqual({
      from: DAY_FROM,
      to: '2026-07-20T22:00:00.000Z',
    })
    // Nicio rezervare peste miezul nopții → fereastra e ziua întreagă.
    expect(seatConflictWindow(DAY_FROM, DAY_TO, [early])).toEqual({ from: DAY_FROM, to: DAY_TO })
    expect(seatConflictWindow(DAY_FROM, DAY_TO, [seatedLonger])).toBeNull()
    expect(seatConflictWindow(DAY_FROM, DAY_TO, [])).toBeNull()
  })

  it('SCX4 un grup așezat fără masă intră în fereastră', () => {
    const walkIn = row('w', 'seated', '2026-07-20T20:30:00.000Z', '2026-07-20T22:00:00.000Z', null)
    expect(seatConflictWindow(DAY_FROM, DAY_TO, [walkIn])).toEqual({
      from: DAY_FROM,
      to: '2026-07-20T22:00:00.000Z',
    })
  })
})

describe('mergeSeatConflictRows', () => {
  it('SCX2 lista zilei câștigă la același id; rândurile noi se adaugă', () => {
    const dayB = row('B', 'no_show', '2026-07-20T18:00:00.000Z', '2026-07-20T20:00:00.000Z', 't1')
    const staleB = { ...dayB, status: 'confirmed' as ReservationStatus }
    const yesterday = row('Y', 'confirmed', '2026-07-19T20:30:00.000Z', '2026-07-19T22:00:00.000Z', 't3')
    const merged = mergeSeatConflictRows([dayB], [staleB, yesterday])
    expect(merged.map((r) => [r.id, r.status])).toEqual([
      ['B', 'no_show'],
      ['Y', 'confirmed'],
    ])
  })
})

describe('mesele ocupate peste miezul nopții', () => {
  it('SCX3 rezervarea de ieri 23:30–01:00 ocupă masa pentru azi 00:30 doar pe lista combinată', () => {
    // Ieri 23:30–01:00 ora României, masa t9.
    const overnight = row('Y', 'confirmed', '2026-07-19T20:30:00.000Z', '2026-07-19T22:00:00.000Z', 't9')
    // Azi 00:30–02:00 ora României, fără masă.
    const target = row('T', 'confirmed', '2026-07-19T21:30:00.000Z', '2026-07-19T23:00:00.000Z', null)
    const day = [target]
    // Control pozitiv (defectul): pe lista zilei singură masa t9 pare liberă.
    expect(takenTablesFor(target, day)).toEqual([])
    expect(takenTablesFor(target, mergeSeatConflictRows(day, [overnight]))).toEqual(['t9'])
  })
})
