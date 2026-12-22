// Derivările pure ale panoului „Stadiu mese” (lotul C2c, lib/tableBoard.ts).
//   C2cB1  comenzile pe o masă care nu e în lista panoului (dezactivată / lista
//          necitită) NU se pierd: ies în `offList`, cu numele din comandă.
//          Mutația care pică: gruparea de dinainte (Map pe table_id, citită
//          doar pentru mesele din listă) — comanda dispare.
//   C2cB2  control pozitiv: comenzile meselor din listă rămân în `byTable`,
//          cele fără masă în `none`; numele lipsă din prima comandă se
//          completează din a doua.
//   C2cB3  rezervarea relevantă ACUM: așezată bate nesosita; nesosita intră
//          doar dacă începe în fereastra de 2 ore (inclusiv întârziată, dar
//          nu terminată); anulată / fără masă / peste fereastră = nimic.
//          Mutația care pică: fără filtrul pe orizont (rezervarea de diseară
//          ar ține masa toată ziua) sau fără prioritatea lui `seated`.
//   C2cB5  o rezervare AȘEZATĂ nu ține masa toată ziua (nimic n-o trece în
//          `completed`): fără comenzi deschise contează doar în primele 30 de
//          minute de la așezare și niciodată după `ends_at`; cu comenzi
//          deschise rămâne afișată până la `ends_at`. O așezată expirată NU
//          mai ascunde rezervarea confirmată de mai târziu. Mutația care pică:
//          `seated` păstrat fără limită de timp (codul primei versiuni C2c).
//   C2cB7  pe o masă CU comenzi deschise, o așezată trecută de `ends_at` nu
//          mai bate confirmata următoare (recenzie CodeRabbit pe #419).
//          Mutația care pică: verificarea `ends_at` mutată înapoi sub
//          condiția „fără comenzi”. Control pozitiv: așezata neexpirată pe o
//          masă cu comenzi rămâne și bate confirmata.
//   C2cB6  intervalul de citire pentru panou acoperă miezul nopții (−12 h /
//          +2 h față de ziua localului), iar lista „Rezervări azi” rămâne pe
//          zi (`startsWithin`). Mutația care pică: panoul pe ziua
//          calendaristică (rezervarea de la 00:30 nu e citită la 23:00).
//   C2cB4  `placedTableIds` vede mesele de pe TOATE etajele (cu `tableId`
//          explicit sau după nume); `initialFloorIndex` sare peste etajele
//          goale. Mutația care pică: doar `floors[0]` (codul de dinainte).
import { describe, expect, it } from 'vitest'
import {
  boardReservationRange,
  boardReservationsByTable,
  groupBoardOrders,
  startsWithin,
  initialFloorIndex,
  placedTableIds,
  type BoardReservation,
} from '../tableBoard'
import type { FloorLayout, FloorTable } from '../floorPlan'
import type { RestaurantTable } from '../orders'
import { makeOrder } from '../../components/__tests__/fixtures'

function tbl(id: string, name: string): RestaurantTable {
  return {
    id,
    restaurant_id: 'r1',
    name,
    slug: id,
    seats: 4,
    is_active: false,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  }
}

const NOW = Date.parse('2026-12-06T18:00:00Z')
const MIN = 60_000

function resv(o: Partial<BoardReservation> & { id: string }): BoardReservation {
  return {
    table_id: 't1',
    status: 'confirmed',
    starts_at: new Date(NOW + 30 * MIN).toISOString(),
    ends_at: new Date(NOW + 150 * MIN).toISOString(),
    customer_name: 'Ion',
    party_size: 2,
    ...o,
  }
}

describe('groupBoardOrders', () => {
  it('C2cB1: comanda pe o masă din afara listei iese în offList, cu numele ei', () => {
    const o = makeOrder({
      id: 'o-off',
      table_id: 't9',
      table: tbl('t9', 'Terasa 9'),
    })
    const g = groupBoardOrders(new Set(['t1']), [o])
    expect(g.offList).toEqual([{ id: 't9', name: 'Terasa 9', orders: [o] }])
    expect(g.byTable.size).toBe(0)
    expect(g.none).toEqual([])
  })

  it('C2cB2: control — mesele din listă și comenzile fără masă rămân unde erau', () => {
    const a = makeOrder({ id: 'a', table_id: 't1' })
    const b = makeOrder({ id: 'b', table_id: null })
    const c1 = makeOrder({ id: 'c1', table_id: 't9', table: null })
    const c2 = makeOrder({
      id: 'c2',
      table_id: 't9',
      table: tbl('t9', 'Masa 9'),
    })
    const g = groupBoardOrders(new Set(['t1']), [a, b, c1, c2])
    expect(g.byTable.get('t1')).toEqual([a])
    expect(g.none).toEqual([b])
    expect(g.offList).toHaveLength(1)
    expect(g.offList[0]!.name).toBe('Masa 9')
    expect(g.offList[0]!.orders.map((o) => o.id)).toEqual(['c1', 'c2'])
  })
})

