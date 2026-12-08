// ─────────────────────────────────────────────────────────────
// Panoul „Stadiu mese” — derivările pure (lotul C2c, dec 2026).
//
// Trei goluri găsite în TableStatusBoard/TableStatusMap:
//   1. O comandă deschisă pe o masă care NU e în lista panoului (masă
//      dezactivată după ce s-a comandat la ea, sau lista meselor care n-a
//      putut fi încărcată) dispărea cu totul: grupa ei nu avea card, iar cu
//      lista goală panoul arăta „Nicio masă configurată” peste comenzi vii.
//      `groupBoardOrders` le scoate separat, cu numele din comandă.
//   2. Modul „Hartă” randa DOAR primul etaj, iar mesele fără loc pe hartă (și
//      cardul „Fără masă”) nu se vedeau deloc acolo. `placedTableIds` spune ce
//      e pe hartă, pe TOATE etajele; restul primește o listă sub hartă.
//   3. Panoul nu știa nimic de rezervări: o masă liberă rezervată peste o oră
//      apărea „Liberă”. `boardReservationsByTable` alege, per masă, rezervarea
//      relevantă ACUM (așezată, sau nesosită care începe în fereastră).
//      Rezervările vin pe intervalul `boardReservationRange` (ziua localului
//      lărgită), nu pe ziua calendaristică: la 23:00 o rezervare la 00:30 e în
//      fereastră, iar o masă așezată la 23:30 nu dispare la miezul nopții.
// Fără React și fără rețea: testele fixează ceasul.
// ─────────────────────────────────────────────────────────────
import type { Order } from './orders'
import { resolveTableId, type FloorLayout } from './floorPlan'
import type { ReservationStatus } from '../hooks/useReservations'

/** Fereastra în care o rezervare nesosită „ține” masa: următoarele 2 ore. */
export const BOARD_RESERVATION_WINDOW_MIN = 120

/**
 * Cât timp „ține” masa o rezervare așezată pe care NU s-a comandat încă nimic,
 * de la momentul așezării (`updated_at`, scris de `seat`). Nimic din bază nu
 * trece o rezervare din `seated` în `completed` (nici trigger, nici janitor, iar
 * ospătarul n-are buton), deci fără plafon o masă plătită și eliberată la 21:00
 * rămânea „Rezervată” până la miezul nopții. Cu comenzi deschise pe masă,
 * rezervarea așezată rămâne afișată până la `ends_at` (ospătarul vede cine stă
 * acolo), dar nu peste: după aceea contează rezervarea următoare.
 */
export const BOARD_SEATED_GRACE_MIN = 30

/** Cât de mult în urmă se citesc rezervările pentru panou (o masă așezată ieri seară). */
export const BOARD_RESERVATION_LOOKBACK_MIN = 12 * 60

export interface BoardReservation {
  id: string
  table_id: string | null
  status: ReservationStatus
  starts_at: string
  ends_at: string
  customer_name: string
  party_size: number
  /** Ultima modificare — pentru `seated`, momentul așezării. Opțional. */
  updated_at?: string
}

/**
 * Intervalul de citire a rezervărilor pentru panou, derivat din ziua localului
 * (stabil cât ține ziua, deci fără refetch la fiecare tick): de la
 * `început − 12 h` (mesele așezate peste miezul nopții) până la
 * `sfârșit + fereastră` (rezervările de după miezul nopții care intră deja în
 * fereastra de 2 ore).
 */
export function boardReservationRange(day: { from: string; to: string }): {
  from: string
  to: string
} {
  const from = Date.parse(day.from)
  const to = Date.parse(day.to)
  if (!Number.isFinite(from) || !Number.isFinite(to)) return day
  return {
    from: new Date(from - BOARD_RESERVATION_LOOKBACK_MIN * 60_000).toISOString(),
    to: new Date(to + BOARD_RESERVATION_WINDOW_MIN * 60_000).toISOString(),
  }
}

/** `starts_at` în intervalul [from, to] — lista „Rezervări azi” rămâne pe zi. */
export function startsWithin(r: { starts_at: string }, day: { from: string; to: string }): boolean {
  const s = Date.parse(r.starts_at)
  return Number.isFinite(s) && s >= Date.parse(day.from) && s <= Date.parse(day.to)
}

