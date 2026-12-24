// Ospătarul adaugă o rezervare la telefon / un walk-in (lotul C2e, mig 340).
//   WSR1  modulul `reservations` pornit, ZERO rezervări azi: secțiunea apare
//         („Rezervări azi”) cu „Walk-in” și „Rezervare la telefon”; „Walk-in”
//         deschide formularul (dialogul leneș). Mutația care pică: secțiunea
//         rămasă condiționată doar de `activeReservations.length > 0`.
//   WSR2  modulul oprit și zero rezervări: nimic (comportamentul de dinainte).
//   WSR3  o rezervare fără telefon (santinela '—') arată „fără telefon” și NU
//         e link `tel:`; control pozitiv: telefonul real rămâne link.
//   WSR4  citirea modulelor EȘUATĂ ≠ modul oprit: apare un mesaj cu
//         „Reîncearcă”, iar apăsarea cheamă `reload` al hook-ului. CONTROL
//         POZITIV în WSR2: un `enabled=false` citit cu succes NU arată mesajul.
//         [PICĂ: `loadError` ignorat — butoanele dispar tăcut]
//   WSR5  vizita fondatorului (fără membership real): rezervările se văd, dar
//         fără adăugare, selector, „Așezat”, „No-show”, „Alocă masa” sau
//         „Finalizează”, cu o singură linie care o spune. Control: managerul
//         real ȘI vizita cu rol necunoscut (`partner`, eroare de `my_role`) au
//         toate butoanele — acolo decide serverul.
//         [PICĂ: `readOnly` ignorat; `isFounderVisit` doar pe `founderViewId`]
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import type { Reservation } from '../../hooks/useReservations'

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
  modules: { reservations: false, loadError: false },
  reloadModules: vi.fn(),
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
vi.mock('../../hooks/useOfflineOrderQueue', () => ({
  useOfflineOrderQueue: h.useOfflineOrderQueue,
}))
vi.mock('../../hooks/useAudioUnlock', () => ({ useAudioUnlock: h.useAudioUnlock }))
vi.mock('../../hooks/useRestaurantModules', () => ({
  useRestaurantModules: () => ({
    isEnabled: (k: string) => k === 'reservations' && h.modules.reservations,
    loadError: h.modules.loadError,
    reload: h.reloadModules,
  }),
}))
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
  }
})

import WaiterPage from '../WaiterPage'

function resv(over: Partial<Reservation>): Reservation {
  return {
    id: 'x',
    restaurant_id: 'r1',
    table_id: null,
    customer_name: 'Ana',
    customer_phone: '—',
    customer_email: null,
    party_size: 2,
    special_requests: null,
    starts_at: new Date().toISOString(),
    ends_at: new Date(Date.now() + 5_400_000).toISOString(),
    status: 'confirmed',
    source: 'phone',
    reminder_sent_at: null,
    confirmation_code: 'C0DE',
    requested_zone: null,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    table: null,
    ...over,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  h.modules.reservations = false
  h.modules.loadError = false
  h.reloadModules.mockResolvedValue(undefined)
  h.useAuth.mockReturnValue({ user: h.USER })
  h.useRestaurantCtx.mockReturnValue({
    activeId: 'r1',
    activeName: 'Bistro',
    activeRole: 'waiter',
    memberships: [],
    setActive: vi.fn(),
  })
  h.useOrders.mockReturnValue({
    orders: [],
    loading: false,
    error: null,
    truncated: false,
    connectionStatus: 'connected',
    advance: vi.fn(),
    byStatus: () => [],
    pendingIds: new Set<string>(),
    actionErrors: {},
    dismissActionError: vi.fn(),
  })
  h.useFeatures.mockReturnValue({ features: null, loading: true, reload: vi.fn() })
  h.useBridgeConnected.mockReturnValue({ status: null, loading: false })
  h.useReservations.mockReturnValue({ reservations: [], updateStatus: vi.fn(), seat: vi.fn(), refetch: vi.fn() })
  h.useOfflineOrderQueue.mockReturnValue({
    isOffline: false,
    pendingCount: 0,
    droppedReason: null,
    dismissDropped: vi.fn(),
    authRequired: false,
  })
  h.useAudioUnlock.mockReturnValue({ locked: false, unlock: vi.fn() })
})

