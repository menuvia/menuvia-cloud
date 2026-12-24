// ─────────────────────────────────────────────────────────────
// dates — granițe de zi în fusul României ȘI în fusul unui local, DST-aware.
// ─────────────────────────────────────────────────────────────
// Sursă unică pentru „ziua de azi" a restaurantelor. Hardcodarea lui +03:00
// muta granița cu o oră iarna, iar folosirea datei UTC punea „azi" pe ziua
// greșită lângă miezul nopții. Extras din ReportsTab (unde a fost reparat prima
// dată) ca HomeTab și alți consumatori să nu mai reimplementeze greșit.
//
// Două familii (lotul G2b):
//  - variantele `romania*` (ziua ROMÂNEASCĂ): suprafețele fiscale / doar-România
//    (bonuri, TVA, `v_daily_orders`) — rămân pe București DELIBERAT;
//  - variantele generice (`toZonedYMD`, `zonedDayRange`, …) cu fusul ca
//    parametru, alimentate de cele DOUĂ reguli de la finalul fișierului:
//    `reportTimeZone` (ziua de raportare) și `restaurantTimeZone` (operațional).
// Clichetul `dayZoneScope.test.ts` (ZT1–ZT4) ține API-ul românesc, fusul fix și
// calendarul dispozitivului în registrul lui, cu motiv.

// Instantul ISO (UTC) al începutului/sfârșitului zilei calendaristice `ymd`
// în fusul Europe/Bucharest, indiferent de sezon ȘI de fusul GAZDEI.
//
// Varianta veche parsa cu `new Date(toLocaleString(...))`, adică în fusul
// gazdei: corectă pe UTC și pe Europe/Bucharest, dar pe o gazdă cu propria
// tranziție DST aproape de a României (Europe/London) dădea 29 mar →
// 23:00Z și 25 oct → 20:00Z, cu o oră greșit (recenzie CodeRabbit pe #276).
// Acum offset-ul se citește din părțile formatate în Europe/Bucharest,
// comparate cu instantul însuși — nimic nu mai trece prin fusul gazdei.
// Al doilea pas re-evaluează offset-ul la instantul CORECTAT: la 25 oct,
// 00:00 local e încă EEST (+3), dar „ghicitul" 00:00Z e deja după tranziție.
const BUC_WALL_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Europe/Bucharest',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
})

// ─────────────────────────────────────────────────────────────
// Citirea rapidă a câmpurilor numerice ale unui formatter (perf, dec 2026).
// ─────────────────────────────────────────────────────────────
// Măsurat pe Node 22 (microbenchmark, 300k apeluri, mai multe rulări — cifrele
// variază de la rulare la rulare, deci ca INTERVALE): `formatToParts` ~3,4–5,4 µs
// pe apel (alocă un obiect per câmp + literalele), `format` singur ~1,3–1,8 µs,
// iar calea rapidă ÎNTREAGĂ de mai jos (`format` + `match` + `replace` pe
// cifre) ~1,7–2,3 µs. Câștigul real pe citire e deci de aproximativ 1,1–3×, în
// funcție de gazdă și de versiunea Node, nu raportul `format`/`formatToParts`.
// Toate citirile de ceas de perete
// din fișier trec pe aici, iar `zonedDayStartMs` face câte 5–6 pe zi — DZ4b
// (35.784 de zile × 14 fusuri) ajunsese la 1,4–3,5 s în CI și la 5,2 s, peste
// timeout-ul vitest de 5 s, pe un runner aglomerat. Ordinea câmpurilor NU se
// presupune: se învață O DATĂ per formatter, din `formatToParts` pe un instant
// cu toate câmpurile distincte, și se verifică că șirul lui `format` are exact
// aceleași valori, în aceeași ordine, cu aceleași literale. Orice abatere la
// citire (alt schelet — eră, semn, cifre ne-latine) cade pe `formatToParts`,
// deci rezultatul e IDENTIC cu varianta veche, doar mai ieftin.
type NumericParts = Partial<Record<Intl.DateTimeFormatPartTypes, number>>

interface FastShape {
  order: Intl.DateTimeFormatPartTypes[]
  literals: string
}

