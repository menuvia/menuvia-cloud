// `seat()` actualizează local momentul așezării (lotul C2c, recenzie CodeRabbit
// pe #419).
//
// Panoul „Stadiu mese” (`boardReservationsByTable`) ține o rezervare așezată
// FĂRĂ comenzi doar în primele 30 de minute de la `updated_at`. `seat()`
// păstra local `updated_at` de la ultima editare (ex. 09:00), deci o rezervare
// așezată la 18:00 era respinsă și masa apărea „Liberă” până la realtime.
//
// Din mig 343 (#404) așezarea trece prin RPC-ul `seat_reservation`, care nu
// întoarce rândul: ora serverului sosește cu RE-CITIREA de după așezare.
//
//   C2cU1  cât re-citirea e în zbor, `updated_at` e deja momentul așezării (ora
//          clientului), nu cel vechi — altfel panoul arăta masa „Liberă”; după
//          re-citire e cel al serverului. Mutațiile care pică: `updated_at` scos
//          din patch-ul optimist al lui `seat()` (rămâne 09:00); re-citirea de
//          după succes scoasă (rămâne ora clientului).
//          Control pozitiv: statusul și masa se schimbă ca înainte.
//   C2cU2  refuzul restaurează rândul VECHI (inclusiv `updated_at`) și aruncă —
//          din registru, nu din refetch-ul de reconciliere (ținut în aer aici).
//          Mutația care pică: rollback-ul scos (rămâne starea optimistă, cu ora
//          clientului).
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
  maybeSingle: () => Promise<QueryResult>
}
interface FakeChannel {
  on: (event: string, filter: unknown, cb: (payload: unknown) => void) => FakeChannel
  subscribe: () => FakeChannel
}

const h = vi.hoisted(() => {
  const state = {
    listRows: [] as unknown[],
    /** Când e true, refetch-ul integral rămâne în aer (nu „repară” testul). */
    holdLists: false,
    /** Răspunsul RPC-ului `seat_reservation` (mig 343). */
    rpcResult: { data: { ok: true }, error: null } as QueryResult,
    rpcCalls: [] as Call[],
    /** Rândul întors de re-citire și poarta ei. */
    singleRow: null as unknown,
    singleGate: null as Promise<void> | null,
  }
  function makeBuilder(): Builder {
    const chain = (): Builder => builder
    const builder: Builder = {
      select: chain,
      eq: chain,
      gte: chain,
      lte: chain,
      order: chain,
      maybeSingle: () =>
        (state.singleGate ?? Promise.resolve()).then(() => ({ data: state.singleRow, error: null })),
      then: (onFulfilled, onRejected) =>
        (state.holdLists
          ? new Promise<QueryResult>(() => undefined)
          : Promise.resolve<QueryResult>({ data: state.listRows, error: null })
        ).then(onFulfilled, onRejected),
    }
    return builder
  }
  const supabase = {
    from: () => makeBuilder(),
    rpc: (method: string, args: unknown) => {
      state.rpcCalls.push({ method, args: [args] })
      return Promise.resolve(state.rpcResult)
    },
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
  h.state.holdLists = false
  h.state.rpcResult = { data: { ok: true }, error: null }
  h.state.rpcCalls = []
  h.state.singleRow = { ...row(), status: 'seated', table_id: 't1', updated_at: SERVER }
  h.state.singleGate = null
})

async function mounted() {
  const view = renderHook(() => useReservations('rest-1', RANGE))
  await waitFor(() => expect(view.result.current.reservations).toHaveLength(1))
  return view
}

describe('useReservations.seat — momentul așezării', () => {
  it('C2cU1: updated_at e momentul așezării pe loc, apoi cel al serverului', async () => {
    const view = await mounted()
    const gate: { open: () => void } = { open: () => undefined }
    h.state.singleGate = new Promise<void>((ok) => {
      gate.open = ok
    })
    const pressedAt = Date.now()
    let seating: Promise<void> = Promise.resolve()
    act(() => {
      seating = view.result.current.seat('res-1', 't1')
    })
    await waitFor(() => expect(h.state.rpcCalls).toHaveLength(1))
    expect(h.state.rpcCalls[0]).toEqual({
      method: 'seat_reservation',
      args: [{ p_reservation_id: 'res-1', p_table_id: 't1' }],
    })
    const optimistic = view.result.current.reservations[0]!
    // Control pozitiv: scrierea de dinainte.
    expect(optimistic.status).toBe('seated')
    expect(optimistic.table_id).toBe('t1')
    expect(Date.parse(optimistic.updated_at)).toBeGreaterThanOrEqual(pressedAt)

    await act(async () => {
      gate.open()
      await seating
    })
    const r = view.result.current.reservations[0]!
    expect(r.status).toBe('seated')
    expect(r.updated_at).toBe(SERVER)
  })

  it('C2cU2: refuzul restaurează rândul vechi și aruncă', async () => {
    const view = await mounted()
    h.state.holdLists = true
    h.state.rpcResult = { data: null, error: { message: 'denied' } }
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
    expect(r.table_id).toBeNull()
    expect(r.updated_at).toBe(OLD)
  })
})
