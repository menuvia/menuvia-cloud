// Bucătăria NU anulează (mig 342: decizia fondatorului), dar vede CINE a
// anulat — altfel cardul îi dispare de sub mâini fără explicație.
// Prefixul KR — verificat cu grep, nefolosit.
//   KR1  bucătarul: „Anulate recent” cu numele ospătarului și motivul, citit
//        pentru restaurantul activ; niciun buton „Anulează” pe carduri.
//        Mutația care pică: panoul scos din KitchenPage, sau `onCancel` dat
//        bucătarului.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'

const h = vi.hoisted(() => ({
  useOrders: vi.fn(),
  useCtx: vi.fn(),
  usePush: vi.fn(),
  useAudio: vi.fn(),
  getOrderPayments: vi.fn(),
  voidPaymentsAndCancel: vi.fn(),
  fetchRecent: vi.fn(),
}))
vi.mock('../../lib/cancellations', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/cancellations')>()
  return { ...actual, fetchRecentCancellations: h.fetchRecent }
})
vi.mock('../../contexts/RestaurantContext', () => ({ useRestaurantCtx: h.useCtx }))
vi.mock('../../hooks/useOrders', () => ({ useOrders: h.useOrders }))
vi.mock('../../hooks/usePushNotifications', () => ({ usePushNotifications: h.usePush }))
vi.mock('../../hooks/useAudioUnlock', () => ({ useAudioUnlock: h.useAudio }))
vi.mock('../../lib/utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/utils')>()
  return { ...actual, playSound: vi.fn() }
})
vi.mock('../../lib/orders', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/orders')>()
  return {
    ...actual,
    getOrderPayments: h.getOrderPayments,
    voidPaymentsAndCancel: h.voidPaymentsAndCancel,
  }
})

import KitchenPage from '../../pages/KitchenPage'
import type { Order, OrderStatus } from '../../lib/orders'
import { makeOrder, makeTable } from './fixtures'


function board(): Order[] {
  return [
    makeOrder({ id: 'A', status: 'new', table: makeTable({ name: 'TA' }) }),
    makeOrder({ id: 'B', status: 'confirmed', table: makeTable({ name: 'TB' }) }),
    makeOrder({ id: 'C', status: 'preparing', table: makeTable({ name: 'TC' }) }),
    makeOrder({ id: 'D', status: 'ready', table: makeTable({ name: 'TD' }) }),
  ]
}

function setup(role: 'owner' | 'manager' | 'kitchen', advance = vi.fn().mockResolvedValue(true)) {
  const orders = board()
  h.useCtx.mockReturnValue({
    activeId: 'r1',
    activeName: 'Bistro',
    activeRole: role,
    memberships: [],
    setActive: vi.fn(),
    loading: false,
  })
  h.useOrders.mockReturnValue({
    orders,
    loading: false,
    error: null,
    snapshotFor: 'r1',
    truncated: false,
    connectionStatus: 'connected',
    advance,
    byStatus: (statuses: OrderStatus[]) => orders.filter((o) => statuses.includes(o.status)),
    pendingIds: new Set<string>(),
    actionErrors: {},
    dismissActionError: vi.fn(),
  })
  render(<KitchenPage />)
  return { advance }
}

beforeEach(() => {
  h.getOrderPayments.mockReset()
  h.voidPaymentsAndCancel.mockReset()
  h.usePush.mockReturnValue({
    supported: false,
    permission: 'unsupported',
    subscribed: false,
    loading: false,
    subscribe: vi.fn(),
    unsubscribe: vi.fn(),
  })
  h.useAudio.mockReturnValue({ locked: false, unlock: vi.fn() })
})

describe('Bucătăria — cine a anulat (mig 342)', () => {
  it('KR1 bucătarul vede cine a anulat, fără să poată anula', async () => {
    h.fetchRecent.mockResolvedValue([
      {
        order_id: '00000000-0000-4000-8000-0000000000b7',
        table_name: '5',
        source: 'waiter',
        total: 40,
        cancelled_at: '2026-12-09T10:00:00Z',
        cancel_reason: 'clientul a plecat',
        cancelled_by: 'u-w',
        cancelled_by_name: 'Ion',
      },
    ])
    setup('kitchen')
    fireEvent.click(await screen.findByRole('button', { name: /anulate recent · 1/i }))
    expect(screen.getByTestId('recent-cancel-by')).toHaveTextContent('Anulată de Ion · clientul a plecat')
    expect(h.fetchRecent).toHaveBeenCalledWith('r1')
    expect(screen.queryByRole('button', { name: 'Anulează' })).toBeNull()
  })
})
