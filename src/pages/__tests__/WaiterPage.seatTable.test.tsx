// Ospătarul alege / schimbă masa la „Așezat” (mig 343, decizie de fondator).
// Hook-urile de date sunt mock-uite ca în WaiterPage.serviceOrder.test.tsx;
// ceasul e fixat la 2026-07-20T15:00Z = 18:00 la București.
//   WST1 selectorul oferă ORICE masă liberă: ospătarul mută rezervarea de pe
//        masa pre-alocată pe alta → `seat('A', 't3')`. Masa ocupată de o
//        rezervare așezată pe același interval apare dezactivată, cu „ocupată”,
//        iar „Așezat” nu pleacă pe ea. Control: fără suprapunere (B mutată la
//        altă oră) masa e liberă și butonul activ.
//        [PICĂ: `takenTables` necalculat / opțiunea neblocată]
//   WST2 refuzul serverului `table_unavailable` → toast-ul ospătarului, nu
//        textul brut al serverului. [PICĂ: `hints` scos din describeStaffError]
//   WST3 un grup deja așezat FĂRĂ masă (walk-in „fără masă”, mig 344) are, sub
//        „Toate”, selectorul existent și „Alocă masa” → `seat('W', 't3')`; fără
//        „Așezat” și fără „No-show”, cu „Finalizează” rămas. Masa ocupată e
//        dezactivată și pentru el. Control: grupul așezat LA o masă nu are
//        selector. [PICĂ: selectorul doar pe nesosite; `takenTables` calculat
//        doar pe nesosite (masa ocupată ar apărea liberă)]
//   WST4 bază fără mig 344: refuzul `reservation_not_seatable` pe un astfel de
//        grup are mesajul lui, iar selectorul rămâne; pe o rezervare nesosită
//        mesajul de dinainte. [PICĂ: același text pe ambele]
//   WST5 grupul așezat fără masă cu intervalul ÎNCHEIAT nu mai primește
//        selector, ci indicația „Finalizeaz-o și adaugă clientul din nou”;
//        „Finalizează” rămâne. Dacă intervalul se încheie între randare și tap,
//        refuzul `reservation_ended` arată același text.
//        [PICĂ: `isAssignmentOver` scos din card; hint-ul scos din toast]
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import type { Order, WaiterCall } from '../../lib/orders'
import type { Reservation, ReservationStatus } from '../../hooks/useReservations'

const h = vi.hoisted(() => ({
  useAuth: vi.fn(),
  useRestaurantCtx: vi.fn(),
  useOrders: vi.fn(),
  useFeatures: vi.fn(),
  useBridgeConnected: vi.fn(),
  useReservations: vi.fn(),
  useRestaurantModules: vi.fn(),
  useOfflineOrderQueue: vi.fn(),
  useAudioUnlock: vi.fn(),
  resolve: vi.fn<(id: string) => Promise<void>>(),
  confirm: vi.fn<(opts: { title: string; destructive?: boolean }) => Promise<boolean>>(),
  calls: [] as WaiterCall[],
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), dismiss: vi.fn() },
}))

vi.mock('../../contexts/AuthContext', () => ({ useAuth: h.useAuth }))
vi.mock('../../contexts/RestaurantContext', () => ({ useRestaurantCtx: h.useRestaurantCtx }))
vi.mock('../../hooks/useOrders', () => ({ useOrders: h.useOrders }))
vi.mock('../../hooks/useFeatures', () => ({ useFeatures: h.useFeatures }))
vi.mock('../../hooks/useBridgeConnected', () => ({ useBridgeConnected: h.useBridgeConnected }))
// `useSeatConflictRows` (harta de conflicte peste miezul nopții): fără rânduri
// suplimentare, aceeași referință la fiecare randare.
vi.mock('../../hooks/useReservations', () => {
  const none: never[] = []
  return { useReservations: h.useReservations, useSeatConflictRows: () => none }
})
vi.mock('../../hooks/useRestaurantModules', () => ({ useRestaurantModules: h.useRestaurantModules }))
vi.mock('../../hooks/useOfflineOrderQueue', () => ({ useOfflineOrderQueue: h.useOfflineOrderQueue }))
vi.mock('../../hooks/useAudioUnlock', () => ({ useAudioUnlock: h.useAudioUnlock }))
vi.mock('../../components/ui/useToast', () => ({ useToast: () => h.toast }))
vi.mock('../../components/ui/confirm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../components/ui/confirm')>()),
  confirm: (opts: { title: string; destructive?: boolean }) => h.confirm(opts),
}))

