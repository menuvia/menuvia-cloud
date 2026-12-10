// =============================================================
// Menuvia — src/lib/cancellations.ts
// Cine a anulat comanda (mig 342, decizie de fondator): ospătarul poate anula,
// bucătăria nu, iar TOT personalul vede cine a anulat și de ce.
//
// Numele vine din RPC-ul DEFINER `list_recent_cancellations` (gate `is_member`):
// `profiles` e citibil doar de titularul lui (RLS 262), deci un coleg nu poate
// citi numele direct. RPC-ul întoarce doar `full_name` — nimic altceva din profil.
// =============================================================

import { supabase } from './supabase'

export interface RecentCancellation {
  order_id: string
  table_name: string | null
  source: string
  total: number
  cancelled_at: string
  cancel_reason: string | null
  /**
   * NULL = fără autor cunoscut: janitorul 288, cont șters (SET NULL), anulare
   * de DINAINTEA mig 342 (fără backfill) sau `sub` fără cont. NULL singur NU
   * înseamnă „automat” — vezi `describeCanceller`.
   */
  cancelled_by: string | null
  /** NULL când profilul n-are nume (sau contul a fost șters). */
  cancelled_by_name: string | null
}

/**
 * Motivul scris de janitorul `expire_stale_orders` (mig 288) — SINGURUL
 * anulator fără autor. Contract cu SQL-ul: CN1 (cancellations.test.ts) cere
 * ca ultima definiție a funcției să conțină exact acest literal.
 */
export const AUTO_EXPIRE_CANCEL_REASON = 'Expirată automat (neprocesată)'

/**
 * Cine a anulat: automat (janitorul), un coleg fără nume, numele lui, sau
 * necunoscut (fără autor, dar nu janitorul — anulare de dinaintea mig 342,
 * cont șters). „Automat” NU se deduce din NULL singur: ar atribui mașinii o
 * anulare făcută de un om.
 */
export type CancellerKind =
  | { kind: 'auto' }
  | { kind: 'unknown' }
  | { kind: 'unnamed' }
  | { kind: 'named'; name: string }

/** Pur: din rândul serverului, ce afișăm la „Anulată de …". */
export function describeCanceller(
  c: Pick<RecentCancellation, 'cancelled_by' | 'cancelled_by_name' | 'cancel_reason'>,
): CancellerKind {
  if (c.cancelled_by == null) {
    return (c.cancel_reason ?? '').trim() === AUTO_EXPIRE_CANCEL_REASON ? { kind: 'auto' } : { kind: 'unknown' }
  }
  const name = (c.cancelled_by_name ?? '').trim()
  return name ? { kind: 'named', name } : { kind: 'unnamed' }
}

/**
 * Anulările din ultimele `hours` ore (serverul plafonează 1–48, maxim 50).
 * ARUNCĂ un `Error` real la eșec (cu `code`), ca `createOrder` — apelantul
 * decide (panoul tace pe eroare: o listă goală falsă ar minți).
 */
export async function fetchRecentCancellations(
  restaurantId: string,
  hours = 12,
): Promise<RecentCancellation[]> {
  const { data, error } = await supabase.rpc('list_recent_cancellations', {
    p_restaurant_id: restaurantId,
    p_hours: hours,
  })
  if (error) {
    const err = new Error(error.message || 'list_recent_cancellations failed') as Error & { code?: string }
    if (error.code) err.code = error.code
    throw err
  }
  if (!Array.isArray(data)) return []
  return (data as RecentCancellation[]).map((r) => ({ ...r, total: Number(r.total) }))
}
