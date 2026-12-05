// Snapshot-ul sesiunii de masă pentru meniul QR (audit v3, FC-02).
//
// Comenzile trimise, id-ul sesiunii și comenzile deja plătite online trăiau
// DOAR în state-ul React al QrMenuPage. Pe telefon, calea cea mai comună de la
// masă — client comandă, pune telefonul în buzunar 15 min, iOS Safari evacuează
// tab-ul, la redeschidere pagina se reîncarcă (sau back/refresh) — golea totul:
// fără banner de urmărire, fără „Plătește online"/split (butonul cere
// previousOrders.length > 0), deși nota există server-side. Snapshot-ul stă în
// sessionStorage per token (același spațiu ca cheia de idempotență), cu TTL
// scurt: o sesiune de masă nu durează ore, iar un snapshot vechi n-are voie să
// reînvie o notă închisă (serverul recalculează oricum suma la plată).
import type { OrderConfirmationPayload } from './orders'

export interface QrSessionSnapshot {
  previousOrders: OrderConfirmationPayload[]
  sessionId: string | null
  paidOrderIds: string[]
  savedAt: number
}

const TTL_MS = 6 * 60 * 60 * 1000
const storageKey = (token: string): string => 'menuvia_qr_session:' + token

function isConfirmation(v: unknown): v is OrderConfirmationPayload {
  return (
    typeof v === 'object' &&
    v !== null &&
    typeof (v as { id?: unknown }).id === 'string' &&
    typeof (v as { total?: unknown }).total === 'number'
  )
}

/** Citește snapshot-ul (null dacă lipsește, e corupt sau expirat). */
export function loadQrSessionSnapshot(token: string): QrSessionSnapshot | null {
  try {
    const raw = sessionStorage.getItem(storageKey(token))
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<QrSessionSnapshot> | null
    if (!parsed || typeof parsed.savedAt !== 'number') return null
    if (Date.now() - parsed.savedAt > TTL_MS) {
      sessionStorage.removeItem(storageKey(token))
      return null
    }
    return {
      previousOrders: Array.isArray(parsed.previousOrders)
        ? parsed.previousOrders.filter(isConfirmation)
        : [],
      sessionId: typeof parsed.sessionId === 'string' ? parsed.sessionId : null,
      paidOrderIds: Array.isArray(parsed.paidOrderIds)
        ? parsed.paidOrderIds.filter((x): x is string => typeof x === 'string')
        : [],
      savedAt: parsed.savedAt,
    }
  } catch {
    return null
  }
}

/** Scrie snapshot-ul; un snapshot gol (fără comenzi și fără sesiune) șterge cheia. */
export function saveQrSessionSnapshot(
  token: string,
  snap: Omit<QrSessionSnapshot, 'savedAt'>,
): void {
  try {
    if (snap.previousOrders.length === 0 && snap.sessionId == null) {
      sessionStorage.removeItem(storageKey(token))
      return
    }
    sessionStorage.setItem(
      storageKey(token),
      JSON.stringify({ ...snap, savedAt: Date.now() } satisfies QrSessionSnapshot),
    )
  } catch {
    /* sessionStorage indisponibil (private mode/quota) — degradăm la memorie */
  }
}

/**
 * Masa e „plătită” în snapshot DOAR dacă fiecare comandă cunoscută e în
 * `paidOrderIds` — iar acolo intră exclusiv după confirmarea SERVERULUI
 * (lotul E, mig 312: `get_table_payment_public_status` = `succeeded`), nu pe
 * rezultatul din browser al lui Stripe. Supraviețuiește reîncărcării; o rundă
 * nouă (comandă neplătită) o face din nou neplătită. Funcție PURĂ.
 */
export function snapshotTablePaid(
  snap: Pick<QrSessionSnapshot, 'previousOrders' | 'paidOrderIds'> | null,
): boolean {
  return (
    snap != null &&
    snap.previousOrders.length > 0 &&
    snap.previousOrders.every((o) => snap.paidOrderIds.includes(o.id))
  )
}

/**
 * Totalul CONFIRMAT de server pentru o comandă din sesiune (lotul C8b).
 * `create_order` întoarce suma DINAINTEA reducerii (Happy Hour se aplică la
 * COMMIT, mig 077), iar o editare de ospătar sau o reducere manuală o schimbă
 * ulterior — numărul serverului înlocuiește totalul din listă, nimic nu se
 * recalculează în client. Din listă citesc butonul „Plătește masa”, „La
 * bucătărie”, baza bacșișului și snapshot-ul. Întoarce ACEEAȘI listă când nu
 * se schimbă nimic (fără re-randări inutile, fără restart de polling). PURĂ.
 */
export function withServerOrderTotal<T extends { id: string; total: number }>(
  orders: T[],
  orderId: string,
  total: number,
): T[] {
  if (!Number.isFinite(total) || total < 0) return orders
  if (!orders.some((o) => o.id === orderId && o.total !== total)) return orders
  return orders.map((o) => (o.id === orderId ? { ...o, total } : o))
}

