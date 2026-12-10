// src/lib/invoiceList.ts — lista de facturi din fila Facturi (lotul C6b):
// pagini + căutare.
//
// Înainte, fila cerea O SINGURĂ dată primele 50 de facturi și nimic altceva:
// a 51-a factură (și toate cele mai vechi) nu se mai vedea nicăieri în
// Menuvia, iar o factură anume se găsea doar derulând. Acum lista se mărește pe
// pagini de `INVOICE_PAGE_SIZE` („Încarcă mai multe”) și se filtrează după
// număr, client sau CUI.
//
// Paginarea re-citește prefixul de la 0 (pagini × mărime + 1 rânduri), nu doar
// pagina nouă: o factură nouă emisă între două apăsări ar împinge lista cu un
// rând, iar o pagină cerută singură pe offset ar DUBLA un rând și ar sări altul.
// Rândul în plus (+1) spune dacă mai există facturi, fără o cerere de numărare.
//
// Prefixul se cere în BUCĂȚI de cel mult `INVOICE_FETCH_CHUNK` (+1) rânduri
// (recenzie CodeRabbit pe #430): PostgREST taie TĂCUT orice răspuns la
// `max_rows` (1000 în supabase/config.toml), deci o singură cerere de
// 20 × 50 + 1 = 1001 primea 1000 de rânduri, „mai sunt” ieșea fals, iar
// facturile mai vechi deveneau de neatins. O bucată e mereu mult sub plafon,
// deci un răspuns scurt înseamnă chiar sfârșitul listei (testul C6BR7).
//
// Bucățile se citesc PE RÂND, cu o SUPRAPUNERE de un rând (recenzie CodeRabbit
// pe #420): RPC-ul `list_invoices_for_restaurant` (mig 269) are doar
// limit/offset, fără cursor, iar lotul nu are migrații. Citite în paralel,
// bucățile erau instantanee DIFERITE: coada (offset 250) citită înaintea unei
// facturi noi și capul (offset 0) după ea lăsau pe dinafară exact rândul de la
// graniță, iar coada scurtă stingea „mai sunt” și nota de căutare parțială.
// Acum fiecare bucată începe cu ULTIMUL rând al celei dinainte (ancora), care
// trebuie să fie EXACT primul rând întors: orice factură apărută sau dispărută
// deasupra ancorei o mută din poziția 0, iar atunci citirea se reia de la 0
// (de cel mult `INVOICE_PREFIX_ATTEMPTS` ori, apoi eroare — niciodată o listă
// cu o gaură prezentată drept completă). Cât timp ancora stă pe loc, nimic nu
// s-a schimbat deasupra ei între citiri, deci bucățile alcătuiesc UN singur
// prefix. Rezidual consemnat: ordinea e doar `created_at desc` (fără id ca
// departajare, în RPC); dacă ancora face parte dintr-un grup de facturi cu
// ACELAȘI moment, două dintre ele, de o parte și de alta a ancorei, pot schimba
// locul între cereri fără s-o mute. Facturile se creează una câte una, deci
// practic nu apare.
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

/** Cel mult atâtea rânduri (+1 pe ultima bucată) într-o singură cerere —
 *  mult sub `max_rows` al PostgREST, ca niciun răspuns să nu fie tăiat. */
export const INVOICE_FETCH_CHUNK = 250

/** Câte facturi cere ecranul pentru `pages` pagini: una în plus, ca să știe
 *  dacă mai sunt. */
export function invoiceFetchLimit(pages: number): number {
  return Math.max(1, Math.floor(pages)) * INVOICE_PAGE_SIZE + 1
}

/** Câte citiri complete se încearcă dacă lista se schimbă în timpul citirii. */
export const INVOICE_PREFIX_ATTEMPTS = 3

/** O cerere de facturi: `limit` rânduri de la `offset`, ordinea serverului. */
export type InvoicePageFetcher = (limit: number, offset: number) => Promise<Invoice[]>

export const INVOICE_PREFIX_UNSTABLE =
  'Lista de facturi s-a schimbat în timpul încărcării. Reîncearcă.'

