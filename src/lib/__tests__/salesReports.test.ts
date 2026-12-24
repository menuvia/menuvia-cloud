// „Top produse” și „Bon mediu” din sursa unică din bază (lotul C6c, mig 338)
// — lib/salesReports.ts. (Prefixul C6CL: verificat cu grep, nefolosit înainte.)
//   C6CL1  `averageTicket`: venit / comenzi plătite, rotunjit la bani; NULL fără
//          nicio comandă (nu 0) și pe un venit ne-finit. Mutația care pică:
//          `paidOrders > 0 ? … : 0`.
//   C6CL7  rotunjirea = `round(numeric, 2)` din Postgres (jumătatea departe de
//          zero, pe cenți întregi). Valorile așteptate vin din Postgres, pe
//          aceleași perechi. [PICĂ: `Math.round((revenue / n) * 100) / 100` —
//          2,01 / 2 dădea 1,00]
//   C6CL2  `fetchTopProducts`: RPC-ul cu (restaurant, from, to, limită, sortare)
//          și maparea rândurilor (product_id NULL = produs șters, `revenue` NULL
//          = fără bani, rămâne NULL — nu 0). Mutația care pică: `Number(r.revenue)`
//          (NULL → 0, adică „0 lei” pe un plan fără bani).
//   C6CL3  PGRST202 (bază fără 338) → `null` (apelantul își păstrează calea
//          veche); orice altă eroare URCĂ. Mutația care pică: `catch → null`
//          pe orice eroare.
//   C6CL4  `fetchAverageTicket`: rândul RPC-ului → { paidOrders, revenue,
//          avgTicket }; un răspuns gol → 0 comenzi, NULL.
//   C6CL5  PGRST202 → ACEEAȘI definiție din comenzile plătite: `status = paid`,
//          fereastra pe `paid_at` în ziua ROMÂNEASCĂ (00:00 ora României =
//          22:00Z iarna), `paid_amount ?? total`. Mutațiile care pică: fereastra
//          pe `created_at`; filtrul de status scos.
//   C6CL6  control: o eroare reală pe RPC-ul bonului mediu URCĂ, fără a doua
//          cerere pe `orders`.
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Reply = { data: unknown; error: { message: string; code: string } | null }

const h = vi.hoisted(() => ({
  calls: [] as { kind: 'rpc' | 'from'; name: string; args?: unknown; ops: [string, ...unknown[]][] }[],
  reply: (() => ({ data: [], error: null })) as (kind: 'rpc' | 'from', name: string) => Reply,
}))

vi.mock('../supabase', () => {
  function chain(kind: 'rpc' | 'from', name: string, args?: unknown) {
    const call = { kind, name, args, ops: [] as [string, ...unknown[]][] }
    h.calls.push(call)
    const b: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'gte', 'lte', 'order', 'range']) {
      b[m] = (...a: unknown[]) => {
        call.ops.push([m, ...a])
        return b
      }
    }
    b.then = (ok: (v: Reply) => unknown, ko?: (e: unknown) => unknown) =>
      Promise.resolve(h.reply(kind, name)).then(ok, ko)
    return b
  }
  return {
    supabase: {
      rpc: (fn: string, args: unknown) => chain('rpc', fn, args),
      from: (t: string) => chain('from', t),
    },
  }
})

import { averageTicket, fetchAverageTicket, fetchTopProducts } from '../salesReports'

const MISSING = { message: 'Could not find the function', code: 'PGRST202' }
const DENIED = { message: 'permission denied', code: '42501' }

beforeEach(() => {
  h.calls.length = 0
  h.reply = () => ({ data: [], error: null })
})

