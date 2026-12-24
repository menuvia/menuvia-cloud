// „Așezat” cu masa aleasă (mig 343) — reconcilierea listei (recenzia
// CodeRabbit pe #404).
//   USR1 după o așezare reușită pe ALTĂ masă, rândul arată numele mesei NOI:
//        rândul se re-citește cu join-ul de masă. Patch-ul optimist schimbase
//        deja `table_id`, deci merge-ul realtime vedea același id și păstra
//        `table` mesei VECHI. Control pozitiv: înainte de așezare, numele e al
//        mesei vechi. [PICĂ: fără re-citire (codul de dinainte → „Masa 1”)]
//   USR2 eșecul așezării lui A readuce DOAR rândul lui A; B, marcat `no_show`
//        prin realtime cât A era în zbor, rămâne `no_show` (altfel masa lui B
//        stătea blocată în selector până la reload) și se cere o reconciliere
//        cu serverul. [PICĂ: rollback la instantaneul întregii liste (B
//        redevine `confirmed`); fără refetch după eșec]
//   USR21 seated → seated (walk-in „fără masă”, mig 344): refuzul readuce rândul
//        fără masă, cu momentul lui vechi; succesul arată masa nouă din join.
//   USR3 același rollback pe rând pentru `updateStatus`.
//        [PICĂ: `setReservations(prev)` cu lista capturată la apel]
//   USR2/USR3 depind și de calea realtime UPDATE: decizia „merge in-place”
//        se ia pe lista comisă (ref), nu dintr-un flag setat ÎN updater — React
//        poate amâna updater-ul, flag-ul rămânea `false`, iar re-citirea unui
//        rând (gol în fake) scotea B din listă. [PICĂ: `merged` setat în
//        updater-ul lui `setReservations` (codul de dinainte → B `undefined`)]
//   USR4 `useSeatConflictRows` caută rezervările care SE SUPRAPUN cu fereastra
//        (`starts_at < to` și `ends_at > from`, fără masă/statusurile care
//        eliberează masa) — deci și pe cea începută ieri. Control pozitiv:
//        fereastră null → nicio interogare. [PICĂ: filtru pe `starts_at >=
//        from` (exact lista zilei, ieri 23:30 lipsește)]
//   USR5 o rezervare care începe EXACT la miezul nopții locale (00:00 București
//        = `…T21:00:00+00:00`, forma în care PostgREST întoarce timestamptz)
//        RĂMÂNE în lista zilei după o așezare reușită, deși `from` e
//        `…T21:00:00.000Z` (forma `toISOString()`): `+` < `.` lexicografic.
//        Control pozitiv: rândul re-citit cu start ÎNAINTEA intervalului iese.
//        [PICĂ: comparația pe șiruri `f.starts_at < from` în reloadRow]
//   USR6 aceeași graniță pe calea realtime (INSERT → re-citire un rând):
//        rezervarea de la 00:00 intră în listă și e sortată pe instante; cea
//        de la 23:30 ieri nu intră. [PICĂ: comparația pe șiruri în upsert-ul
//        realtime]
//   USR7 reconcilierea (refetch-ul integral) NU rescrie un rând atins de
//        realtime cât era în zbor: răspunsul citește B `confirmed`, apoi vine
//        realtime B→`no_show`, apoi se livrează răspunsul vechi → B rămâne
//        `no_show`. Control pozitiv: A (neatins de realtime) ia valoarea din
//        răspuns; un refetch ULTERIOR, fără evenimente, aplică iar serverul.
//        [PICĂ: `setReservations(rows)` necondiționat (codul de dinainte →
//        B `confirmed`); rândurile atinse „înghețate” pe veci (al doilea
//        refetch pică); răspunsul ignorat cu totul (A rămâne `confirmed`)]
//   USR8 un UPDATE realtime decis pe lista comisă, dar refuzat de lista
//        cerută (patch-ul optimist al așezării încă necomis), NU se pierde:
//        ref-ul se sincronizează la fiecare scriere, deci evenimentul cade pe
//        re-citirea rândului. Control pozitiv: un UPDATE mergeabil pe B, în
//        același lot, se aplică in-place fără re-citire.
//        [PICĂ: ref sincronizat din efect + re-verificare în updater (codul
//        de dinainte → A rămâne `seated` pe t2, evenimentul aruncat)]
//   USR9 o scriere LOCALĂ optimistă e tratată ca un eveniment realtime: un
//        refetch integral pornit ÎNAINTEA ei (citește A `confirmed`) și livrat
//        DUPĂ `updateStatus('A','completed')` reușit NU readuce A la
//        `confirmed`. Control pozitiv: B (neatins) ia valoarea din răspuns; un
//        refetch pornit DUPĂ scriere aplică serverul (rândul nu e înghețat).
//        [PICĂ: fără `markTouched` în `updateStatus` (codul de dinainte → A
//        `confirmed`); notația fără epocă, „pe veci” (al doilea refetch pică)]
//   USR9b controlul fără refetch în zbor: după `updateStatus` reușit NU există
//        niciun fetch care să golească notația, deci primul refetch pornit
//        DUPĂ scriere trebuie să aplice serverul pe A doar prin comparația pe
//        EPOCĂ. [PICĂ: filtrul `at > epoch` scos (orice id notat = atins) —
//        USR9 nu-l prinde, fiindcă refetch-ul în zbor golește notația înainte]
//   USR10 clichet pe sursă: `setReservations(` apare O SINGURĂ dată în
//        useReservations.ts (în `commitReservations`) — o scriere directă ar
//        ocoli ref-ul listei (USR8). Control pozitiv: apelul din
//        `commitReservations` e găsit. [PICĂ: orice `setReservations(...)` nou]
// Unirea cu scrierile optimiste ale #429 + recenziile rămase pe #404:
//   USR11 re-citirea de după așezare, sosită DUPĂ un eveniment realtime mai nou
//        pe ACELAȘI rând, nu-l rescrie: așezarea lui A reușește, re-citirea lui
//        (A `seated`) întârzie, între timp un coleg o încheie (`completed`,
//        realtime) → A rămâne `completed`, iar rândul se re-citește, ca numele
//        mesei noi să vină din join. Control pozitiv: USR1 (fără eveniment →
//        re-citirea se aplică). [PICĂ: re-citirea aplicată fără revizia pe rând
//        (`touchedAt > startedAt` scos din `rereadRow`) → A redevine `seated`]
//   USR12 `updateStatus` refuzat de RLS (200 + zero rânduri) aruncă 42501 și
//        rândul revine. Control pozitiv: USR9 (un rând atins → rămâne).
//        [PICĂ: scrierea fără `.select('id')` + `zeroRowsAsDenied`]
//   USR13 o scriere pornită cât un refetch era în zbor, apoi REFUZATĂ după ce
//        refetch-ul s-a aplicat: rândul (păstrat de reconciliere pe patch-ul
//        optimist, USR9) revine la valoarea dinainte. [PICĂ: registrul golit cu
//        totul la aplicarea fetch-ului (`optimisticRef.current.clear()`, codul
//        #429) → A rămâne `completed` deși serverul a refuzat]
//   USR14 un refetch pornit DUPĂ scriere, dar citit înaintea commit-ului ei, se
//        aplică (serverul e autoritar, USR9), însă când scrierea reușește rândul
//        se RE-CITEȘTE. [PICĂ: fără `deferRereadIfInFlight` în aplicarea
//        fetch-ului → A rămâne `confirmed` deși serverul are `completed`]
//   USR15 o re-citire pornită cât o scriere era în zbor și sosită DUPĂ succesul
//        ei (rândul citit înaintea commit-ului) nu readuce starea veche: rândul
//        se re-citește. [PICĂ: `markTouched` scos la încheierea scrierii]
//   USR16 o re-citire pornită ÎNAINTEA unui refetch integral deja aplicat e mai
//        veche decât lista de pe ecran → aruncată, fără altă citire. [PICĂ:
//        `lastFullRef.current > startedAt` scos din `rereadRow`]
//   USR17 așezare refuzată DUPĂ ce un eveniment realtime pe ACEEAȘI masă a luat
//        rândul (deci fără drept la rollback): `table`, golit de patch-ul
//        optimist, nu vine din eveniment, iar refetch-ul întârzie (ținut în
//        aer) → rândul se re-citește și arată numele mesei, nu „fără masă”.
//        Control pozitiv: USR2 (cu drept la rollback, fără re-citire → „Masa
//        1”). [PICĂ: `deferRereadIfInFlight` scos de pe calea de refuz]
//   USR18 scriere în zbor, Azi → Mâine (+ ecoul realtime) → Azi, scrierea se
//        încheie cu lista de azi încă pe drum: rândul nu e pe ecran, deci
//        atingerea lui îl scotea din răspuns și rezervarea LIPSEA din listă.
//        Se re-citește. Control pozitiv: B (neatins) vine din răspuns.
//        [PICĂ: `rereadIfOffScreen` scos → A `undefined`]
//   USR19 la comutarea restaurantului, rândurile celui vechi nu rămân pe ecran
//        până sosește lista nouă (cu un patch optimist pe care nimeni nu-l mai
//        încheie). Control pozitiv: întors, lista vine de la server. [PICĂ:
//        golirea scoasă din efectul de restaurant → A sub titlul lui `rest-2`]
//   USR20 re-citirea unui rând eșuează (rețea) cât o scriere e în zbor:
//        refetch-ul integral nu rescrie rândul (scrierea îl atinge la
//        încheiere), deci rândul se re-citește după ea. [PICĂ:
//        `deferRereadIfInFlight` scos din `fallBack` → A rămâne pe masa veche]
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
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
  lt: (...args: unknown[]) => Builder
  gt: (...args: unknown[]) => Builder
  not: (...args: unknown[]) => Builder
  order: (...args: unknown[]) => Builder
  update: (...args: unknown[]) => Builder
  maybeSingle: () => Promise<QueryResult>
}
interface FakeChannel {
  on: (event: string, filter: unknown, cb: (payload: unknown) => void) => FakeChannel
  subscribe: () => FakeChannel
}

