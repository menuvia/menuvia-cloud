// ─────────────────────────────────────────────────────────────
// Rezervările zilei pe ecranul ospătarului (lotul C2b, nov 2026).
//
// Defectul: secțiunea „Rezervări azi” stătea DEASUPRA apelurilor și a lui
// „Gata de servit” și arăta TOATE rezervările zilei, fiecare cu selector de
// masă și două butoane. Cu zece rezervări, un client care cerea nota ajungea
// la ~1500 px sub antet. Rezervările deja așezate rămâneau acolo toată seara,
// fără nicio acțiune, deși politica ospătarului (mig 143) permite
// seated → completed.
//
// Regula de aici (pagina o randează JOS, după comenzi):
//   - implicit se văd doar rezervările NESOSITE (pending / confirmed) care
//     încep în cel mult `windowMin` minute — INCLUSIV cele întârziate: un
//     client care întârzie cere o decizie (așezat sau neprezentat), iar
//     janitoarele le scot singure (no-show automat după grație, mig 234;
//     `expired` pentru pending, mig 289);
//   - „Toate” arată și restul zilei plus rezervările așezate, care primesc
//     „Finalizează” — iar cele așezate FĂRĂ masă, și selectorul de masă
//     (walk-in „fără masă”, mig 344);
//   - titlul spune ora următoarei rezervări care încă n-a început.
// Pur, fără React: pagina îi dă ceasul (`nowMs`), testele îl fixează.
// ─────────────────────────────────────────────────────────────
import type { ReservationStatus } from '../hooks/useReservations'

/** Fereastra implicită: rezervările nesosite din următoarele 2 ore. */
export const WAITER_RESERVATION_WINDOW_MIN = 120

interface ReservationLike {
  status: ReservationStatus
  starts_at: string
}

export interface WaiterReservationsView<R extends ReservationLike> {
  /** Ce se vede implicit: nesosite, care încep până la `now + fereastră` (și cele întârziate). */
  due: R[]
  /** Toate rezervările active ale zilei (nesosite + așezate), în ordinea orei. */
  all: R[]
  /** Prima rezervare nesosită care n-a început încă (ora din titlu), sau null. */
  next: R | null
}

/** Ospătarul încă așteaptă clientul (rezervarea n-a fost așezată). */
export function isUnarrived(status: ReservationStatus): boolean {
  return status === 'pending' || status === 'confirmed'
}

/**
 * Grup deja așezat, dar FĂRĂ masă (walk-in „fără masă”, mig 340): ospătarul îi
 * poate da una prin același `seat_reservation` (mig 344).
 */
export function isSeatedWithoutTable(r: {
  status: ReservationStatus
  table_id: string | null
}): boolean {
  return r.status === 'seated' && r.table_id === null
}

/**
 * Grup așezat fără masă al cărui interval s-a încheiat: serverul refuză masa
 * (`reservation_ended`, mig 344), fiindcă panoul „Stadiu mese” și suprapunerile
 * se opresc la `ends_at` — masa ar părea alocată aici și liberă acolo.
 */
export function isAssignmentOver(
  r: { status: ReservationStatus; table_id: string | null; ends_at: string },
  nowMs: number,
): boolean {
  const end = Date.parse(r.ends_at)
  return isSeatedWithoutTable(r) && Number.isFinite(end) && end <= nowMs
}

/** Rezervările care primesc selectorul de masă: nesosite sau așezate fără masă. */
export function canPickTable(r: { status: ReservationStatus; table_id: string | null }): boolean {
  return isUnarrived(r.status) || isSeatedWithoutTable(r)
}

/** Rezervare încă deschisă pe ecranul ospătarului: nesosită sau la masă. */
function isOpenForWaiter(status: ReservationStatus): boolean {
  return isUnarrived(status) || status === 'seated'
}

