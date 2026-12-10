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
// Prefixul se cere însă în BUCĂȚI de cel mult `INVOICE_FETCH_CHUNK` (+1)
// rânduri, toate în paralel (recenzie CodeRabbit pe #430): PostgREST taie
// TĂCUT orice răspuns la `max_rows` (1000 în supabase/config.toml), deci o
// singură cerere de 20 × 50 + 1 = 1001 primea 1000 de rânduri, „mai sunt” ieșea
// fals, iar facturile mai vechi deveneau de neatins — cu avertismentul de căutare
// parțială dispărut. O bucată e mereu mult sub plafon, deci un răspuns scurt
// înseamnă chiar sfârșitul listei (testul C6BR7 citește plafonul din config).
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

export interface InvoiceFetchChunk {
  limit: number
  offset: number
}

/** Cererile pentru prefixul de `pages` pagini: bucăți consecutive de
 *  `INVOICE_FETCH_CHUNK`, ultima cu rândul în plus. */
export function invoiceFetchPlan(pages: number): InvoiceFetchChunk[] {
  const total = invoiceFetchLimit(pages)
  const plan: InvoiceFetchChunk[] = []
  let offset = 0
  while (total - offset > INVOICE_FETCH_CHUNK + 1) {
    plan.push({ limit: INVOICE_FETCH_CHUNK, offset })
    offset += INVOICE_FETCH_CHUNK
  }
  plan.push({ limit: total - offset, offset })
  return plan
}

/** Lipește răspunsurile bucăților (în ordinea planului) și împarte în rândurile
 *  afișate și „mai sunt”. O bucată mai scurtă decât a cerut = sfârșitul listei:
 *  ce vine după ea nu se mai ia în seamă. „Mai sunt” doar când TOATE bucățile
 *  au venit pline (inclusiv rândul în plus). Rândurile cu același id (o
 *  factură nouă emisă între cereri împinge lista) apar o singură dată. */
export function mergeInvoiceChunks(
  chunks: Invoice[][],
  plan: InvoiceFetchChunk[],
  pages: number,
): { shown: Invoice[]; hasMore: boolean } {
  const cap = invoiceFetchLimit(pages) - 1
  const seen = new Set<string>()
  const rows: Invoice[] = []
  let full = true
  for (let i = 0; i < plan.length; i++) {
    const got = (chunks[i] ?? []).slice(0, plan[i].limit)
    for (const r of got) {
      if (seen.has(r.id)) continue
      seen.add(r.id)
      rows.push(r)
    }
    if (got.length < plan[i].limit) {
      full = false
      break
    }
  }
  // „Mai sunt” vine DOAR din `full`: fiecare bucată a întors exact cât a cerut,
  // inclusiv rândul în plus al ultimeia, deci serverul a dovedit că există mai
  // mult. NU din `rows.length` după dedup — o factură nouă între cereri dublează
  // un rând la granița bucăților, iar numărătoarea scade sub `cap` (recenzie).
  return { shown: rows.slice(0, cap), hasMore: full }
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
    if (inv.oblio_number) {
      const bare = unpadNumber(alnum(inv.oblio_number))
      const canon = `${alnum(inv.oblio_series ?? '')}${bare}`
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