const FAST_SHAPE = new WeakMap<Intl.DateTimeFormat, FastShape | null>()
const SHAPE_PROBE_MS = Date.UTC(2021, 10, 23, 13, 45, 56)
const DIGIT_RUNS = /\d+/g

function fastShape(fmt: Intl.DateTimeFormat): FastShape | null {
  let shape = FAST_SHAPE.get(fmt)
  if (shape === undefined) {
    const probe = new Date(SHAPE_PROBE_MS)
    const parts = fmt.formatToParts(probe)
    const fields = parts.filter((p) => p.type !== 'literal')
    const text = fmt.format(probe)
    const runs = text.match(DIGIT_RUNS) ?? []
    const ok =
      fields.length === runs.length &&
      fields.every((p, i) => /^\d+$/.test(p.value) && p.value === runs[i]) &&
      parts.filter((p) => p.type === 'literal').every((p) => !/\d/.test(p.value))
    shape = ok ? { order: fields.map((p) => p.type), literals: text.replace(DIGIT_RUNS, '') } : null
    FAST_SHAPE.set(fmt, shape)
  }
  return shape
}

// Exportat DOAR ca cârlig de test (DC2 îl acceptă): DZ12–DZ13 îl conduc cu un
// formatter fals ca să exerseze căderea pe `formatToParts`, pe care niciun
// formatter real din fișier nu o atinge.
export function readNumericParts(fmt: Intl.DateTimeFormat, d: Date): NumericParts {
  const out: NumericParts = {}
  const shape = fastShape(fmt)
  if (shape) {
    const text = fmt.format(d)
    const runs = text.match(DIGIT_RUNS)
    if (runs && runs.length === shape.order.length && text.replace(DIGIT_RUNS, '') === shape.literals) {
      for (let i = 0; i < runs.length; i++) out[shape.order[i]!] = Number(runs[i])
      return out
    }
  }
  for (const p of fmt.formatToParts(d)) if (p.type !== 'literal' && !(p.type in out)) out[p.type] = Number(p.value)
  return out
}

// Offset-ul Europe/Bucharest (ms, +7200000 iarna / +10800000 vara) la instantul t.
function bucharestOffsetMs(t: number): number {
  const w = readNumericParts(BUC_WALL_FMT, new Date(t))
  const wall = Date.UTC(w.year!, w.month! - 1, w.day!, w.hour!, w.minute!, w.second!)
  return wall - Math.floor(t / 1000) * 1000
}

export function romaniaDayBoundaryISO(ymd: string, endOfDay: boolean): string {
  const [y, mo, d] = ymd.split('-').map(Number)
  const h = endOfDay ? 23 : 0
  const mi = endOfDay ? 59 : 0
  const s = endOfDay ? 59 : 0
  const ms = endOfDay ? 999 : 0
  const guess = Date.UTC(y!, mo! - 1, d!, h, mi, s, ms)
  const offsetMs = bucharestOffsetMs(guess - bucharestOffsetMs(guess))
  return new Date(guess - offsetMs).toISOString()
}

