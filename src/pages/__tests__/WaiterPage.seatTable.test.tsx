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
})