/**
 * Statusul CONFIRMAT de server pentru o comandă din sesiune (lotul C8b, a doua
 * recenzie adversarială). ActiveOrdersBanner poll-uia statusul, dar îl ținea
 * doar pentru eticheta din listă: o rundă anulată de personal sau încasată la
 * casă rămânea în „Plătește masa”. Statusul vine și pe payload-ul MINIM (fără
 * sesiune validă, mig 092), deci e cunoscut chiar când banii nu sunt. Întoarce
 * ACEEAȘI listă când nu se schimbă nimic (ca withServerOrderTotal). PURĂ.
 */
export function withServerOrderStatus<T extends { id: string; status: string }>(
  orders: T[],
  orderId: string,
  status: T['status'],
): T[] {
  if (typeof status !== 'string' || status === '') return orders
  if (!orders.some((o) => o.id === orderId && o.status !== status)) return orders
  return orders.map((o) => (o.id === orderId ? { ...o, status } : o))
}

// Rundele care nu se mai datorează: `paid` (încasată la casă sau online) și
// `cancelled` (anulată de personal). `closed` NU e aici (a treia recenzie a
// lotului C8b): pe Planurile 1–2 înseamnă „închisă în Menuvia”, nu „plătită” —
// ospătarul o închide după servire, iar plata se face la casa localului
// (OrderClosedScreen); scoasă din sumă, „Cere nota · X” și presetările de
// bacșiș coborau sub nota reală (A = 100 închisă + B = 40 → 40, nu 140). Pe
// planurile cu plată online (`online_payments` = pro/enterprise, numai RO —
// aceleași ca `fiscal_receipt`) `closed` nu poate exista: gate-ul din DATE
// trg_orders_closed_fiscal_gate (mig 264) + fiscal_plan_requires_payment (mig
// 263). Deci suma de pe „Plătește masa” rămâne cea încasată de
// begin_table_payment (mig 292: `status not in ('paid','cancelled','closed')`).
// Un status necunoscut (server mai nou) RĂMÂNE în sumă, ca pe server.
const NOT_CHARGED_STATUSES: ReadonlyArray<string> = ['paid', 'cancelled']

/**
 * Suma de pe „Plătește masa · X” / „Cere nota · X” și baza presetărilor de
 * bacșiș (lotul C8b). Scoate tot ce clientul ȘTIE că nu se mai datorează:
 * rundele `paid`/`cancelled` după statusul confirmat de server
 * (withServerOrderStatus — rundă anulată de personal sau încasată de ospătar)
 * și rundele marcate plătite după confirmarea plății online (`paidOrderIds`);
 * totalurile sunt deja ale serverului (withServerOrderTotal). O rundă `closed`
 * (Planurile 1–2) RĂMÂNE — vezi NOT_CHARGED_STATUSES. Exemple: A = 100 servită
 * + B = 40 anulată → 100, nu 140; A = 100 închisă + B = 40 servită → 140.
 *
 * Reziduuri, NEacoperite — butonul poate arăta MAI MULT decât încasează
 * serverul, niciodată mai puțin; PayTableSheet afișează suma serverului
 * înainte de orice plată: (1) o rundă cu plăți PARȚIALE (add_partial_payment
 * 258/291, split pe itemi 229) e scoasă de server din sumă, dar proiecția
 * publică (mig 092) nu spune nimic despre ele — `orders.paid_amount` se scrie
 * abia la plata integrală; (2) o rundă `closed` rămasă dintr-o schimbare de
 * plan în mijlocul sesiunii (închisă pe Planul 2; după trecerea pe Planul 3,
 * begin_table_payment n-o mai încasează online). PURĂ.
 */
export function payableTableTotal(
  orders: ReadonlyArray<{ id: string; status: string; total: number }>,
  paidOrderIds: ReadonlySet<string>,
): number {
  return orders
    .filter((o) => !paidOrderIds.has(o.id) && !NOT_CHARGED_STATUSES.includes(o.status))
    .reduce((s, o) => s + o.total, 0)
}

export function clearQrSessionSnapshot(token: string): void {
  try {
    sessionStorage.removeItem(storageKey(token))
  } catch {
    /* no-op */
  }
}

/**
 * Reconciliază snapshot-ul rehidratat cu sesiunea CONFIRMATĂ de server
 * (`open_table_session`). Snapshot-ul identifică MASA (cheia e token-ul), dar
 * comenzile/plățile aparțin unei SESIUNI concrete: dacă serverul a deschis o
 * sesiune NOUĂ (masa s-a eliberat între timp — nota veche e închisă/plătită)
 * sau id-ul diferă de cel din snapshot, comenzile vechi nu au voie să reînvie
 * (audit v3 RES-27: totalul „Plătește masa" ar fi numărat nota altcuiva /
 * o notă deja închisă). Fail-closed spre stare curată: un snapshot pe care
 * serverul nu-l confirmă se aruncă. Funcție PURĂ, testabilă.
 */
export function reconcileQrSessionSnapshot(
  snap: Pick<QrSessionSnapshot, 'sessionId' | 'previousOrders'> | null,
  server: { session_id: string; is_new: boolean },
): { keep: boolean; sessionId: string } {
  const keep =
    snap != null &&
    snap.previousOrders.length > 0 &&
    !server.is_new &&
    snap.sessionId != null &&
    snap.sessionId === server.session_id
  return { keep, sessionId: server.session_id }
}
