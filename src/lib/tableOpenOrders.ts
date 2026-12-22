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
// comenzi deschise are masa, iar ștergerea și câte plăți online are. Din mig
// 336 (lotul C5c) serverul REFUZĂ ștergerea unei mese folosite (`table_in_use`):
// numărătorile de aici sunt avertismentul de dinainte, autoritatea e trigger-ul.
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

/**
 * Ca `countOpenTableOrders`, pentru mai multe mese deodată (dezactivarea în lot
 * din „Mese & QR”, lotul C5b). Fără mese → 0, fără cerere; `null` = necunoscut.
 */
export async function countOpenOrdersOnTables(
  restaurantId: string,
  tableIds: readonly string[],
): Promise<number | null> {
  if (tableIds.length === 0) return 0
  try {
    const { count, error } = await supabase
      .from('orders')
      .select('id', { count: 'exact', head: true })
      .eq('restaurant_id', restaurantId)
      .in('table_id', [...tableIds])
      .not('status', 'in', `(${TERMINAL_ORDER_STATUSES.join(',')})`)
    if (error || typeof count !== 'number') return null
    return count
  } catch {
    return null
  }
}

/** Plățile online care contează pentru registru: încasate sau în curs. */
const LEDGER_TABLE_PAYMENT_STATUSES = ['processing', 'succeeded'] as const

/**
 * Numărul plăților online (încasate sau în curs) din sesiunile QR ale mesei —
 * pe care cascada 084 → 203 le-ar șterge, dacă mig 336 n-ar refuza. `null` =
 * necunoscut, NU „zero”. Citirea e `is_admin` (mig 203): exact cine poate
 * șterge mese din „Mese & QR”; partenerul (mig 286) nu e în funel, deci
 * primește 0 rânduri FĂRĂ eroare — pentru el avertismentul nu apare (rezidual
 * consemnat, ca la comenzi).
 *
 * Filtrul pe masă trece prin `table_sessions` (plata n-are `table_id`), iar
 * politicile celor două tabele NU sunt aceleași: `table_payments` e
 * `is_admin(restaurant_id)` (203, cu escape-ul `is_platform_admin()` din 186),
 * pe când `table_sessions: staff select` (084 → 297) cere un rând REAL în
 * `restaurant_memberships`. La o vizită de fondator (membership sintetic)
 * plățile se văd, sesiunile nu, iar `!inner` le-ar elimina pe toate → 0 fals
 * și ștergerea ar trece fără avertisment peste bani reali (recenzie CodeRabbit
 * pe #419). De aceea se verifică întâi că TOATE plățile din registru ale
 * restaurantului își văd sesiunea; dacă nu, rezultatul e `null` (fail-closed).
 */
export async function countTableOnlinePayments(
  restaurantId: string,
  tableId: string,
): Promise<number | null> {
  try {
    const statuses = [...LEDGER_TABLE_PAYMENT_STATUSES]
    const [all, visible, onTable] = await Promise.all([
      // Toate plățile din registru ale restaurantului, fără join.
      supabase
        .from('table_payments')
        .select('id', { count: 'exact', head: true })
        .eq('restaurant_id', restaurantId)
        .in('status', statuses),
      // Aceleași, dar doar cele a căror sesiune e vizibilă apelantului.
      supabase
        .from('table_payments')
        .select('id, table_sessions!inner(id)', { count: 'exact', head: true })
        .eq('restaurant_id', restaurantId)
        .in('status', statuses),
      // Cele de pe masa cerută.
      supabase
        .from('table_payments')
        .select('id, table_sessions!inner(table_id)', { count: 'exact', head: true })
        .eq('restaurant_id', restaurantId)
        .eq('table_sessions.table_id', tableId)
        .in('status', statuses),
    ])
    for (const r of [all, visible, onTable]) {
      if (r.error || typeof r.count !== 'number') return null
    }
    // Sesiuni invizibile → nu putem ști câte sunt pe masa asta.
    if (visible.count !== all.count) return null
    return onTable.count
  } catch {
    return null
  }
}