/**
 * Rezervarea afișată pe fiecare masă. Nesosite (`pending`/`confirmed`): cea
 * mai devreme care începe până la `now + fereastră` și încă nu s-a terminat —
 * inclusiv cea întârziată: clientul poate încă veni, deci masa nu e liberă
 * pentru altcineva. Așezate (`seated`): DOAR cât masa are comenzi deschise
 * (`busyTableIds`) sau în primele `BOARD_SEATED_GRACE_MIN` minute de la
 * așezare, și NICIODATĂ peste `ends_at` (nici cu comenzi deschise) — altfel
 * o masă plătită și eliberată rămânea „Rezervată” toată ziua și ascundea rezervarea următoare. O așezată
 * relevantă bate o nesosită. Rezervările fără masă nu se pot pune pe card.
 */
export function boardReservationsByTable<R extends BoardReservation>(
  reservations: readonly R[],
  nowMs: number,
  busyTableIds: ReadonlySet<string> = new Set(),
  windowMin: number = BOARD_RESERVATION_WINDOW_MIN,
): Map<string, R> {
  const horizon = nowMs + windowMin * 60_000
  const out = new Map<string, R>()
  const rank = (r: R): number => (r.status === 'seated' ? 0 : 1)
  for (const r of reservations) {
    if (r.table_id == null) continue
    const start = Date.parse(r.starts_at)
    const end = Date.parse(r.ends_at)
    if (r.status === 'seated') {
      // Peste ora de final nu mai contează nici pe o masă cu comenzi: altfel
      // prioritatea lui `seated` ar ascunde rezervarea confirmată următoare
      // (recenzie CodeRabbit pe #419). Comenzile deschise se văd oricum pe card.
      if (Number.isFinite(end) && end <= nowMs) continue
      if (!busyTableIds.has(r.table_id)) {
        // Fără comenzi: doar imediat după așezare.
        const seatedAt = Date.parse(r.updated_at ?? '')
        const since = Number.isFinite(seatedAt) ? seatedAt : start
        if (!Number.isFinite(since) || nowMs - since > BOARD_SEATED_GRACE_MIN * 60_000) continue
      }
    } else {
      if (r.status !== 'pending' && r.status !== 'confirmed') continue
      if (!Number.isFinite(start) || start > horizon) continue
      if (Number.isFinite(end) && end <= nowMs) continue
    }
    const cur = out.get(r.table_id)
    if (
      cur == null ||
      rank(r) < rank(cur) ||
      (rank(r) === rank(cur) && start < Date.parse(cur.starts_at))
    ) {
      out.set(r.table_id, r)
    }
  }
  return out
}

export interface OffListTable {
  id: string
  /** Numele din comandă (join-ul `table:tables(...)`), null dacă lipsește. */
  name: string | null
  orders: Order[]
}

export interface BoardOrderGroups {
  byTable: Map<string, Order[]>
  /** Comenzi pe mese care NU sunt în lista panoului (inactive / necitite). */
  offList: OffListTable[]
  /** Comenzi fără masă (takeaway, „Fără masă”). */
  none: Order[]
}

/** Grupează comenzile deschise pe masă, fără să piardă vreuna. */
export function groupBoardOrders(
  tableIds: ReadonlySet<string>,
  orders: readonly Order[],
): BoardOrderGroups {
  const byTable = new Map<string, Order[]>()
  const off = new Map<string, OffListTable>()
  const none: Order[] = []
  for (const o of orders) {
    if (o.table_id == null) {
      none.push(o)
      continue
    }
    if (tableIds.has(o.table_id)) {
      const arr = byTable.get(o.table_id)
      if (arr) arr.push(o)
      else byTable.set(o.table_id, [o])
      continue
    }
    const entry = off.get(o.table_id)
    const name = o.table?.name ?? null
    if (entry) {
      entry.orders.push(o)
      if (entry.name == null && name != null) entry.name = name
    } else {
      off.set(o.table_id, { id: o.table_id, name, orders: [o] })
    }
  }
  return { byTable, offList: [...off.values()], none }
}

/** Id-urile meselor reale desenate pe hartă, pe ORICE etaj. */
export function placedTableIds(
  layout: FloorLayout | null | undefined,
  tablesByName: Map<string, string>,
): Set<string> {
  const out = new Set<string>()
  for (const floor of layout?.floors ?? []) {
    for (const ft of floor.tables) {
      const id = resolveTableId(ft, tablesByName)
      if (id != null) out.add(id)
    }
  }
  return out
}

/** Etajul afișat implicit: primul care are mese (altfel primul). */
export function initialFloorIndex(layout: FloorLayout | null | undefined): number {
  const i = (layout?.floors ?? []).findIndex((f) => f.tables.length > 0)
  return i < 0 ? 0 : i
}
