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
//   C6BR8  lipirea bucăților: un răspuns scurt = sfârșitul listei („mai sunt”
//          = false); toate pline, cu rândul în plus = „mai sunt”. Mutațiile
//          care pică: „mai sunt” mereu true / fără rândul în plus.
//   C6BK1  recenzie CodeRabbit pe #420 (prefix nou, verificat cu grep): bucățile
//          NU mai sunt citiri independente în paralel. Serverul fals reproduce
//          scenariul din recenzie: coada (offset > 0) e citită înaintea unei
//          facturi noi, capul după ea. Mutația care pică: bucățile din nou în
//          `Promise.all` (old249 lipsește, „mai sunt” stins). Control pozitiv:
//          fără nicio scriere, o singură trecere, toate cele 300.
//   C6BK2  o factură nouă ÎNTRE două citiri succesive mută ancora → citirea se
//          reia de la 0 și rezultatul e prefixul nou, întreg (factura nouă
//          inclusă, „mai sunt” corect). Mutația care pică: verificarea ancorei
//          scoasă (factura nouă lipsește și „mai sunt” = false). Același lucru
//          pentru o factură dispărută deasupra ancorei.
//   C6BK3  o listă care se schimbă la FIECARE încercare → eroare, nu o listă cu
//          gaură prezentată drept completă. Mutația care pică: întoarcerea
//          ultimei citiri după încercări.
//   C6BI2  căutarea după client: fără diacritice și fără majuscule
//          („stefan” găsește „Ștefan”). Mutația care pică: `norm` fără NFD.
//   C6BI3  căutarea după număr, în orice formă: „MENU-0012”, „menu 12”…
//          „0012”, „menu0012”. Mutația care pică: comparația pe textul brut.
//          „menu 12” (forma FĂRĂ zerouri de umplutură, recenzie CodeRabbit pe
//          #420) pică pe mutația care scoate comparația pe numărul curățat de
//          zerouri (`unpadNumber`/`unpadQuery`); „menu 13” rămâne control negativ.
//          Textul CU zerouri („MENU-0012”) e potrivire exactă: nu găsește
//          MENU 0120/0125/1250 (pică pe comparația parțială necondiționată).
//   C6BS1  recenzie CodeRabbit pe #420: o serie CU cifre („MV01”) + număr cu
//          zerouri („0012”) se găsește cu „MV01-0012”, „MV01 12”, „mv0112”.
//          Mutația care pică: zerourile scoase din TOT textul (`unpadQuery`,
//          „MV01-0012” → `mv10012`). Control: „MENU-0012” pe seria MENU;
//          „MV01-0013”/„MV01-0120” nu găsesc 0012.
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
  INVOICE_PREFIX_ATTEMPTS,
  INVOICE_PREFIX_UNSTABLE,
  fetchInvoicePrefix,
  filterInvoices,
  invoiceFetchLimit,
  invoiceMatches,
  type InvoicePageFetcher,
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

// Server fals: `list()` e starea CURENTĂ, citită la momentul răspunsului;
// fiecare cerere e consemnată (limită, offset).
function server(list: () => Invoice[]) {
  const calls: Array<[number, number]> = []
  const fetch: InvoicePageFetcher = async (limit, offset) => {
    calls.push([limit, offset])
    return list().slice(offset, offset + limit)
  }
  return { calls, fetch }
}

const olds = (n: number): Invoice[] => Array.from({ length: n }, (_, i) => inv({ id: `old${i}` }))

