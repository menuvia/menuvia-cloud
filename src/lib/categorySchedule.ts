// ─────────────────────────────────────────────────────────────
// Programul categoriei (lotul C4b, mig 335). Piese PURE, fără React.
//
// O categorie poate fi vizibilă oaspetelui doar într-o fereastră („Mic dejun”
// 07:00–11:00), eventual doar în unele zile. Regula e OGLINDA lui
// `category_schedule_open` din mig 335:
//   - fereastra e jumătate-deschisă [de la, până la): la 11:00 fix nu mai e;
//   - `până la` < `de la` = peste miezul nopții; pe porțiunea [00:00, până la)
//     contează ziua de SERVICIU = ziua precedentă (ca la rezervări, 201/241);
//   - zilele sunt ISO: 1 = luni … 7 = duminică; null = toate zilele;
//   - ora și ziua se citesc în fusul RESTAURANTULUI (safeTimeZone).
//
// Meniul public (RPC-ul ȘI fallback-ul pe straturi) poartă categoria cu tot
// cu program, fiindcă același meniu îl folosește și ospătarul, care poate
// comanda în afara ferestrei. Doar paginile OASPETELUI o ascund, cu
// `guestVisibleCategories`, reevaluat la fiecare minut. Serverul refuză oricum
// comanda (`category_unavailable`, create_order 335).
// ─────────────────────────────────────────────────────────────
import { safeTimeZone, wallTimeInZone } from './dates'

export interface CategorySchedule {
  available_from?: string | null
  available_until?: string | null
  available_days?: readonly number[] | null
}

/** „HH:MM” sau „HH:MM:SS” → minute de la miezul nopții; altceva → null. */
export function parseScheduleTime(raw: string | null | undefined): number | null {
  if (typeof raw !== 'string') return null
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(raw.trim())
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2])
  if (h > 24 || min > 59 || (h === 24 && min !== 0)) return null
  return h * 60 + min
}

