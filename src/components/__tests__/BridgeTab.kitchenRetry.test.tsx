// „Reîncearcă” pe tichetele de bucătărie (mig 333, recenzia CodeRabbit pe #401).
// `kitchen_ticket_retry` refuză (`order_cancelled`) munca unei comenzi ANULATE
// — doar tichetul ANULAT (`is_cancellation`) se mai retrimite —, deci butonul
// nu se arată pe rândurile pe care serverul le refuză.
//
//   KRT1  regula pură `canRetryKitchenTicket`: tichet de lucru al comenzii
//         anulate → NU; ANULAT al aceleiași comenzi → DA; control pozitiv:
//         `error` pe o comandă vie → DA; fără statusul comenzii (bază fără 333)
//         → DA, ca înainte. Mutația care pică: ramura „comandă anulată” scoasă
//         (sau `is_cancellation` ignorat → ANULAT fără buton).
//   KRT2  `kitchenTicketRefusal`: {ok:false} → Error; {ok:true} / null → null.
//   KRT3  randarea: trei tichete eșuate, „Reîncearcă” DOAR pe cele două
//         retrimisibile. Mutația care pică: condiția veche pe status
//         (`error || cancelled`) — trei butoane.
//   KRT4  un refuz {ok:false} al serverului se AFIȘEAZĂ (până acum lista se
//         reîncărca tăcut). Mutația care pică: `data` ignorat. Control pozitiv:
//         {ok:true} nu afișează nimic.
//   KRT5  bază fără mig 333 (coloana nouă respinsă) → lista vine din
//         selecția veche, nu goală. Mutația care pică: fără fallback („Niciun
//         tichet încă”).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { canRetryKitchenTicket, kitchenTicketRefusal } from '../../lib/kitchenTickets'

const { rpcMock, tables, state } = vi.hoisted(() => ({
  rpcMock: vi.fn(),
  tables: {} as Record<string, unknown[]>,
  state: { rejectNewTicketColumns: false, ticketSelects: [] as string[] },
}))

// Supabase: builder minimal, thenable; reține coloanele cerute ca să poată
// simula o bază fără mig 333 (selecția cu `is_cancellation` respinsă).
vi.mock('../../lib/supabase', () => {
  function chain(table: string) {
    const b: Record<string, unknown> = {}
    let cols = ''
    for (const m of ['eq', 'order', 'limit', 'delete', 'update', 'insert']) {
      b[m] = vi.fn(() => b)
    }
    b.select = vi.fn((c?: string) => {
      cols = c ?? ''
      if (table === 'kitchen_tickets') state.ticketSelects.push(cols)
      return b
    })
    b.then = (onFulfilled: (v: unknown) => unknown, onRejected?: (e: unknown) => unknown) => {
      const reject = table === 'kitchen_tickets' && state.rejectNewTicketColumns && cols.includes('is_cancellation')
      const res = reject
        ? { data: null, error: { code: '42703', message: 'column kitchen_tickets.is_cancellation does not exist' } }
        : { data: tables[table] ?? [], error: null }
      return Promise.resolve(res).then(onFulfilled, onRejected)
    }
    return b
  }
  return { supabase: { from: vi.fn((t: string) => chain(t)), rpc: rpcMock } }
})

import BridgeTab from '../BridgeTab'

function ticket(over: Record<string, unknown>) {
  return {
    id: 't-x',
    order_id: 'ord00000-0000-4000-8000-000000000000',
    status: 'error',
    error_code: 'PRINTER_OFFLINE',
    retry_count: 1,
    is_reprint: false,
    created_at: '2026-11-27T10:00:00Z',
    is_cancellation: false,
    order: { status: 'served' },
    ...over,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  state.rejectNewTicketColumns = false
  state.ticketSelects = []
  tables.bridge_devices = []
  tables.kitchen_tickets = [
    // Munca unei comenzi anulate (BRIDGE_TIMEOUT) — serverul o refuză.
    ticket({ id: 't-work', order_id: 'ordwork1-0000', error_code: 'BRIDGE_TIMEOUT', order: { status: 'cancelled' } }),
    // ANULAT-ul aceleiași comenzi, eșuat — se retrimite.
    ticket({ id: 't-anl', order_id: 'ordanul1-0000', is_cancellation: true, order: { status: 'cancelled' } }),
    // Comandă vie — se retrimite.
    ticket({ id: 't-live', order_id: 'ordlive1-0000' }),
  ]
})