// PostgREST: DOUĂ mese active (t3, t7); harta sălii și alocările — goale.
vi.mock('../../lib/supabase', () => {
  const TABLES = [
    { id: 't3', name: '3', seats: 4 },
    { id: 't7', name: '7', seats: 2 },
  ]
  function chain(rows: unknown[]): Record<string, unknown> {
    const c: Record<string, unknown> = {}
    for (const k of ['select', 'eq', 'order', 'in', 'limit']) c[k] = () => c
    c.maybeSingle = () => Promise.resolve({ data: null, error: null })
    c.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) =>
      Promise.resolve({ data: rows, error: null }).then(ok, ko)
    return c
  }
  return {
    supabase: {
      from: (t: string) => chain(t === 'tables' ? TABLES : []),
      rpc: () => Promise.resolve({ data: null, error: null }),
    },
  }
})

vi.mock('../../lib/orders', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/orders')>()
  return {
    ...actual,
    fetchWaiterCalls: () => Promise.resolve(h.calls),
    subscribeToWaiterCalls: () => ({ unsubscribe: () => {} }),
    resolveWaiterCall: (id: string) => h.resolve(id),
  }
})

import WaiterPage from '../WaiterPage'
import { featuresFor } from '../../lib/__tests__/planSurfaceFixtures'

const NOW = Date.parse('2026-07-20T15:00:00Z') // 18:00 la București
const at = (min: number): string => new Date(NOW + min * 60_000).toISOString()

function resv(id: string, status: ReservationStatus, startsAt: string, extra: Partial<Reservation> = {}): Reservation {
  return {
    id,
    restaurant_id: 'r1',
    table_id: null,
    customer_name: `Client ${id}`,
    customer_phone: '+40722000000',
    customer_email: null,
    party_size: 2,
    special_requests: null,
    starts_at: startsAt,
    ends_at: startsAt,
    status,
    source: 'phone',
    reminder_sent_at: null,
    confirmation_code: id,
    requested_zone: null,
    created_at: '2026-07-20T09:00:00Z',
    updated_at: '2026-07-20T09:00:00Z',
    table: null,
    ...extra,
  }
}

function setOrders(orders: Order[], advance = vi.fn().mockResolvedValue(true)) {
  h.useOrders.mockReturnValue({
    orders,
    loading: false,
    error: null,
    truncated: false,
    connectionStatus: 'connected',
    advance,
    byStatus: () => orders,
    pendingIds: new Set<string>(),
    actionErrors: {},
    dismissActionError: vi.fn(),
  })
  return advance
}

function setReservations(reservations: Reservation[]) {
  const updateStatus = vi.fn().mockResolvedValue(undefined)
  const seat = vi.fn().mockResolvedValue(undefined)
  h.useReservations.mockReturnValue({ reservations, updateStatus, seat })
  return { updateStatus, seat }
}

function modules(loyalty: boolean, loadError = false) {
  h.useRestaurantModules.mockReturnValue({
    isEnabled: (k: string) => k === 'loyalty' && loyalty,
    loadError,
    loading: false,
  })
}

const card = (container: HTMLElement, attr: string, id: string): HTMLElement => {
  const el = container.querySelector<HTMLElement>(`[${attr}="${id}"]`)
  if (el == null) throw new Error(`lipsește [${attr}="${id}"]`)
  return el
}
beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(NOW))
  h.calls = []
  h.resolve.mockResolvedValue(undefined)
  h.confirm.mockResolvedValue(true)
  h.useAuth.mockReturnValue({ user: { id: 'u1' } })
  h.useRestaurantCtx.mockReturnValue({
    activeId: 'r1',
    activeName: 'Bistro',
    activeRole: 'waiter',
    memberships: [],
    setActive: vi.fn(),
  })
  h.useFeatures.mockReturnValue({ features: featuresFor('pro'), loading: false, reload: vi.fn() })
  h.useBridgeConnected.mockReturnValue({ status: null, loading: false })
  modules(true)
  setReservations([])
  h.useOfflineOrderQueue.mockReturnValue({
    isOffline: false,
    pendingCount: 0,
    droppedReason: null,
    dismissDropped: vi.fn(),
    authRequired: false,
  })
  h.useAudioUnlock.mockReturnValue({ locked: false, unlock: vi.fn() })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})


function resvAt(id: string, status: ReservationStatus, fromMin: number, toMin: number, extra: Partial<Reservation> = {}) {
  return resv(id, status, at(fromMin), { ends_at: at(toMin), ...extra })
}

