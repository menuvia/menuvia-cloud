// useReservations — scrierile numără rândurile (mig 339, decizie #429).
//
// Din mig 339 fondatorul CITEȘTE rezervările oricărui restaurant (read-only),
// deci în founder-view vede și butoanele de acțiune. O scriere refuzată de RLS
// NU întoarce eroare din PostgREST (200 + zero rânduri), iar hook-ul face
// actualizare OPTIMISTĂ — fără numărarea rândurilor, „Confirmă" afișa succes
// pe un rând pe care baza nu l-a atins.
//
//   UW1 updateStatus cu 0 rânduri → respinge cu code 42501 și REVINE la starea
//       dinainte. [PICĂ pe codul vechi: fără `.select('id')` rezolvă și lasă
//       statusul optimist]
//   UW2 control POZITIV: 1 rând → rezolvă și statusul nou rămâne (altfel UW1
//       ar trece și cu o scriere ruptă de tot).
//   UW3 seat cu 0 rânduri → respinge și revine; assignTable cu 0 rânduri →
//       respinge.
//   UW4 eroarea Supabase reală trece mai departe, cu rollback.
//
// Rollback-ul nu are voie să suprascrie o listă MAI NOUĂ (recenzie CodeRabbit
// pe #429): refuzul poate sosi după ce omul a trecut pe „Mâine”.
//   UW5 intervalul se schimbă cât scrierea e în zbor → lista nouă RĂMÂNE, iar
//       refuzul tot ajunge la apelant. [PICĂ pe `setReservations(prev)`: lista
//       de ieri înlocuiește rândurile de mâine] Controlul pozitiv e UW1 (același
//       interval → rollback); UW5 îl repetă pentru seat.
//   UW6 rândul a fost înlocuit între timp de ceva mai nou (alt status venit pe
//       realtime/fetch) → rollback-ul NU îl readuce la starea veche; rândul încă
//       optimist revine. [PICĂ pe un rollback care nu verifică valorile
//       optimiste: `pending` peste `cancelled`]
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { renderHook, waitFor, act } from '@testing-library/react'

interface QueryResult {
  data: unknown
  error: { message: string; code?: string } | null
}
interface Call {
  method: string
  args: unknown[]
}
interface Builder extends PromiseLike<QueryResult> {
  select: (...args: unknown[]) => Builder
  update: (...args: unknown[]) => Builder
  eq: (...args: unknown[]) => Builder
  gte: (...args: unknown[]) => Builder
  lte: (...args: unknown[]) => Builder
  order: (...args: unknown[]) => Builder
}
interface FakeChannel {
  on: (event: string, filter: unknown, cb: (payload: unknown) => void) => FakeChannel
  subscribe: () => FakeChannel
}

