// src/lib/invoiceList.ts — lista de facturi din fila Facturi (lotul C6b):
// pagini + căutare.
//
// Înainte, fila cerea O SINGURĂ dată primele 50 de facturi și nimic altceva:
// a 51-a factură (și toate cele mai vechi) nu se mai vedea nicăieri în
// Menuvia, iar o factură anume se găsea doar derulând. Acum lista se mărește pe
// pagini de `INVOICE_PAGE_SIZE` („Încarcă mai multe”) și se filtrează după
// număr, client sau CUI.
//
// Paginarea re-citește prefixul de la 0 (limită = pagini × mărime + 1), nu pe
// offset: o factură nouă emisă între două pagini ar împinge lista cu un rând,
// iar o pagină cerută pe offset ar DUBLA un rând și ar sări altul. Rândul în
// plus (+1) spune dacă mai există facturi, fără o cerere de numărare.
//
// Căutarea e pe facturile ÎNCĂRCATE (RPC-ul `list_invoices_for_restaurant`,
// mig 269, nu are filtru, iar lotul nu are migrații) — ecranul o spune explicit
// cât timp mai sunt facturi neîncărcate, ca „nicio factură găsită” să nu mintă.
//
// Textele sunt în română și stau aici, nu în componentă: Facturile sunt ecran
// fiscal al Planului 3 (lib/fiscalScreens.ts — rămân în română în orice limbă a
// personalului), ca `FISCAL_CONFIRM`.
import type { Invoice } from './invoices'

export const INVOICE_PAGE_SIZE = 50

/** Câte facturi cere ecranul pentru `pages` pagini: una în plus, ca să știe
 *  dacă mai sunt. */
export function invoiceFetchLimit(pages: number): number {
  return Math.max(1, Math.floor(pages)) * INVOICE_PAGE_SIZE + 1
}

/** Împarte răspunsul în rândurile afișate și „mai sunt”. */
export function splitInvoicePage(rows: Invoice[], pages: number): { shown: Invoice[]; hasMore: boolean } {
  const cap = invoiceFetchLimit(pages) - 1
  return { shown: rows.slice(0, cap), hasMore: rows.length > cap }
}

// Minuscule, fără diacritice (ș/ş, ț/ţ inclusiv), spații comasate.
function norm(v: string): string {
  return v
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

// Doar litere și cifre: „MENU-0012”, „menu 0012” și „MENU0012” se compară la fel.
function alnum(v: string): string {
  return norm(v).replace(/[^a-z0-9]/g, '')
}

// Zerourile de umplutură ale numărului scoase: „menu 12” trebuie să găsească
// seria MENU cu numărul 0012 (recenzie CodeRabbit pe #420 — `menu12` nu e
// subșir al lui `menu0012`). Pe factură numărul e câmp separat, deci se
// curăță doar el; în textul căutat se curăță rula de cifre de la FINAL, doar
// când stă la început sau după o literă (o serie cu cifre, „MV2026”, rămâne
// neatinsă).
function unpadNumber(v: string): string {
  return v.replace(/^0+(?=\d)/, '')
}
function unpadQuery(qa: string): string {
  return qa.replace(/(^|[a-z])0+(?=\d+$)/, '$1')
}

// CUI-ul fără prefixul RO: în baza de date apare și cu, și fără.
function cuiDigits(v: string): string {
  return alnum(v).replace(/^ro/, '')
}

/** O factură se potrivește cu textul căutat (gol = toate) după client, număr
 *  (serie + număr, în orice formă) sau CUI (cu sau fără RO, și parțial). */
export function invoiceMatches(inv: Invoice, query: string): boolean {
  const q = norm(query)
  if (!q) return true
  if (norm(inv.customer_name ?? '').includes(q)) return true
  const qa = alnum(q)
  if (qa) {
    const number = `${inv.oblio_series ?? ''}${inv.oblio_number ?? ''}`
    if (number && alnum(number).includes(qa)) return true
    if (inv.oblio_number && alnum(inv.oblio_number).includes(qa)) return true
    if (inv.oblio_number) {
      const bare = unpadNumber(alnum(inv.oblio_number))
      const canon = `${alnum(inv.oblio_series ?? '')}${bare}`
      const uq = unpadQuery(qa)
      // Fără zerouri de umplutură în text („menu 12”, „menu 1”): potrivire
      // parțială. CU zerouri („MENU-0012”, „MENU-012”): omul a tastat numărul
      // întreg → potrivire EXACTĂ, altfel „MENU-0012” ar găsi și 0120–0129 /
      // 1200–1299 (verificarea adversarială pe #420).
      if (uq === qa ? canon.includes(uq) : canon === uq || bare === uq) return true
    }
  }
  const qd = cuiDigits(q)
  if (/^\d+$/.test(qd) && inv.customer_cif && cuiDigits(inv.customer_cif).includes(qd)) return true
  return false
}

export function filterInvoices(rows: Invoice[], query: string): Invoice[] {
  return query.trim() ? rows.filter((r) => invoiceMatches(r, query)) : rows
}

// „20 de facturi”, „101 facturi”: „de” când ultimele două cifre sunt 00 sau 20–99 (nu la 0).
function roDe(n: number): string {
  const r = n % 100
  return n !== 0 && (r === 0 || r >= 20) ? ' de' : ''
}

export const INVOICE_LIST_COPY = {
  search_label: 'Caută factura',
  search_placeholder: 'Caută după număr, client sau CUI',
  load_more: 'Încarcă mai multe facturi',
  no_match: 'Nicio factură nu se potrivește căutării.',
  /** Câte rânduri se văd după filtrare, din câte sunt încărcate. */
  matchCount: (n: number, loaded: number): string =>
    `${n === 1 ? '1 factură găsită' : `${n}${roDe(n)} facturi găsite`} din cele ${loaded} încărcate`,
  /** Căutarea acoperă doar ce e încărcat: spus explicit cât mai sunt facturi. */
  partialSearch: 'Căutarea acoperă doar facturile încărcate — încarcă mai multe ca să cauți și în cele mai vechi.',
} as const