describe('WaiterPage — masa aleasă la „Așezat” (mig 343)', () => {
  it('WST1 mută pe o masă liberă; masa ocupată e dezactivată', async () => {
    setOrders([])
    const seatedOnT7 = resvAt('B', 'seated', -30, 90, {
      table_id: 't7',
      table: { id: 't7', name: '7', seats: 2, zone: null },
    })
    const { seat } = setReservations([resvAt('A', 'confirmed', 60, 180, { table_id: 't7' }), seatedOnT7])
    const { container } = render(<WaiterPage />)
    await screen.findByText(/Rezervări azi/)
    const a = card(container, 'data-reservation-id', 'A')
    const select = within(a).getByRole('combobox', { name: 'Masa pentru Client A' })
    const opt7 = await within(select).findByRole('option', { name: /^7 \(2\) · ocupată$/ })
    expect(opt7).toBeDisabled()
    expect(within(select).getByRole('option', { name: '3 (4)' })).not.toBeDisabled()
    // pre-alocarea pe t7 e acum ocupată → „Așezat” nu pleacă pe ea
    expect(within(a).getByRole('button', { name: 'Așezat' })).toBeDisabled()
    fireEvent.change(select, { target: { value: 't3' } })
    const seatBtn = within(a).getByRole('button', { name: 'Așezat' })
    expect(seatBtn).not.toBeDisabled()
    fireEvent.click(seatBtn)
    expect(seat).toHaveBeenCalledWith('A', 't3')
    expect(seat).toHaveBeenCalledTimes(1)
  })

  it('WST1 control: fără suprapunere, masa pre-alocată e liberă', async () => {
    setOrders([])
    const { seat } = setReservations([
      resvAt('A', 'confirmed', 60, 180, { table_id: 't7' }),
      resvAt('B', 'seated', -120, 60, { table_id: 't7' }), // se termină EXACT la început (`[)`)
    ])
    const { container } = render(<WaiterPage />)
    await screen.findByText(/Rezervări azi/)
    const a = card(container, 'data-reservation-id', 'A')
    const select = within(a).getByRole('combobox', { name: 'Masa pentru Client A' })
    expect(await within(select).findByRole('option', { name: '7 (2)' })).not.toBeDisabled()
    fireEvent.click(within(a).getByRole('button', { name: 'Așezat' }))
    expect(seat).toHaveBeenCalledWith('A', 't7')
  })

  it('WST2 refuzul table_unavailable → mesajul ospătarului', async () => {
    setOrders([])
    const { seat } = setReservations([resvAt('A', 'confirmed', 60, 180)])
    seat.mockRejectedValueOnce(
      Object.assign(new Error('Masa aleasă nu mai este disponibilă'), { hint: 'table_unavailable', code: 'P0001' }),
    )
    const { container } = render(<WaiterPage />)
    await screen.findByText(/Rezervări azi/)
    const a = card(container, 'data-reservation-id', 'A')
    const select = within(a).getByRole('combobox', { name: 'Masa pentru Client A' })
    await within(select).findByRole('option', { name: '3 (4)' })
    fireEvent.change(select, { target: { value: 't3' } })
    fireEvent.click(within(a).getByRole('button', { name: 'Așezat' }))
    await vi.waitFor(() =>
      expect(h.toast.error).toHaveBeenCalledWith(
        'Masa aleasă e ocupată de altă rezervare în același interval. Alege altă masă.',
      ),
    )
  })

  it('WST3 grupul așezat fără masă primește o masă', async () => {
    setOrders([])
    const { seat } = setReservations([
      resvAt('W', 'seated', -10, 80, { source: 'walk_in' }),
      resvAt('B', 'seated', -30, 90, {
        table_id: 't7',
        table: { id: 't7', name: '7', seats: 2, zone: null },
      }),
    ])
    const { container } = render(<WaiterPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Toate (2)' }))
    const w = card(container, 'data-reservation-id', 'W')
    const select = within(w).getByRole('combobox', { name: 'Masa pentru Client W' })
    expect(await within(select).findByRole('option', { name: /^7 \(2\) · ocupată$/ })).toBeDisabled()
    expect(within(w).queryByRole('button', { name: 'Așezat' })).toBeNull()
    expect(within(w).queryByRole('button', { name: 'No-show' })).toBeNull()
    expect(within(w).getByRole('button', { name: 'Finalizează' })).toBeInTheDocument()
    const assign = within(w).getByRole('button', { name: 'Alocă masa' })
    expect(assign).toBeDisabled()
    fireEvent.change(select, { target: { value: 't3' } })
    fireEvent.click(assign)
    expect(seat).toHaveBeenCalledTimes(1)
    expect(seat).toHaveBeenCalledWith('W', 't3')
    // control: grupul așezat LA o masă nu se mută de aici
    const b = card(container, 'data-reservation-id', 'B')
    expect(within(b).queryByRole('combobox')).toBeNull()
    expect(within(b).queryByRole('button', { name: 'Alocă masa' })).toBeNull()
  })

  it('WST4 reservation_not_seatable: mesaj propriu pentru grupul așezat fără masă', async () => {
    setOrders([])
    const refusal = Object.assign(new Error('Rezervarea nu mai poate fi marcată ca așezată'), {
      hint: 'reservation_not_seatable',
      code: 'P0001',
    })
    const { seat } = setReservations([resvAt('W', 'seated', -10, 80, { source: 'walk_in' })])
    seat.mockRejectedValue(refusal)
    const { container } = render(<WaiterPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Toate (1)' }))
    const w = card(container, 'data-reservation-id', 'W')
    const select = within(w).getByRole('combobox', { name: 'Masa pentru Client W' })
    await within(select).findByRole('option', { name: '3 (4)' })
    fireEvent.change(select, { target: { value: 't3' } })
    fireEvent.click(within(w).getByRole('button', { name: 'Alocă masa' }))
    await vi.waitFor(() =>
      expect(h.toast.error).toHaveBeenCalledWith(
        'Masa nu a putut fi alocată: grupul are deja o masă, rezervarea s-a încheiat sau serverul nu are ultima actualizare. Reîncarcă pagina.',
      ),
    )
    expect(within(w).getByRole('button', { name: 'Alocă masa' })).toBeInTheDocument()
  })

  const OVER =
    'Intervalul rezervării s-a încheiat, deci nu mai poate ține o masă. Finalizeaz-o și adaugă clientul din nou, cu masă.'

  it('WST5 intervalul încheiat: indicație în locul selectorului', async () => {
    setOrders([])
    setReservations([
      resvAt('W', 'seated', -120, 0, { source: 'walk_in' }),
      // control: același fel de grup, cu un minut rămas
      resvAt('V', 'seated', -89, 1, { source: 'walk_in' }),
    ])
    const { container } = render(<WaiterPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Toate (2)' }))
    const w = card(container, 'data-reservation-id', 'W')
    expect(within(w).getByText(OVER)).toBeInTheDocument()
    expect(within(w).queryByRole('combobox')).toBeNull()
    expect(within(w).queryByRole('button', { name: 'Alocă masa' })).toBeNull()
    expect(within(w).getByRole('button', { name: 'Finalizează' })).toBeInTheDocument()
    const v = card(container, 'data-reservation-id', 'V')
    expect(within(v).queryByText(OVER)).toBeNull()
    expect(within(v).getByRole('combobox', { name: 'Masa pentru Client V' })).toBeInTheDocument()
  })

  it('WST5 refuzul reservation_ended → același text', async () => {
    setOrders([])
    const { seat } = setReservations([resvAt('W', 'seated', -89, 1, { source: 'walk_in' })])
    seat.mockRejectedValue(
      Object.assign(new Error('Intervalul rezervării s-a încheiat'), {
        hint: 'reservation_ended',
        code: 'P0001',
      }),
    )
    const { container } = render(<WaiterPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Toate (1)' }))
    const w = card(container, 'data-reservation-id', 'W')
    const select = within(w).getByRole('combobox', { name: 'Masa pentru Client W' })
    await within(select).findByRole('option', { name: '3 (4)' })
    fireEvent.change(select, { target: { value: 't3' } })
    fireEvent.click(within(w).getByRole('button', { name: 'Alocă masa' }))
    await vi.waitFor(() => expect(h.toast.error).toHaveBeenCalledWith(OVER))
  })

  it('WST4 control: pe o rezervare nesosită rămâne mesajul de dinainte', async () => {
    setOrders([])
    const { seat } = setReservations([resvAt('A', 'confirmed', 60, 180, { table_id: 't3' })])
    seat.mockRejectedValue(
      Object.assign(new Error('Rezervarea nu mai poate fi marcată ca așezată'), {
        hint: 'reservation_not_seatable',
        code: 'P0001',
      }),
    )
    const { container } = render(<WaiterPage />)
    await screen.findByText(/Rezervări azi/)
    fireEvent.click(
      within(card(container, 'data-reservation-id', 'A')).getByRole('button', { name: 'Așezat' }),
    )
    await vi.waitFor(() =>
      expect(h.toast.error).toHaveBeenCalledWith(
        'Rezervarea nu mai poate fi marcată ca așezată (a fost anulată sau încheiată).',
      ),
    )
  })
})