describe('WaiterPage — rezervare la telefon / walk-in', () => {
  it('WSR1 modul pornit, zero rezervări: butoanele apar și deschid formularul', async () => {
    h.modules.reservations = true
    render(<WaiterPage />)
    expect(await screen.findByText('Rezervări azi')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Rezervare la telefon' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Walk-in' }))
    expect(await screen.findByRole('dialog', { name: 'Walk-in — clienți fără rezervare' })).toBeInTheDocument()
  })

  it('WSR2 modul oprit, zero rezervări: secțiunea lipsește', async () => {
    render(<WaiterPage />)
    await screen.findAllByRole('button')
    expect(screen.queryByRole('button', { name: 'Walk-in' })).toBeNull()
    expect(screen.queryByText('Rezervări azi')).toBeNull()
    expect(screen.queryByText(/modulul de rezervări/)).toBeNull()
  })

  it('WSR3 fără telefon: text, nu link tel:', async () => {
    h.useReservations.mockReturnValue({
      reservations: [resv({ id: 'a' }), resv({ id: 'b', customer_name: 'Ion', customer_phone: '+40722111222' })],
      updateStatus: vi.fn(),
      seat: vi.fn(),
      refetch: vi.fn(),
    })
    const { container } = render(<WaiterPage />)
    expect(await screen.findByText(/fără telefon/)).toBeInTheDocument()
    const links = [...container.querySelectorAll('a[href^="tel:"]')].map((a) => a.getAttribute('href'))
    expect(links).toEqual(['tel:+40722111222'])
  })

  it('WSR4 citirea modulelor eșuată: mesaj + Reîncearcă', async () => {
    h.modules.loadError = true
    render(<WaiterPage />)
    const msg = await screen.findByText(/Nu am putut verifica dacă modulul de rezervări e activ/)
    const box = msg.parentElement!
    expect(box).toHaveAttribute('role', 'alert')
    const retry = [...box.querySelectorAll('button')].find((b) => (b.textContent ?? '').includes('Reîncearcă'))
    expect(retry).toBeDefined()
    fireEvent.click(retry!)
    expect(h.reloadModules).toHaveBeenCalledTimes(1)
  })

  const READ_ONLY = 'În modul fondator, rezervările sunt doar pentru citire.'
  const WRITE_BUTTONS = ['Walk-in', 'Rezervare la telefon', 'Așezat', 'No-show', 'Alocă masa', 'Finalizează']

  async function renderVisit(ctx: { activeRole: string; founderViewId: string | null }) {
    h.modules.reservations = true
    h.useRestaurantCtx.mockReturnValue({
      activeId: 'r1',
      activeName: 'Bistro',
      memberships: [],
      setActive: vi.fn(),
      ...ctx,
    })
    h.useReservations.mockReturnValue({
      reservations: [
        resv({ id: 'a', customer_name: 'Ana' }),
        resv({ id: 'b', customer_name: 'Ion', status: 'seated' }),
      ],
      updateStatus: vi.fn(),
      seat: vi.fn(),
      refetch: vi.fn(),
    })
    const { container } = render(<WaiterPage />)
    fireEvent.click(await screen.findByRole('button', { name: 'Toate (2)' }))
    expect(screen.getByText('Ana')).toBeInTheDocument()
    expect(screen.getByText('Ion')).toBeInTheDocument()
    return container
  }

  it('WSR5 vizita fondatorului: rezervările sunt doar pentru citire', async () => {
    const container = await renderVisit({ activeRole: 'manager', founderViewId: 'r1' })
    expect(screen.getAllByText(READ_ONLY)).toHaveLength(1)
    for (const n of WRITE_BUTTONS) expect(screen.queryAllByRole('button', { name: n }), n).toHaveLength(0)
    expect(container.querySelectorAll('[data-reservation-id] select')).toHaveLength(0)
  })

  it.each([
    ['manager real', { activeRole: 'manager', founderViewId: null }],
    ['rol necunoscut', { activeRole: 'partner', founderViewId: 'r1' }],
  ])('WSR5 control (%s): toate butoanele', async (_name, ctx) => {
    const container = await renderVisit(ctx)
    expect(screen.queryByText(READ_ONLY)).toBeNull()
    for (const n of WRITE_BUTTONS) expect(screen.queryAllByRole('button', { name: n }), n).not.toHaveLength(0)
    expect(container.querySelectorAll('[data-reservation-id] select')).toHaveLength(2)
  })
})