describe('pagini', () => {
  it('C6BI1: prefixul + un rând în plus', async () => {
    expect(INVOICE_PAGE_SIZE).toBe(50)
    expect(invoiceFetchLimit(1)).toBe(51)
    expect(invoiceFetchLimit(2)).toBe(101)
    const s51 = server(() => many(51))
    const full = await fetchInvoicePrefix(s51.fetch, 1)
    expect(s51.calls).toEqual([[51, 0]])
    expect(full.shown).toHaveLength(50)
    expect(full.hasMore).toBe(true)
    const exact = await fetchInvoicePrefix(server(() => many(50)).fetch, 1)
    expect(exact.shown).toHaveLength(50)
    expect(exact.hasMore).toBe(false)
    const two = await fetchInvoicePrefix(server(() => many(80)).fetch, 2)
    expect(two.shown).toHaveLength(80)
    expect(two.hasMore).toBe(false)
  })

  it('C6BR7: bucăți sub plafonul max_rows din supabase/config.toml', async () => {
    const toml = readFileSync(resolve(process.cwd(), 'supabase/config.toml'), 'utf8')
    const m = toml.match(/^\s*max_rows\s*=\s*(\d+)/m)
    expect(m, 'max_rows lipsește din supabase/config.toml').not.toBeNull()
    const maxRows = Number(m?.[1])
    expect(maxRows).toBeGreaterThan(0)
    const all = many(6000)
    for (const pages of [1, 2, 5, 19, 20, 21, 40, 100]) {
      const srv = server(() => all)
      const r = await fetchInvoicePrefix(srv.fetch, pages)
      // Nicio cerere nu atinge plafonul: un răspuns scurt e chiar sfârșitul.
      for (const [limit] of srv.calls) expect(limit, `pagini=${pages}`).toBeLessThan(maxRows)
      for (const [limit] of srv.calls) expect(limit).toBeLessThanOrEqual(INVOICE_FETCH_CHUNK + 1)
      // Control: prefixul întreg, în ordine, fără găuri.
      expect(r.shown.map((x) => x.id)).toEqual(all.slice(0, pages * INVOICE_PAGE_SIZE).map((x) => x.id))
      expect(r.hasMore).toBe(true)
    }
    // 20 de pagini = 1001 rânduri — exact cazul tăiat la 1000.
    expect(invoiceFetchLimit(20)).toBeGreaterThan(maxRows)
  })

  it('C6BR8: răspuns scurt = sfârșit; toate pline = mai sunt', async () => {
    // 1001 rânduri cerute, 1001 există: 1000 afișate + „mai sunt”.
    const full = await fetchInvoicePrefix(server(() => many(1001)).fetch, 20)
    expect(full.shown).toHaveLength(1000)
    expect(full.hasMore).toBe(true)
    // Exact 1000: ultimul răspuns e scurt → fără „mai sunt”.
    const cut = await fetchInvoicePrefix(server(() => many(1000)).fetch, 20)
    expect(cut.shown).toHaveLength(1000)
    expect(cut.hasMore).toBe(false)
    // Lista se termină în mijlocul unei bucăți: fără dubluri la graniță.
    const mid = await fetchInvoicePrefix(server(() => many(260)).fetch, 20)
    expect(mid.shown).toHaveLength(260)
    expect(mid.hasMore).toBe(false)
    expect(new Set(mid.shown.map((r) => r.id)).size).toBe(260)
  })

  it('C6BK1: coada citită înaintea unei facturi noi nu sare rândul de la graniță', async () => {
    const old = olds(300)
    let list = old
    const calls: Array<[number, number]> = []
    // Exact scenariul din recenzie: o cerere pe offset > 0 răspunde imediat
    // (înainte de factura nouă), apoi apare factura nouă; cererea pe offset 0
    // răspunde abia după. Citit PE RÂND, capul vine înaintea cozii, deci
    // rezultatul e un singur instantaneu (cel de dinaintea facturii noi).
    const fetch: InvoicePageFetcher = async (limit, offset) => {
      calls.push([limit, offset])
      if (offset > 0) {
        const got = list.slice(offset, offset + limit)
        list = [inv({ id: 'new' }), ...old]
        return got
      }
      await new Promise((r) => setTimeout(r, 0))
      return list.slice(offset, offset + limit)
    }
    const r = await fetchInvoicePrefix(fetch, 6)
    const ids = r.shown.map((x) => x.id)
    expect(ids).toContain('old249')
    expect(ids).toEqual(old.map((x) => x.id))
    expect(r.hasMore).toBe(false)
    // Capul a fost cerut ÎNAINTEA cozii.
    expect(calls[0]).toEqual([251, 0])

    // Control pozitiv: fără nicio scriere, o singură trecere.
    const quiet = server(() => old)
    const q = await fetchInvoicePrefix(quiet.fetch, 6)
    expect(q.shown.map((x) => x.id)).toEqual(old.map((x) => x.id))
    expect(q.hasMore).toBe(false)
    expect(quiet.calls).toEqual([
      [251, 0],
      [51, 250],
    ])
  })

  it('C6BK2: o schimbare între citiri reia citirea de la 0', async () => {
    const old = olds(300)
    let list = old
    let n = 0
    const fetch: InvoicePageFetcher = async (limit, offset) => {
      const got = list.slice(offset, offset + limit)
      // După prima cerere se emite o factură nouă (deasupra tuturor).
      if (++n === 1) list = [inv({ id: 'new' }), ...old]
      return got
    }
    const r = await fetchInvoicePrefix(fetch, 6)
    const ids = r.shown.map((x) => x.id)
    expect(ids[0]).toBe('new')
    expect(ids).toContain('old249')
    expect(ids).toHaveLength(300)
    expect(new Set(ids).size).toBe(300)
    // 301 facturi > 300 afișate: mai este una.
    expect(r.hasMore).toBe(true)

    // O factură DISPĂRUTĂ deasupra ancorei: tot reluare, fără gaură.
    const without10 = old.filter((x) => x.id !== 'old10')
    let list2 = old
    let m = 0
    const fetch2: InvoicePageFetcher = async (limit, offset) => {
      const got = list2.slice(offset, offset + limit)
      if (++m === 1) list2 = without10
      return got
    }
    const r2 = await fetchInvoicePrefix(fetch2, 6)
    expect(r2.shown.map((x) => x.id)).toEqual(without10.map((x) => x.id))
    expect(r2.hasMore).toBe(false)
  })

  it('C6BK3: o listă care se schimbă la fiecare încercare → eroare', async () => {
    let list = olds(300)
    let k = 0
    const fetch: InvoicePageFetcher = async (limit, offset) => {
      const got = list.slice(offset, offset + limit)
      list = [inv({ id: `new${k++}` }), ...list]
      return got
    }
    await expect(fetchInvoicePrefix(fetch, 6)).rejects.toThrow(INVOICE_PREFIX_UNSTABLE)
    expect(INVOICE_PREFIX_ATTEMPTS).toBeGreaterThan(1)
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

  it('C6BS1: seria cu cifre nu-și pierde cifrele', () => {
    const mv = inv({ oblio_series: 'MV01', oblio_number: '0012' })
    for (const q of ['MV01-0012', 'MV01 12', 'mv0112', 'MV01-012', 'mv01 0012', 'MV01 1'])
      expect(invoiceMatches(mv, q), q).toBe(true)
    for (const q of ['MV01-0013', 'MV01-0120', 'MV01 2', 'MV02-0012'])
      expect(invoiceMatches(mv, q), q).toBe(false)
    // Numărul întreg rămâne potrivire exactă și pe seria cu cifre.
    expect(invoiceMatches(inv({ oblio_series: 'MV01', oblio_number: '0120' }), 'MV01-0012')).toBe(false)
    // Control: seria fără cifre se comportă ca înainte.
    expect(invoiceMatches(inv(), 'MENU-0012')).toBe(true)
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
