// Lista de facturi (lotul C6b): pagini + căutare, pur (lib/invoiceList.ts).
// (Prefixul C6BI: verificat cu grep, nefolosit înainte.)
//   C6BI1  paginarea re-citește prefixul cu un rând în plus: 1 pagină = 51,
//          2 pagini = 101; rândul în plus NU se afișează și spune „mai sunt”.
//          Control: exact 50 de rânduri → fără „mai sunt”. Mutația care pică:
//          limita fără +1 (hasMore mereu false) sau rândul în plus afișat.
//   C6BI2  căutarea după client: fără diacritice și fără majuscule
//          („stefan” găsește „Ștefan”). Mutația care pică: `norm` fără NFD.
//   C6BI3  căutarea după număr, în orice formă: „MENU-0012”, „menu 12”…
//          „0012”, „menu0012”. Mutația care pică: comparația pe textul brut.
//          „menu 12” (forma FĂRĂ zerouri de umplutură, recenzie CodeRabbit pe
//          #420) pică pe mutația care scoate comparația pe numărul curățat de
//          zerouri (`unpadNumber`/`unpadQuery`); „menu 13” rămâne control negativ.
//          Textul CU zerouri („MENU-0012”) e potrivire exactă: nu găsește
//          MENU 0120/0125/1250 (pică pe comparația parțială necondiționată).
//   C6BI4  căutarea după CUI cu sau fără RO, și parțial; un text care nu e
//          CUI nu se potrivește pe CUI (control negativ). Mutația care pică:
//          prefixul RO păstrat în comparație.
//   C6BI5  text gol = toate (aceeași listă); textul fără potrivire = niciuna.
//   C6BI6  numărătoarea românească („1 factură”, „2 facturi”, „20 de facturi”).
import { describe, expect, it } from 'vitest'
import type { Invoice } from '../invoices'
import {
  INVOICE_LIST_COPY,
  INVOICE_PAGE_SIZE,
  filterInvoices,
  invoiceFetchLimit,
  invoiceMatches,
  splitInvoicePage,
} from '../invoiceList'

function inv(over: Partial<Invoice> = {}): Invoice {
  return {
    id: 'i1',
    order_id: 'o1',
    customer_name: 'Ștefan Ionescu',
    customer_cif: null,
    is_b2b: false,
    total_with_vat: 42,
    oblio_series: 'MENU',
    oblio_number: '0012',
    oblio_link: null,
    status: 'issued',
    last_error: null,
    issued_at: null,
    created_at: '2026-10-20T10:00:00Z',
    has_einvoice: false,
    ...over,
  }
}

const many = (n: number): Invoice[] => Array.from({ length: n }, (_, i) => inv({ id: `i${i}` }))

describe('pagini', () => {
  it('C6BI1: prefixul + un rând în plus', () => {
    expect(INVOICE_PAGE_SIZE).toBe(50)
    expect(invoiceFetchLimit(1)).toBe(51)
    expect(invoiceFetchLimit(2)).toBe(101)
    const full = splitInvoicePage(many(51), 1)
    expect(full.shown).toHaveLength(50)
    expect(full.hasMore).toBe(true)
    const exact = splitInvoicePage(many(50), 1)
    expect(exact.shown).toHaveLength(50)
    expect(exact.hasMore).toBe(false)
    const two = splitInvoicePage(many(80), 2)
    expect(two.shown).toHaveLength(80)
    expect(two.hasMore).toBe(false)
  })
})

describe('căutare', () => {
  it('C6BI2: după client, fără diacritice', () => {
    expect(invoiceMatches(inv(), 'stefan')).toBe(true)
    expect(invoiceMatches(inv(), 'IONESCU')).toBe(true)
    expect(invoiceMatches(inv({ customer_name: 'Țuică SRL' }), 'tuica')).toBe(true)
    expect(invoiceMatches(inv(), 'popescu')).toBe(false)
  })

  it('C6BI3: după număr, în orice formă', () => {
    for (const q of ['MENU-0012', 'menu 0012', 'menu0012', '0012', '12', 'menu 12', 'MENU-012', 'menu 1'])
      expect(invoiceMatches(inv(), q), q).toBe(true)
    expect(invoiceMatches(inv(), 'MENU-0013')).toBe(false)
    expect(invoiceMatches(inv(), 'menu 13')).toBe(false)
    expect(invoiceMatches(inv(), 'other 12')).toBe(false)
    // Numărul întreg, CU zerouri, e potrivire EXACTĂ: nu găsește 0120 sau 1250
    // (pică pe mutația care compară parțial și textul cu zerouri).
    for (const n of ['0120', '0125', '1250'])
      expect(invoiceMatches(inv({ oblio_number: n }), 'MENU-0012'), n).toBe(false)
    // Fără număr (factură încă în coadă): nu se potrivește pe număr.
    expect(invoiceMatches(inv({ oblio_series: null, oblio_number: null }), '0012')).toBe(false)
  })

  it('C6BI4: după CUI, cu sau fără RO, și parțial', () => {
    const b2b = inv({ customer_name: 'Firma SRL', customer_cif: 'RO12345678', oblio_number: '7' })
    for (const q of ['RO12345678', '12345678', 'ro 1234', '345678'])
      expect(invoiceMatches(b2b, q), q).toBe(true)
    const noRo = inv({ customer_name: 'Firma SRL', customer_cif: '12345678', oblio_number: '7' })
    expect(invoiceMatches(noRo, 'RO12345678')).toBe(true)
    // „ro” singur nu e un CUI: nu se potrivește pe orice factură cu CUI.
    expect(invoiceMatches(inv({ customer_name: 'Firma SRL', customer_cif: 'RO1', oblio_number: '7' }), 'ro')).toBe(false)
    expect(invoiceMatches(b2b, '999')).toBe(false)
  })

  it('C6BI5: text gol = toate, fără potrivire = niciuna', () => {
    const rows = [inv({ id: 'a' }), inv({ id: 'b', customer_name: 'Ana Pop', oblio_number: '0099' })]
    expect(filterInvoices(rows, '   ')).toBe(rows)
    expect(filterInvoices(rows, 'ana').map((r) => r.id)).toEqual(['b'])
    expect(filterInvoices(rows, 'nimeni')).toEqual([])
  })

  it('C6BI6: numărătoarea românească', () => {
    expect(INVOICE_LIST_COPY.matchCount(1, 50)).toBe('1 factură găsită din cele 50 încărcate')
    expect(INVOICE_LIST_COPY.matchCount(2, 50)).toBe('2 facturi găsite din cele 50 încărcate')
    expect(INVOICE_LIST_COPY.matchCount(20, 50)).toBe('20 de facturi găsite din cele 50 încărcate')
    expect(INVOICE_LIST_COPY.matchCount(101, 150)).toBe('101 facturi găsite din cele 150 încărcate')
  })
})