describe('boardReservationsByTable', () => {
  it('C2cB3: așezată > nesosită; fereastra de 2 ore; întârziată da, terminată nu', () => {
    const rows: BoardReservation[] = [
      // t1: nesosită în 30 min + una așezată → câștigă cea așezată
      resv({ id: 'r1', table_id: 't1' }),
      resv({
        id: 'r2',
        table_id: 't1',
        status: 'seated',
        starts_at: new Date(NOW - 60 * MIN).toISOString(),
        updated_at: new Date(NOW - 5 * MIN).toISOString(), // tocmai așezați
      }),
      // t2: peste 3 ore → în afara ferestrei
      resv({ id: 'r3', table_id: 't2', starts_at: new Date(NOW + 180 * MIN).toISOString() }),
      // t3: întârziată 20 min, încă neterminată → ține masa
      resv({ id: 'r4', table_id: 't3', status: 'pending', starts_at: new Date(NOW - 20 * MIN).toISOString() }),
      // t4: terminată deja → nu
      resv({
        id: 'r5',
        table_id: 't4',
        starts_at: new Date(NOW - 180 * MIN).toISOString(),
        ends_at: new Date(NOW - 60 * MIN).toISOString(),
      }),
      // t5: anulată → nu; fără masă → nu
      resv({ id: 'r6', table_id: 't5', status: 'cancelled' }),
      resv({ id: 'r7', table_id: null }),
      // t6: două nesosite → cea mai devreme
      resv({ id: 'r8', table_id: 't6', starts_at: new Date(NOW + 90 * MIN).toISOString() }),
      resv({ id: 'r9', table_id: 't6', starts_at: new Date(NOW + 10 * MIN).toISOString() }),
    ]
    const m = boardReservationsByTable(rows, NOW)
    expect(m.get('t1')?.id).toBe('r2')
    expect(m.has('t2')).toBe(false)
    expect(m.get('t3')?.id).toBe('r4')
    expect(m.has('t4')).toBe(false)
    expect(m.has('t5')).toBe(false)
    expect(m.get('t6')?.id).toBe('r9')
    expect([...m.keys()].sort()).toEqual(['t1', 't3', 't6'])
  })
})

