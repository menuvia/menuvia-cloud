// Bucătăria, lotul C3b — ecranul arată CE S-A SCHIMBAT (hooks/useKitchenChanges).
// Înainte: editarea produselor (update_order_items, mig 192) re-randa cardul
// TĂCUT, iar o comandă anulată DISPĂREA din tablou.
//   C3B8   produsele schimbate după încărcare → „MODIFICAT” cu diferența pe
//          card; „Am văzut” îl scoate. Control pozitiv: la prima încărcare
//          niciun card nu e marcat. Mutația care pică: nota nerandată sau baza
//          re-pusă la fiecare snapshot.
//   C3B9   comanda de pregătit care pleacă din listă și e CHIAR anulată
//          (statusul citit) rămâne în coloana ei, tăiată, „ANULAT”, cu motivul;
//          „Am înțeles” o scoate. Mutația care pică: cardul nerandat (comanda
//          dispare ca înainte).
//   C3B10  plecarea NU dovedește anularea: o comandă închisă direct (Plan 1/2)
//          sau o citire eșuată NU produc „ANULAT” (un card fals l-ar face pe
//          bucătar să arunce o comandă bună). Control pozitiv: C3B9. Mutația
//          care pică: „ANULAT” pe orice plecare.
//   C3B11  baza supraviețuiește unui reload (sessionStorage): editarea făcută
//          cât ecranul era închis apare la redeschidere. Mutația care pică:
//          baza doar în memorie.
//   C3B12  un storage care ARUNCĂ (Safari „Block All Cookies”, RESID-15) nu
//          omoară ecranul, iar „MODIFICAT” merge în memorie. Mutația care pică:
//          acces negardat la sessionStorage.
//   C3B13  anularea din dialog folosește copia de PE TABLOU la pornire, nu pe
//          cea de la deschiderea dialogului: comanda avansată între timp
//          new → preparing apare „ANULAT” în coloana „În pregătire”. Mutația
//          care pică: `markCancelled(cancelOrder, …)` (copia veche → coloana
//          „Noi”) fără ca hook-ul să prefere copia curentă.
//   C3B14  comanda ajunsă `ready` cât dialogul era deschis NU primește
//          „ANULAT” (o ridică ospătarul, ca la plecări). Control pozitiv:
//          C3B13. Mutația care pică: `markCancelled` fără garda pe
//          KITCHEN_PENDING_STATUSES.
//   C3B15  „OK” pe un card invalidează citirea de status ÎN ZBOR doar pentru
//          ACEA comandă: răspunsul întârziat nu readuce cardul (cu TTL nou),
//          dar o altă comandă din aceeași citire primește „ANULAT” (control
//          pozitiv). Mutația care pică: citirea aplicată fără verificarea
//          generației (`dismissGenRef`), sau invalidarea tuturor citirilor.
//   C3B16  anularea FĂRĂ plăți trece prin `advance`, care pune pe tablou o
//          copie OPTIMISTĂ `cancelled` înainte să răspundă RPC-ul: „ANULAT”
//          apare totuși, pe copia de la pornire (coloana „Noi”). Control
//          pozitiv: C3B13 (o copie vie încă de pregătit câștigă). Mutația care
//          pică: `markCancelled` care ia copia vie indiferent de status
//          (`find(...) ?? order`) — garda pe KITCHEN_PENDING_STATUSES o refuză.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, within, waitFor, act } from '@testing-library/react'

const h = vi.hoisted(() => ({
  useOrders: vi.fn(),
  useCtx: vi.fn(),
  usePush: vi.fn(),
  useAudio: vi.fn(),
  statusRows: vi.fn(),
  inFn: vi.fn(),
  getOrderPayments: vi.fn(),
}))
vi.mock('../../contexts/RestaurantContext', () => ({ useRestaurantCtx: h.useCtx }))
vi.mock('../../hooks/useOrders', () => ({ useOrders: h.useOrders }))
vi.mock('../../hooks/usePushNotifications', () => ({ usePushNotifications: h.usePush }))
vi.mock('../../hooks/useAudioUnlock', () => ({ useAudioUnlock: h.useAudio }))
vi.mock('../../lib/utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/utils')>()
  return { ...actual, playSound: vi.fn() }
})
// Plățile cerute de dialogul de anulare (owner/manager), ca în KitchenCancel.
vi.mock('../../lib/orders', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/orders')>()
  return { ...actual, getOrderPayments: h.getOrderPayments }
})
// Citirea statusului comenzilor plecate (singurul apel la baza de date al lotului).
vi.mock('../../lib/supabase', () => ({
  SUPABASE_CONFIGURED: true,
  supabase: {
    from: () => ({ select: () => ({ in: h.inFn }) }),
  },
}))

