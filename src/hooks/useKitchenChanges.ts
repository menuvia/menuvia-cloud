// =============================================================
// Menuvia — src/hooks/useKitchenChanges.ts
// Lotul C3b: starea „ce a văzut bucătăria” pentru KitchenPage (logica pură e
// în lib/kitchenChanges.ts). Doar client, fără migrație.
//
//   • MODIFICAT — la primul snapshot reușit al listei, fiecare comandă își
//     primește linia de bază; o editare ulterioară (update_order_items =
//     DELETE+INSERT, mig 192) apare ca diferență până la „Am văzut”.
//     Baza supraviețuiește refetch-urilor (e în state, nu în listă) și unui
//     reload (sessionStorage, gardat — RESID-15: un storage care aruncă nu
//     are voie să omoare ecranul; fără storage, doar memoria).
//   • ANULAT — o comandă încă de pregătit care PLEACĂ din listă poate fi
//     anulată, închisă direct (Plan 1/2) sau tăiată de plafon. Statusul REAL
//     se citește (o singură cerere, doar pentru plecări); numai `cancelled`
//     rămâne pe tablou, tăiată, `KITCHEN_CANCELLED_TTL_MS` sau până la „OK”.
//     O citire eșuată nu afișează nimic: un „ANULAT” fals l-ar face pe
//     bucătar să arunce o comandă bună.
// =============================================================

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import type { Order, OrderStatus } from '../lib/orders'
import { KITCHEN_PENDING_STATUSES } from '../lib/orderAge'
import {
  EMPTY_KITCHEN_WATCH,
  acknowledgeKitchenOrder,
  dismissKitchenCancelled,
  expireKitchenCancelled,
  kitchenChangesFor,
  markKitchenCancelled,
  observeKitchenOrders,
  parseKitchenSeen,
  serializeKitchenSeen,
  vanishedPendingOrders,
  type KitchenCancelledEntry,
  type KitchenLineChange,
  type KitchenWatchState,
} from '../lib/kitchenChanges'

const STORAGE_PREFIX = 'menuvia_kitchen_seen:'
const EXPIRE_TICK_MS = 15_000

/** Statusul real al comenzilor plecate din listă (null = citirea a eșuat). */
export async function fetchKitchenOrderStatuses(
  ids: readonly string[],
): Promise<Map<string, { status: OrderStatus; cancel_reason: string | null }> | null> {
  if (ids.length === 0) return new Map()
  const { data, error } = await supabase
    .from('orders')
    .select('id, status, cancel_reason')
    .in('id', [...ids])
  if (error || !Array.isArray(data)) return null
  const out = new Map<string, { status: OrderStatus; cancel_reason: string | null }>()
  for (const row of data as { id: unknown; status: unknown; cancel_reason: unknown }[]) {
    if (typeof row.id !== 'string' || typeof row.status !== 'string') continue
    out.set(row.id, {
      status: row.status as OrderStatus,
      cancel_reason: typeof row.cancel_reason === 'string' ? row.cancel_reason : null,
    })
  }
  return out
}

function loadSeen(restaurantId: string | null): KitchenWatchState {
  if (restaurantId == null) return EMPTY_KITCHEN_WATCH
  try {
    return { seen: parseKitchenSeen(sessionStorage.getItem(STORAGE_PREFIX + restaurantId)), cancelled: {} }
  } catch {
    return EMPTY_KITCHEN_WATCH
  }
}

/** Referință stabilă pentru „nicio modificare” (memo-ul cardului rămâne eficient). */
export const NO_KITCHEN_CHANGES: readonly KitchenLineChange[] = []

export interface UseKitchenChangesResult {
  /** Modificările neconfirmate, pe id de comandă (lipsă = nimic). */
  changes: Readonly<Record<string, readonly KitchenLineChange[]>>
  acknowledge: (orderId: string) => void
  /** Cardurile „ANULAT” încă afișate. */
  cancelled: readonly KitchenCancelledEntry[]
  dismissCancelled: (orderId: string) => void
  /** Anularea făcută chiar de pe acest ecran (dialogul owner/manager). */
  markCancelled: (order: Order, reason?: string | null) => void
}