// Un singur formatter la nivel de modul: `toRomaniaYMD` rulează acum PER RÂND
// (BridgeTab: până la 100 de bonuri, la fiecare randare și la poll-ul de 15 s),
// iar construcția unui Intl.DateTimeFormat e partea scumpă — același motiv ca
// DAY_FMT din ReportsTab. Ieșirea e identică.
const RO_YMD_FMT = new Intl.DateTimeFormat('en-US', {
  timeZone: 'Europe/Bucharest',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

// Data calendaristică (YYYY-MM-DD) a unui instant ÎN fusul României.
export function toRomaniaYMD(d: Date): string {
  const p = readNumericParts(RO_YMD_FMT, d)
  return `${p.year ?? ''}-${p.month === undefined ? '' : pad2(p.month)}-${p.day === undefined ? '' : pad2(p.day)}`
}

// Ziua României a unui timestamp venit de la server. PostgREST întoarce
// `timestamptz` în UTC (`2026-09-04T21:30:00+00:00` — TimeZone-ul sesiunii pe
// Supabase e UTC, mig 272), deci PREFIXUL șirului e ziua UTC: între 00:00 și
// 02:00 (iarna) / 03:00 (vara), ora României, el arată încă ziua de IERI. O zi
// românească se compară cu instantul CONVERTIT, niciodată cu prefixul șirului
// (clichet: src/lib/__tests__/utcDayPrefix.test.ts). Șir neparsabil → null, nu
// excepție: `formatToParts` pe un Invalid Date aruncă RangeError, iar apelantul
// e o randare.
export function isoToRomaniaYMD(iso: string): string | null {
  const t = Date.parse(iso)
  return Number.isNaN(t) ? null : toRomaniaYMD(new Date(t))
}

// ─────────────────────────────────────────────────────────────
// Ora de PERETE într-un fus arbitrar (pickup: sloturi + afișare).
// ─────────────────────────────────────────────────────────────
// Fusul implicit al platformei: fus lipsă sau invalid → acesta (aceeași regulă
// ca `safe_time_zone`, mig 298, și `report_time_zone`, mig 325). Se afișează
// DOAR când fusul lipsește sau e invalid (bază fără mig 326 pe /q, prop
// `timeZone` omis pe un card): panoul citește `restaurants.timezone` prin
// `reportTimeZone`/`restaurantTimeZone` (lotul G2b), paginile de personal din
// RestaurantContext (`activeRestaurant`, lotul G2c), oaspetele din proiecțiile
// publice, iar pastila „Deschis/Închis” din `lib/openHours.ts`.
export const DEFAULT_RESTAURANT_TZ = 'Europe/Bucharest'

// Formatter-ele Intl sunt scumpe — unul per fus, refolosit.
const WALL_FMT_CACHE = new Map<string, Intl.DateTimeFormat>()

function wallFormatter(timeZone: string): Intl.DateTimeFormat {
  let f = WALL_FMT_CACHE.get(timeZone)
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    WALL_FMT_CACHE.set(timeZone, f)
  }
  return f
}

// Un fus invalid (coloană editată greșit, gunoi) face ca Intl să ARUNCE
// RangeError — iar apelantul e o randare (meniul public, cardul din Bucătărie).
// Fail-safe pe fusul implicit, nu ecran de eroare.
export function safeTimeZone(tz: string | null | undefined): string {
  if (!tz) return DEFAULT_RESTAURANT_TZ
  try {
    wallFormatter(tz)
    return tz
  } catch {
    return DEFAULT_RESTAURANT_TZ
  }
}

export interface WallTime {
  year: number
  month: number // 1–12
  day: number
  hour: number
  minute: number
  second: number
}

// Părțile de perete ale instantului `t` (ms) în fusul `timeZone`.
export function wallTimeInZone(t: number, timeZone: string): WallTime {
  const p = readNumericParts(wallFormatter(timeZone), new Date(t))
  // `Number(undefined)` = NaN, exact ca `Number(parts.find(...)?.value)` de dinainte.
  return {
    year: Number(p.year),
    month: Number(p.month),
    day: Number(p.day),
    hour: Number(p.hour),
    minute: Number(p.minute),
    second: Number(p.second),
  }
}

function wallOffsetMs(w: WallTime, t: number): number {
  const wall = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute, w.second)
  return wall - Math.floor(t / 1000) * 1000
}

const wallYmd = (w: WallTime): string => `${w.year}-${pad2(w.month)}-${pad2(w.day)}`

// Offset-ul fusului (ms) la instantul t — generalizarea lui bucharestOffsetMs.
function zoneOffsetMs(t: number, timeZone: string): number {
  return wallOffsetMs(wallTimeInZone(t, timeZone), t)
}

// Instantul (ms) al orei de perete (y, m, d, h, mi) în `timeZone`. Valorile
// în afara intervalului se normalizează ca la Date.UTC (ziua 0, ora 24 etc.).
// Doi pași, ca romaniaDayBoundaryISO: offset-ul se re-evaluează la instantul
// corectat, altfel lângă o tranziție DST rezultatul ar fi cu o oră greșit.
export function zonedWallToInstant(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): number {
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0, 0)
  const offset = zoneOffsetMs(guess - zoneOffsetMs(guess, timeZone), timeZone)
  return guess - offset
}