/** „07:00:00” → „07:00” (Postgres întoarce secundele). */
export function formatScheduleTime(raw: string | null | undefined): string {
  const m = parseScheduleTime(raw)
  if (m == null) return ''
  const h = Math.floor(m / 60)
  return `${String(h).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

/** Are categoria vreun program? (fereastră sau zile) */
export function hasCategorySchedule(c: CategorySchedule): boolean {
  return (
    parseScheduleTime(c.available_from) != null ||
    (Array.isArray(c.available_days) && c.available_days.length > 0)
  )
}

// Ziua ISO (1 = luni … 7 = duminică) a unei date civile.
function isoDow(year: number, month: number, day: number): number {
  const d = new Date(Date.UTC(year, month - 1, day)).getUTCDay()
  return d === 0 ? 7 : d
}

function dayAllowed(days: readonly number[] | null | undefined, dow: number): boolean {
  return !Array.isArray(days) || days.length === 0 || days.includes(dow)
}

/**
 * Categoria e deschisă oaspetelui la momentul `at`, în fusul `timeZone`?
 * Un program STRICAT (o singură margine, ore ilizibile) = fără fereastră:
 * fail-open la afișare — serverul are ultimul cuvânt la comandă.
 */
export function isCategoryOpenAt(
  c: CategorySchedule,
  timeZone: string | null | undefined,
  at: Date,
): boolean {
  if (!hasCategorySchedule(c)) return true
  const w = wallTimeInZone(at.getTime(), safeTimeZone(timeZone))
  const dow = isoDow(w.year, w.month, w.day)
  const from = parseScheduleTime(c.available_from)
  const until = parseScheduleTime(c.available_until)
  const days = c.available_days
  if (from == null || until == null || from === until) return dayAllowed(days, dow)
  const now = w.hour * 60 + w.minute
  if (from < until) return now >= from && now < until && dayAllowed(days, dow)
  if (now >= from) return dayAllowed(days, dow)
  if (now < until) return dayAllowed(days, dow === 1 ? 7 : dow - 1)
  return false
}

/** Categoriile pe care oaspetele le vede ACUM (ordinea păstrată). */
export function guestVisibleCategories<T extends CategorySchedule>(
  categories: readonly T[],
  timeZone: string | null | undefined,
  at: Date,
): T[] {
  return categories.filter((c) => isCategoryOpenAt(c, timeZone, at))
}

/** Tab-ul activ rămâne cel ales dacă încă e vizibil; altfel primul vizibil. */
export function visibleActiveCategoryId(
  activeId: string | null,
  categories: readonly { id: string }[],
): string | null {
  if (activeId != null && categories.some((c) => c.id === activeId)) return activeId
  return categories[0]?.id ?? null
}

/**
 * Normalizează zilele din editor: unice, 1–7, sortate; toate cele 7 sau
 * niciuna = null (fără restricție de zi — CHECK-ul 335 cere 1–7 elemente).
 */
export function normalizeScheduleDays(days: readonly number[]): number[] | null {
  const set = [...new Set(days.filter((d) => Number.isInteger(d) && d >= 1 && d <= 7))].sort(
    (a, b) => a - b,
  )
  return set.length === 0 || set.length === 7 ? null : set
}

// ── Editorul din Meniu → Categorii ───────────────────────────────────────────

/** Starea formularului de program (ore „HH:MM” sau „”, zile ISO bifate). */
export interface ScheduleDraft {
  enabled: boolean
  from: string
  until: string
  days: number[]
}

export interface ScheduleFields {
  available_from: string | null
  available_until: string | null
  available_days: number[] | null
}

const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7]

export function scheduleDraftFrom(c: CategorySchedule | null | undefined): ScheduleDraft {
  const days =
    c && Array.isArray(c.available_days) && c.available_days.length > 0
      ? [...c.available_days]
      : [...ALL_DAYS]
  return {
    enabled: c != null && hasCategorySchedule(c),
    from: formatScheduleTime(c?.available_from),
    until: formatScheduleTime(c?.available_until),
    days,
  }
}

export type ScheduleDraftError = 'both_times' | 'same_time' | 'no_days'

/** Ce oprește salvarea (oglinda CHECK-urilor din mig 335); null = valid. */
export function scheduleDraftError(d: ScheduleDraft): ScheduleDraftError | null {
  if (!d.enabled) return null
  const from = parseScheduleTime(d.from)
  const until = parseScheduleTime(d.until)
  if ((from == null) !== (until == null)) return 'both_times'
  if (from != null && from === until) return 'same_time'
  if (d.days.length === 0) return 'no_days'
  return null
}

/** Coloanele de scris; program dezactivat = toate null. */
export function scheduleDraftToFields(d: ScheduleDraft): ScheduleFields {
  if (!d.enabled) return { available_from: null, available_until: null, available_days: null }
  const from = parseScheduleTime(d.from)
  const until = parseScheduleTime(d.until)
  const hasWindow = from != null && until != null && from !== until
  return {
    available_from: hasWindow ? formatScheduleTime(d.from) : null,
    available_until: hasWindow ? formatScheduleTime(d.until) : null,
    available_days: normalizeScheduleDays(d.days),
  }
}

/** Același program? (orele comparate fără secunde, zilele normalizate). */
export function sameScheduleFields(a: CategorySchedule, b: CategorySchedule): boolean {
  const da = normalizeScheduleDays(a.available_days ?? [])
  const db = normalizeScheduleDays(b.available_days ?? [])
  return (
    formatScheduleTime(a.available_from) === formatScheduleTime(b.available_from) &&
    formatScheduleTime(a.available_until) === formatScheduleTime(b.available_until) &&
    JSON.stringify(da) === JSON.stringify(db)
  )
}

/** Zilele bifate ca intervale consecutive: [1,2,3,4,5,7] → [[1,5],[7,7]]. */
export function scheduleDayRuns(days: readonly number[]): Array<[number, number]> {
  const sorted = normalizeScheduleDays(days) ?? []
  const runs: Array<[number, number]> = []
  for (const d of sorted) {
    const last = runs[runs.length - 1]
    if (last && d === last[1] + 1) last[1] = d
    else runs.push([d, d])
  }
  return runs
}
