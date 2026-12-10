// InvoicesTab — lista pe pagini și căutarea (lotul C6b). Înainte fila cerea
// o singură dată primele 50 de facturi: a 51-a nu se mai vedea nicăieri.
// Mock-urile oglindesc InvoicesTab.polling.test.tsx (doar I/O-ul e fals).
//   C6BI7  prima pagină cere 51 (50 + una ca să știe că mai sunt), afișează 50
//          și butonul „Încarcă mai multe facturi”; apăsat, re-cere prefixul de
//          101 de la 0 (nu pe offset), lista crește FĂRĂ schelet, iar butonul
//          dispare când nu mai sunt. Mutațiile care pică: limita fixă de 50
//          (butonul nu apare); paginarea pe offset (`listInvoices(r, 51, 50)`).
//   C6BI8  căutarea după număr / client / CUI filtrează lista încărcată și spune
//          că acoperă doar facturile încărcate cât mai sunt; fără potrivire →
//          mesajul de „nicio factură”. Mutația care pică: căutarea ignorată.
//   C6BI9  schimbarea restaurantului pornește iar de la prima pagină și fără
//          termenul căutat la celălalt. Mutația care pică: `pages`/`query`
//          nelegate de restaurant (r2 cerut cu 101, lista lui r2 ascunsă).
//   C6BR5  recenzie CodeRabbit pe #420: r1→r2→r1 NU readuce pe r1 paginile și
//          căutarea lăsate acolo (prima pagină, 51, câmp gol). Mutația care pică:
//          resetul din randare scos (rămân doar predicatele `rid ===`, iar starea
//          lui r1 reapare la întoarcere).
//   C6BR6  control pozitiv al lui C6BR5: o re-randare pe ACELAȘI restaurant
//          păstrează paginile și termenul căutat. Mutația care pică: reset
//          necondiționat la fiecare randare.
//   C6BR9  recenzie CodeRabbit pe #430: cu un server care taie la `max_rows`
//          (1000), a 20-a pagină (1001 rânduri) tot arată „Încarcă mai multe”
//          și a 21-a aduce facturile de după 1000. Mutația care pică: o singură
//          cerere pe tot prefixul (butonul dispare la 1000, restul de neatins).
//   C6BR10 recenzie CodeRabbit pe #430: o anulare terminată DUPĂ „Încarcă mai
//          multe” reîncarcă paginile de ACUM (2), nu pagina prinsă la randarea
//          rândului — lista nu se micșorează. Mutația care pică:
//          `onAfterAction={load}` (cererea 51, „Client 69” dispare).
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { Invoice, OblioConfig } from '../../lib/invoices'

vi.mock('../../lib/supabase', () => ({ supabase: { from: vi.fn(), rpc: vi.fn() } }))
vi.mock('../../lib/invoices', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/invoices')>()),
  fetchOblioConfig: vi.fn(),
  listInvoices: vi.fn(),
  saveOblioConfig: vi.fn(),
  deleteOblioConfig: vi.fn(),
  cancelInvoice: vi.fn(),
}))
vi.mock('../ui/confirm', () => ({ confirm: vi.fn(async () => true) }))

import InvoicesTab from '../InvoicesTab'
import { ToastProvider } from '../ui/Toast'
import { cancelInvoice, fetchOblioConfig, listInvoices } from '../../lib/invoices'

const fetchConfigMock = vi.mocked(fetchOblioConfig)
const listMock = vi.mocked(listInvoices)
const cancelMock = vi.mocked(cancelInvoice)

const CONFIG: OblioConfig = {
  restaurant_id: 'r1',
  api_email: 'contabil@exemplu.ro',
  company_cif: 'RO12345678',
  company_name: 'Exemplu SRL',
  company_address: null,
  company_state: null,
  company_city: null,
  default_series: 'MENU',
  vat_included: true,
  send_email: true,
  language: 'RO',
  is_active: true,
  test_mode: false,
}

// Facturi EMISE (fără poll): numerotate descrescător, ca ordinea serverului.
function invoices(n: number, prefix = 'Client'): Invoice[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `${prefix}-${i}`,
    order_id: `o-${i}`,
    customer_name: `${prefix} ${i}`,
    customer_cif: i === 3 ? 'RO87654321' : null,
    is_b2b: i === 3,
    total_with_vat: 10 + i,
    oblio_series: 'MENU',
    oblio_number: String(1000 - i),
    oblio_link: null,
    status: 'issued' as const,
    last_error: null,
    issued_at: null,
    created_at: '2026-10-20T10:00:00Z',
    has_einvoice: false,
  }))
}

