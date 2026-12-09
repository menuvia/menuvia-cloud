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
//   - ora și ziua se citesc în fusul RESTAURANTULUI.
//
// Meniul public (RPC-ul ȘI fallback-ul pe straturi) poartă categoria cu tot
// cu program, fiindcă același meniu îl folosește și ospătarul, care poate
// comanda în afara ferestrei. Doar paginile OASPETELUI o ascund, cu
// `guestVisibleCategories`, reevaluat la fiecare minut: meniul QR la „acum”,
// ridicarea (/m) la orele de ridicare oferite — serverul judecă ridicarea la
// ora ALEASĂ (`coalesce(p_pickup_time, now())`), deci și foaia de ridicare
// păstrează doar sloturile la care tot coșul se servește
// (`cartLinesClosedAt`). Serverul refuză oricum comanda (`category_unavailable`,
// create_order 335).
//
// Modulul NU importă `lib/dates` (clichetul ZT8, dayZoneScope.test.ts: graful
// meniului QR nu ajunge acolo — `lib/dates` construiește formatter-e Intl la
// încărcare, iar intrarea oaspetelui e ținută mică, PR #293). Are formatter-ul
// lui, construit LENEȘ, la primul apel, per fus.
// ─────────────────────────────────────────────────────────────

// Formatter-ul de perete per fus; `null` = fus respins de Intl (memorat, ca să
// nu reîncercăm la fiecare randare).
const ZONE_FMT_CACHE = new Map<string, Intl.DateTimeFormat | null>()

function zoneFormatter(timeZone: string | null | undefined): Intl.DateTimeFormat | null {
  if (typeof timeZone !== 'string' || timeZone.trim() === '') return null
  const cached = ZONE_FMT_CACHE.get(timeZone)
  if (cached !== undefined) return cached
  let f: Intl.DateTimeFormat | null
  try {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    f = null
  }
  ZONE_FMT_CACHE.set(timeZone, f)
  return f
}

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
 * Un program STRICAT (o singură margine, ore ilizibile) = fără fereastră, iar
 * un fus lipsă sau respins de Intl = fără program: fail-open la afișare —
 * serverul (care cade pe fusul implicit, `restaurant_time_zone`, mig 324) are
 * ultimul cuvânt la comandă. Coloana `restaurants.timezone` e NOT NULL și
 * validată, deci ramura e doar plasa pentru gunoi.
 */
export function isCategoryOpenAt(
  c: CategorySchedule,
  timeZone: string | null | undefined,
  at: Date,
): boolean {
  if (!hasCategorySchedule(c)) return true
  const fmt = zoneFormatter(timeZone)
  if (!fmt) return true
  const parts = fmt.formatToParts(at)
  const part = (type: string): number => Number(parts.find((p) => p.type === type)?.value)
  const dow = isoDow(part('year'), part('month'), part('day'))
  const from = parseScheduleTime(c.available_from)
  const until = parseScheduleTime(c.available_until)
  const days = c.available_days
  if (from == null || until == null || from === until) return dayAllowed(days, dow)
  const now = (part('hour') % 24) * 60 + part('minute')
  if (from < until) return now >= from && now < until && dayAllowed(days, dow)
  if (now >= from) return dayAllowed(days, dow)
  if (now < until) return dayAllowed(days, dow === 1 ? 7 : dow - 1)
  return false
}

/**
 * Categoriile pe care oaspetele le vede (ordinea păstrată): deschise la `at`,
 * sau — pentru ridicare, cu o listă de momente (sloturile oferite) — deschise
 * la MĂCAR unul dintre ele. Listă goală = niciun moment = nicio categorie cu
 * program (apelantul dă „acum” când ridicarea n-are sloturi).
 */
export function guestVisibleCategories<T extends CategorySchedule>(
  categories: readonly T[],
  timeZone: string | null | undefined,
  at: Date | readonly Date[],
): T[] {
  const moments: readonly Date[] = at instanceof Date ? [at] : at
  return categories.filter(
    (c) => !hasCategorySchedule(c) || moments.some((m) => isCategoryOpenAt(c, timeZone, m)),
  )
}

/**
 * Liniile din coș a căror categorie NU se servește la momentul `at` (ora de
 * ridicare aleasă) — oglinda verificării din create_order 335 pe
 * `coalesce(p_pickup_time, now())`. Un produs fără categorie cunoscută nu
 * blochează (fail-open; serverul decide).
 */
export function cartLinesClosedAt<L extends { product_id: string }>(
  lines: readonly L[],
  categoryOf: ReadonlyMap<string, CategorySchedule>,
  timeZone: string | null | undefined,
  at: Date,
): L[] {
  return lines.filter((l) => {
    const c = categoryOf.get(l.product_id)
    return c != null && !isCategoryOpenAt(c, timeZone, at)
  })
}

/**
 * Fusul localului adus de o reîncărcare a meniului, aplicat peste restaurantul
 * din stare (recenzia #423): `get_menu_version` include fusul, deci o schimbare
 * de fus reîncarcă meniul — dar fără fusul nou pagina ar judeca programul tot
 * în cel vechi. Întoarce ACELAȘI obiect când fusul nu s-a schimbat sau
 * răspunsul n-a adus unul (o cerere picată nu strică nimic, iar starea nu se
 * re-randează degeaba).
 */
export function withFreshTimeZone<T extends { timezone?: string | null }>(prev: T, fresh: unknown): T {
  if (typeof fresh !== 'string' || fresh.trim() === '' || fresh === prev.timezone) return prev
  return { ...prev, timezone: fresh }
}

/**
 * Rezultatul cererii de fus din reîncărcarea meniului (recenzia #423): EȘEC
 * (`failed: true`, cererea a aruncat) ≠ „nimic nou" (răspuns valid, cu sau fără
 * fus — inclusiv `null` = token/slug inexistent, unde o reîncercare n-ar ajuta).
 * La eșec meniul proaspăt se aplică oricum, dar `refreshMenu` raportează `false`:
 * `useMenuVersionRefetch` NU mută baza versiunii (care include fusul, mig 335),
 * deci următoarea revenire în tab reîncearcă — altfel o schimbare DOAR de fus
 * era pierdută pentru tot restul vizitei. Nu aruncă niciodată.
 */
export function settleTimeZoneFetch<R>(
  request: Promise<R>,
): Promise<{ failed: false; value: R } | { failed: true; value: null }> {
  return request.then(
    (value) => ({ failed: false as const, value }),
    () => ({ failed: true as const, value: null }),
  )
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
