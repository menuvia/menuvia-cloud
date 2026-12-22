// Ospătarul ANULEAZĂ comenzi (decizie de fondator, mig 342), dar storno-ul
// plăților rămâne al proprietarului / managerului; toată lumea vede cine a
// anulat. Prefixul WC — verificat cu grep, nefolosit.
//   WC1  ospătarul: „Anulează” pe card → dialog → confirmarea cheamă `advance`
//        cu `cancelled` și motivul. Mutația care pică: `onCancel` dat doar
//        adminilor în WaiterPage.
//   WC2  ospătarul pe o comandă cu bani încasați: dialogul NU îi oferă storno-ul
//        (indicația „doar proprietarul sau managerul”), iar RPC-ul de storno nu
//        se cheamă. Mutația care pică: `onVoidAndCancel` legat pentru orice rol.
//   WC3  control pozitiv: managerul are storno-ul activ.
//   WC4  „Anulate recent” e pe pagina ospătarului, cu numele celui care a anulat.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import type { Order, OrderConfirmationPayload } from '../../lib/orders'

const h = vi.hoisted(() => ({
  USER: { id: 'u1' },
  useAuth: vi.fn(),
  useRestaurantCtx: vi.fn(),
  useOrders: vi.fn(),
  useFeatures: vi.fn(),
  useBridgeConnected: vi.fn(),
  useReservations: vi.fn(),
  useOfflineOrderQueue: vi.fn(),
  useAudioUnlock: vi.fn(),
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  },
  sent: { current: null as OrderConfirmationPayload | null },
  getOrderPayments: vi.fn(),
  voidPaymentsAndCancel: vi.fn(),
  fetchRecent: vi.fn(),
}))
vi.mock('../../lib/cancellations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/cancellations')>()
  return { ...actual, fetchRecentCancellations: h.fetchRecent }
})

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
vi.mock('../../hooks/useOfflineOrderQueue', () => ({
  useOfflineOrderQueue: h.useOfflineOrderQueue,
}))
vi.mock('../../hooks/useAudioUnlock', () => ({ useAudioUnlock: h.useAudioUnlock }))
vi.mock('../../components/ui/useToast', () => ({ useToast: () => h.toast }))

// PostgREST: mesele, harta sălii și alocările de mese — toate goale.
vi.mock('../../lib/supabase', () => {
  function chain(): Record<string, unknown> {
    const c: Record<string, unknown> = {}
    for (const k of ['select', 'eq', 'order', 'in', 'limit']) c[k] = () => c
    c.maybeSingle = () => Promise.resolve({ data: null, error: null })
    c.then = (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) =>
      Promise.resolve({ data: [], error: null }).then(ok, ko)
    return c
  }
  return {
    supabase: { from: () => chain(), rpc: () => Promise.resolve({ data: null, error: null }) },
  }
})

vi.mock('../../lib/orders', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/orders')>()
  return {
    ...actual,
    fetchWaiterCalls: () => Promise.resolve([]),
    subscribeToWaiterCalls: () => ({ unsubscribe: () => {} }),
    getOrderPayments: h.getOrderPayments,
    voidPaymentsAndCancel: h.voidPaymentsAndCancel,
  }
})

// „Comandă nouă" — înlocuită cu un buton care raportează confirmarea dată.
vi.mock('../../components/WaiterEntry', async () => {
  const { createElement } = await import('react')
  return {
    default: (props: { onOrderCreated: (c: OrderConfirmationPayload) => void }) =>
      createElement(
        'button',
        {
          onClick: () => {
            if (h.sent.current) props.onOrderCreated(h.sent.current)
          },
        },
        'trimite-test',
      ),
  }
})

import WaiterPage from '../WaiterPage'
import { makeOrder } from '../../components/__tests__/fixtures'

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

beforeEach(() => {
  vi.clearAllMocks()
  h.sent.current = null
  h.useAuth.mockReturnValue({ user: h.USER })
  h.useRestaurantCtx.mockReturnValue({
    activeId: 'r1',
    activeName: 'Bistro',
    activeRole: 'waiter',
    memberships: [],
    setActive: vi.fn(),
  })
  h.useFeatures.mockReturnValue({ features: null, loading: true, reload: vi.fn() })
  h.useBridgeConnected.mockReturnValue({ status: null, loading: false })
  h.useReservations.mockReturnValue({ reservations: [], updateStatus: vi.fn(), seat: vi.fn() })
  h.useOfflineOrderQueue.mockReturnValue({
    isOffline: false,
    pendingCount: 0,
    droppedReason: null,
    dismissDropped: vi.fn(),
    authRequired: false,
  })
  h.useAudioUnlock.mockReturnValue({ locked: false, unlock: vi.fn() })
  h.getOrderPayments.mockResolvedValue([])
  h.fetchRecent.mockResolvedValue([])
})

