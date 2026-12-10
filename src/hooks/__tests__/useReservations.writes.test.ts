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
//
// Proprietatea rollback-ului, pe rând (a doua recenzie CodeRabbit pe #429):
//   UW7 două scrieri suprapuse pe același rând (Confirmă, apoi Așezat după
//       randare), ambele refuzate în ordinea cererilor → rândul revine la
//       `pending` (valoarea din bază), nu la `confirmed`. [PICĂ pe linia de bază
//       luată din rândul vizibil la pornire: a doua scriere captura patch-ul
//       optimist al primei și readucea `confirmed`]
//   UW8 un eveniment realtime înlocuiește rândul cu o valoare AUTORITARĂ egală
//       cu cea optimistă (`confirmed` de la alt membru al staff-ului) → refuzul
//       scrierii fondatorului NU mai readuce `pending`; eroarea tot ajunge la
//       apelant. [PICĂ pe un rollback decis doar prin egalitatea valorilor
//       (`revertOptimisticRow` fără registru) sau pe un handler realtime care nu
//       invalidează intrarea din registru] Re-citirea `.maybeSingle()` din
//       handler (calea ne-mergeabilă) e ținută ÎN ZBOR până după refuz: și ea
//       invalidează registrul în `.then`, deci, rezolvată devreme, ar masca
//       ștergerea invalidării din capul handler-ului.
//   Control pozitiv pentru ambele: UW1/UW4 (o singură scriere refuzată, fără
//   nimic sosit între timp → rollback) — un registru care nu restaurează
//   niciodată le face să pice.
//   UW9 registrul pur: doar scrierea curentă restaurează; o scriere mai veche
//       reușită mută linia de bază; o scriere anterioară invalidării nu atinge
//       intrarea nouă. [PICĂ pe `cur.base = …patch` scos, pe garda `token <
//       since` scoasă sau pe rollback permis unei scrieri vechi]
//
// Rollback-ul peste alte scrieri încă în zbor (a treia recenzie pe #429):
//   UW10 A (Confirmă) în zbor, B (Așezat) REFUZAT primul → rândul revine la
//       `pending` și eroarea lui B ajunge la apelant; apoi A REUȘEȘTE → rândul
//       se RE-CITEȘTE de la server după ultima scriere și ajunge `confirmed`.
//       [PICĂ pe codul fără numărătoarea scrierilor în zbor: A nu mai găsea
//       intrarea din registru și UI-ul rămânea `pending`; pică și pe
//       `rolledBack && count > 0` scos din `endOptimisticFlight` sau pe apelul
//       `rereadRow` scos de pe calea de succes] Control pozitiv: UW7 (ambele
//       refuzate → `pending`, fără re-citire) și UW1/UW4 (o singură scriere
//       refuzată → rollback simplu, fără re-citire).
//   UW11 numărătoarea pură: re-citire DOAR după ultima scriere și DOAR dacă un
//       rollback s-a făcut peste alte scrieri în zbor; o re-citire sosită cât o
//       scriere nouă e în zbor se amână. [PICĂ pe re-citirea cerută la fiecare
//       rollback sau pe `deferRereadIfInFlight` care nu marchează rândul]
//
// Re-citirea pe `id` nu are voie să treacă între restaurante (verificarea
// adversarială pe a504ad50): `rereadRow` rulează și în afara canalului realtime
// filtrat pe restaurant, iar fetch-ul ei e doar pe `id`.
//   UW12 Confirmă + Așezat pe R al lui X, Așezat refuzat (rând marcat murdar),
//       comutare pe Y, apoi Confirmă reușește → R NU apare în lista lui Y și nu
//       se mai face nicio re-citire. [PICĂ pe a504ad50: `endOptimisticFlight`
//       cerea re-citirea, iar R (al lui X, în același interval) era inserat în
//       lista lui Y; pică și pe golirea `flightsRef` scoasă din efectul de
//       comutare, prin numărul de re-citiri] Control pozitiv: UW10 (aceeași
//       secvență fără comutare → R ajunge `confirmed`).
//   UW12b o re-citire pornită pe canalul lui X (INSERT) rămâne în zbor peste
//       comutarea pe Y → la sosire NU inserează rândul lui X în lista lui Y.
//       [PICĂ pe `rereadRow` fără generația de restaurant ȘI fără verificarea
//       `restaurant_id` — oricare dintre ele singură o ține verde] Control
//       pozitiv în același test: fără comutare, același INSERT ajunge în listă.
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
  maybeSingle: () => Promise<QueryResult>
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
    // Rezultate per scriere, consumate în ordinea apelurilor (au prioritate).
    writeResults: [] as {
      data: unknown[] | null
      error: { message: string; code?: string } | null
    }[],
    // Când e setat, scrierea rămâne „în zbor” până la rezolvarea porții.
    writeGate: null as Promise<void> | null,
    // Porți per scriere, consumate în ordinea apelurilor (au prioritate).
    writeGates: [] as Promise<void>[],
    // Handler-ul realtime înregistrat de hook (pentru a injecta evenimente).
    rtHandler: null as ((payload: unknown) => void) | null,
    // Re-citirea unui singur rând (`.maybeSingle()`) din handler-ul realtime.
    singleRow: null as unknown,
    // Când e setat, re-citirea rămâne „în zbor” până la rezolvarea porții.
    singleGate: null as Promise<void> | null,
    singleReads: 0,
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
      maybeSingle: () => {
        calls.push({ method: 'maybeSingle', args: [] })
        state.singleReads += 1
        const res: QueryResult = { data: state.singleRow, error: null }
        return (state.singleGate ?? Promise.resolve()).then(() => res)
      },
      then: (onFulfilled, onRejected) => {
        const isWrite = calls.some((c) => c.method === 'update')
        const queued = isWrite ? state.writeResults.shift() : undefined
        const res: QueryResult = isWrite
          ? queued
            ? { data: queued.data, error: queued.error }
            : { data: state.writeResult.data, error: state.writeResult.error }
          : { data: state.listRows, error: null }
        const gate = isWrite ? (state.writeGates.shift() ?? state.writeGate) : null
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
      const ch: FakeChannel = {
        on: (_event, _filter, cb) => {
          state.rtHandler = cb
          return ch
        },
        subscribe: () => ch,
      }
      return ch
    },
    removeChannel: () => Promise.resolve('ok'),
  }
  return { state, supabase }
})

