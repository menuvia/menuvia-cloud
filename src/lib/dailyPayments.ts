// src/lib/dailyPayments.ts — defalcarea zilnică pe metodă de plată pentru un
// INTERVAL de zile (lotul C6b).
//
// Sursa rapidă e RPC-ul `get_daily_payments_by_method(uuid, date, date)` (mig
// 268): filtrul pe `paid_at` e SARGABIL, deci folosește indexul
// `orders (restaurant_id, paid_at) WHERE status='paid'` (mig 244) și costul
// crește cu fereastra CERUTĂ. View-ul `v_daily_payments_by_method` grupează pe
// o expresie (ziua românească a lui `paid_at`), iar un filtru pe ea nu e
// sargabil: agregă TOT istoricul restaurantului și abia apoi taie fereastra.
// Rezultatele sunt identice (DP1–DP5); RPC-ul e INVOKER, deci RLS-ul și gate-ul
// fiscal vin moștenite din `v_order_payment_methods`, ca la view.
//
// Fallback-ul pe view rămâne (frontend deployat înaintea migrației — ca peste
// tot în repo) și se ia DOAR pe PGRST202 (funcția lipsește din cache-ul de
// schemă). Orice altă eroare se ARUNCĂ: un refuz real (RLS, rețea) nu are voie
// să fie mascat de o a doua cerere care ar putea da altceva.
//
// `null` = SURSA UNICĂ LIPSEȘTE CONFIRMAT (nici funcția din 268, nici view-ul
// din 267 nu există — PGRST205/42P01 pe view după PGRST202 pe RPC). DOAR
// atunci apelantul are voie să cadă pe bucketarea veche pe enum; orice altă
// eroare URCĂ (recenzie CodeRabbit pe #420): altfel un blip de rețea pe RPC
// transforma tăcut un split 47 cash / 41 card în 88 lei „Alte metode”.
//
// Ambele căi sunt PAGINATE: PostgREST trunchiază TĂCUT la `max-rows` (1000)
// și setul întors de o funcție, nu doar un SELECT pe tabel. Un rând pe zi,
// deci un interval mai lung de 1000 de zile s-ar tăia; `day` e unic per
// restaurant, deci o ordine total-deterministă pentru paginare.
import { supabase } from './supabase'

export const DAILY_PAYMENT_COLUMNS =
  'day, cash_revenue, card_revenue, voucher_revenue, online_revenue, other_revenue, total_revenue'

export type DailyPaymentRow = Record<string, unknown>

const PAGE = 1000

interface PageResult {
  data: unknown
  error: { message?: string; code?: string } | null
}

async function allPages(page: (lo: number, hi: number) => PromiseLike<PageResult>): Promise<DailyPaymentRow[]> {
  const out: DailyPaymentRow[] = []
  for (let lo = 0; ; lo += PAGE) {
    const { data, error } = await page(lo, lo + PAGE - 1)
    if (error) throw error
    const rows = Array.isArray(data) ? (data as DailyPaymentRow[]) : []
    out.push(...rows)
    if (rows.length < PAGE) return out
  }
}

/** Funcția lipsește din cache-ul de schemă al PostgREST (bază fără mig 268). */
function isMissingFunction(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { code?: unknown }).code === 'PGRST202'
}

/** Relația (view-ul) lipsește: PGRST205 în PostgREST 12+, 42P01 în versiunile vechi. */
function isMissingRelation(e: unknown): boolean {
  if (typeof e !== 'object' || e === null) return false
  const code = (e as { code?: unknown }).code
  return code === 'PGRST205' || code === '42P01'
}

/**
 * Rândurile zilnice (`day` = ziua românească a încasării) între `from` și `to`
 * (YYYY-MM-DD, ambele INCLUSIVE). Întoarce `null` DOAR când lipsesc atât
 * RPC-ul, cât și view-ul (bază dinaintea mig 267); orice altă eroare se aruncă.
 */
export async function fetchDailyPaymentsByMethod(
  restaurantId: string,
  from: string,
  to: string,
): Promise<DailyPaymentRow[] | null> {
  try {
    return await allPages((lo, hi) =>
      supabase
        .rpc('get_daily_payments_by_method', { p_restaurant_id: restaurantId, p_from: from, p_to: to })
        .order('day', { ascending: true })
        .range(lo, hi),
    )
  } catch (e) {
    if (!isMissingFunction(e)) throw e
  }
  try {
    return await allPages((lo, hi) =>
      supabase
        .from('v_daily_payments_by_method')
        .select(DAILY_PAYMENT_COLUMNS)
        .eq('restaurant_id', restaurantId)
        .gte('day', from)
        .lte('day', to)
        .order('day', { ascending: true })
        .range(lo, hi),
    )
  } catch (e) {
    if (isMissingRelation(e)) return null
    throw e
  }
}