const h = vi.hoisted(() => {
  const state = {
    listRows: [] as unknown[],
    /** Când e true, interogările de listă rămân în aer (reconcilierea nu „repară” testul). */
    holdLists: false,
    /** Când e setat, răspunsul listei (instantaneu la apel) se livrează abia după poartă. */
    listGate: null as Promise<void> | null,
    singleRow: null as unknown,
    /** Când e setat, re-citirea unui rând (instantaneu la apel) așteaptă poarta. */
    singleGate: null as Promise<void> | null,
    /** Când e setat, re-citirea unui rând eșuează (rețea). */
    singleError: null as { message: string } | null,
    updateError: null as { message: string } | null,
    /** Rândurile atinse de UPDATE (PostgREST cu `.select`); gol = refuz RLS. */
    updateRows: [{ id: 'atins' }] as unknown[],
    /** Când e setat, UPDATE-ul răspunde abia după poartă. */
    updateGate: null as Promise<void> | null,
    overlapRows: [] as unknown[],
    queries: [] as Call[][],
    handler: null as ((payload: unknown) => void) | null,
  }
  function makeBuilder(): Builder {
    const calls: Call[] = []
    state.queries.push(calls)
    const record =
      (method: string) =>
      (...args: unknown[]): Builder => {
        calls.push({ method, args })
        return builder
      }
    const result = (): Promise<QueryResult> => {
      if (calls.some((c) => c.method === 'update')) {
        const res: QueryResult = state.updateError
          ? { data: null, error: state.updateError }
          : { data: state.updateRows, error: null }
        return (state.updateGate ?? Promise.resolve()).then(() => res)
      }
      if (calls.some((c) => c.method === 'gt')) {
        return Promise.resolve({ data: state.overlapRows, error: null })
      }
      if (state.holdLists) return new Promise<QueryResult>(() => undefined)
      if (state.listGate) {
        const snapshot = state.listRows
        return state.listGate.then(() => ({ data: snapshot, error: null }))
      }
      return Promise.resolve({ data: state.listRows, error: null })
    }
    const builder: Builder = {
      select: record('select'),
      eq: record('eq'),
      gte: record('gte'),
      lte: record('lte'),
      lt: record('lt'),
      gt: record('gt'),
      not: record('not'),
      order: record('order'),
      update: record('update'),
      maybeSingle: () => {
        calls.push({ method: 'maybeSingle', args: [] })
        const res: QueryResult = state.singleError
          ? { data: null, error: state.singleError }
          : { data: state.singleRow, error: null }
        return (state.singleGate ?? Promise.resolve()).then(() => res)
      },
      then: (onFulfilled, onRejected) => result().then(onFulfilled, onRejected),
    }
    return builder
  }
  const supabase = {
    from: () => makeBuilder(),
    channel: (): FakeChannel => {
      const ch: FakeChannel = {
        on: (_event, _filter, cb) => {
          state.handler = cb
          return ch
        },
        subscribe: () => ch,
      }
      return ch
    },
    removeChannel: () => Promise.resolve('ok'),
  }
  const seatRpc = vi.fn<(id: string, tableId: string) => Promise<void>>()
  return { state, supabase, seatRpc }
})