// „HH:mm" (24h) al unui instant ÎN fusul restaurantului — nu al telefonului.
// `toLocaleTimeString` fără `timeZone` afișa ora în fusul BROWSERULUI: un turist
// cu telefonul pe alt fus vedea alt „Vino la" decât ora reală a localului.
// Șir neparsabil → '' (apelantul e o randare).
export function formatTimeInZone(
  iso: string | null | undefined,
  timeZone: string = DEFAULT_RESTAURANT_TZ,
): string {
  if (!iso) return ''
  const t = Date.parse(iso)
  if (Number.isNaN(t)) return ''
  const w = wallTimeInZone(t, safeTimeZone(timeZone))
  return `${String(w.hour).padStart(2, '0')}:${String(w.minute).padStart(2, '0')}`
}

// Intervalul [00:00:00.000, 23:59:59.999] al zilei românești `ymd`, ca instante
// ISO (UTC) — pentru interogări „azi" (`.gte(from).lte(to)`). Aceeași
// convenție ca ReportsTab/HomeTab: capetele vin din `romaniaDayBoundaryISO`,
// deci sunt corecte pe DST și independente de fusul gazdei.
export function romaniaDayRange(ymd: string): { from: string; to: string } {
  return { from: romaniaDayBoundaryISO(ymd, false), to: romaniaDayBoundaryISO(ymd, true) }
}

// ─────────────────────────────────────────────────────────────
// Granițe de zi într-un fus ARBITRAR (lotul G2b) + cele două reguli de fus.
// ─────────────────────────────────────────────────────────────

/** Câmpurile regionale ale unui restaurant (din `restaurants`, mig 049/296). */
export interface RegionalFields {
  country?: string | null
  timezone?: string | null
}

/**
 * Fusul OPERAȚIONAL al localului — rezervări, harta meselor: fusul lui, oricare
 * ar fi țara (fus lipsă sau invalid → implicitul platformei). Oglinda SQL
 * `restaurant_time_zone` (mig 324) și a validării din `create_reservation_public`
 * (mig 298): ziua în care serverul a validat rezervarea.
 */
export function restaurantTimeZone(r: RegionalFields | null | undefined): string {
  return safeTimeZone(r?.timezone)
}

/**
 * Fusul ZILEI DE RAPORTARE — Acasă, Rapoarte, Toate locațiile, data NIR. Țara
 * România (sau NECUNOSCUTĂ: bază fără mig 296, restaurant încă neîncărcat) →
 * București, fiindcă banii de pe Planul 3 stau pe ziua românească a încasării
 * (mig 267/268/272) și un ecran nu are voie să aibă două definiții de „azi";
 * altfel fusul localului. Regula e pe ȚARĂ (o schimbă doar owner-ul/fondatorul,
 * mig 296), nu pe plan (ar comuta la downgrade) și nu pe fus (îl scrie orice
 * admin). Oglinda SQL `report_time_zone` (mig 325).
 */
export function reportTimeZone(r: RegionalFields | null | undefined): string {
  if (!r || !r.country || r.country === 'RO') return DEFAULT_RESTAURANT_TZ
  return safeTimeZone(r.timezone)
}

const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/

function parseYmd(ymd: string): [number, number, number] | null {
  const m = YMD_RE.exec(ymd)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null
}

const pad2 = (n: number): string => String(n).padStart(2, '0')
// Anul pe PATRU cifre (0999, nu 999): forma YYYY-MM-DD cere zerourile din față
// (recenzia CodeRabbit pe #397). Un an negativ nu are formă YYYY și rămâne așa,
// deci nu trece drept dată.
const pad4 = (n: number): string => (n < 0 ? String(n) : String(n).padStart(4, '0'))

/** Miezul nopții UTC al zilei (an, lună 1–12, zi); ziua sau luna din afara
 *  intervalului se normalizează (32 ianuarie = 1 februarie). `setUTCFullYear`,
 *  nu `Date.UTC(an, …)`: acela citește anii 0–99 ca 1900–1999, deci 0050 ar fi
 *  ieșit 1950 — o dată reală, dar ALTA. */
