// ─────────────────────────────────────────────────────────────
// Comenzile DESCHISE ale unei mese, înainte de dezactivare / ștergere
// (lotul C2c, dec 2026).
//
// Defectul: în „Mese & QR”, „Dezactivează” se aplica fără nicio întrebare, iar
// dialogul de ștergere spunea „Comenzile existente nu sunt afectate” — fals pe
// o masă cu clienți: ștergerea pune `orders.table_id` pe NULL (mig 003, `on
// delete set null`) și ȘTERGE sesiunile QR ale mesei (mig 084, cascade) —
// împreună cu plățile online ale acelor sesiuni (`table_payments`, mig 203,
// tot cascade), deci ospătarul nu mai știe unde se servesc comenzile, iar
// registrul plăților online pierde rânduri. Acum ambele acțiuni spun câte
// comenzi deschise are masa, iar ștergerea spune și câte plăți online pierde.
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

/** Plățile online care contează pentru registru: încasate sau în curs. */
export const LEDGER_TABLE_PAYMENT_STATUSES = ['processing', 'succeeded'] as const

/**
 * Numărul plăților online (încasate sau în curs) din sesiunile QR ale mesei —
 * pe care ștergerea mesei le-ar șterge în cascadă (084 → 203). `null` =
 * necunoscut, NU „zero”. Citirea e `is_admin` (mig 203): exact cine poate
 * șterge mese din „Mese & QR”; partenerul (mig 286) nu e în funel, deci
 * primește 0 rânduri FĂRĂ eroare — pentru el avertismentul nu apare (rezidual
 * consemnat, ca la comenzi).
 */
export async function countTableOnlinePayments(
  restaurantId: string,
  tableId: string,
): Promise<number | null> {
  try {
    const { count, error } = await supabase
      .from('table_payments')
      .select('id, table_sessions!inner(table_id)', { count: 'exact', head: true })
      .eq('restaurant_id', restaurantId)
      .eq('table_sessions.table_id', tableId)
      .in('status', [...LEDGER_TABLE_PAYMENT_STATUSES])
    if (error || typeof count !== 'number') return null
    return count
  } catch {
    return null
  }
}
