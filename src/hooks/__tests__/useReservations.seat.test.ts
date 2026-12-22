// `seat()` actualizează local momentul așezării (lotul C2c, recenzie CodeRabbit
// pe #419).
//
// Panoul „Stadiu mese” (`boardReservationsByTable`) ține o rezervare așezată
// FĂRĂ comenzi doar în primele 30 de minute de la `updated_at`. `seat()`
// păstra local `updated_at` de la ultima editare (ex. 09:00), deci o rezervare
// așezată la 18:00 era respinsă și masa apărea „Liberă” până la realtime.
//
//   C2cU1  după `seat()`, rezervarea are `updated_at` întors de UPDATE-ul
//          serverului (cerut prin `.select('updated_at')`). Mutația care pică:
//          `seat()` fără merge-ul timestamp-ului (rămâne cel vechi).
//          Control pozitiv: statusul și masa se schimbă ca înainte.
//   C2cU2  eroarea de scriere restaurează rândul VECHI (inclusiv `updated_at`)
//          și aruncă. Mutația care pică: rollback-ul scos (rămâne starea
//          optimistă, cu ora clientului).
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'

interface QueryResult {
  data: unknown
  error: { message: string } | null
}
interface Call {
  method: string
  args: unknown[]
}
interface Builder extends PromiseLike<QueryResult> {
  select: (...args: unknown[]) => Builder
  eq: (...args: unknown[]) => Builder
  gte: (...args: unknown[]) => Builder
  lte: (...args: unknown[]) => Builder
  order: (...args: unknown[]) => Builder
  update: (...args: unknown[]) => Builder
}
interface FakeChannel {
  on: (event: string, filter: unknown, cb: (payload: unknown) => void) => FakeChannel
  subscribe: () => FakeChannel
}

const h = vi.hoisted(() => {
  const state = {
    listRows: [] as unknown[],
    updateResult: { data: null, error: null } as QueryResult,
    updates: [] as Call[][],
  }
  function makeBuilder(): Builder {
    const calls: Call[] = []
    let isUpdate = false
    const record =
      (method: string) =>
      (...args: unknown[]): Builder => {
        calls.push({ method, args })
        if (method === 'update') {
          isUpdate = true
          state.updates.push(calls)
        }
        return builder
      }
    const builder: Builder = {
      select: record('select'),
      eq: record('eq'),
      gte: record('gte'),
      lte: record('lte'),
      order: record('order'),
      update: record('update'),
      then: (onFulfilled, onRejected) =>
        Promise.resolve<QueryResult>(
          isUpdate ? state.updateResult : { data: state.listRows, error: null },
        ).then(onFulfilled, onRejected),
    }
    return builder
  }
  const supabase = {
    from: () => makeBuilder(),
    channel: (): FakeChannel => {
      const ch: FakeChannel = { on: () => ch, subscribe: () => ch }
      return ch
    },
    removeChannel: () => Promise.resolve('ok'),
  }
  return { state, supabase }
})

vi.mock('../../lib/supabase', () => ({ supabase: h.supabase }))

import { useReservations, type DateRange } from '../useReservations'

const RANGE: DateRange = { from: '2026-12-06T00:00:00.000Z', to: '2026-12-06T23:59:59.999Z' }
const OLD = '2026-12-06T09:00:00.000Z'
const SERVER = '2026-12-06T18:00:01.234Z'

function row() {
  return {
    id: 'res-1',
    restaurant_id: 'rest-1',
    table_id: null,
    customer_name: 'Ana',
    customer_phone: '+40722000000',
    customer_email: null,
    party_size: 2,
    special_requests: null,
    starts_at: '2026-12-06T18:00:00.000Z',
    ends_at: '2026-12-06T20:00:00.000Z',
    status: 'confirmed',
    source: 'public',
    reminder_sent_at: null,
    confirmation_code: 'ABC123',
    requested_zone: null,
    created_at: OLD,
    updated_at: OLD,
    table: null,
  }
}

beforeEach(() => {
  h.state.listRows = [row()]
  h.state.updateResult = { data: [{ updated_at: SERVER }], error: null }
  h.state.updates = []
})

async function mounted() {
  const view = renderHook(() => useReservations('rest-1', RANGE))
  await waitFor(() => expect(view.result.current.reservations).toHaveLength(1))
  return view
}

describe('useReservations.seat — momentul așezării', () => {
  it('C2cU1: updated_at vine din răspunsul UPDATE-ului, nu rămâne cel vechi', async () => {
    const view = await mounted()
    await act(async () => {
      await view.result.current.seat('res-1', 't1')
    })
    const r = view.result.current.reservations[0]!
    // Control pozitiv: scrierea de dinainte.
    expect(r.status).toBe('seated')
    expect(r.table_id).toBe('t1')
    expect(r.updated_at).toBe(SERVER)
    const upd = h.state.updates[0]!
    expect(upd).toContainEqual({ method: 'select', args: ['updated_at'] })
  })

  it('C2cU2: eroarea restaurează rândul vechi și aruncă', async () => {
    h.state.updateResult = { data: null, error: { message: 'denied' } }
    const view = await mounted()
    let thrown: unknown = null
    await act(async () => {
      try {
        await view.result.current.seat('res-1', 't1')
      } catch (e) {
        thrown = e
      }
    })
    expect(thrown).toBeInstanceOf(Error)
    const r = view.result.current.reservations[0]!
    expect(r.status).toBe('confirmed')
    expect(r.updated_at).toBe(OLD)
  })
})