export function useKitchenChanges(
  restaurantId: string | null,
  orders: readonly Order[],
  snapshotFor: string | null,
): UseKitchenChangesResult {
  // Starea e legată de restaurant: la comutare se citește baza celuilalt, iar
  // persistarea scrie doar sub cheia restaurantului căruia îi aparține starea.
  const [store, setStore] = useState<{ rid: string | null; watch: KitchenWatchState }>(() => ({
    rid: restaurantId,
    watch: loadSeen(restaurantId),
  }))
  if (store.rid !== restaurantId) {
    // Ajustare în timpul randării (tiparul React pentru „resetează la prop nou”).
    setStore({ rid: restaurantId, watch: loadSeen(restaurantId) })
  }
  const watch = store.rid === restaurantId ? store.watch : EMPTY_KITCHEN_WATCH

  const update = useCallback(
    (rid: string | null, fn: (w: KitchenWatchState) => KitchenWatchState): void => {
      setStore((s) => {
        if (s.rid !== rid) return s
        const next = fn(s.watch)
        return next === s.watch ? s : { rid: s.rid, watch: next }
      })
    },
    [],
  )

  // „Generația” fiecărei comenzi, crescută la „OK” pe cardul ei: o citire de
  // status pornită ÎNAINTE de confirmare (de ex. realtime a scos comanda în
  // timp ce storno-ul era în zbor) nu mai are voie să readucă cardul. Doar
  // comanda confirmată e invalidată; citirile celorlalte rămân valabile.
  const dismissGenRef = useRef<Map<string, number>>(new Map())

  // Lista anterioară a ACELUIAȘI restaurant (pentru plecări).
  const prevRef = useRef<{ rid: string | null; orders: readonly Order[] }>({ rid: null, orders: [] })
  useEffect(() => {
    if (restaurantId == null || snapshotFor !== restaurantId) return
    update(restaurantId, (w) => observeKitchenOrders(w, orders))
    const prev = prevRef.current
    prevRef.current = { rid: restaurantId, orders }
    if (prev.rid !== restaurantId) return
    const gone = vanishedPendingOrders(prev.orders, orders, KITCHEN_PENDING_STATUSES)
    if (gone.length === 0) return
    const rid = restaurantId
    const gens = dismissGenRef.current
    const startGen = new Map<string, number>(gone.map((o) => [o.id, gens.get(o.id) ?? 0] as const))
    void fetchKitchenOrderStatuses(gone.map((o) => o.id))
      .then((statuses) => {
        if (statuses == null) return
        const now = Date.now()
        update(rid, (w) => {
          let next = w
          for (const o of gone) {
            if ((gens.get(o.id) ?? 0) !== startGen.get(o.id)) continue
            const real = statuses.get(o.id)
            if (real?.status === 'cancelled') next = markKitchenCancelled(next, o, now, real.cancel_reason)
          }
          return next
        })
      })
      .catch(() => undefined)
  }, [orders, snapshotFor, restaurantId, update])

  // Persistența bazei (doar `seen`), gardată.
  useEffect(() => {
    if (store.rid == null) return
    try {
      sessionStorage.setItem(STORAGE_PREFIX + store.rid, serializeKitchenSeen(store.watch.seen))
    } catch {
      /* storage blocat: baza rămâne doar în memorie */
    }
  }, [store])

  // Cardurile „ANULAT” expiră singure.
  const hasCancelled = Object.keys(watch.cancelled).length > 0
  useEffect(() => {
    if (!hasCancelled) return
    const id = setInterval(() => update(restaurantId, (w) => expireKitchenCancelled(w, Date.now())), EXPIRE_TICK_MS)
    return () => clearInterval(id)
  }, [hasCancelled, restaurantId, update])

  const changes = useMemo(() => {
    const out: Record<string, readonly KitchenLineChange[]> = {}
    for (const o of orders) {
      const c = kitchenChangesFor(watch, o)
      if (c.length > 0) out[o.id] = c
    }
    return out
  }, [orders, watch])

  const cancelled = useMemo(() => {
    const live = new Set(orders.map((o) => o.id))
    // O comandă care REAPARE (citire depășită) nu se arată de două ori.
    return Object.values(watch.cancelled)
      .filter((e) => !live.has(e.order.id))
      .sort((a, b) => b.at - a.at)
  }, [orders, watch])

  const ordersRef = useRef(orders)
  useEffect(() => {
    ordersRef.current = orders
  }, [orders])

  const acknowledge = useCallback(
    (orderId: string): void => {
      const order = ordersRef.current.find((o) => o.id === orderId)
      if (order == null) return
      update(restaurantId, (w) => acknowledgeKitchenOrder(w, order))
    },
    [restaurantId, update],
  )
  const dismissCancelled = useCallback(
    (orderId: string): void => {
      const gens = dismissGenRef.current
      gens.set(orderId, (gens.get(orderId) ?? 0) + 1)
      update(restaurantId, (w) => dismissKitchenCancelled(w, orderId))
    },
    [restaurantId, update],
  )
  const markCancelled = useCallback(
    (order: Order, reason?: string | null): void => {
      // Copia de PE TABLOU câștigă (alt membru al echipei a putut avansa
      // comanda cât dialogul era deschis); dacă a plecat deja din listă,
      // rămâne copia primită. Doar o comandă încă de pregătit primește
      // „ANULAT” — una gata o ridică ospătarul, ca la plecări.
      // Copia de pe tablou deja `cancelled` e cea OPTIMISTĂ din
      // `useOrders.advance` (map, nu filter), nu o stare de bucătărie: ea nu
      // spune nimic despre coloană, deci rămâne copia primită (de la pornire).
      const live = ordersRef.current.find((o) => o.id === order.id)
      const current = live != null && live.status !== 'cancelled' ? live : order
      if (!KITCHEN_PENDING_STATUSES.includes(current.status)) return
      update(restaurantId, (w) => markKitchenCancelled(w, current, Date.now(), reason))
    },
    [restaurantId, update],
  )

  return { changes, acknowledge, cancelled, dismissCancelled, markCancelled }
}