import KitchenPage from '../../pages/KitchenPage'
import type { Order, OrderStatus } from '../../lib/orders'
import { makeOrder, makeOrderItem, makeTable } from './fixtures'

function hookFor(orders: Order[]) {
  return {
    orders,
    loading: false,
    error: null,
    snapshotFor: 'r1',
    truncated: false,
    connectionStatus: 'connected',
    advance: vi.fn().mockResolvedValue(true),
    byStatus: (statuses: OrderStatus[]) => orders.filter((o) => statuses.includes(o.status)),
    pendingIds: new Set<string>(),
    actionErrors: {},
    dismissActionError: vi.fn(),
  }
}

function show(orders: Order[]) {
  h.useOrders.mockReturnValue(hookFor(orders))
}

function card(name: string): HTMLElement {
  const c = screen.getByText(name).closest('[data-testid="kitchen-card"]')
  if (!(c instanceof HTMLElement)) throw new Error(`card ${name} lipsă`)
  return c
}

const pizza = (id: string, quantity: number) =>
  makeOrderItem({ id, product_name_snapshot: 'Pizza', quantity })

beforeEach(() => {
  sessionStorage.clear()
  h.inFn.mockReset()
  h.getOrderPayments.mockReset()
  h.getOrderPayments.mockResolvedValue([])
  h.useCtx.mockReturnValue({
    activeId: 'r1',
    activeName: 'Bistro',
    activeRole: 'kitchen',
    memberships: [],
    setActive: vi.fn(),
    loading: false,
  })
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

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Bucătăria — „MODIFICAT”', () => {
  it('C3B8 editarea după încărcare apare cu diferența, „Am văzut” o scoate', () => {
    show([makeOrder({ id: 'A', status: 'preparing', table: makeTable({ name: 'TA' }), order_items: [pizza('a1', 1)] })])
    const view = render(<KitchenPage />)
    // Control pozitiv: prima vedere nu e „modificare”.
    expect(screen.queryByTestId('kitchen-modified')).toBeNull()
    // update_order_items: DELETE+INSERT → rânduri NOI.
    show([
      makeOrder({
        id: 'A',
        status: 'preparing',
        table: makeTable({ name: 'TA' }),
        order_items: [pizza('b1', 2), makeOrderItem({ id: 'b2', product_name_snapshot: 'Bere', quantity: 1 })],
      }),
    ])
    view.rerender(<KitchenPage />)
    const note = within(card('TA')).getByTestId('kitchen-modified')
    expect(card('TA')).toHaveAttribute('data-modified', 'true')
    expect(within(note).getByText('MODIFICAT')).toBeInTheDocument()
    const lines = within(note).getAllByTestId('kitchen-change')
    expect(lines.map((l) => l.getAttribute('data-kind'))).toEqual(['qty', 'added'])
    expect(lines[0].textContent).toContain('1× → 2×')
    expect(lines[1].textContent).toContain('Bere')
    fireEvent.click(within(note).getByRole('button', { name: 'Confirmă că ai văzut modificarea comenzii' }))
    expect(screen.queryByTestId('kitchen-modified')).toBeNull()
    // Lucrul continuă ca înainte: pasul de pe card e la locul lui.
    expect(within(card('TA')).getByRole('button', { name: 'Gata' })).toBeInTheDocument()
  })

  it('C3B11 baza supraviețuiește unui reload', () => {
    show([makeOrder({ id: 'A', status: 'new', table: makeTable({ name: 'TA' }), order_items: [pizza('a1', 1)] })])
    const first = render(<KitchenPage />)
    first.unmount()
    show([makeOrder({ id: 'A', status: 'new', table: makeTable({ name: 'TA' }), order_items: [pizza('a2', 3)] })])
    render(<KitchenPage />)
    expect(within(card('TA')).getByTestId('kitchen-modified')).toBeInTheDocument()
  })

  it('C3B12 storage care aruncă: ecranul trăiește, „MODIFICAT” merge în memorie', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError')
    })
    show([makeOrder({ id: 'A', status: 'new', table: makeTable({ name: 'TA' }), order_items: [pizza('a1', 1)] })])
    const view = render(<KitchenPage />)
    expect(card('TA')).toBeInTheDocument()
    show([makeOrder({ id: 'A', status: 'new', table: makeTable({ name: 'TA' }), order_items: [pizza('a2', 2)] })])
    view.rerender(<KitchenPage />)
    expect(within(card('TA')).getByTestId('kitchen-modified')).toBeInTheDocument()
  })
})