vi.mock('../../lib/supabase', () => ({ supabase: h.supabase }))
vi.mock('../../lib/reservations', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../lib/reservations')>()
  return { ...real, seatReservationOnTable: h.seatRpc }
})

import { useReservations, useSeatConflictRows, type DateRange } from '../useReservations'

const DAY: DateRange = { from: '2026-10-01T00:00:00.000Z', to: '2026-10-01T23:59:59.999Z' }

function row(id: string, status: string, tableId: string | null, tableName: string | null) {
  return {
    id,
    restaurant_id: 'rest-1',
    table_id: tableId,
    customer_name: 'Ana',
    customer_phone: '+40722000000',
    customer_email: null,
    party_size: 2,
    special_requests: null,
    starts_at: '2026-10-01T18:00:00.000Z',
    ends_at: '2026-10-01T20:00:00.000Z',
    status,
    source: 'public',
    reminder_sent_at: null,
    confirmation_code: 'ABC123',
    requested_zone: null,
    created_at: '2026-10-01T10:00:00.000Z',
    updated_at: '2026-10-01T10:00:00.000Z',
    table: tableId && tableName ? { id: tableId, name: tableName, seats: 4, zone: null } : null,
  }
}

function listQueryCount(): number {
  return h.state.queries.filter((q: Call[]) => q.some((c: Call) => c.method === 'gte')).length
}

function mount() {
  return renderHook(() => useReservations('rest-1', DAY))
}

type View = ReturnType<typeof mount>
const byId = (view: View, id: string) => view.result.current.reservations.find((r) => r.id === id)

beforeEach(() => {
  h.state.listRows = [row('A', 'confirmed', 't1', 'Masa 1'), row('B', 'confirmed', 't3', 'Masa 3')]
  h.state.holdLists = false
  h.state.listGate = null
  h.state.singleRow = null
  h.state.singleGate = null
  h.state.singleError = null
  h.state.updateError = null
  h.state.updateRows = [{ id: 'atins' }]
  h.state.updateGate = null
  h.state.overlapRows = []
  h.state.queries = []
  h.state.handler = null
  h.seatRpc.mockReset()
})

/** B marcat `no_show` prin realtime (table_id neschimbat → merge in-place). */
function emitBNoShow() {
  const handler = h.state.handler
  if (!handler) throw new Error('canalul nu are handler')
  act(() => handler({ eventType: 'UPDATE', new: { id: 'B', status: 'no_show', table_id: 't3' }, old: {} }))
}

