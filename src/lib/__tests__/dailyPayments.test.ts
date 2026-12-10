// Defalcarea zilnică pe metodă pentru un interval (lotul C6b) —
// lib/dailyPayments.ts. Sursa e RPC-ul sargabil din mig 268; view-ul rămâne
// fallback DOAR când funcția lipsește.
// (Prefixul C6BD: verificat cu grep, nefolosit înainte.)
//   C6BD1  calea rapidă: RPC-ul cu (restaurant, from, to), ordonat pe zi și
//          paginat; view-ul NU se citește. Mutația care pică: cererea lăsată pe
//          view (`from('v_daily_payments_by_method')` primul).
//   C6BD2  PGRST202 (bază fără mig 268) → view-ul, cu ACELAȘI interval
//          inclusiv pe ambele capete. Mutația care pică: fallback-ul șters
//          (eroarea urcă) sau view-ul fără `lte`.
//   C6BD3  orice altă eroare (42501, rețea) URCĂ, fără a doua cerere pe view.
//          Mutația care pică: fallback pe ORICE eroare.
//   C6BD4  paginarea: 1000 de rânduri pe prima pagină → se cere a doua
//          (1000–1999), iar rezultatul are toate rândurile. Mutația care pică:
//          o singură cerere fără `range` (PostgREST trunchiază tăcut la 1000).
//   C6BR3  PGRST202 pe RPC + PGRST205 (sau 42P01) pe view = sursa unică lipsește
//          CONFIRMAT → `null` (singurul semnal care permite bucketarea veche).
//          Mutația care pică: eroarea view-ului aruncată și pe „lipsește”.
//   C6BR4  control: PGRST202 pe RPC + altă eroare pe view (42501) URCĂ, nu
//          devine `null`. Mutația care pică: `catch { return null }` pe view.
import { beforeEach, describe, expect, it, vi } from 'vitest'

type Reply = { data: unknown[] | null; error: { message: string; code: string } | null }

const h = vi.hoisted(() => ({
  calls: [] as { kind: 'rpc' | 'from'; name: string; args?: unknown; ops: [string, ...unknown[]][] }[],
  reply: (() => ({ data: [], error: null })) as (kind: 'rpc' | 'from', page: number) => Reply,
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
    b.then = (ok: (v: Reply) => unknown, ko?: (e: unknown) => unknown) => {
      const page = h.calls.filter((c) => c.kind === kind).indexOf(call)
      return Promise.resolve(h.reply(kind, page)).then(ok, ko)
    }
    return b
  }
  return {
    supabase: {
      rpc: (fn: string, args: unknown) => chain('rpc', fn, args),
      from: (t: string) => chain('from', t),
    },
  }
})

import { fetchDailyPaymentsByMethod } from '../dailyPayments'

const ROW = { day: '2026-11-01', cash_revenue: 10, card_revenue: 5, total_revenue: 15 }

beforeEach(() => {
  h.calls.length = 0
  h.reply = () => ({ data: [ROW], error: null })
})

describe('fetchDailyPaymentsByMethod', () => {
  it('C6BD1: RPC-ul, fără view', async () => {
    const rows = await fetchDailyPaymentsByMethod('r1', '2026-11-01', '2026-11-30')
    expect(rows).toEqual([ROW])
    expect(h.calls).toHaveLength(1)
    const [c] = h.calls
    expect(c?.kind).toBe('rpc')
    expect(c?.name).toBe('get_daily_payments_by_method')
    expect(c?.args).toEqual({ p_restaurant_id: 'r1', p_from: '2026-11-01', p_to: '2026-11-30' })
    expect(c?.ops).toContainEqual(['order', 'day', { ascending: true }])
    expect(c?.ops).toContainEqual(['range', 0, 999])
  })

  it('C6BD2: PGRST202 → view-ul, același interval', async () => {
    h.reply = (kind) =>
      kind === 'rpc'
        ? { data: null, error: { message: 'Could not find the function', code: 'PGRST202' } }
        : { data: [ROW], error: null }
    const rows = await fetchDailyPaymentsByMethod('r1', '2026-11-01', '2026-11-30')
    expect(rows).toEqual([ROW])
    const view = h.calls.find((c) => c.kind === 'from')
    expect(view?.name).toBe('v_daily_payments_by_method')
    expect(view?.ops).toContainEqual(['eq', 'restaurant_id', 'r1'])
    expect(view?.ops).toContainEqual(['gte', 'day', '2026-11-01'])
    expect(view?.ops).toContainEqual(['lte', 'day', '2026-11-30'])
  })

  it('C6BD3: altă eroare urcă, fără view', async () => {
    h.reply = () => ({ data: null, error: { message: 'permission denied', code: '42501' } })
    await expect(fetchDailyPaymentsByMethod('r1', '2026-11-01', '2026-11-30')).rejects.toMatchObject({
      code: '42501',
    })
    expect(h.calls.some((c) => c.kind === 'from')).toBe(false)
  })

  it('C6BD4: paginat peste 1000 de rânduri', async () => {
    const page0 = Array.from({ length: 1000 }, (_, i) => ({ ...ROW, day: `d${i}` }))
    h.reply = (_kind, page) => ({ data: page === 0 ? page0 : [ROW], error: null })
    const rows = await fetchDailyPaymentsByMethod('r1', '2020-01-01', '2026-11-30')
    expect(rows).toHaveLength(1001)
    expect(h.calls.map((c) => c.ops.find((o) => o[0] === 'range'))).toEqual([
      ['range', 0, 999],
      ['range', 1000, 1999],
    ])
  })

  it.each(['PGRST205', '42P01'])('C6BR3: RPC și view lipsesc (%s) → null', async (code) => {
    h.reply = (kind) =>
      kind === 'rpc'
        ? { data: null, error: { message: 'Could not find the function', code: 'PGRST202' } }
        : { data: null, error: { message: 'relation does not exist', code } }
    await expect(fetchDailyPaymentsByMethod('r1', '2026-11-01', '2026-11-30')).resolves.toBeNull()
  })

  it('C6BR4: view-ul refuzat (nu lipsă) → eroarea urcă', async () => {
    h.reply = (kind) =>
      kind === 'rpc'
        ? { data: null, error: { message: 'Could not find the function', code: 'PGRST202' } }
        : { data: null, error: { message: 'permission denied', code: '42501' } }
    await expect(fetchDailyPaymentsByMethod('r1', '2026-11-01', '2026-11-30')).rejects.toMatchObject({
      code: '42501',
    })
  })
})