function retryIn(orderPrefix: string) {
  const row = screen.getByText(`#${orderPrefix}`).closest('tr')
  if (!row) throw new Error(`rândul #${orderPrefix} lipsește`)
  return within(row).queryByRole('button', { name: /^reîncearcă$/i })
}

describe('canRetryKitchenTicket / kitchenTicketRefusal (mig 333)', () => {
  it('KRT1 pe o comandă anulată doar ANULAT se retrimite; restul ca înainte', () => {
    expect(canRetryKitchenTicket({ status: 'error', order: { status: 'cancelled' } })).toBe(false)
    expect(canRetryKitchenTicket({ status: 'cancelled', is_cancellation: false, order: { status: 'cancelled' } })).toBe(false)
    expect(canRetryKitchenTicket({ status: 'error', is_cancellation: true, order: { status: 'cancelled' } })).toBe(true)
    // control pozitiv: comandă vie; bază fără 333 (fără statusul comenzii)
    expect(canRetryKitchenTicket({ status: 'error', order: { status: 'served' } })).toBe(true)
    expect(canRetryKitchenTicket({ status: 'cancelled' })).toBe(true)
    // statusurile ne-retrimisibile rămân ne-retrimisibile
    expect(canRetryKitchenTicket({ status: 'success', is_cancellation: true, order: { status: 'cancelled' } })).toBe(false)
    expect(canRetryKitchenTicket({ status: 'pending', order: { status: 'new' } })).toBe(false)
  })

  it('KRT2 {ok:false} devine o eroare reală, {ok:true} nu', () => {
    expect(kitchenTicketRefusal({ ok: false, reason: 'order_cancelled' })?.message).toMatch(/order_cancelled/)
    expect(kitchenTicketRefusal({ ok: true })).toBeNull()
    expect(kitchenTicketRefusal(null)).toBeNull()
  })
})

describe('BridgeTab — „Reîncearcă” pe tichetele de bucătărie (mig 333)', () => {
  it('KRT3 butonul apare doar pe tichetele pe care serverul le retrimite', async () => {
    render(<BridgeTab restaurantId="r1" fiscalEnabled={false} />)
    await screen.findByText('#ordwork1')
    expect(retryIn('ordwork1')).toBeNull()
    expect(retryIn('ordanul1')).not.toBeNull()
    expect(retryIn('ordlive1')).not.toBeNull()
    expect(screen.getAllByRole('button', { name: /^reîncearcă$/i })).toHaveLength(2)
    expect(state.ticketSelects[0]).toMatch(/is_cancellation/)
    expect(state.ticketSelects[0]).toMatch(/orders\(status\)/)
  })

  it('KRT4 refuzul serverului se afișează; succesul nu', async () => {
    const user = userEvent.setup()
    rpcMock.mockResolvedValueOnce({ data: { ok: true }, error: null })
    render(<BridgeTab restaurantId="r1" fiscalEnabled={false} />)
    await screen.findByText('#ordlive1')
    await user.click(retryIn('ordlive1') as HTMLElement)
    expect(rpcMock).toHaveBeenCalledWith('kitchen_ticket_retry', { p_ticket_id: 't-live' })
    expect(screen.queryByText('Eroare la retrimitere tichet')).toBeNull()

    // Comanda a fost anulată între încărcarea listei și apăsare.
    rpcMock.mockResolvedValueOnce({ data: { ok: false, reason: 'order_cancelled' }, error: null })
    await user.click(retryIn('ordanul1') as HTMLElement)
    expect(await screen.findByText('Eroare la retrimitere tichet')).toBeInTheDocument()
  })

  it('KRT5 bază fără mig 333: lista vine din selecția veche, nu goală', async () => {
    state.rejectNewTicketColumns = true
    render(<BridgeTab restaurantId="r1" fiscalEnabled={false} />)
    expect(await screen.findByText('#ordlive1')).toBeInTheDocument()
    expect(state.ticketSelects[0]).toMatch(/is_cancellation/)
    expect(state.ticketSelects.some((c) => !c.includes('is_cancellation'))).toBe(true)
    expect(screen.queryByText(/Niciun tichet încă/)).toBeNull()
  })
})