function asRole(role: 'waiter' | 'manager') {
  h.useRestaurantCtx.mockReturnValue({
    activeId: 'r1',
    activeName: 'Bistro',
    activeRole: role,
    memberships: [],
    setActive: vi.fn(),
  })
}

afterEach(() => {
  vi.restoreAllMocks()
})


describe('WaiterPage — anularea de către ospătar (mig 342)', () => {
  it('WC1 ospătarul anulează o comandă fără plăți', async () => {
    asRole('waiter')
    const advance = setOrders([makeOrder({ id: 'A', status: 'preparing' })])
    render(<WaiterPage />)
    fireEvent.click((await screen.findAllByRole('button', { name: 'Anulează' }))[0])
    const confirm = await screen.findByRole('button', { name: /^anulează comanda$/i })
    fireEvent.change(screen.getByPlaceholderText(/clientul a anulat/i), { target: { value: 'a plecat' } })
    await waitFor(() => expect(confirm).toBeEnabled())
    fireEvent.click(confirm)
    await waitFor(() =>
      expect(advance).toHaveBeenCalledWith(
        'A',
        'preparing',
        { status: 'cancelled', cancel_reason: 'a plecat' },
        { throwOnError: true },
      ),
    )
  })

  it('WC2 ospătarul pe bani încasați: fără storno, cu indicație', async () => {
    asRole('waiter')
    setOrders([makeOrder({ id: 'A', status: 'served', total: 100 })])
    h.getOrderPayments.mockResolvedValue([{ id: 'p1', amount: 60, method: 'cash', created_at: '2026-12-09T10:00:00Z' }])
    render(<WaiterPage />)
    fireEvent.click((await screen.findAllByRole('button', { name: 'Anulează' }))[0])
    expect(await screen.findByTestId('cancel-void-admin-only')).toBeInTheDocument()
    fireEvent.change(screen.getByPlaceholderText(/clientul a anulat/i), { target: { value: 'returnat' } })
    const storno = screen.getByRole('button', { name: /stornează plățile și anulează/i })
    expect(storno).toBeDisabled()
    fireEvent.click(storno)
    expect(h.voidPaymentsAndCancel).not.toHaveBeenCalled()
  })

  it('WC3 control: managerul are storno-ul activ', async () => {
    asRole('manager')
    setOrders([makeOrder({ id: 'A', status: 'served', total: 100 })])
    h.getOrderPayments.mockResolvedValue([{ id: 'p1', amount: 60, method: 'cash', created_at: '2026-12-09T10:00:00Z' }])
    h.voidPaymentsAndCancel.mockResolvedValue({ voided_count: 1 })
    render(<WaiterPage />)
    fireEvent.click((await screen.findAllByRole('button', { name: 'Anulează' }))[0])
    await screen.findByRole('button', { name: /stornează plățile și anulează/i })
    expect(screen.queryByTestId('cancel-void-admin-only')).toBeNull()
    fireEvent.change(screen.getByPlaceholderText(/clientul a anulat/i), { target: { value: 'returnat' } })
    const storno = screen.getByRole('button', { name: /stornează plățile și anulează/i })
    await waitFor(() => expect(storno).toBeEnabled())
    fireEvent.click(storno)
    await waitFor(() => expect(h.voidPaymentsAndCancel).toHaveBeenCalledWith('A', 'returnat'))
  })

  it('WC4 „Anulate recent” arată cine a anulat', async () => {
    asRole('waiter')
    setOrders([])
    h.fetchRecent.mockResolvedValue([
      {
        order_id: '00000000-0000-4000-8000-0000000000a1',
        table_name: '2',
        source: 'waiter',
        total: 30,
        cancelled_at: '2026-12-09T10:00:00Z',
        cancel_reason: 'greșeală',
        cancelled_by: 'u2',
        cancelled_by_name: 'Ana',
      },
    ])
    render(<WaiterPage />)
    fireEvent.click(await screen.findByRole('button', { name: /anulate recent · 1/i }))
    expect(screen.getByTestId('recent-cancel-by')).toHaveTextContent('Anulată de Ana · greșeală')
    expect(h.fetchRecent).toHaveBeenCalledWith('r1')
  })
})