function utcMidnight(y: number, m: number, d: number): Date {
  const t = new Date(0)
  t.setUTCFullYear(y, m - 1, d)
  return t
}

/** Data calendaristică (YYYY-MM-DD) a unui instant în fusul dat (fus invalid →
 *  implicitul platformei, nu RangeError într-o randare). */
export function toZonedYMD(d: Date, timeZone: string): string {
  return wallYmd(wallTimeInZone(d.getTime(), safeTimeZone(timeZone)))
}

/** Ziua (în fusul dat) a unui timestamp de la server — instantul CONVERTIT,
 *  niciodată prefixul UTC al șirului. Șir neparsabil → null, ca `isoToRomaniaYMD`. */
export function isoToZonedYMD(iso: string, timeZone: string): string | null {
  const t = Date.parse(iso)
  return Number.isNaN(t) ? null : toZonedYMD(new Date(t), timeZone)
}

/** `ymd` ± `n` zile calendaristice, pe ȘIR (fără niciun fus: aritmetica pe
 *  miezul nopții UTC nu trece prin ore, deci nici prin zilele de 23/25 h). */
export function addDaysYmd(ymd: string, n: number): string {
  const p = parseYmd(ymd)
  if (!p) return ymd
  const t = utcMidnight(p[0], p[1], p[2] + n)
  return `${pad4(t.getUTCFullYear())}-${pad2(t.getUTCMonth() + 1)}-${pad2(t.getUTCDate())}`
}

/** Prima zi a ultimelor `days` zile calendaristice care se termină AZI, inclusiv
 *  azi: „ultimele 7 zile” la 15 nov = 9–15 nov (7 date), nu 8–15 (recenzia
 *  CodeRabbit pe #377 — `addDaysYmd(azi, -days)` cu un filtru `gte` inclusiv
 *  număra o zi în plus). `days` < 1 → doar azi. */
export function lastDaysStartYmd(todayYmd: string, days: number): string {
  return addDaysYmd(todayYmd, 1 - Math.max(1, Math.floor(days)))
}

/** Un șir `YYYY-MM-DD` care e o dată calendaristică REALĂ (fără 30 februarie
 *  sau luna 13): forma potrivită și normalizarea pe miezul nopții UTC
 *  (`addDaysYmd(v, 0)`) îl lasă neatins — pe orice an de patru cifre, inclusiv
 *  0999. Pentru valorile citite din stocare (lotul C6a), nu pentru datele
 *  serverului. */
export function isValidYmd(v: unknown): v is string {
  return typeof v === 'string' && parseYmd(v) !== null && addDaysYmd(v, 0) === v
}

/** Lunea săptămânii calendaristice (luni–duminică) a zilei `ymd`, pe ȘIR, ca
 *  `addDaysYmd` (ziua săptămânii vine din miezul nopții UTC, nu din fusul
 *  gazdei). Șir care nu e o dată → neschimbat. */
export function weekStartYmd(ymd: string): string {
  const p = parseYmd(ymd)
  if (!p) return ymd
  const dow = utcMidnight(p[0], p[1], p[2]).getUTCDay() // 0 = duminică
  return addDaysYmd(ymd, -((dow + 6) % 7))
}

const DAY_MS = 86_400_000

/**
 * Instantul (ms) al începutului zilei `ymd` în fusul dat — PRIMUL instant al
 * zilei, oglinda `zoned_day_start` (mig 325). NU e `zonedWallToInstant(y, m, d,
 * 0, 0)` într-un pas: pe un fus cu tranziția LA miezul nopții ora 00:00 nu există
 * (America/Havana 8 mar 2026: ziua începe la 01:00) sau apare de DOUĂ ori
 * (Atlantic/Azores în ultima duminică din octombrie, Asia/Amman 29 oct 2021),
 * iar varianta într-un pas punea începutul zilei în ziua PRECEDENTĂ sau pe a
 * DOUA apariție. Candidații sunt `miezul nopții UTC − ofset` pentru ofseturile
 * citite de o parte și de alta a tranziției (o zi înainte și după, plus
 * reevaluarea la fiecare candidat — un singur eșantion la miezul nopții UTC
 * vede, la est de UTC, doar ofsetul de DUPĂ tranziție, recenzia CodeRabbit pe
 * #377); câștigă cel mai MIC candidat care cade în ziua cerută ȘI al cărui minut
 * dinainte cade în ziua precedentă (un început real de zi, nu a doua apariție a
 * lui 00:00).
 */