const h = vi.hoisted(() => {
  const state = {
    listRows: [] as unknown[],
    writeResult: { data: [] as unknown[], error: null } as {
      data: unknown[] | null
      error: { message: string; code?: string } | null
    },
    writes: [] as Call[][],
    // Când e setat, scrierea rămâne „în zbor” până la rezolvarea porții.
    writeGate: null as Promise<void> | null,
  }
  function makeBuilder(): Builder {
    const calls: Call[] = []
    const record =
      (method: string) =>
      (...args: unknown[]): Builder => {
        calls.push({ method, args })
        if (method === 'update') state.writes.push(calls)
        return builder
      }
    const builder: Builder = {
      select: record('select'),
      update: record('update'),
      eq: record('eq'),
      gte: record('gte'),
      lte: record('lte'),
      order: record('order'),
      then: (onFulfilled, onRejected) => {
        const isWrite = calls.some((c) => c.method === 'update')
        const res: QueryResult = isWrite
          ? { data: state.writeResult.data, error: state.writeResult.error }
          : { data: state.listRows, error: null }
        const gate = isWrite ? state.writeGate : null
        return (gate ?? Promise.resolve())
          .then(() => res)
          .then(onFulfilled, onRejected)
      },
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
import { revertOptimisticRow } from '../../lib/reservations'

const RANGE: DateRange = { from: '2026-10-01T00:00:00.000Z', to: '2026-10-01T23:59:59.999Z' }

function row(id: string) {
  return {
    id,
    restaurant_id: 'rest-1',
    table_id: null,
    customer_name: 'Ana',
    customer_phone: '+40722000000',
    customer_email: null,
    party_size: 2,
    special_requests: null,
    starts_at: '2026-10-01T18:00:00.000Z',
    ends_at: '2026-10-01T20:00:00.000Z',
    status: 'pending',
    source: 'public',
    reminder_sent_at: null,
    confirmation_code: 'ABC123',
    requested_zone: null,
    created_at: '2026-09-30T10:00:00.000Z',
    updated_at: '2026-09-30T10:00:00.000Z',
    table: null,
  }
}

beforeEach(() => {
  h.state.listRows = [row('r1')]
  h.state.writeResult = { data: [], error: null }
  h.state.writes = []
  h.state.writeGate = null
})

async function mounted() {
  const view = renderHook(() => useReservations('rest-1', RANGE))
  await waitFor(() => expect(view.result.current.reservations.map((r) => r.id)).toEqual(['r1']))
  return view
}

function statusOf(view: Awaited<ReturnType<typeof mounted>>): string | undefined {
  return view.result.current.reservations.find((r) => r.id === 'r1')?.status
}

describe('useReservations — scrierile refuzate de RLS nu mai par reușite', () => {
  it('UW1: updateStatus pe 0 rânduri respinge cu 42501 și revine', async () => {
    const view = await mounted()
    let caught: unknown = null
    await act(async () => {
      try {
        await view.result.current.updateStatus('r1', 'confirmed')
      } catch (e) {
        caught = e
      }
    })
    expect(caught).toBeInstanceOf(Error)
    expect((caught as { code?: string }).code).toBe('42501')
    expect(statusOf(view)).toBe('pending')
    // Scrierea cere rândurile înapoi — fără asta 0 rânduri nu se pot număra.
    const w = h.state.writes[0] ?? []
    expect(w.map((c) => c.method)).toEqual(['update', 'eq', 'select'])
  })

  it('UW2: control pozitiv — 1 rând atins rezolvă și păstrează statusul nou', async () => {
    const view = await mounted()
    h.state.writeResult = { data: [{ id: 'r1' }], error: null }
    await act(async () => {
      await view.result.current.updateStatus('r1', 'confirmed')
    })
    expect(statusOf(view)).toBe('confirmed')
  })

  it('UW3: seat și assignTable pe 0 rânduri resping (seat revine)', async () => {
    const view = await mounted()
    let seatErr: unknown = null
    await act(async () => {
      try {
        await view.result.current.seat('r1', 'table-1')
      } catch (e) {
        seatErr = e
      }
    })
    expect((seatErr as { code?: string } | null)?.code).toBe('42501')
    expect(statusOf(view)).toBe('pending')

    let assignErr: unknown = null
    await act(async () => {
      try {
        await view.result.current.assignTable('r1', 'table-1')
      } catch (e) {
        assignErr = e
      }
    })
    expect((assignErr as { code?: string } | null)?.code).toBe('42501')
  })

  it('UW4: o eroare Supabase reală trece mai departe, cu rollback', async () => {
    const view = await mounted()
    h.state.writeResult = { data: null, error: { message: 'boom', code: 'XX000' } }
    let caught: unknown = null
    await act(async () => {
      try {
        await view.result.current.updateStatus('r1', 'cancelled')
      } catch (e) {
        caught = e
      }
    })
    expect((caught as Error).message).toBe('boom')
    expect((caught as { code?: string }).code).toBe('XX000')
    expect(statusOf(view)).toBe('pending')
  })
})

const TOMORROW: DateRange = {
  from: '2026-10-02T00:00:00.000Z',
  to: '2026-10-02T23:59:59.999Z',
}

describe('useReservations — rollback-ul nu suprascrie o listă mai nouă', () => {
  for (const op of ['updateStatus', 'seat'] as const) {
    it(`UW5 (${op}): intervalul schimbat în timpul scrierii → lista nouă rămâne`, async () => {
      const view = renderHook(({ range }) => useReservations('rest-1', range), {
        initialProps: { range: RANGE },
      })
      await waitFor(() =>
        expect(view.result.current.reservations.map((r) => r.id)).toEqual(['r1']),
      )
      const gate: { release: () => void } = { release: () => undefined }
      h.state.writeGate = new Promise<void>((res) => {
        gate.release = res
      })
      const inFlight: { write: Promise<void> | null } = { write: null }
      act(() => {
        inFlight.write =
          op === 'seat'
            ? view.result.current.seat('r1', 'table-1')
            : view.result.current.updateStatus('r1', 'confirmed')
      })
      // Scrierea optimistă s-a aplicat pe lista de azi.
      expect(view.result.current.reservations[0]?.status).toBe(
        op === 'seat' ? 'seated' : 'confirmed',
      )
      // Omul trece pe „Mâine” cât scrierea e în zbor; fetch-ul nou aterizează.
      h.state.listRows = [{ ...row('r2'), starts_at: '2026-10-02T18:00:00.000Z' }]
      view.rerender({ range: TOMORROW })
      await waitFor(() =>
        expect(view.result.current.reservations.map((r) => r.id)).toEqual(['r2']),
      )
      let caught: unknown = null
      await act(async () => {
        gate.release()
        try {
          await inFlight.write
        } catch (e) {
          caught = e
        }
      })
      expect((caught as { code?: string } | null)?.code).toBe('42501')
      expect(view.result.current.reservations.map((r) => r.id)).toEqual(['r2'])
    })
  }
})

describe('revertOptimisticRow — doar rândul încă optimist revine', () => {
  type R = { id: string; status: string; table_id: string | null }
  it('UW6: rândul înlocuit de ceva mai nou rămâne neatins; cel optimist revine', () => {
    const replaced: R[] = [{ id: 'r1', status: 'cancelled', table_id: null }]
    expect(
      revertOptimisticRow(replaced, 'r1', { status: 'pending' }, { status: 'confirmed' }),
    ).toBe(replaced)

    // Control pozitiv: rândul poartă încă valorile optimiste → revine.
    const optimistic: R[] = [
      { id: 'r1', status: 'seated', table_id: 't1' },
      { id: 'r2', status: 'pending', table_id: null },
    ]
    expect(
      revertOptimisticRow(
        optimistic,
        'r1',
        { status: 'pending', table_id: null },
        { status: 'seated', table_id: 't1' },
      ),
    ).toEqual([
      { id: 'r1', status: 'pending', table_id: null },
      { id: 'r2', status: 'pending', table_id: null },
    ])

    // Rândul a dispărut din listă (alt interval) → lista rămâne aceeași.
    const other: R[] = [{ id: 'r2', status: 'pending', table_id: null }]
    expect(revertOptimisticRow(other, 'r1', { status: 'pending' }, { status: 'confirmed' })).toBe(
      other,
    )
  })
})
