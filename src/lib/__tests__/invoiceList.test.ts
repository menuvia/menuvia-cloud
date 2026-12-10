// Lista de facturi (lotul C6b): pagini + căutare, pur (lib/invoiceList.ts).
// (Prefixul C6BI: verificat cu grep, nefolosit înainte.)
//   C6BI1  paginarea re-citește prefixul cu un rând în plus: 1 pagină = 51,
//          2 pagini = 101; rândul în plus NU se afișează și spune „mai sunt”.
//          Control: exact 50 de rânduri → fără „mai sunt”. Mutația care pică:
//          limita fără +1 (hasMore mereu false) sau rândul în plus afișat.
//   C6BR7  recenzie CodeRabbit pe #430: prefixul se cere în bucăți sub plafonul
//          `max_rows` al PostgREST, citit din supabase/config.toml (20 de
//          pagini = 1001 rânduri, o singură cerere era tăiată la 1000 și „mai
//          sunt” ieșea fals). Mutația care pică: o singură cerere pe tot
//          prefixul (o bucată ≥ plafon). Control: bucățile acoperă exact
//          prefixul, consecutiv, fără găuri.
//   C6BR8  lipirea bucăților: o bucată scurtă = sfârșitul listei (ce vine după
//          ea se ignoră, „mai sunt” = false); toate pline = „mai sunt”; un id
//          dublat între bucăți apare o dată. Mutațiile care pică: „mai sunt” pe
//          ultima bucată singură; fără dedup.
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
  INVOICE_FETCH_CHUNK,
  filterInvoices,
  invoiceFetchLimit,
  invoiceFetchPlan,
  invoiceMatches,
  mergeInvoiceChunks,
} from '../invoiceList'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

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
    const one = invoiceFetchPlan(1)
    expect(one).toEqual([{ limit: 51, offset: 0 }])
    const full = mergeInvoiceChunks([many(51)], one, 1)
    expect(full.shown).toHaveLength(50)
    expect(full.hasMore).toBe(true)
    const exact = mergeInvoiceChunks([many(50)], one, 1)
    expect(exact.shown).toHaveLength(50)
    expect(exact.hasMore).toBe(false)
    const two = mergeInvoiceChunks([many(80)], invoiceFetchPlan(2), 2)
    expect(two.shown).toHaveLength(80)
    expect(two.hasMore).toBe(false)
  })

  it('C6BR7: bucăți sub plafonul max_rows din supabase/config.toml', () => {
    const toml = readFileSync(resolve(process.cwd(), 'supabase/config.toml'), 'utf8')
    const m = toml.match(/^\s*max_rows\s*=\s*(\d+)/m)
    expect(m, 'max_rows lipsește din supabase/config.toml').not.toBeNull()
    const maxRows = Number(m?.[1])
    expect(maxRows).toBeGreaterThan(0)
    for (const pages of [1, 2, 5, 19, 20, 21, 40, 100]) {
      const plan = invoiceFetchPlan(pages)
      // Nicio cerere nu atinge plafonul: un răspuns scurt e chiar sfârșitul.
      for (const c of plan) expect(c.limit, `pagini=${pages}`).toBeLessThan(maxRows)
      for (const c of plan) expect(c.limit).toBeLessThanOrEqual(INVOICE_FETCH_CHUNK + 1)
      // Control: bucățile acoperă exact prefixul, consecutiv.
      let next = 0
      for (const c of plan) {
        expect(c.offset).toBe(next)
        next += c.limit
      }
      expect(next).toBe(invoiceFetchLimit(pages))
    }
    // 20 de pagini = 1001 rânduri — exact cazul tăiat la 1000.
    expect(invoiceFetchLimit(20)).toBeGreaterThan(maxRows)
    expect(invoiceFetchPlan(20).length).toBeGreaterThan(1)
  })

  it('C6BR8: lipirea bucăților', () => {
    const ids = (from: number, n: number): Invoice[] =>
      Array.from({ length: n }, (_, i) => inv({ id: `i${from + i}` }))
    const plan = invoiceFetchPlan(20)
    const total = invoiceFetchLimit(20)
    // Toate pline (1001 rânduri): 1000 afișate + „mai sunt”.
    const fullChunks = plan.map((c) => ids(c.offset, c.limit))
    const full = mergeInvoiceChunks(fullChunks, plan, 20)
    expect(full.shown).toHaveLength(total - 1)
    expect(full.hasMore).toBe(true)
    // O bucată din mijloc scurtă = sfârșitul listei, chiar dacă ultima e plină.
    const short = plan.map((c, i) => (i === 1 ? ids(c.offset, 10) : ids(c.offset, c.limit)))
    const cut = mergeInvoiceChunks(short, plan, 20)
    expect(cut.hasMore).toBe(false)
    expect(cut.shown).toHaveLength(plan[0].limit + 10)
    // O factură nouă între cereri împinge lista: rândul dublat apare o dată.
    const shifted = plan.map((c, i) => (i === 1 ? ids(c.offset - 1, c.limit) : ids(c.offset, c.limit)))
    const dedup = mergeInvoiceChunks(shifted, plan, 20)
    expect(new Set(dedup.shown.map((r) => r.id)).size).toBe(dedup.shown.length)
    // Rândul dublat la graniță NU stinge „mai sunt”: toate bucățile au venit
    // pline, deci serverul a dovedit că mai există. Pică pe
    // `full && rows.length > cap` (după dedup rămân exact `cap` rânduri).
    expect(dedup.hasMore).toBe(true)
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
    // Recenzie CodeRabbit pe #430: și forma cu MAI PUȚINE zerouri („MENU-012”,
    // „012”) e număr întreg → exactă; regula se aplică ÎNAINTEA subșirului
    // („menu012” e subșir al lui „menu0120”). Pică pe codul vechi.
    for (const q of ['MENU-0012', 'MENU-012', 'menu 012', '012'])
      for (const n of ['0120', '0125', '1250'])
        expect(invoiceMatches(inv({ oblio_number: n }), q), `${q} vs ${n}`).toBe(false)
    // Control pozitiv: MENU-012 ↔ 0012 rămâne potrivire.
    for (const q of ['MENU-012', '012', 'menu012']) expect(invoiceMatches(inv(), q), q).toBe(true)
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