vi.mock('../../lib/supabase', () => ({ supabase: h.supabase }))

import { useReservations, type DateRange } from '../useReservations'
import {
  beginOptimisticWrite,
  deferRereadIfInFlight,
  endOptimisticFlight,
  revertOptimisticRow,
  settleOptimisticWrite,
  startOptimisticFlight,
  type OptimisticFlights,
  type OptimisticLedger,
} from '../../lib/reservations'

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
  h.state.writeResults = []
  h.state.writeGate = null
  h.state.writeGates = []
  h.state.rtHandler = null
  h.state.singleRow = null
  h.state.singleGate = null
  h.state.singleReads = 0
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

function gated(): { gate: Promise<void>; release: () => void } {
  const out: { gate: Promise<void>; release: () => void } = {
    gate: Promise.resolve(),
    release: () => undefined,
  }
  out.gate = new Promise<void>((res) => {
    out.release = res
  })
  return out
}

async function settle(p: Promise<void> | null, release: () => void): Promise<unknown> {
  let caught: unknown = null
  await act(async () => {
    release()
    try {
      await p
    } catch (e) {
      caught = e
    }
  })
  return caught
}

describe('useReservations — rollback-ul e al scrierii care deține rândul', () => {
  it('UW7: Confirmă apoi Așezat, ambele refuzate în ordine → revine la valoarea din bază', async () => {
    const view = await mounted()
    const g1 = gated()
    const g2 = gated()
    h.state.writeGates = [g1.gate, g2.gate]
    const w: { a: Promise<void> | null; b: Promise<void> | null } = { a: null, b: null }
    act(() => {
      w.a = view.result.current.updateStatus('r1', 'confirmed')
    })
    expect(statusOf(view)).toBe('confirmed')
    // A doua scriere pornește DUPĂ randare: closure-ul vede rândul optimist.
    act(() => {
      w.b = view.result.current.updateStatus('r1', 'seated')
    })
    expect(statusOf(view)).toBe('seated')

    const e1 = await settle(w.a, g1.release)
    expect((e1 as { code?: string } | null)?.code).toBe('42501')
    // Prima refuzată NU mai e proprietara rândului: a doua e încă în zbor.
    expect(statusOf(view)).toBe('seated')

    const e2 = await settle(w.b, g2.release)
    expect((e2 as { code?: string } | null)?.code).toBe('42501')
    expect(statusOf(view)).toBe('pending')
    // Proprietarul a făcut rollback fără alte scrieri în zbor: nimic de re-citit.
    expect(h.state.singleReads).toBe(0)
  })

  it('UW10: A în zbor, B refuzat primul, apoi A reușește → rândul re-citit ajunge `confirmed`', async () => {
    const view = await mounted()
    const g1 = gated()
    const g2 = gated()
    h.state.writeGates = [g1.gate, g2.gate]
    // A (Confirmă) atinge rândul; B (Așezat) e refuzat de RLS (0 rânduri).
    h.state.writeResults = [
      { data: [{ id: 'r1' }], error: null },
      { data: [], error: null },
    ]
    // Ce are serverul după A: rândul confirmat.
    h.state.singleRow = { ...row('r1'), status: 'confirmed' }
    const w: { a: Promise<void> | null; b: Promise<void> | null } = { a: null, b: null }
    act(() => {
      w.a = view.result.current.updateStatus('r1', 'confirmed')
    })
    act(() => {
      w.b = view.result.current.updateStatus('r1', 'seated')
    })
    expect(statusOf(view)).toBe('seated')

    // B e refuzat PRIMUL: proprietarul face rollback la baza autoritară.
    const eb = await settle(w.b, g2.release)
    expect((eb as { code?: string } | null)?.code).toBe('42501')
    expect(statusOf(view)).toBe('pending')
    // A e încă în zbor: re-citirea ar putea fi dinaintea lui, deci nu pornește.
    expect(h.state.singleReads).toBe(0)

    // A reușește: rândul se re-citește și poartă valoarea serverului.
    const ea = await settle(w.a, g1.release)
    expect(ea).toBeNull()
    await waitFor(() => expect(statusOf(view)).toBe('confirmed'))
    expect(h.state.singleReads).toBe(1)
  })

  it('UW12: scrierea pe rezervarea lui X încheiată după comutarea pe Y nu inserează R în lista lui Y', async () => {
    const view = renderHook(({ rid }: { rid: string }) => useReservations(rid, RANGE), {
      initialProps: { rid: 'rest-1' },
    })
    await waitFor(() => expect(view.result.current.reservations.map((r) => r.id)).toEqual(['r1']))
    const g1 = gated()
    const g2 = gated()
    h.state.writeGates = [g1.gate, g2.gate]
    h.state.writeResults = [
      { data: [{ id: 'r1' }], error: null },
      { data: [], error: null },
    ]
    // Serverul are R confirmat — dar R e al restaurantului X (`rest-1`).
    h.state.singleRow = { ...row('r1'), status: 'confirmed' }
    const w: { a: Promise<void> | null; b: Promise<void> | null } = { a: null, b: null }
    act(() => {
      w.a = view.result.current.updateStatus('r1', 'confirmed')
    })
    act(() => {
      w.b = view.result.current.updateStatus('r1', 'seated')
    })
    // Așezat refuzat cât Confirmă e în zbor → rândul e marcat „murdar”.
    const eb = await settle(w.b, g2.release)
    expect((eb as { code?: string } | null)?.code).toBe('42501')

    // Utilizatorul comută pe restaurantul Y.
    h.state.listRows = [{ ...row('y1'), restaurant_id: 'rest-2' }]
    view.rerender({ rid: 'rest-2' })
    await waitFor(() => expect(view.result.current.reservations.map((r) => r.id)).toEqual(['y1']))

    // Confirmă (al lui X) se termină abia acum.
    const ea = await settle(w.a, g1.release)
    expect(ea).toBeNull()
    await act(async () => {
      await Promise.resolve()
    })
    expect(view.result.current.reservations.map((r) => r.id)).toEqual(['y1'])
    expect(h.state.singleReads).toBe(0)
  })

  it('UW12b: re-citirea pornită pe canalul lui X și sosită după comutarea pe Y e aruncată', async () => {
    // Control pozitiv: fără comutare, INSERT-ul ajunge în listă.
    {
      const view = await mounted()
      h.state.singleRow = { ...row('r2') }
      act(() => {
        h.state.rtHandler?.({ eventType: 'INSERT', new: { id: 'r2' }, old: null })
      })
      await waitFor(() =>
        expect(view.result.current.reservations.map((r) => r.id).sort()).toEqual(['r1', 'r2']),
      )
      view.unmount()
    }

    const view = renderHook(({ rid }: { rid: string }) => useReservations(rid, RANGE), {
      initialProps: { rid: 'rest-1' },
    })
    await waitFor(() => expect(view.result.current.reservations.map((r) => r.id)).toEqual(['r1']))
    const handlerX = h.state.rtHandler
    expect(handlerX).not.toBeNull()
    const reread = gated()
    h.state.singleGate = reread.gate
    h.state.singleRow = { ...row('r2') } // al lui X (`rest-1`)
    act(() => {
      handlerX?.({ eventType: 'INSERT', new: { id: 'r2' }, old: null })
    })

    h.state.listRows = [{ ...row('y1'), restaurant_id: 'rest-2' }]
    view.rerender({ rid: 'rest-2' })
    await waitFor(() => expect(view.result.current.reservations.map((r) => r.id)).toEqual(['y1']))

    await act(async () => {
      reread.release()
      await reread.gate
      await Promise.resolve()
    })
    expect(view.result.current.reservations.map((r) => r.id)).toEqual(['y1'])
  })

  it('UW13: o scriere din generația veche (X→Y→X) nu atinge numărătoarea unei scrieri noi pe același rând', async () => {
    const view = renderHook(({ rid }: { rid: string }) => useReservations(rid, RANGE), {
      initialProps: { rid: 'rest-1' },
    })
    await waitFor(() => expect(view.result.current.reservations.map((r) => r.id)).toEqual(['r1']))
    const g1 = gated()
    const g2 = gated()
    h.state.writeGates = [g1.gate, g2.gate]
    h.state.writeResults = [
      { data: [{ id: 'r1' }], error: null },
      { data: [{ id: 'r1' }], error: null },
    ]
    const w: { a: Promise<void> | null; b: Promise<void> | null } = { a: null, b: null }
    // A pornește pe R în X.
    act(() => {
      w.a = view.result.current.updateStatus('r1', 'confirmed')
    })
    // X → Y → X cât A e în zbor.
    h.state.listRows = [{ ...row('y1'), restaurant_id: 'rest-2' }]
    view.rerender({ rid: 'rest-2' })
    await waitFor(() => expect(view.result.current.reservations.map((r) => r.id)).toEqual(['y1']))
    h.state.listRows = [row('r1')]
    view.rerender({ rid: 'rest-1' })
    await waitFor(() => expect(view.result.current.reservations.map((r) => r.id)).toEqual(['r1']))
    // B pornește pe același R, în generația nouă.
    act(() => {
      w.b = view.result.current.updateStatus('r1', 'seated')
    })
    // A (generația veche) se termină cât B e încă în zbor.
    const ea = await settle(w.a, g1.release)
    expect(ea).toBeNull()

    // Un INSERT realtime pe R cât B e în zbor; re-citirea lui întoarce valoarea
    // de DINAINTEA lui B. Cu B încă în zbor rezultatul trebuie AMÂNAT (rândul
    // rămâne pe patch-ul lui B). Cu A decrementând numărătoarea lui B, nu mai
    // era amânat și rândul sărea înapoi la `confirmed`.
    h.state.singleRow = { ...row('r1'), status: 'confirmed' }
    act(() => {
      h.state.rtHandler?.({ eventType: 'INSERT', new: { id: 'r1' }, old: null })
    })
    await waitFor(() => expect(h.state.singleReads).toBe(1))
    await act(async () => {
      await Promise.resolve()
    })
    expect(view.result.current.reservations.find((r) => r.id === 'r1')?.status).toBe('seated')

    // Control pozitiv: după B, re-citirea amânată rulează din nou și rândul
    // poartă valoarea serverului.
    h.state.singleRow = { ...row('r1'), status: 'seated' }
    const eb = await settle(w.b, g2.release)
    expect(eb).toBeNull()
    await waitFor(() => expect(h.state.singleReads).toBe(2))
    await waitFor(() => expect(view.result.current.reservations.find((r) => r.id === 'r1')?.status).toBe('seated'))
  })

  it('UW8: valoare autoritară egală cu cea optimistă sosită pe realtime → fără rollback', async () => {
    const view = await mounted()
    const g = gated()
    h.state.writeGates = [g.gate]
    // Rândul autoritar (confirmat de alt membru al staff-ului). Dacă handler-ul
    // nu poate face merge in-place, re-citește rândul cu `.maybeSingle()`; acea
    // re-citire rămâne ÎN ZBOR până după refuzul scrierii, ca invalidarea din
    // `.then` să NU poată masca lipsa invalidării din capul handler-ului.
    const authoritative = {
      ...row('r1'),
      status: 'confirmed',
      updated_at: '2026-10-01T12:00:00.000Z',
    }
    h.state.singleRow = authoritative
    const reread = gated()
    h.state.singleGate = reread.gate
    const w: { a: Promise<void> | null } = { a: null }
    act(() => {
      w.a = view.result.current.updateStatus('r1', 'confirmed')
    })
    expect(statusOf(view)).toBe('confirmed')
    // Alt membru al staff-ului confirmă rezervarea; evenimentul sosește înaintea
    // refuzului scrierii fondatorului.
    expect(h.state.rtHandler).not.toBeNull()
    act(() => {
      h.state.rtHandler?.({
        eventType: 'UPDATE',
        new: authoritative,
        old: { id: 'r1' },
      })
    })
    const e = await settle(w.a, g.release)
    expect((e as { code?: string } | null)?.code).toBe('42501')
    // Re-citirea (dacă a pornit) e încă în zbor: doar invalidarea din capul
    // handler-ului poate fi motivul pentru care refuzul nu readuce `pending`.
    expect(statusOf(view)).toBe('confirmed')

    // După re-citire, rândul rămâne la valoarea autoritară.
    await act(async () => {
      reread.release()
      await reread.gate
    })
    expect(statusOf(view)).toBe('confirmed')
    expect(h.state.singleReads).toBeLessThanOrEqual(1)
  })
})