// O citire a prefixului, pe bucăți consecutive cu un rând de suprapunere.
// `null` = lista s-a schimbat deasupra ancorei între două cereri.
async function readInvoicePrefixOnce(
  fetchPage: InvoicePageFetcher,
  total: number,
): Promise<{ rows: Invoice[]; more: boolean } | null> {
  const rows: Invoice[] = []
  const seen = new Set<string>()
  let offset = 0
  let anchor: string | null = null
  // Plasă contra unei bucle fără sfârșit (fiecare pas avansează oricum).
  const maxRequests = 2 * Math.ceil(total / INVOICE_FETCH_CHUNK) + 4
  for (let i = 0; i < maxRequests; i++) {
    const need = total - rows.length
    const limit = Math.min(INVOICE_FETCH_CHUNK + 1, need + (anchor === null ? 0 : 1))
    const got = (await fetchPage(limit, offset)).slice(0, limit)
    let start = 0
    if (anchor !== null) {
      // Ancora trebuie să fie EXACT primul rând: altfel ceva a apărut sau a
      // dispărut deasupra ei și bucățile nu mai sunt același prefix.
      if (got[0]?.id !== anchor) return null
      start = 1
    }
    for (const r of got.slice(start)) {
      if (seen.has(r.id)) continue
      seen.add(r.id)
      rows.push(r)
    }
    // Răspuns scurt = sfârșitul listei; „mai sunt” doar dacă a venit și
    // rândul în plus.
    if (got.length < limit) return { rows, more: rows.length >= total }
    if (rows.length >= total) return { rows, more: true }
    anchor = got[got.length - 1].id
    offset += got.length - 1
  }
  return null
}

/** Prefixul de `pages` pagini, citit consistent (vezi antetul): rândurile
 *  afișate și „mai sunt”. Aruncă dacă lista se schimbă la fiecare încercare. */
export async function fetchInvoicePrefix(
  fetchPage: InvoicePageFetcher,
  pages: number,
): Promise<{ shown: Invoice[]; hasMore: boolean }> {
  const total = invoiceFetchLimit(pages)
  for (let attempt = 0; attempt < INVOICE_PREFIX_ATTEMPTS; attempt++) {
    const r = await readInvoicePrefixOnce(fetchPage, total)
    if (r) return { shown: r.rows.slice(0, total - 1), hasMore: r.more }
  }
  throw new Error(INVOICE_PREFIX_UNSTABLE)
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
    // Textul CU zerouri de umplutură („MENU-0012”, „MENU-012”, „0012”): omul a
    // tastat numărul întreg → potrivire EXACTĂ pe numărul curățat, și regula se
    // aplică ÎNAINTEA oricărei comparații pe subșir (recenzie CodeRabbit pe
    // #430): altfel „menu012” e subșir al lui „menu0120” și „MENU-012” găsea
    // 0120. Fără zerouri („menu 12”, „menu 1”, „993”): potrivire parțială.
    const uq = unpadQuery(qa)
    const padded = uq !== qa
    const series = alnum(inv.oblio_series ?? '')
    // Textul începe cu seria facturii, urmată doar de cifre (recenzie
    // CodeRabbit pe #420): seria se potrivește ÎNTÂI, exact, iar zerourile de
    // umplutură se scot DOAR din restul, adică din număr. Curățarea pe tot
    // textul mânca cifrele seriei: „MV01-0012” devenea `mv10012`, iar factura
    // MV01 / 0012 (`mv0112`) nu mai era găsită. Pentru aceste texte decizia pe
    // număr e aici: cu zerouri = număr întreg, potrivire EXACTĂ; fără = început
    // de număr („menu 1” găsește 0012, ca înainte).
    const rest = series && qa.startsWith(series) ? qa.slice(series.length) : null
    if (inv.oblio_number && rest !== null && /^\d*$/.test(rest)) {
      const bare = unpadNumber(alnum(inv.oblio_number))
      const restBare = unpadNumber(rest)
      const restPadded = restBare !== rest
      if (restPadded ? restBare === bare : bare.startsWith(rest)) return true
    } else if (inv.oblio_number) {
      const bare = unpadNumber(alnum(inv.oblio_number))
      const canon = `${series}${bare}`
      if (padded) {
        if (canon === uq || bare === uq) return true
      } else {
        const number = `${inv.oblio_series ?? ''}${inv.oblio_number}`
        if (alnum(number).includes(qa) || alnum(inv.oblio_number).includes(qa) || canon.includes(uq)) return true
      }
    } else if (!padded && inv.oblio_series && alnum(inv.oblio_series).includes(qa)) {
      return true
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