describe('useReservations.seat — reconcilierea', () => {
  it('USR1 după așezarea pe altă masă, rândul arată numele mesei NOI (re-citire cu join)', async () => {
    const view = mount()
    await waitFor(() => expect(byId(view, 'A')).toBeDefined())
    expect(byId(view, 'A')?.table?.name).toBe('Masa 1')

    h.seatRpc.mockResolvedValue(undefined)
    h.state.singleRow = row('A', 'seated', 't2', 'Masa 2')
    await act(async () => {
      await view.result.current.seat('A', 't2')
    })

    expect(h.seatRpc).toHaveBeenCalledWith('A', 't2')
    expect(byId(view, 'A')?.status).toBe('seated')
    expect(byId(view, 'A')?.table_id).toBe('t2')
    expect(byId(view, 'A')?.table?.name).toBe('Masa 2')
  })

  it('USR2 eșecul așezării readuce doar rândul lui A; B rămâne no_show; se reconciliază', async () => {
    const view = mount()
    await waitFor(() => expect(byId(view, 'B')).toBeDefined())

    let reject: (e: unknown) => void = () => undefined
    h.seatRpc.mockImplementation(
      () =>
        new Promise<void>((_res, rej) => {
          reject = rej
        }),
    )
    let pending: Promise<void> = Promise.resolve()
    act(() => {
      pending = view.result.current.seat('A', 't2')
    })
    expect(byId(view, 'A')?.status).toBe('seated')

    emitBNoShow()
    expect(byId(view, 'B')?.status).toBe('no_show')

    h.state.holdLists = true
    const before = listQueryCount()
    await act(async () => {
      reject(new Error('table_unavailable'))
      await expect(pending).rejects.toThrow('table_unavailable')
    })

    expect(byId(view, 'A')?.status).toBe('confirmed')
    expect(byId(view, 'A')?.table_id).toBe('t1')
    expect(byId(view, 'A')?.table?.name).toBe('Masa 1')
    expect(byId(view, 'B')?.status).toBe('no_show')
    expect(listQueryCount()).toBe(before + 1)
  })

  it('USR21 masa unui grup deja așezat fără masă: refuzul îl readuce fără masă, succesul arată masa', async () => {
    h.state.listRows = [row('W', 'seated', null, null)]
    const view = mount()
    await waitFor(() => expect(byId(view, 'W')).toBeDefined())

    // Bază fără mig 344: serverul refuză, rândul nu rămâne pe patch-ul optimist.
    h.seatRpc.mockRejectedValueOnce(new Error('reservation_not_seatable'))
    await act(async () => {
      await expect(view.result.current.seat('W', 't2')).rejects.toThrow('reservation_not_seatable')
    })
    expect(byId(view, 'W')).toMatchObject({ status: 'seated', table_id: null, table: null })
    expect(byId(view, 'W')?.updated_at).toBe('2026-10-01T10:00:00.000Z')

    h.seatRpc.mockResolvedValue(undefined)
    h.state.singleRow = row('W', 'seated', 't2', 'Masa 2')
    await act(async () => {
      await view.result.current.seat('W', 't2')
    })
    expect(byId(view, 'W')).toMatchObject({ status: 'seated', table_id: 't2' })
    expect(byId(view, 'W')?.table?.name).toBe('Masa 2')
  })

  it('USR3 updateStatus eșuat readuce doar rândul atins', async () => {
    const view = mount()
    await waitFor(() => expect(byId(view, 'B')).toBeDefined())

    h.state.updateError = { message: 'boom' }
    // Hook-ul capturează lista la apel; B se schimbă între apel și răspuns.
    let call: Promise<void> = Promise.resolve()
    act(() => {
      call = view.result.current.updateStatus('A', 'completed')
    })
    emitBNoShow()
    await act(async () => {
      await expect(call).rejects.toThrow('boom')
    })

    expect(byId(view, 'A')?.status).toBe('confirmed')
    expect(byId(view, 'B')?.status).toBe('no_show')
  })
})

describe('useReservations — reconcilierea față de realtime', () => {
  it('USR7 răspunsul vechi livrat DUPĂ evenimentul realtime nu-l readuce pe B la confirmed', async () => {
    const view = mount()
    await waitFor(() => expect(byId(view, 'B')).toBeDefined())

    // Serverul citește B încă `confirmed` (și A deja `seated`); răspunsul întârzie.
    let open: () => void = () => undefined
    h.state.listGate = new Promise<void>((ok) => {
      open = ok
    })
    h.state.listRows = [row('A', 'seated', 't1', 'Masa 1'), row('B', 'confirmed', 't3', 'Masa 3')]
    let refetching: Promise<void> = Promise.resolve()
    act(() => {
      refetching = view.result.current.refetch()
    })

    emitBNoShow()
    expect(byId(view, 'B')?.status).toBe('no_show')

    await act(async () => {
      open()
      await refetching
    })
    expect(byId(view, 'B')?.status).toBe('no_show')
    // Control pozitiv: rândul neatins de realtime vine din răspuns.
    expect(byId(view, 'A')?.status).toBe('seated')

    // Control pozitiv: fără evenimente noi, refetch-ul următor aplică serverul.
    h.state.listGate = null
    h.state.listRows = [row('A', 'seated', 't1', 'Masa 1'), row('B', 'confirmed', 't3', 'Masa 3')]
    await act(async () => {
      await view.result.current.refetch()
    })
    expect(byId(view, 'B')?.status).toBe('confirmed')
  })

  it('USR8 UPDATE realtime peste un patch optimist necomis cade pe re-citire, nu se pierde', async () => {
    const view = mount()
    await waitFor(() => expect(byId(view, 'A')).toBeDefined())
    const handler = h.state.handler
    if (!handler) throw new Error('canalul nu are handler')

    h.seatRpc.mockImplementation(() => new Promise<void>(() => undefined))
    h.state.singleRow = row('A', 'no_show', 't1', 'Masa 1')
    const singleReads = () =>
      h.state.queries.filter((q: Call[]) => q.some((c: Call) => c.method === 'maybeSingle')).length
    const readsBefore = singleReads()
    act(() => {
      // Patch-ul optimist (A pe t2) și evenimentul (A încă pe t1) în ACELAȘI lot.
      void view.result.current.seat('A', 't2')
      handler({ eventType: 'UPDATE', new: { id: 'A', status: 'no_show', table_id: 't1' }, old: {} })
      handler({ eventType: 'UPDATE', new: { id: 'B', status: 'no_show', table_id: 't3' }, old: {} })
    })

    await waitFor(() => expect(byId(view, 'A')?.status).toBe('no_show'))
    expect(byId(view, 'A')?.table_id).toBe('t1')
    expect(byId(view, 'A')?.table?.name).toBe('Masa 1')
    // O singură re-citire (A); B s-a aplicat in-place.
    expect(singleReads()).toBe(readsBefore + 1)
    expect(byId(view, 'B')?.status).toBe('no_show')
    expect(byId(view, 'B')?.table?.name).toBe('Masa 3')
  })
})