export function waiterReservationsView<R extends ReservationLike>(
  reservations: readonly R[],
  nowMs: number,
  windowMin: number = WAITER_RESERVATION_WINDOW_MIN,
): WaiterReservationsView<R> {
  const at = (r: R): number => Date.parse(r.starts_at)
  // Sortare stabilă pe oră; o oră ilizibilă (NaN) merge la final, nu strică ordinea.
  const all = reservations
    .filter((r) => isOpenForWaiter(r.status))
    .map((r, i) => ({ r, i, t: at(r) }))
    .sort((a, b) => {
      const ta = Number.isFinite(a.t) ? a.t : Number.POSITIVE_INFINITY
      const tb = Number.isFinite(b.t) ? b.t : Number.POSITIVE_INFINITY
      return ta - tb || a.i - b.i
    })
    .map((x) => x.r)
  const horizon = nowMs + windowMin * 60_000
  const unarrived = all.filter((r) => isUnarrived(r.status))
  // `<=` pe orizont: o rezervare EXACT la limita ferestrei intră.
  const due = unarrived.filter((r) => at(r) <= horizon)
  const next = unarrived.find((r) => at(r) >= nowMs) ?? null
  return { due, all, next }
}

// ── Mesele ocupate la „Așezat” (mig 343) ──────────────────────────────────────
// Ospătarul alege masa la sosire (`seat_reservation`). Serverul e autoritatea
// (refuz `table_unavailable`), dar selectorul nu are voie să ofere ca liberă o
// masă pe care serverul o va refuza: aici se oglindește EXACT predicatul
// constrângerii `excl_reservations_no_overlap` (121 → 289) — aceeași masă, alt
// rând, status în afara lui cancelled/no_show/expired, intervale `[)`
// suprapuse. `completed` blochează (ca în constrângere).

/** Statusurile care NU țin masa ocupată (predicatul EXCLUDE-ului, mig 289). */
export const NON_BLOCKING_RESERVATION_STATUSES: readonly ReservationStatus[] = [
  'cancelled',
  'no_show',
  'expired',
]

interface SeatConflictLike {
  id: string
  table_id: string | null
  status: ReservationStatus
  starts_at: string
  ends_at: string
}

/** Id-urile meselor pe care `target` NU poate fi așezată (ocupate de alte rezervări). */
export function takenTablesFor<R extends SeatConflictLike>(target: R, all: readonly R[]): string[] {
  const s = Date.parse(target.starts_at)
  const e = Date.parse(target.ends_at)
  if (!Number.isFinite(s) || !Number.isFinite(e)) return []
  const out = new Set<string>()
  for (const r of all) {
    if (r.id === target.id || r.table_id == null) continue
    if (NON_BLOCKING_RESERVATION_STATUSES.includes(r.status)) continue
    const rs = Date.parse(r.starts_at)
    const re = Date.parse(r.ends_at)
    if (!Number.isFinite(rs) || !Number.isFinite(re)) continue
    // `[)`: una care începe EXACT la sfârșitul celeilalte nu se suprapune.
    if (rs < e && s < re) out.add(r.table_id)
  }
  return [...out]
}

/**
 * Fereastra în care trebuie căutate conflictele pentru rezervările zilei care
 * mai au de primit o masă (`canPickTable`): de la începutul zilei afișate până
 * la cel mai târziu `ends_at` dintre ele (o rezervare de azi 23:30–01:00 se
 * ciocnește și cu una de mâine 00:15). null când nu există niciuna cu ore
 * lizibile.
 */
export function seatConflictWindow<R extends SeatConflictLike>(
  dayFrom: string,
  dayTo: string,
  reservations: readonly R[],
): { from: string; to: string } | null {
  let maxEnd = Number.NEGATIVE_INFINITY
  for (const r of reservations) {
    if (!canPickTable(r)) continue
    const e = Date.parse(r.ends_at)
    if (Number.isFinite(e) && e > maxEnd) maxEnd = e
  }
  if (!Number.isFinite(maxEnd)) return null
  const dayEnd = Date.parse(dayTo)
  const to = Number.isFinite(dayEnd) && dayEnd > maxEnd ? dayEnd : maxEnd
  return { from: dayFrom, to: new Date(to).toISOString() }
}

/**
 * Lista pe care se calculează mesele ocupate: rezervările zilei + rândurile
 * suplimentare care se suprapun cu ea (vezi `useSeatConflictRows`). La același
 * id câștigă rândul din lista zilei — e cel ținut la zi prin realtime.
 */
export function mergeSeatConflictRows<R extends { id: string }>(
  day: readonly R[],
  extra: readonly R[],
): R[] {
  if (extra.length === 0) return [...day]
  const ids = new Set(day.map((r) => r.id))
  return [...day, ...extra.filter((r) => !ids.has(r.id))]
}
