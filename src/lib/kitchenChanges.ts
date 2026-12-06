// =============================================================
// Menuvia — src/lib/kitchenChanges.ts
// Lotul C3b: Bucătăria vede CE S-A SCHIMBAT pe o comandă deja trimisă.
//
// Înainte: `update_order_items` (lanț mig 192) face DELETE+INSERT pe
// `order_items`, iar cardul se re-randa TĂCUT cu produsele noi — bucătarul
// care gătea deja după varianta veche nu avea niciun semn. O comandă anulată
// DISPĂREA din tablou (useOrders o scoate din vedere), deci nici asta nu se
// vedea: bucătarul continua s-o gătească.
//
// Acum, DOAR pe client (fără migrație): pentru fiecare comandă ținem ultimul
// set de linii pe care bucătăria l-a VĂZUT (confirmat cu o atingere). Diferența
// față de liniile curente e „MODIFICAT”, până la confirmare. O comandă anulată
// rămâne câteva minute pe tablou, tăiată, ca „ANULAT”.
//
// Liniile se compară pe CONȚINUT, nu pe `order_items.id`: editarea rescrie
// toate rândurile (id-uri noi), deci o comparație pe id ar marca orice editare
// ca „totul șters + totul adăugat”. Cheia = nume + opțiuni + extra + notă;
// liniile identice se adună (aceeași pizza pe două rânduri = cantitate 2).
//
// Funcții PURE (fără React, fără storage) — testate direct (C3B1–C3B6).
// =============================================================

import {
  orderItemExtraNames,
  orderItemOptionNames,
  type Order,
  type OrderItem,
  type OrderStatus,
} from './orders'

/** O linie, așa cum a văzut-o bucătăria (agregată pe conținut). */
export interface KitchenLineSnap {
  key: string
  name: string
  /** Opțiuni / extra / notă, despărțite prin „ · ” (date, nu text de interfață). */
  detail: string
  qty: number
}

export type KitchenLineChange =
  | { kind: 'added'; name: string; detail: string; qty: number }
  | { kind: 'removed'; name: string; detail: string; qty: number }
  | { kind: 'qty'; name: string; detail: string; from: number; to: number }

type LineSource = Pick<OrderItem, 'product_name_snapshot' | 'quantity' | 'selected_modifiers' | 'notes'> & {
  extras_added?: OrderItem['extras_added']
}

/** Liniile unei comenzi, agregate pe conținut, în ordinea primei apariții. */
export function kitchenLineSnapshot(items: readonly LineSource[]): KitchenLineSnap[] {
  const byKey = new Map<string, KitchenLineSnap>()
  for (const item of items) {
    const name = (item.product_name_snapshot ?? '').trim()
    const options = orderItemOptionNames(item)
    const extras = orderItemExtraNames(item)
    const note = typeof item.notes === 'string' ? item.notes.trim() : ''
    const parts = [...options, ...extras.map((n) => `+ ${n}`)]
    if (note !== '') parts.push(`✎ ${note}`)
    // Separatorul \u0001 nu apare în date tastate de om: „A”+„B C” ≠ „A B”+„C”.
    const key = [name, options.join('\u0001'), extras.join('\u0001'), note].join('\u0002')
    const qty = Number.isFinite(item.quantity) ? item.quantity : 0
    const prev = byKey.get(key)
    if (prev) prev.qty += qty
    else byKey.set(key, { key, name, detail: parts.join(' · '), qty })
  }
  return [...byKey.values()]
}

/**
 * Ce s-a schimbat de la `prev` (văzut de bucătărie) la `next` (acum).
 * Ordinea: întâi liniile din `next` (adăugate / cantitate schimbată), apoi
 * cele scoase — bucătarul citește întâi ce are de făcut în plus.
 */
export function diffKitchenLines(
  prev: readonly KitchenLineSnap[],
  next: readonly KitchenLineSnap[],
): KitchenLineChange[] {
  const before = new Map(prev.map((l) => [l.key, l]))
  const after = new Map(next.map((l) => [l.key, l]))
  const out: KitchenLineChange[] = []
  for (const l of next) {
    const old = before.get(l.key)
    if (old == null) {
      if (l.qty > 0) out.push({ kind: 'added', name: l.name, detail: l.detail, qty: l.qty })
    } else if (old.qty !== l.qty) {
      out.push({ kind: 'qty', name: l.name, detail: l.detail, from: old.qty, to: l.qty })
    }
  }
  for (const l of prev) {
    if (!after.has(l.key) && l.qty > 0) {
      out.push({ kind: 'removed', name: l.name, detail: l.detail, qty: l.qty })
    }
  }
  return out
}

// ── Starea „ce a văzut bucătăria” ──

export interface KitchenCancelledEntry {
  /** Ultima variantă cunoscută a comenzii (linii, masă), cu status `cancelled`. */
  order: Order
  /** Coloana în care stătea înainte de anulare (cardul rămâne acolo). */
  lastStatus: OrderStatus
  /** Momentul în care bucătăria a aflat de anulare (ms). */
  at: number
}

export interface KitchenWatchState {
  /** Liniile CONFIRMATE de bucătărie, pe id de comandă. */
  seen: Readonly<Record<string, readonly KitchenLineSnap[]>>
  /** Comenzile anulate încă afișate, pe id. */
  cancelled: Readonly<Record<string, KitchenCancelledEntry>>
}

export const EMPTY_KITCHEN_WATCH: KitchenWatchState = { seen: {}, cancelled: {} }

/** Cât stă pe tablou un card „ANULAT” neconfirmat. */
export const KITCHEN_CANCELLED_TTL_MS = 3 * 60_000