describe('useReservations — scrierile locale față de refetch', () => {
  it('USR9 refetch-ul vechi livrat DUPĂ updateStatus reușit nu readuce A la confirmed', async () => {
    const view = mount()
    await waitFor(() => expect(byId(view, 'A')).toBeDefined())

    // Serverul citește A încă `confirmed` (și B deja `seated`); răspunsul întârzie.
    let open: () => void = () => undefined
    h.state.listGate = new Promise<void>((ok) => {
      open = ok
    })
    h.state.listRows = [row('A', 'confirmed', 't1', 'Masa 1'), row('B', 'seated', 't3', 'Masa 3')]
    let refetching: Promise<void> = Promise.resolve()
    act(() => {
      refetching = view.result.current.refetch()
    })

    await act(async () => {
      await view.result.current.updateStatus('A', 'completed')
    })
    expect(byId(view, 'A')?.status).toBe('completed')

    await act(async () => {
      open()
      await refetching
    })
    expect(byId(view, 'A')?.status).toBe('completed')
    // Control pozitiv: rândul neatins vine din răspuns.
    expect(byId(view, 'B')?.status).toBe('seated')

    // Control pozitiv: un refetch pornit DUPĂ scriere aplică serverul.
    h.state.listGate = null
    h.state.listRows = [row('A', 'no_show', 't1', 'Masa 1'), row('B', 'seated', 't3', 'Masa 3')]
    await act(async () => {
      await view.result.current.refetch()
    })
    expect(byId(view, 'A')?.status).toBe('no_show')
  })

  it('USR9b primul refetch pornit DUPĂ scriere (fără fetch între) aplică serverul', async () => {
    const view = mount()
    await waitFor(() => expect(byId(view, 'A')).toBeDefined())

    h.state.listGate = null
    await act(async () => {
      await view.result.current.updateStatus('A', 'completed')
    })
    expect(byId(view, 'A')?.status).toBe('completed')

    // Serverul are altă stare pentru A; nicio cerere nu a fost în zbor.
    h.state.listRows = [row('A', 'no_show', 't1', 'Masa 1'), row('B', 'confirmed', 't3', 'Masa 3')]
    await act(async () => {
      await view.result.current.refetch()
    })
    expect(byId(view, 'A')?.status).toBe('no_show')
  })

  it('USR11 re-citirea de după așezare nu rescrie un eveniment realtime mai nou', async () => {
    const view = mount()
    await waitFor(() => expect(byId(view, 'A')).toBeDefined())
    const handler = h.state.handler
    if (!handler) throw new Error('canalul nu are handler')
    const singleReads = () =>
      h.state.queries.filter((q: Call[]) => q.some((c: Call) => c.method === 'maybeSingle')).length

    h.seatRpc.mockResolvedValue(undefined)
    // Re-citirea de după așezare pleacă și întârzie, cu starea de ATUNCI.
    let open: () => void = () => undefined
    h.state.singleGate = new Promise<void>((ok) => {
      open = ok
    })
    h.state.singleRow = row('A', 'seated', 't2', 'Masa 2')
    let seating: Promise<void> = Promise.resolve()
    act(() => {
      seating = view.result.current.seat('A', 't2')
    })
    await waitFor(() => expect(singleReads()).toBe(1))
    expect(byId(view, 'A')?.status).toBe('seated')
    // Până la re-citire rândul nu arată numele mesei VECHI („Masa 1”).
    expect(byId(view, 'A')?.table_id).toBe('t2')
    expect(byId(view, 'A')?.table).toBeNull()

    // Între timp un coleg o încheie: evenimentul e mai nou decât re-citirea.
    h.state.singleRow = row('A', 'completed', 't2', 'Masa 2')
    act(() =>
      handler({ eventType: 'UPDATE', new: { id: 'A', status: 'completed', table_id: 't2' }, old: {} }),
    )
    expect(byId(view, 'A')?.status).toBe('completed')
    h.state.singleGate = null
    await act(async () => {
      open()
      await seating
    })
    expect(byId(view, 'A')?.status).toBe('completed')
    // Rândul s-a re-citit: numele mesei noi vine din join, nu din eveniment.
    expect(singleReads()).toBe(2)
    expect(byId(view, 'A')?.table?.name).toBe('Masa 2')
  })

  it('USR12 updateStatus pe zero rânduri (refuz RLS) aruncă 42501 și rândul revine', async () => {
    const view = mount()
    await waitFor(() => expect(byId(view, 'A')).toBeDefined())
    h.state.updateRows = []
    let caught: unknown = null
    await act(async () => {
      try {
        await view.result.current.updateStatus('A', 'completed')
      } catch (e) {
        caught = e
      }
    })
    expect(caught).toBeInstanceOf(Error)
    expect((caught as { code?: string }).code).toBe('42501')
    expect(byId(view, 'A')?.status).toBe('confirmed')
  })

  it('USR13 scriere pornită în timpul unui refetch, refuzată după el → rândul revine', async () => {
    const view = mount()
    await waitFor(() => expect(byId(view, 'A')).toBeDefined())

    let openList: () => void = () => undefined
    h.state.listGate = new Promise<void>((ok) => {
      openList = ok
    })
    let refetching: Promise<void> = Promise.resolve()
    act(() => {
      refetching = view.result.current.refetch()
    })
    let answer: () => void = () => undefined
    h.state.updateGate = new Promise<void>((ok) => {
      answer = ok
    })
    h.state.updateError = { message: 'boom' }
    let writing: Promise<void> = Promise.resolve()
    act(() => {
      writing = view.result.current.updateStatus('A', 'completed')
      writing.catch(() => undefined)
    })
    await act(async () => {
      openList()
      await refetching
    })
    // Refetch-ul e de dinaintea scrierii: rândul rămâne pe patch-ul optimist.
    expect(byId(view, 'A')?.status).toBe('completed')

    await act(async () => {
      answer()
      await expect(writing).rejects.toThrow('boom')
    })
    expect(byId(view, 'A')?.status).toBe('confirmed')
  })

  it('USR14 refetch pornit după scriere, citit înaintea commit-ului ei → rândul se re-citește', async () => {
    const view = mount()
    await waitFor(() => expect(byId(view, 'A')).toBeDefined())
    let answer: () => void = () => undefined
    h.state.updateGate = new Promise<void>((ok) => {
      answer = ok
    })
    let writing: Promise<void> = Promise.resolve()
    act(() => {
      writing = view.result.current.updateStatus('A', 'completed')
    })
    expect(byId(view, 'A')?.status).toBe('completed')
    // Serverul încă nu a comis scrierea: lista o dă pe A `confirmed`.
    await act(async () => {
      await view.result.current.refetch()
    })
    expect(byId(view, 'A')?.status).toBe('confirmed')

    h.state.singleRow = row('A', 'completed', 't1', 'Masa 1')
    await act(async () => {
      answer()
      await writing
    })
    await waitFor(() => expect(byId(view, 'A')?.status).toBe('completed'))
    expect(byId(view, 'A')?.table?.name).toBe('Masa 1')
  })

  it('USR15 re-citire pornită în timpul unei scrieri, sosită după succesul ei → se reia', async () => {
    const view = mount()
    await waitFor(() => expect(byId(view, 'A')).toBeDefined())
    const handler = h.state.handler
    if (!handler) throw new Error('canalul nu are handler')
    const singleReads = () =>
      h.state.queries.filter((q: Call[]) => q.some((c: Call) => c.method === 'maybeSingle')).length

    let answer: () => void = () => undefined
    h.state.updateGate = new Promise<void>((ok) => {
      answer = ok
    })
    let writing: Promise<void> = Promise.resolve()
    act(() => {
      writing = view.result.current.updateStatus('A', 'completed')
    })
    // Re-citirea vede rândul de DINAINTEA commit-ului și întârzie.
    let open: () => void = () => undefined
    h.state.singleGate = new Promise<void>((ok) => {
      open = ok
    })
    h.state.singleRow = row('A', 'confirmed', 't1', 'Masa 1')
    act(() => handler({ eventType: 'INSERT', new: { id: 'A' }, old: {} }))
    expect(singleReads()).toBe(1)
    await act(async () => {
      answer()
      await writing
    })
    expect(byId(view, 'A')?.status).toBe('completed')

    h.state.singleGate = null
    h.state.singleRow = row('A', 'completed', 't1', 'Masa 1')
    await act(async () => {
      open()
    })
    await waitFor(() => expect(singleReads()).toBe(2))
    expect(byId(view, 'A')?.status).toBe('completed')
  })

  it('USR16 re-citirea mai veche decât un refetch aplicat e aruncată', async () => {
    const view = mount()
    await waitFor(() => expect(byId(view, 'A')).toBeDefined())
    const handler = h.state.handler
    if (!handler) throw new Error('canalul nu are handler')
    const singleReads = () =>
      h.state.queries.filter((q: Call[]) => q.some((c: Call) => c.method === 'maybeSingle')).length

    const gate: { p: Promise<void>; open: () => void } = { p: Promise.resolve(), open: () => undefined }
    gate.p = new Promise<void>((ok) => {
      gate.open = ok
    })
    h.state.singleGate = gate.p
    h.state.singleRow = row('A', 'confirmed', 't1', 'Masa 1')
    act(() => handler({ eventType: 'INSERT', new: { id: 'A' }, old: {} }))
    // Refetch-ul pornește după ea și se aplică întâi.
    h.state.listRows = [row('A', 'no_show', 't1', 'Masa 1'), row('B', 'confirmed', 't3', 'Masa 3')]
    await act(async () => {
      await view.result.current.refetch()
    })
    expect(byId(view, 'A')?.status).toBe('no_show')
    await act(async () => {
      gate.open()
      await gate.p
    })
    expect(byId(view, 'A')?.status).toBe('no_show')
    expect(singleReads()).toBe(1)
  })

  it('USR17 așezare refuzată după un eveniment pe aceeași masă → numele mesei se re-citește', async () => {
    const view = mount()
    await waitFor(() => expect(byId(view, 'A')).toBeDefined())
    const handler = h.state.handler
    if (!handler) throw new Error('canalul nu are handler')
    const singleReads = () =>
      h.state.queries.filter((q: Call[]) => q.some((c: Call) => c.method === 'maybeSingle')).length

    let reject: (e: unknown) => void = () => undefined
    h.seatRpc.mockImplementation(
      () =>
        new Promise<void>((_res, rej) => {
          reject = rej
        }),
    )
    let seating: Promise<void> = Promise.resolve()
    act(() => {
      seating = view.result.current.seat('A', 't2')
    })
    // Un coleg a mutat-o pe aceeași masă și a închis-o: merge in-place, fără join.
    act(() =>
      handler({ eventType: 'UPDATE', new: { id: 'A', status: 'no_show', table_id: 't2' }, old: {} }),
    )
    expect(byId(view, 'A')?.status).toBe('no_show')
    expect(byId(view, 'A')?.table).toBeNull()

    h.state.holdLists = true
    h.state.singleRow = row('A', 'no_show', 't2', 'Masa 2')
    await act(async () => {
      reject(new Error('reservation_not_seatable'))
      await expect(seating).rejects.toThrow('reservation_not_seatable')
    })
    await waitFor(() => expect(byId(view, 'A')?.table?.name).toBe('Masa 2'))
    expect(byId(view, 'A')?.status).toBe('no_show')
    expect(byId(view, 'A')?.table_id).toBe('t2')
    expect(singleReads()).toBe(1)
  })

  it('USR18 scrierea încheiată după Azi → Mâine → Azi nu scoate rezervarea din listă', async () => {
    const tomorrow: DateRange = { from: '2026-10-02T00:00:00.000Z', to: '2026-10-02T23:59:59.999Z' }
    const view = renderHook(({ range }: { range: DateRange }) => useReservations('rest-1', range), {
      initialProps: { range: DAY },
    })
    const find = (id: string) => view.result.current.reservations.find((r) => r.id === id)
    await waitFor(() => expect(find('A')).toBeDefined())
    let answer: () => void = () => undefined
    h.state.updateGate = new Promise<void>((ok) => {
      answer = ok
    })
    let writing: Promise<void> = Promise.resolve()
    act(() => {
      writing = view.result.current.updateStatus('A', 'completed')
    })
    const today = h.state.listRows
    let openTomorrow: () => void = () => undefined
    h.state.listGate = new Promise<void>((ok) => {
      openTomorrow = ok
    })
    h.state.listRows = []
    view.rerender({ range: tomorrow })
    // Ecoul realtime sosește înaintea listei de mâine: rândul e „atins”, deci
    // lista aplicată nu mai cere re-citirea lui la încheierea scrierii.
    const handler = h.state.handler
    if (!handler) throw new Error('canalul nu are handler')
    act(() =>
      handler({ eventType: 'UPDATE', new: { id: 'A', status: 'completed', table_id: 't1' }, old: {} }),
    )
    await act(async () => {
      openTomorrow()
    })
    await waitFor(() => expect(view.result.current.reservations).toHaveLength(0))

    // Înapoi pe azi; scrierea se încheie cât lista e pe drum.
    let open: () => void = () => undefined
    h.state.listGate = new Promise<void>((ok) => {
      open = ok
    })
    h.state.listRows = today
    view.rerender({ range: DAY })
    h.state.singleRow = row('A', 'completed', 't1', 'Masa 1')
    await act(async () => {
      answer()
      await writing
    })
    await act(async () => {
      open()
    })
    await waitFor(() => expect(find('B')).toBeDefined())
    await waitFor(() => expect(find('A')?.status).toBe('completed'))
  })

  it('USR19 comutarea restaurantului golește lista celui vechi până sosește cea nouă', async () => {
    const view = renderHook(({ rid }: { rid: string }) => useReservations(rid, DAY), {
      initialProps: { rid: 'rest-1' },
    })
    await waitFor(() => expect(view.result.current.reservations).toHaveLength(2))
    h.seatRpc.mockImplementation(() => new Promise<void>(() => undefined))
    act(() => {
      void view.result.current.seat('A', 't2')
    })
    let open: () => void = () => undefined
    h.state.listGate = new Promise<void>((ok) => {
      open = ok
    })
    view.rerender({ rid: 'rest-2' })
    expect(view.result.current.reservations).toHaveLength(0)

    view.rerender({ rid: 'rest-1' })
    await act(async () => {
      open()
    })
    await waitFor(() => expect(view.result.current.reservations).toHaveLength(2))
    const a = view.result.current.reservations.find((r) => r.id === 'A')
    expect(a?.status).toBe('confirmed')
    expect(a?.table?.name).toBe('Masa 1')
  })

  it('USR20 re-citire eșuată cu o scriere în zbor → rândul se re-citește după ea', async () => {
    const view = mount()
    await waitFor(() => expect(byId(view, 'A')).toBeDefined())
    const handler = h.state.handler
    if (!handler) throw new Error('canalul nu are handler')
    let answer: () => void = () => undefined
    h.state.updateGate = new Promise<void>((ok) => {
      answer = ok
    })
    let writing: Promise<void> = Promise.resolve()
    act(() => {
      writing = view.result.current.updateStatus('A', 'completed')
    })
    // Un coleg a mutat masa; re-citirea pică, iar refetch-ul de rezervă întârzie.
    let open: () => void = () => undefined
    h.state.listGate = new Promise<void>((ok) => {
      open = ok
    })
    h.state.singleError = { message: 'net' }
    h.state.listRows = [row('A', 'confirmed', 't9', 'Masa 9'), row('B', 'confirmed', 't3', 'Masa 3')]
    const before = listQueryCount()
    act(() =>
      handler({ eventType: 'UPDATE', new: { id: 'A', status: 'confirmed', table_id: 't9' }, old: {} }),
    )
    await waitFor(() => expect(listQueryCount()).toBe(before + 1))

    h.state.singleError = null
    h.state.singleRow = row('A', 'completed', 't9', 'Masa 9')
    await act(async () => {
      answer()
      await writing
    })
    await act(async () => {
      open()
    })
    await waitFor(() => expect(byId(view, 'A')?.table?.name).toBe('Masa 9'))
    expect(byId(view, 'A')?.status).toBe('completed')
  })

  it('USR10 toate scrierile listei trec prin commitReservations', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/hooks/useReservations.ts'), 'utf8')
    const code = src
      .split('\n')
      .filter((l) => !l.trim().startsWith('//') && !l.trim().startsWith('*'))
      .join('\n')
    const calls = code.match(/\bsetReservations\(/g) ?? []
    expect(calls).toHaveLength(1)
    // Control pozitiv: singurul apel e în corpul lui `commitReservations`.
    const body = code.slice(code.indexOf('const commitReservations'), code.indexOf('const fetchReservations'))
    expect(body).toMatch(/\bsetReservations\(value\)/)
  })
})

