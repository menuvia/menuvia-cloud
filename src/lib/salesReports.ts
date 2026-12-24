// src/lib/salesReports.ts — „Top produse” și „Bon mediu”, din sursa unică din
// bază (mig 338, lotul C6c).
//
// Definițiile stau în SQL, nu aici:
//   • `get_top_products` — VÂNZĂRI (comenzi `paid`; pe un local fără bani și
//     cele `closed`), pe momentul vânzării; valoarea liniei = `item_total` (cu
//     opțiuni/extra) × factorul de reducere `total/subtotal` (ca raportul TVA,
//     mig 272). `revenue` e NULL fără `fiscal_receipt` (regula de aur în date).
//   • `get_average_ticket` — venit încasat / comenzi plătite DISTINCTE, din
//     `v_order_payment_methods` (267), pe ziua românească a încasării, interval
//     INCLUSIV — aceeași fereastră ca defalcarea pe metodă (268).
// Ambele filele (Vânzări și Statistici) le citesc de aici: înainte Statistici
// împărțea venitul la TOATE comenzile create (și cele deschise), Vânzări la
// cele plătite — două cifre diferite pentru același „Bon mediu”.
//
// Bază fără mig 338 (frontend deployat înaintea migrației, ca peste tot în
// repo): DOAR pe PGRST202 (funcția lipsește). `fetchTopProducts` întoarce
// atunci `null` — apelantul păstrează calea lui veche; `fetchAverageTicket`
// calculează aceeași definiție din comenzile plătite (`paid_amount ?? total`,
// formula de dinainte din Vânzări). Orice altă eroare URCĂ: un refuz real nu
// are voie să fie mascat de o a doua cerere (tiparul lib/dailyPayments.ts).
import { supabase } from './supabase'
import { DEFAULT_RESTAURANT_TZ, zonedDayRange } from './dates'

export interface TopProduct {
  /** NULL = produs șters din meniu (grupat pe nume). */
  productId: string | null
  name: string
  emoji: string | null
  qty: number
  orders: number
  /** NULL = fără bani pe acest plan (sau necunoscut). */
  revenue: number | null
}

export interface AverageTicket {
  paidOrders: number
  revenue: number
  /** NULL = nicio comandă plătită în interval. */
  avgTicket: number | null
}

export type TopProductsSort = 'quantity' | 'revenue'

/** Funcția lipsește din cache-ul de schemă al PostgREST (bază fără mig 338). */
export function isMissingFunction(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: unknown }).code === 'PGRST202'
}

const num = (v: unknown): number => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}
const numOrNull = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/**
 * Bonul mediu — oglinda din client a definiției din `get_average_ticket`,
 * folosită DOAR de rezerva fără mig 338: venit / comenzi plătite, rotunjit la
 * bani, NULL fără nicio comandă (nu 0 — „nicio vânzare” ≠ „vânzări de 0 lei”).
 *
 * Rotunjirea e cea a lui `round(numeric, 2)` din Postgres: jumătatea se duce
 * DEPARTE de zero. Pe cenți ÎNTREGI, nu pe float: 2,01 / 2 = 1,005 e în float
 * puțin sub jumătate, deci `Math.round` dădea 1,00 unde RPC-ul dă 1,01.
 */
export function averageTicket(revenue: number, paidOrders: number): number | null {
  if (!(paidOrders > 0) || !Number.isFinite(revenue)) return null
  const cents = Math.round(Math.abs(revenue) * 100)
  const avgCents = Math.floor((2 * cents + paidOrders) / (2 * paidOrders))
  return (revenue < 0 ? -avgCents : avgCents) / 100
}

/** Un rând din `get_top_products` → forma clientului. */
export function toTopProduct(r: Record<string, unknown>): TopProduct {
  return {
    productId: typeof r.product_id === 'string' ? r.product_id : null,
    name: String(r.product_name ?? ''),
    emoji: typeof r.emoji === 'string' && r.emoji ? r.emoji : null,
    qty: num(r.quantity),
    orders: num(r.order_count),
    revenue: numOrNull(r.revenue),
  }
}

/**
 * Top produse pe vânzările din [fromISO, toISO] (instante, ambele INCLUSIVE —
 * aceleași granițe ca restul filei). `null` = RPC-ul lipsește (bază fără 338).
 */
export async function fetchTopProducts(
  restaurantId: string,
  fromISO: string,
  toISO: string,
  opts: { limit?: number; sort?: TopProductsSort } = {},
): Promise<TopProduct[] | null> {
  const { data, error } = await supabase.rpc('get_top_products', {
    p_restaurant_id: restaurantId,
    p_from: fromISO,
    p_to: toISO,
    p_limit: opts.limit ?? 10,
    p_sort: opts.sort ?? 'quantity',
  })
  if (error) {
    if (isMissingFunction(error)) return null
    throw error
  }
  return (Array.isArray(data) ? (data as Record<string, unknown>[]) : []).map(toTopProduct)
}

const PAGE = 1000

/** Rezerva fără mig 338: aceeași definiție, din comenzile plătite (paginat). */
async function averageTicketFromOrders(restaurantId: string, from: string, to: string): Promise<AverageTicket> {
  const startISO = zonedDayRange(from, DEFAULT_RESTAURANT_TZ).from
  const endISO = zonedDayRange(to, DEFAULT_RESTAURANT_TZ).to
  let revenue = 0
  let paidOrders = 0
  for (let lo = 0; ; lo += PAGE) {
    const { data, error } = await supabase
      .from('orders')
      .select('id, total, paid_amount')
      .eq('restaurant_id', restaurantId)
      .eq('status', 'paid')
      .gte('paid_at', startISO)
      .lte('paid_at', endISO)
      .order('paid_at', { ascending: true })
      .order('id', { ascending: true })
      .range(lo, lo + PAGE - 1)
    if (error) throw error
    const rows = Array.isArray(data) ? (data as Record<string, unknown>[]) : []
    for (const o of rows) revenue += num(o.paid_amount ?? o.total)
    paidOrders += rows.length
    if (rows.length < PAGE) break
  }
  return { paidOrders, revenue, avgTicket: averageTicket(revenue, paidOrders) }
}

/**
 * Bonul mediu pe zilele românești [from, to] (YYYY-MM-DD, ambele INCLUSIVE).
 * Pe o bază fără mig 338 cade pe aceeași definiție calculată din comenzi.
 */
export async function fetchAverageTicket(restaurantId: string, from: string, to: string): Promise<AverageTicket> {
  const { data, error } = await supabase.rpc('get_average_ticket', {
    p_restaurant_id: restaurantId,
    p_from: from,
    p_to: to,
  })
  if (error) {
    if (isMissingFunction(error)) return averageTicketFromOrders(restaurantId, from, to)
    throw error
  }
  const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | undefined
  if (!row) return { paidOrders: 0, revenue: 0, avgTicket: null }
  return { paidOrders: num(row.paid_orders), revenue: num(row.revenue), avgTicket: numOrNull(row.avg_ticket) }
}