describe('rezervarea așezată și miezul nopții', () => {
  it('C2cB5: așezata fără comenzi expiră; cu comenzi rămâne; nu ascunde rezervarea următoare', () => {
    const iso = (m: number): string => new Date(NOW + m * MIN).toISOString()
    const rows: BoardReservation[] = [
      // t1: așezați la 12:00, au plătit și au plecat (ends_at trecut) + o
      // rezervare confirmată peste o oră → se vede cea confirmată
      resv({ id: 's1', table_id: 't1', status: 'seated', starts_at: iso(-360), ends_at: iso(-240), updated_at: iso(-355) }),
      resv({ id: 'c1', table_id: 't1', starts_at: iso(60), ends_at: iso(180) }),
      // t2: așezați acum 2 ore, ends_at încă în viitor, fără comenzi → nimic
      resv({ id: 's2', table_id: 't2', status: 'seated', starts_at: iso(-120), ends_at: iso(30), updated_at: iso(-118) }),
      // t3: aceeași situație, dar masa are comenzi deschise → rămâne
      resv({ id: 's3', table_id: 't3', status: 'seated', starts_at: iso(-120), ends_at: iso(30), updated_at: iso(-118) }),
      // t4: așezați acum 10 minute, încă fără comandă → ține masa (control)
      resv({ id: 's4', table_id: 't4', status: 'seated', starts_at: iso(-15), ends_at: iso(105), updated_at: iso(-10) }),
      // t5: ends_at trecut, masa are încă o comandă deschisă → NU mai contează
      // (comenzile se văd pe card; rezervarea nu mai e a lor) — C2cB7
      resv({ id: 's5', table_id: 't5', status: 'seated', starts_at: iso(-200), ends_at: iso(-80), updated_at: iso(-190) }),
    ]
    const m = boardReservationsByTable(rows, NOW, new Set(['t3', 't5']))
    expect(m.get('t1')?.id).toBe('c1')
    expect(m.has('t2')).toBe(false)
    expect(m.get('t3')?.id).toBe('s3')
    expect(m.get('t4')?.id).toBe('s4')
    expect(m.has('t5')).toBe(false)
  })

  it('C2cB7: pe o masă CU comenzi, așezata expirată nu ascunde confirmata următoare', () => {
    const iso = (m: number): string => new Date(NOW + m * MIN).toISOString()
    const rows: BoardReservation[] = [
      // t1: așezați 16:00–17:30, încă au comandă deschisă la 18:00; rezervare
      // confirmată la 18:30 → se vede cea confirmată
      resv({ id: 'old', table_id: 't1', status: 'seated', starts_at: iso(-120), ends_at: iso(-30), updated_at: iso(-118) }),
      resv({ id: 'next', table_id: 't1', starts_at: iso(30), ends_at: iso(150) }),
      // t2 (control pozitiv): așezați acum 2 ore, ends_at în viitor, comandă
      // deschisă → așezata rămâne și bate confirmata următoare
      resv({ id: 'cur', table_id: 't2', status: 'seated', starts_at: iso(-120), ends_at: iso(20), updated_at: iso(-118) }),
      resv({ id: 'later', table_id: 't2', starts_at: iso(40), ends_at: iso(160) }),
    ]
    const m = boardReservationsByTable(rows, NOW, new Set(['t1', 't2']))
    expect(m.get('t1')?.id).toBe('next')
    expect(m.get('t2')?.id).toBe('cur')
  })

  it('C2cB6: panoul citește peste miezul nopții, lista rămâne pe zi', () => {
    const day = { from: '2026-12-05T22:00:00.000Z', to: '2026-12-06T21:59:59.999Z' }
    const r = boardReservationRange(day)
    expect(r).toEqual({ from: '2026-12-05T10:00:00.000Z', to: '2026-12-06T23:59:59.999Z' })
    // 00:30 mâine (ora locului, UTC+2) = 22:30Z: în panou, nu în lista zilei
    const tomorrow = { starts_at: '2026-12-06T22:30:00.000Z' }
    expect(startsWithin(tomorrow, r)).toBe(true)
    expect(startsWithin(tomorrow, day)).toBe(false)
    // așezați ieri la 23:30 (21:30Z): în panou, nu în lista zilei
    const lastNight = { starts_at: '2026-12-05T21:30:00.000Z' }
    expect(startsWithin(lastNight, r)).toBe(true)
    expect(startsWithin(lastNight, day)).toBe(false)
    // control: o rezervare de azi e în ambele
    const today = { starts_at: '2026-12-06T12:00:00.000Z' }
    expect(startsWithin(today, r) && startsWithin(today, day)).toBe(true)
  })
})

describe('harta pe etaje', () => {
  const ft = (o: Partial<FloorTable> & { id: string; label: string }): FloorTable => ({
    x: 0,
    y: 0,
    w: 50,
    h: 50,
    shape: 'square',
    seats: 2,
    rotation: 0,
    status: 'free',
    ...o,
  })
  const layout: FloorLayout = {
    version: 1,
    savedAt: '2026-01-01T00:00:00Z',
    floors: [
      { id: 'f0', name: 'Pivniță', tables: [], walls: [], decos: [], zones: [] },
      { id: 'f1', name: 'Parter', tables: [ft({ id: 'a', label: 'Masa 1' })], walls: [], decos: [], zones: [] },
      { id: 'f2', name: 'Etaj 1', tables: [ft({ id: 'b', label: 'x', tableId: 't2' })], walls: [], decos: [], zones: [] },
    ],
  }

  it('C2cB4: mesele de pe toate etajele + etajul implicit e primul cu mese', () => {
    const byName = new Map([['masa 1', 't1']])
    expect([...placedTableIds(layout, byName)].sort()).toEqual(['t1', 't2'])
    expect(initialFloorIndex(layout)).toBe(1)
    expect(initialFloorIndex(null)).toBe(0)
    expect(placedTableIds(null, byName).size).toBe(0)
  })
})
