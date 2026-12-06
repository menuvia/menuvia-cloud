// src/lib/kitchenTickets.ts — reguli pure pentru coada de tichete de bucătărie
// (mig 227/333), folosite de BridgeTab.

/** Coloanele citite de BridgeTab. `is_cancellation` + statusul comenzii (mig
 *  333) decid butonul „Reîncearcă”; varianta veche rămâne pentru o bază fără
 *  333 (frontend deployat înaintea migrației — coloana lipsă ar goli lista). */
export const KITCHEN_TICKET_COLUMNS_LEGACY = 'id,order_id,status,error_code,retry_count,is_reprint,created_at'
export const KITCHEN_TICKET_COLUMNS = `${KITCHEN_TICKET_COLUMNS_LEGACY},is_cancellation,order:orders(status)`

export interface KitchenTicketRetryShape {
  status: string
  /** Tichetul ANULAT (mig 333); absent pe o bază fără 333. */
  is_cancellation?: boolean | null
  /** Comanda tichetului (embed PostgREST); absentă pe varianta veche. */
  order?: { status?: string | null } | null
}

/**
 * Oglinda lui `kitchen_ticket_retry` (mig 333): se retrimite doar un tichet
 * `error`/`cancelled`, iar pe o comandă ANULATĂ doar tichetul ANULAT — munca
 * unei comenzi anulate nu se mai tipărește (serverul o refuză cu
 * `order_cancelled`). Fără statusul comenzii (bază veche) butonul rămâne, ca
 * înainte: decide serverul.
 */
export function canRetryKitchenTicket(t: KitchenTicketRetryShape): boolean {
  if (t.status !== 'error' && t.status !== 'cancelled') return false
  if (t.order?.status === 'cancelled' && t.is_cancellation !== true) return false
  return true
}

/** Răspunsul `{ok:false, reason}` al RPC-urilor de staff pe tichete — o
 *  eroare reală (până acum un refuz trecea TĂCUT: lista se reîncărca, nimic
 *  nu spunea de ce tichetul n-a plecat). Mesajul e intern; ecranul afișează
 *  textul lui de rezervă. */
export function kitchenTicketRefusal(data: unknown): Error | null {
  if (data && typeof data === 'object' && (data as { ok?: unknown }).ok === false) {
    const reason = (data as { reason?: unknown }).reason
    return new Error(`kitchen ticket action refused: ${typeof reason === 'string' ? reason : 'unknown'}`)
  }
  return null
}