describe('Bucătăria — „ANULAT”', () => {
  function board(): Order[] {
    return [
      makeOrder({ id: 'P', status: 'preparing', table: makeTable({ name: 'TP' }), order_items: [pizza('p1', 2)] }),
      makeOrder({ id: 'N', status: 'new', table: makeTable({ name: 'TN' }) }),
    ]
  }

  it('C3B9 comanda anulată rămâne tăiată în coloana ei, cu motivul, până la „Am înțeles”', async () => {
    h.inFn.mockResolvedValue({
      data: [{ id: 'P', status: 'cancelled', cancel_reason: 'clientul a plecat' }],
      error: null,
    })
    const orders = board()
    show(orders)
    const view = render(<KitchenPage />)
    show([orders[1]])
    view.rerender(<KitchenPage />)
    const cancelled = await screen.findByTestId('kitchen-cancelled')
    expect(h.inFn).toHaveBeenCalledWith('id', ['P'])
    expect(within(screen.getByTestId('kitchen-col-preparing')).getByTestId('kitchen-cancelled')).toBe(cancelled)
    expect(within(cancelled).getByText('ANULAT')).toBeInTheDocument()
    expect(within(cancelled).getByText('Motiv: clientul a plecat')).toBeInTheDocument()
    const line = within(cancelled).getByTestId('kitchen-cancelled-line')
    expect(line.textContent).toContain('Pizza')
    expect(line).toHaveStyle({ textDecoration: 'line-through' })
    fireEvent.click(within(cancelled).getByRole('button', { name: 'Scoate comanda anulată de pe ecran' }))
    expect(screen.queryByTestId('kitchen-cancelled')).toBeNull()
  })

  it('C3B10 închisă direct sau citire eșuată → niciun „ANULAT”', async () => {
    h.inFn.mockResolvedValueOnce({ data: [{ id: 'P', status: 'closed', cancel_reason: null }], error: null })
    const orders = board()
    show(orders)
    const view = render(<KitchenPage />)
    show([orders[1]])
    view.rerender(<KitchenPage />)
    await waitFor(() => expect(h.inFn).toHaveBeenCalledTimes(1))
    await Promise.resolve()
    expect(screen.queryByTestId('kitchen-cancelled')).toBeNull()

    // A doua plecare: citirea eșuează.
    h.inFn.mockResolvedValueOnce({ data: null, error: { message: 'rețea' } })
    show([])
    view.rerender(<KitchenPage />)
    await waitFor(() => expect(h.inFn).toHaveBeenCalledTimes(2))
    await Promise.resolve()
    expect(screen.queryByTestId('kitchen-cancelled')).toBeNull()
  })

  function asOwner() {
    h.useCtx.mockReturnValue({
      activeId: 'r1',
      activeName: 'Bistro',
      activeRole: 'owner',
      memberships: [],
      setActive: vi.fn(),
      loading: false,
    })
  }

  async function cancelFromDialog(table: string, beforeConfirm?: () => void) {
    fireEvent.click(within(card(table)).getByRole('button', { name: 'Anulează' }))
    const dialog = await screen.findByRole('dialog', { name: 'Anulează comanda' }, { timeout: 5000 })
    beforeConfirm?.()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Anulează comanda' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  }

  it('C3B13 anularea din dialog folosește copia curentă de pe tablou', async () => {
    asOwner()
    h.inFn.mockResolvedValue({ data: [], error: null })
    const atOpen = makeOrder({ id: 'N', status: 'new', table: makeTable({ name: 'TN' }) })
    show([atOpen])
    const view = render(<KitchenPage />)
    await cancelFromDialog('TN', () => {
      // Alt membru al echipei a pornit comanda cât dialogul era deschis.
      show([{ ...atOpen, status: 'preparing' }])
      view.rerender(<KitchenPage />)
    })
    show([])
    view.rerender(<KitchenPage />)
    const cancelled = await screen.findByTestId('kitchen-cancelled')
    expect(within(screen.getByTestId('kitchen-col-preparing')).getByTestId('kitchen-cancelled')).toBe(cancelled)
    expect(within(screen.getByTestId('kitchen-col-new')).queryByTestId('kitchen-cancelled')).toBeNull()
  })

  it('C3B14 comanda ajunsă „gata” cât dialogul era deschis nu primește „ANULAT”', async () => {
    asOwner()
    h.inFn.mockResolvedValue({ data: [], error: null })
    const atOpen = makeOrder({ id: 'N', status: 'new', table: makeTable({ name: 'TN' }) })
    show([atOpen])
    const view = render(<KitchenPage />)
    await cancelFromDialog('TN', () => {
      show([{ ...atOpen, status: 'ready' }])
      view.rerender(<KitchenPage />)
    })
    show([])
    view.rerender(<KitchenPage />)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(screen.queryByTestId('kitchen-cancelled')).toBeNull()
  })

  it('C3B16 copia optimistă `cancelled` din advance nu înghite „ANULAT”', async () => {
    asOwner()
    h.inFn.mockResolvedValue({ data: [], error: null })
    const atOpen = makeOrder({ id: 'N', status: 'new', table: makeTable({ name: 'TN' }) })
    show([atOpen])
    const view = render(<KitchenPage />)
    await cancelFromDialog('TN', () => {
      // Ca `useOrders.advance`: actualizarea optimistă (map) se randează cât
      // RPC-ul e în zbor, abia apoi promisiunea se rezolvă.
      const optimistic: Order = { ...atOpen, status: 'cancelled', cancel_reason: 'test' }
      const hook = hookFor([optimistic])
      h.useOrders.mockReturnValue({
        ...hookFor([atOpen]),
        advance: vi.fn(async () => {
          h.useOrders.mockReturnValue(hook)
          view.rerender(<KitchenPage />)
          // Efectele (ordersRef din hook) se golesc înainte de răspunsul RPC.
          await new Promise((resolve) => setTimeout(resolve, 0))
          return true
        }),
      })
      view.rerender(<KitchenPage />)
    })
    // Realtime scoate comanda din listă.
    show([])
    view.rerender(<KitchenPage />)
    const cancelled = await screen.findByTestId('kitchen-cancelled')
    expect(within(screen.getByTestId('kitchen-col-new')).getByTestId('kitchen-cancelled')).toBe(cancelled)
    expect(within(cancelled).getByText('ANULAT')).toBeInTheDocument()
  })

  it('C3B15 „OK” invalidează citirea în zbor doar pentru acea comandă', async () => {
    asOwner()
    let resolveRead: (v: unknown) => void = () => undefined
    h.inFn.mockReturnValue(
      new Promise((resolve) => {
        resolveRead = resolve
      }),
    )
    const orders = board()
    show(orders)
    const view = render(<KitchenPage />)
    // Anularea lui P din dialog: cardul e marcat, dar comanda e încă în listă.
    await cancelFromDialog('TP')
    // Realtime scoate ambele comenzi → o singură citire de status, în zbor.
    show([])
    view.rerender(<KitchenPage />)
    await waitFor(() => expect(h.inFn).toHaveBeenCalledWith('id', ['P', 'N']))
    const cardP = await screen.findByTestId('kitchen-cancelled')
    fireEvent.click(within(cardP).getByRole('button', { name: 'Scoate comanda anulată de pe ecran' }))
    expect(screen.queryByTestId('kitchen-cancelled')).toBeNull()
    await act(async () => {
      resolveRead({
        data: [
          { id: 'P', status: 'cancelled', cancel_reason: null },
          { id: 'N', status: 'cancelled', cancel_reason: null },
        ],
        error: null,
      })
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    // Control pozitiv: N (neconfirmată) apare; P (confirmată) nu revine.
    const shown = screen.getAllByTestId('kitchen-cancelled')
    expect(shown).toHaveLength(1)
    expect(within(screen.getByTestId('kitchen-col-new')).getByTestId('kitchen-cancelled')).toBe(shown[0])
    expect(within(screen.getByTestId('kitchen-col-preparing')).queryByTestId('kitchen-cancelled')).toBeNull()
  })
})