const LOAD_MORE = 'Încarcă mai multe facturi'
const SEARCH = 'Caută factura'

function tab(restaurantId: string) {
  return (
    <ToastProvider>
      <InvoicesTab restaurantId={restaurantId} restaurantName="Bistro" />
    </ToastProvider>
  )
}

beforeEach(() => {
  fetchConfigMock.mockReset().mockResolvedValue(CONFIG)
  listMock.mockReset()
  cancelMock.mockReset()
})

describe('InvoicesTab — pagini și căutare', () => {
  it('C6BI7: încarcă mai multe re-cere prefixul, fără schelet', async () => {
    const all = invoices(70)
    listMock.mockImplementation(async (_r, limit) => all.slice(0, limit))
    render(tab('r1'))
    await screen.findByText('Client 0')
    expect(listMock).toHaveBeenLastCalledWith('r1', 51, 0)
    expect(screen.getByText('Client 49')).toBeInTheDocument()
    expect(screen.queryByText('Client 50')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: LOAD_MORE }))
    // Lista rămâne pe ecran cât se încarcă pagina următoare.
    expect(document.querySelector('.skeleton')).toBeNull()
    expect(screen.getByText('Client 0')).toBeInTheDocument()
    expect(await screen.findByText('Client 69')).toBeInTheDocument()
    expect(listMock).toHaveBeenLastCalledWith('r1', 101, 0)
    expect(screen.queryByRole('button', { name: LOAD_MORE })).toBeNull()
  })

  it('C6BI8: căutarea după număr, client și CUI', async () => {
    const all = invoices(70)
    listMock.mockImplementation(async (_r, limit) => all.slice(0, limit))
    render(tab('r1'))
    await screen.findByText('Client 0')
    const search = screen.getByLabelText(SEARCH)

    fireEvent.change(search, { target: { value: 'MENU-993' } })
    expect(screen.getByText('Client 7')).toBeInTheDocument()
    expect(screen.queryByText('Client 0')).toBeNull()
    expect(screen.getByText('1 factură găsită din cele 50 încărcate')).toBeInTheDocument()
    // Mai sunt facturi neîncărcate: căutarea o spune.
    expect(screen.getByText(/Căutarea acoperă doar facturile încărcate/)).toBeInTheDocument()

    fireEvent.change(search, { target: { value: 'ro 8765' } })
    expect(screen.getByText('Client 3')).toBeInTheDocument()
    expect(screen.queryByText('Client 7')).toBeNull()

    fireEvent.change(search, { target: { value: 'client 12' } })
    expect(screen.getByText('Client 12')).toBeInTheDocument()

    fireEvent.change(search, { target: { value: 'nimeni' } })
    expect(screen.getByText('Nicio factură nu se potrivește căutării.')).toBeInTheDocument()

    // Control: textul golit readuce toată lista.
    fireEvent.change(search, { target: { value: '' } })
    expect(screen.getByText('Client 0')).toBeInTheDocument()
    expect(screen.getByText('Client 49')).toBeInTheDocument()
  })

  it('C6BI9: alt restaurant — prima pagină, fără termenul căutat', async () => {
    listMock.mockImplementation(async (r, limit) => invoices(70, r === 'r1' ? 'Client' : 'Altul').slice(0, limit))
    const view = render(tab('r1'))
    await screen.findByText('Client 0')
    fireEvent.click(screen.getByRole('button', { name: LOAD_MORE }))
    await screen.findByText('Client 69')
    fireEvent.change(screen.getByLabelText(SEARCH), { target: { value: 'Client 5' } })

    view.rerender(tab('r2'))
    expect(await screen.findByText('Altul 0')).toBeInTheDocument()
    expect(listMock).toHaveBeenLastCalledWith('r2', 51, 0)
    expect(screen.getByLabelText(SEARCH)).toHaveValue('')
    expect(screen.getByText('Altul 49')).toBeInTheDocument()
  })

  it('C6BR5: r1→r2→r1 pornește iar de la prima pagină, fără căutare', async () => {
    listMock.mockImplementation(async (r, limit) => invoices(70, r === 'r1' ? 'Client' : 'Altul').slice(0, limit))
    const view = render(tab('r1'))
    await screen.findByText('Client 0')
    fireEvent.click(screen.getByRole('button', { name: LOAD_MORE }))
    await screen.findByText('Client 69')
    fireEvent.change(screen.getByLabelText(SEARCH), { target: { value: 'Client 5' } })

    view.rerender(tab('r2'))
    await screen.findByText('Altul 0')
    view.rerender(tab('r1'))
    expect(await screen.findByText('Client 0')).toBeInTheDocument()
    expect(listMock).toHaveBeenLastCalledWith('r1', 51, 0)
    expect(screen.getByLabelText(SEARCH)).toHaveValue('')
    expect(screen.queryByText('Client 69')).toBeNull()
    expect(screen.getByRole('button', { name: LOAD_MORE })).toBeInTheDocument()
  })

  it('C6BR6: același restaurant păstrează paginile și căutarea', async () => {
    const all = invoices(70)
    listMock.mockImplementation(async (_r, limit) => all.slice(0, limit))
    const view = render(tab('r1'))
    await screen.findByText('Client 0')
    fireEvent.click(screen.getByRole('button', { name: LOAD_MORE }))
    await screen.findByText('Client 69')
    fireEvent.change(screen.getByLabelText(SEARCH), { target: { value: 'Client 6' } })

    view.rerender(tab('r1'))
    expect(screen.getByLabelText(SEARCH)).toHaveValue('Client 6')
    expect(screen.getByText('Client 69')).toBeInTheDocument()
    expect(listMock).toHaveBeenLastCalledWith('r1', 101, 0)
  })

  it('C6BR9: un server tăiat la max_rows nu ascunde facturile de după 1000', async () => {
    const MAX_ROWS = 1000
    const all = invoices(1200)
    listMock.mockImplementation(async (_r, limit = 50, offset = 0) =>
      all.slice(offset, offset + Math.min(limit, MAX_ROWS)),
    )
    render(tab('r1'))
    await screen.findByText('Client 0')
    for (let page = 2; page <= 20; page++) {
      fireEvent.click(screen.getByRole('button', { name: LOAD_MORE }))
      await screen.findByText(`Client ${page * 50 - 1}`)
    }
    // A 20-a pagină: 1000 afișate și mai sunt — butonul rămâne.
    expect(screen.getByRole('button', { name: LOAD_MORE })).toBeInTheDocument()
    for (const [, limit] of listMock.mock.calls) expect(limit).toBeLessThan(MAX_ROWS)
    fireEvent.click(screen.getByRole('button', { name: LOAD_MORE }))
    expect(await screen.findByText('Client 1049')).toBeInTheDocument()
    // 20 de randări a până la 1000 de rânduri: sub coverage durează ~31 s, deci
    // plafonul de 30 s pica fără nicio regresie.
  }, 120_000)

  it('C6BR10: acțiunea pe rând reîncarcă paginile de acum', async () => {
    const all = invoices(70)
    listMock.mockImplementation(async (_r, limit = 50, offset = 0) => all.slice(offset, offset + limit))
    let finishCancel: () => void = () => undefined
    cancelMock.mockImplementation(
      () =>
        new Promise<void>((res) => {
          finishCancel = res
        }),
    )
    render(tab('r1'))
    await screen.findByText('Client 0')
    // Anularea pornește pe pagina 1…
    fireEvent.click(screen.getAllByRole('button', { name: 'Anulează' })[0])
    await waitFor(() => expect(cancelMock).toHaveBeenCalledTimes(1))
    // …omul încarcă a doua pagină cât anularea e în zbor…
    // `findByRole`, nu `getByRole`: sub instrumentarea de coverage randarea
    // butonului poate întârzia după clicul pe „Anulează” (pica doar acolo).
    fireEvent.click(await screen.findByRole('button', { name: LOAD_MORE }))
    await screen.findByText('Client 69')
    const before = listMock.mock.calls.length
    // …iar anularea se termină: reîncărcarea cere tot cele două pagini.
    await act(async () => {
      finishCancel()
    })
    await waitFor(() => expect(listMock.mock.calls.length).toBeGreaterThan(before))
    expect(listMock).toHaveBeenLastCalledWith('r1', 101, 0)
    await act(async () => {})
    expect(screen.getByText('Client 69')).toBeInTheDocument()
  })
})