/**
 * Un snapshot reușit al listei: comenzile NOI primesc linia de bază (prima
 * vedere nu e „modificare”), cele care nu mai sunt pe listă își pierd baza.
 * Comenzile deja cunoscute NU se ating — baza lor se mută doar la confirmare.
 * Întoarce ACEEAȘI stare dacă nu s-a schimbat nimic (fără re-randări degeaba).
 */
export function observeKitchenOrders(
  state: KitchenWatchState,
  orders: readonly Pick<Order, 'id' | 'order_items'>[],
): KitchenWatchState {
  const live = new Set(orders.map((o) => o.id))
  let changed = false
  const seen: Record<string, readonly KitchenLineSnap[]> = {}
  for (const [id, lines] of Object.entries(state.seen)) {
    if (live.has(id)) seen[id] = lines
    else changed = true
  }
  for (const o of orders) {
    if (seen[o.id] == null) {
      seen[o.id] = kitchenLineSnapshot(o.order_items)
      changed = true
    }
  }
  return changed ? { ...state, seen } : state
}

/** Modificările unei comenzi față de ce a confirmat bucătăria ([] = nimic). */
export function kitchenChangesFor(
  state: KitchenWatchState,
  order: Pick<Order, 'id' | 'order_items'>,
): KitchenLineChange[] {
  const seen = state.seen[order.id]
  if (seen == null) return []
  return diffKitchenLines(seen, kitchenLineSnapshot(order.order_items))
}

/** „Am văzut”: baza devine liniile curente, deci „MODIFICAT” dispare. */
export function acknowledgeKitchenOrder(
  state: KitchenWatchState,
  order: Pick<Order, 'id' | 'order_items'>,
): KitchenWatchState {
  return { ...state, seen: { ...state.seen, [order.id]: kitchenLineSnapshot(order.order_items) } }
}

/**
 * Comenzile care au PĂRĂSIT lista cât erau încă de pregătit (new / confirmed /
 * preparing) — candidate la „ANULAT”. Ieșirea din `ready` e ridicarea de către
 * ospătar (cazul obișnuit), deci nu se verifică. Plecarea NU dovedește
 * anularea (poate fi și închidere directă, Plan 1/2, sau plafonul listei):
 * apelantul citește statusul real înainte să afișeze ceva.
 */
export function vanishedPendingOrders(
  prev: readonly Order[],
  next: readonly Pick<Order, 'id'>[],
  pendingStatuses: readonly OrderStatus[],
): Order[] {
  const live = new Set(next.map((o) => o.id))
  return prev.filter((o) => !live.has(o.id) && pendingStatuses.includes(o.status))
}

/** Marchează o comandă ca anulată (idempotent: a doua marcare nu reîntinerește cardul). */
export function markKitchenCancelled(
  state: KitchenWatchState,
  order: Order,
  now: number,
  cancelReason?: string | null,
): KitchenWatchState {
  if (state.cancelled[order.id] != null) return state
  const entry: KitchenCancelledEntry = {
    order: {
      ...order,
      status: 'cancelled',
      cancel_reason: cancelReason ?? order.cancel_reason,
    },
    lastStatus: order.status,
    at: now,
  }
  return { ...state, cancelled: { ...state.cancelled, [order.id]: entry } }
}

/** Scoate un card „ANULAT” (confirmat de bucătar). */
export function dismissKitchenCancelled(state: KitchenWatchState, orderId: string): KitchenWatchState {
  if (state.cancelled[orderId] == null) return state
  const cancelled = { ...state.cancelled }
  delete cancelled[orderId]
  return { ...state, cancelled }
}

/** Scoate cardurile „ANULAT” mai vechi de `ttlMs` (aceeași stare dacă nu e nimic de scos). */
export function expireKitchenCancelled(
  state: KitchenWatchState,
  now: number,
  ttlMs: number = KITCHEN_CANCELLED_TTL_MS,
): KitchenWatchState {
  const keep: Record<string, KitchenCancelledEntry> = {}
  let changed = false
  for (const [id, e] of Object.entries(state.cancelled)) {
    if (now - e.at < ttlMs) keep[id] = e
    else changed = true
  }
  return changed ? { ...state, cancelled: keep } : state
}

// ── Persistența bazei (sessionStorage) ──
// Un reload al tabletei nu are voie să șteargă o modificare neconfirmată.
// Doar `seen` se păstrează (cardurile „ANULAT” sunt de scurtă durată).
// Forma citită se VALIDEAZĂ: un JSON stricat sau vechi = bază goală, nu crash.

export function serializeKitchenSeen(seen: KitchenWatchState['seen']): string {
  return JSON.stringify(seen)
}

export function parseKitchenSeen(raw: string | null): Record<string, KitchenLineSnap[]> {
  if (raw == null) return {}
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch {
    return {}
  }
  if (data == null || typeof data !== 'object' || Array.isArray(data)) return {}
  const out: Record<string, KitchenLineSnap[]> = {}
  for (const [id, lines] of Object.entries(data as Record<string, unknown>)) {
    if (!Array.isArray(lines)) continue
    const ok: KitchenLineSnap[] = []
    let valid = true
    for (const l of lines) {
      if (
        l != null &&
        typeof l === 'object' &&
        typeof (l as KitchenLineSnap).key === 'string' &&
        typeof (l as KitchenLineSnap).name === 'string' &&
        typeof (l as KitchenLineSnap).detail === 'string' &&
        typeof (l as KitchenLineSnap).qty === 'number'
      ) {
        const { key, name, detail, qty } = l as KitchenLineSnap
        ok.push({ key, name, detail, qty })
      } else {
        valid = false
        break
      }
    }
    if (valid) out[id] = ok
  }
  return out
}