describe('useSeatConflictRows', () => {
  it('USR4 interogarea caută suprapunerea cu fereastra, nu ziua de start', async () => {
    const overnight = {
      ...row('Y', 'confirmed', 't9', 'Masa 9'),
      starts_at: '2026-09-30T23:30:00.000Z',
      ends_at: '2026-10-01T01:00:00.000Z',
    }
    h.state.overlapRows = [overnight]
    const { result } = renderHook(() => useSeatConflictRows('rest-1', DAY, 1))
    await waitFor(() => expect(result.current.map((r) => r.id)).toEqual(['Y']))

    const q = h.state.queries.find((c: Call[]) => c.some((x: Call) => x.method === 'gt'))
    expect(q).toBeDefined()
    const args = (m: string) => q?.filter((c: Call) => c.method === m).map((c: Call) => c.args)
    expect(args('lt')).toEqual([['starts_at', DAY.to]])
    expect(args('gt')).toEqual([['ends_at', DAY.from]])
    expect(args('gte')).toEqual([])
    expect(args('not')).toEqual([
      ['table_id', 'is', null],
      ['status', 'in', '(cancelled,no_show,expired)'],
    ])

    // Control pozitiv: fără fereastră nu pleacă nicio interogare.
    h.state.queries = []
    const none = renderHook(() => useSeatConflictRows('rest-1', null, 1))
    await waitFor(() => expect(none.result.current).toEqual([]))
    expect(h.state.queries).toHaveLength(0)
  })
})