describe('registrul scrierilor optimiste (pur)', () => {
  type R = { id: string; status: string; table_id: string | null }
  const r1: R = { id: 'r1', status: 'pending', table_id: null }

  it('UW9: proprietate, bază mutată de o reușită veche, scriere anterioară invalidării', () => {
    // Doar scrierea curentă restaurează, la baza autoritară.
    const l1: OptimisticLedger<R> = new Map()
    beginOptimisticWrite(l1, r1, { status: 'confirmed' }, 1)
    beginOptimisticWrite(l1, { ...r1, status: 'confirmed' }, { status: 'seated', table_id: 't1' }, 2)
    expect(settleOptimisticWrite(l1, 'r1', 1, { status: 'confirmed' }, false)).toBeNull()
    expect(settleOptimisticWrite(l1, 'r1', 2, { status: 'seated', table_id: 't1' }, false)).toEqual({
      status: 'pending',
      table_id: null,
    })
    expect(l1.size).toBe(0)

    // O scriere mai veche REUȘITĂ mută baza: refuzul celei noi revine la ea.
    const l2: OptimisticLedger<R> = new Map()
    beginOptimisticWrite(l2, r1, { status: 'confirmed' }, 1)
    beginOptimisticWrite(l2, { ...r1, status: 'confirmed' }, { status: 'seated' }, 2)
    expect(settleOptimisticWrite(l2, 'r1', 1, { status: 'confirmed' }, true)).toBeNull()
    expect(settleOptimisticWrite(l2, 'r1', 2, { status: 'seated' }, false)).toEqual({
      status: 'confirmed',
    })

    // Intrare invalidată (realtime) și recreată: scrierea de dinainte nu o atinge.
    const l3: OptimisticLedger<R> = new Map()
    beginOptimisticWrite(l3, r1, { status: 'confirmed' }, 1)
    l3.delete('r1')
    beginOptimisticWrite(l3, { ...r1, status: 'confirmed' }, { status: 'seated' }, 2)
    expect(settleOptimisticWrite(l3, 'r1', 1, { status: 'confirmed' }, true)).toBeNull()
    expect(l3.get('r1')?.base).toEqual({ status: 'confirmed' })

    // Control pozitiv: o singură scriere refuzată restaurează; reușita golește.
    const l4: OptimisticLedger<R> = new Map()
    beginOptimisticWrite(l4, r1, { status: 'cancelled' }, 7)
    expect(settleOptimisticWrite(l4, 'r1', 7, { status: 'cancelled' }, false)).toEqual({
      status: 'pending',
    })
    beginOptimisticWrite(l4, r1, { status: 'cancelled' }, 8)
    expect(settleOptimisticWrite(l4, 'r1', 8, { status: 'cancelled' }, true)).toBeNull()
    expect(l4.size).toBe(0)
  })
})

