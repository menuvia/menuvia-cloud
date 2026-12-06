// ─────────────────────────────────────────────────────────────
// Comenzile DESCHISE ale unei mese, înainte de dezactivare / ștergere
// (lotul C2c, dec 2026).
//
// Defectul: în „Mese & QR”, „Dezactivează” se aplica fără nicio întrebare, iar
// dialogul de ștergere spunea „Comenzile existente nu sunt afectate” — fals pe
// o masă cu clienți: ștergerea pune `orders.table_id` pe NULL (mig 003, `on
// delete set null`) și închide sesiunea QR a mesei (mig 084, cascade), deci
// ospătarul nu mai știe unde se servesc comenzile. Acum ambele acțiuni spun
// câte comenzi deschise are masa.
//
// „Deschisă” = orice stare în afara celor terminale (paid / cancelled /
// closed), paritate cu `order_terminal` din `advance_order`.
// ─────────────────────────────────────────────────────────────
import { supabase } from './supabase'

/** Stările în care o comandă e încheiată (nu mai ține masa ocupată). */
export const TERMINAL_ORDER_STATUSES = ['paid', 'cancelled', 'closed'] as const

/**
 * Numărul comenzilor deschise pe masă. `null` = necunoscut (eroare de rețea /
 * de drepturi): apelantul NU are voie să-l trateze drept „zero”.
 * Partenerul (mig 286) nu are citire pe `orders`, deci primește 0 rânduri
 * FĂRĂ eroare — pentru el avertismentul nu apare (rezidual consemnat).
 */
export async function countOpenTableOrders(
  restaurantId: string,
  tableId: string,
): Promise<number | null> {
  try {
    const { count, error } = await supabase
      .from('orders')
      .select('id', { count: 'exact', head: true })
      .eq('restaurant_id', restaurantId)
      .eq('table_id', tableId)
      .not('status', 'in', `(${TERMINAL_ORDER_STATUSES.join(',')})`)
    if (error || typeof count !== 'number') return null
    return count
  } catch {
    return null
  }
}