// Ziua de 20 iulie 2026 la București (EEST, UTC+3), ca din `zonedDayRange`.
const NIGHT_DAY: DateRange = { from: '2026-07-19T21:00:00.000Z', to: '2026-07-20T20:59:59.999Z' }
const MIDNIGHT = '2026-07-19T21:00:00+00:00'

function nightRow(id: string, startsAt: string, tableId: string | null, tableName: string | null) {
  return { ...row(id, 'confirmed', tableId, tableName), starts_at: startsAt, ends_at: '2026-07-19T23:00:00+00:00' }
}

describe('useReservations — granița de zi pe instante, nu pe șiruri', () => {
  it('USR5 rezervarea de la 00:00 rămâne în listă după așezare; cea de dinaintea zilei iese', async () => {
    h.state.listRows = [nightRow('M', MIDNIGHT, 't1', 'Masa 1'), nightRow('P', '2026-07-19T22:00:00+00:00', 't3', 'Masa 3')]
    const view = renderHook(() => useReservations('rest-1', NIGHT_DAY))
    await waitFor(() => expect(byId(view, 'M')).toBeDefined())
    // Premisa defectului: lexicografic, startul e ÎNAINTEA lui `from`.
    expect(MIDNIGHT < NIGHT_DAY.from).toBe(true)

    h.seatRpc.mockResolvedValue(undefined)
    h.state.singleRow = { ...nightRow('M', MIDNIGHT, 't2', 'Masa 2'), status: 'seated' }
    await act(async () => {
      await view.result.current.seat('M', 't2')
    })
    expect(byId(view, 'M')?.status).toBe('seated')
    expect(byId(view, 'M')?.table?.name).toBe('Masa 2')

    // Control pozitiv: re-citirea întoarce un start mutat în ziua de ieri → iese.
    h.state.singleRow = { ...nightRow('P', '2026-07-19T20:30:00+00:00', 't4', 'Masa 4'), status: 'seated' }
    await act(async () => {
      await view.result.current.seat('P', 't4')
    })
    expect(byId(view, 'P')).toBeUndefined()
    expect(byId(view, 'M')).toBeDefined()
  })

  it('USR6 calea realtime: INSERT la 00:00 intră și e sortat; 23:30 ieri nu intră', async () => {
    h.state.listRows = [nightRow('L', '2026-07-20T08:00:00+00:00', null, null)]
    const view = renderHook(() => useReservations('rest-1', NIGHT_DAY))
    await waitFor(() => expect(byId(view, 'L')).toBeDefined())
    const handler = h.state.handler
    if (!handler) throw new Error('canalul nu are handler')

    h.state.singleRow = nightRow('M', MIDNIGHT, null, null)
    act(() => handler({ eventType: 'INSERT', new: { id: 'M' }, old: {} }))
    await waitFor(() => expect(view.result.current.reservations.map((r) => r.id)).toEqual(['M', 'L']))

    // Control pozitiv: în afara zilei → nu intră.
    h.state.singleRow = nightRow('Y', '2026-07-19T20:30:00+00:00', null, null)
    act(() => handler({ eventType: 'INSERT', new: { id: 'Y' }, old: {} }))
    await waitFor(() => expect(h.state.queries.filter((q: Call[]) => q.some((c: Call) => c.method === 'maybeSingle'))).toHaveLength(2))
    // lasă re-citirea să se așeze (timerele sunt reale în acest fișier)
    await act(async () => {
      await new Promise((ok) => setTimeout(ok, 0))
    })
    expect(view.result.current.reservations.map((r) => r.id)).toEqual(['M', 'L'])
  })
})