export function zonedDayStartMs(ymd: string, timeZone: string): number {
  const tz = safeTimeZone(timeZone)
  const p = parseYmd(ymd)
  if (!p) return Number.NaN
  const guess = Date.UTC(p[0], p[1] - 1, p[2])
  // Fiecare instant e citit O SINGURĂ dată: reevaluarea ofsetului la `guess − o`
  // și verificarea „cade în ziua cerută” a candidatului `c = guess − o` sunt
  // același instant (perf, dec 2026 — 6 citiri de perete pe zi → 5).
  const walls = new Map<number, WallTime>()
  const wallAt = (t: number): WallTime => {
    let w = walls.get(t)
    if (!w) {
      w = wallTimeInZone(t, tz)
      walls.set(t, w)
    }
    return w
  }
  const offsetAt = (t: number): number => wallOffsetMs(wallAt(t), t)
  const offsets = new Set<number>()
  for (const probe of [guess - DAY_MS, guess, guess + DAY_MS]) offsets.add(offsetAt(probe))
  for (const o of Array.from(offsets)) offsets.add(offsetAt(guess - o))
  const prev = addDaysYmd(ymd, -1)
  let best = Number.NaN
  let firstInDay = Number.NaN
  for (const o of offsets) {
    const c = guess - o
    if (wallYmd(wallAt(c)) !== ymd) continue
    if (Number.isNaN(firstInDay) || c < firstInDay) firstInDay = c
    if (wallYmd(wallAt(c - 60_000)) !== prev) continue
    if (Number.isNaN(best) || c < best) best = c
  }
  if (!Number.isNaN(best)) return best
  // Tranziție care sare PESTE miezul nopții (ex. 23:30 → 00:30): niciun candidat
  // nu e începutul exact — cel mai mic instant din zi, ca înainte.
  return Number.isNaN(firstInDay) ? guess - offsetAt(guess) : firstInDay
}

/**
 * Intervalul [00:00:00.000, 23:59:59.999] al zilei `ymd` în fusul dat, ca
 * instante ISO (UTC) — `to` = începutul zilei următoare − 1 ms (convenția D14:
 * zile consecutive nu se suprapun și nu lasă gol). Pe Europe/Bucharest dă
 * EXACT `romaniaDayRange` (DZ2), inclusiv în zilele de 23 h și 25 h.
 */
export function zonedDayRange(ymd: string, timeZone: string): { from: string; to: string } {
  const from = zonedDayStartMs(ymd, timeZone)
  const next = zonedDayStartMs(addDaysYmd(ymd, 1), timeZone)
  return { from: new Date(from).toISOString(), to: new Date(next - 1).toISOString() }
}

// Un formatter per (limbă, opțiuni) — construcția Intl e partea scumpă.
const YMD_FMT_CACHE = new Map<string, Intl.DateTimeFormat>()

/**
 * O DATĂ fără oră (`YYYY-MM-DD`, ex. coloanele `date` din DB) formatată în
 * limba dată, fără să treacă prin vreun fus: `new Date('YYYY-MM-DD')` e miezul
 * nopții UTC, iar formatat fără `timeZone` arăta ziua de DINAINTE pe un browser
 * la vest de UTC. Șir care nu e o dată → ''.
 */
export function formatYmd(ymd: string, locale: string, options: Intl.DateTimeFormatOptions): string {
  const p = parseYmd(ymd)
  if (!p) return ''
  const key = `${locale}|${JSON.stringify(options)}`
  let f = YMD_FMT_CACHE.get(key)
  if (!f) {
    f = new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' })
    YMD_FMT_CACHE.set(key, f)
  }
  return f.format(Date.UTC(p[0], p[1] - 1, p[2]))
}
