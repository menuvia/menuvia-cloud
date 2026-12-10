// src/lib/statusLabels.ts — numele stărilor pe ecranele personalului (lotul C2f).
//
// Aceeași stare are ACELAȘI nume pe orice ecran: cardul ospătarului, coloanele
// Bucătăriei, secțiunea „Gata de servit”, „Stadiu mese” (grilă + hartă), harta
// sălii din editor și fila Rezervări. Înainte fiecare ecran își ținea harta lui
// (orders/kitchen/waiter/floorplan/reservations + `STATUS_META` din constants +
// `RESERVATION_STATUS_LABEL`), iar numele divergeau: „În preparare” pe card vs
// „În pregătire” în Bucătărie, „Cheamă” pe hartă vs „Cheamă ospătar” la Ospătar.
//
// Textele stau în blocul `status_*` din namespace-ul `common` (încărcat deja de
// toate ecranele de personal, deci fără chunk nou); aici e DOAR legătura
// stare → cheie. Pur: importă doar TIPURILE dicționarului. Clichetul
// `tests/functions/status-labels-ratchet.test.js` (NR1–NR4) pică pe o etichetă
// de stare definită altundeva. Fluxul oaspetelui (OrderTracker, 7 limbi, GI2)
// are tonul și dicționarul lui (`PUBLIC_MENU_STRINGS`) și nu trece pe aici.
import type { StringKey, Translator } from '../i18n/core'
import type commonRo from '../i18n/ns/common/ro'
import type { ReservationStatus } from '../hooks/useReservations'
import type { OrderStatus } from './orders'

type CommonKey = StringKey<typeof commonRo>
type CommonT = Pick<Translator<typeof commonRo>, 't'>

/** Stările unei MESE afișate personalului: cele patru ale hărții din editor
 *  (`TableStatus`, lib/floorPlan) + cele două ale „Stadiu mese” (`ready` = are
 *  o comandă gata de servit, `bill` = clientul cere nota). */
export type TableStateName = 'free' | 'occupied' | 'calling' | 'reserved' | 'ready' | 'bill'

const ORDER_STATUS_KEY = {
  new: 'status_order_new',
  confirmed: 'status_order_confirmed',
  preparing: 'status_order_preparing',
  ready: 'status_order_ready',
  served: 'status_order_served',
  paid: 'status_order_paid',
  cancelled: 'status_order_cancelled',
  closed: 'status_order_closed',
} as const satisfies Record<OrderStatus, CommonKey>

const TABLE_STATE_KEY = {
  free: 'status_table_free',
  occupied: 'status_table_occupied',
  calling: 'status_table_calling',
  reserved: 'status_table_reserved',
  ready: 'status_table_ready',
  bill: 'status_table_bill',
} as const satisfies Record<TableStateName, CommonKey>

const RESERVATION_STATUS_KEY = {
  pending: 'status_resv_pending',
  confirmed: 'status_resv_confirmed',
  seated: 'status_resv_seated',
  completed: 'status_resv_completed',
  cancelled: 'status_resv_cancelled',
  no_show: 'status_resv_no_show',
  expired: 'status_resv_expired',
} as const satisfies Record<ReservationStatus, CommonKey>

/** Numele stării unei comenzi, în limba personalului. */
export function orderStatusLabel(tc: CommonT, status: OrderStatus): string {
  return tc.t(ORDER_STATUS_KEY[status])
}

/** Numele stării unei mese (harta sălii, „Stadiu mese”), în limba personalului. */
export function tableStateLabel(tc: CommonT, state: TableStateName): string {
  return tc.t(TABLE_STATE_KEY[state])
}

/** Numele stării unei rezervări, în limba personalului. */
export function reservationStatusLabel(tc: CommonT, status: ReservationStatus): string {
  return tc.t(RESERVATION_STATUS_KEY[status])
}