describe('numărătoarea scrierilor în zbor (pur)', () => {
  it('UW11: re-citire doar după ultima scriere, doar după rollback peste altele', () => {
    // Rollback peste o scriere încă în zbor → re-citire abia după ultima.
    const f1: OptimisticFlights = new Map()
    startOptimisticFlight(f1, 'r1')
    startOptimisticFlight(f1, 'r1')
    expect(endOptimisticFlight(f1, 'r1', true)).toBe(false)
    expect(endOptimisticFlight(f1, 'r1', false)).toBe(true)
    expect(f1.size).toBe(0)

    // Control pozitiv: rollback-ul ultimei scrieri (fără altele în zbor) nu
    // cere re-citire; nici o scriere reușită singură.
    const f2: OptimisticFlights = new Map()
    startOptimisticFlight(f2, 'r1')
    startOptimisticFlight(f2, 'r1')
    expect(endOptimisticFlight(f2, 'r1', false)).toBe(false)
    expect(endOptimisticFlight(f2, 'r1', true)).toBe(false)
    startOptimisticFlight(f2, 'r1')
    expect(endOptimisticFlight(f2, 'r1', false)).toBe(false)
    expect(f2.size).toBe(0)

    // Re-citire sosită cât o scriere nouă e în zbor → amânată, apoi cerută.
    const f3: OptimisticFlights = new Map()
    expect(deferRereadIfInFlight(f3, 'r1')).toBe(false)
    startOptimisticFlight(f3, 'r1')
    expect(deferRereadIfInFlight(f3, 'r1')).toBe(true)
    expect(endOptimisticFlight(f3, 'r1', false)).toBe(true)
  })
})