describe('salesReports', () => {
  it('C6CL1: bonul mediu din client — rotunjit, NULL fără comenzi', () => {
    expect(averageTicket(103.2, 2)).toBe(51.6)
    expect(averageTicket(100, 3)).toBe(33.33)
    expect(averageTicket(0, 0)).toBeNull()
    expect(averageTicket(50, 0)).toBeNull()
    expect(averageTicket(Number.NaN, 2)).toBeNull()
  })

  it('C6CL7: rotunjește ca `round(numeric, 2)` din Postgres', () => {
    const cases: [revenue: number, paidOrders: number, pg: number][] = [
      [2.01, 2, 1.01],
      [2.03, 2, 1.02],
      [16.55, 10, 1.66],
      [10.05, 2, 5.03],
      [8.55, 6, 1.43],
      [-2.01, 2, -1.01],
      // suma de bani e adunată în float: 0,1 + 0,2 = 0,30000000000000004
      [0.1 + 0.2, 4, 0.08],
      // control: sub jumătate rămâne în jos
      [100, 3, 33.33],
      [2.02, 3, 0.67],
      [1234567.89, 7, 176366.84],
    ]
    for (const [revenue, paidOrders, pg] of cases) {
      expect(averageTicket(revenue, paidOrders), `${revenue} / ${paidOrders}`).toBe(pg)
    }
  })

  it('C6CL2: topul — argumentele și maparea, cu NULL păstrat', async () => {
    h.reply = () => ({
      data: [
        { product_id: 'p1', product_name: 'Pizza', emoji: '🍕', quantity: 2, order_count: 2, revenue: 64.2 },
        { product_id: null, product_name: 'Vin pahar', emoji: null, quantity: 1, order_count: 1, revenue: null },
      ],
      error: null,
    })
    const rows = await fetchTopProducts('r1', '2026-03-09T22:00:00.000Z', '2026-03-11T21:59:59.999Z', {
      limit: 5,
      sort: 'revenue',
    })
    expect(h.calls).toHaveLength(1)
    expect(h.calls[0]).toMatchObject({
      kind: 'rpc',
      name: 'get_top_products',
      args: {
        p_restaurant_id: 'r1',
        p_from: '2026-03-09T22:00:00.000Z',
        p_to: '2026-03-11T21:59:59.999Z',
        p_limit: 5,
        p_sort: 'revenue',
      },
    })
    expect(rows).toEqual([
      { productId: 'p1', name: 'Pizza', emoji: '🍕', qty: 2, orders: 2, revenue: 64.2 },
      { productId: null, name: 'Vin pahar', emoji: null, qty: 1, orders: 1, revenue: null },
    ])
    // Implicit: 10 rânduri, pe cantitate.
    h.calls.length = 0
    await fetchTopProducts('r1', 'a', 'b')
    expect(h.calls[0]?.args).toMatchObject({ p_limit: 10, p_sort: 'quantity' })
  })

  it('C6CL3: PGRST202 → null; altă eroare urcă', async () => {
    h.reply = () => ({ data: null, error: MISSING })
    await expect(fetchTopProducts('r1', 'a', 'b')).resolves.toBeNull()
    h.reply = () => ({ data: null, error: DENIED })
    await expect(fetchTopProducts('r1', 'a', 'b')).rejects.toMatchObject({ code: '42501' })
  })

  it('C6CL4: bonul mediu din RPC; răspuns gol = 0 comenzi, NULL', async () => {
    h.reply = () => ({ data: [{ paid_orders: 2, revenue: '103.20', avg_ticket: '51.60' }], error: null })
    await expect(fetchAverageTicket('r1', '2026-03-10', '2026-03-11')).resolves.toEqual({
      paidOrders: 2,
      revenue: 103.2,
      avgTicket: 51.6,
    })
    expect(h.calls[0]).toMatchObject({
      kind: 'rpc',
      name: 'get_average_ticket',
      args: { p_restaurant_id: 'r1', p_from: '2026-03-10', p_to: '2026-03-11' },
    })
    expect(h.calls.some((c) => c.kind === 'from')).toBe(false)

    h.reply = () => ({ data: [{ paid_orders: 0, revenue: 0, avg_ticket: null }], error: null })
    await expect(fetchAverageTicket('r1', '2026-03-10', '2026-03-10')).resolves.toEqual({
      paidOrders: 0,
      revenue: 0,
      avgTicket: null,
    })
    h.reply = () => ({ data: [], error: null })
    await expect(fetchAverageTicket('r1', '2026-03-10', '2026-03-10')).resolves.toEqual({
      paidOrders: 0,
      revenue: 0,
      avgTicket: null,
    })
  })

  it('C6CL5: bază fără 338 — aceeași definiție, din comenzile plătite', async () => {
    h.reply = (kind) =>
      kind === 'rpc'
        ? { data: null, error: MISSING }
        : { data: [{ id: 'a', total: 61.2, paid_amount: 61.2 }, { id: 'b', total: 42, paid_amount: null }], error: null }
    await expect(fetchAverageTicket('r1', '2026-03-10', '2026-03-11')).resolves.toEqual({
      paidOrders: 2,
      revenue: 103.2,
      avgTicket: 51.6,
    })
    const q = h.calls.find((c) => c.kind === 'from')
    expect(q?.name).toBe('orders')
    expect(q?.ops).toContainEqual(['eq', 'status', 'paid'])
    expect(q?.ops).toContainEqual(['eq', 'restaurant_id', 'r1'])
    // Ziua românească (EET, UTC+2 în martie înainte de schimbarea orei).
    expect(q?.ops).toContainEqual(['gte', 'paid_at', '2026-03-09T22:00:00.000Z'])
    expect(q?.ops).toContainEqual(['lte', 'paid_at', '2026-03-11T21:59:59.999Z'])
    expect(q?.ops.some((o) => o[1] === 'created_at')).toBe(false)
    expect(q?.ops.some((o) => o[0] === 'range')).toBe(true)
  })

  it('C6CL6: o eroare reală pe RPC-ul bonului mediu urcă, fără rezervă', async () => {
    h.reply = () => ({ data: null, error: DENIED })
    await expect(fetchAverageTicket('r1', '2026-03-10', '2026-03-11')).rejects.toMatchObject({ code: '42501' })
    expect(h.calls.some((c) => c.kind === 'from')).toBe(false)
  })
})
