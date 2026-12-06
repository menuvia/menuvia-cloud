// src/lib/analyticsPeriod.ts — perioada filei Statistici (lotul C6b).
// Fila urma DOAR „ultimele N zile” (7/14/30); acum, ca Vânzări (ReportsTab),
// are și „Azi” și un interval ales. Granițele sunt ZILE românești (YYYY-MM-DD),
// fiindcă `v_daily_orders.day` e ziua românească a comenzii (mig 267) — se
// compară direct cu coloana `date`, fără instante și fără fusul browserului.
// Pur (fără React, fără rețea), testat în analyticsPeriod.test.ts (C6BP*).
import { addDaysYmd, lastDaysStartYmd } from './dates'

export type AnalyticsPeriod = 'today' | 7 | 14 | 30 | 'custom'

/** Butoanele de „ultimele N zile”, în ordinea de pe ecran. */
export const ANALYTICS_LAST_DAYS = [7, 14, 30] as const

export const ANALYTICS_DEFAULT_PERIOD: AnalyticsPeriod = 30

/** Plafonul intervalului ales: un an + o zi. `v_daily_orders` dă un rând pe
 *  zi, iar cererea nu e paginată — sub plafonul `max-rows` (1000) al
 *  PostgREST rămâne cu o marjă largă, deci rezumatul nu se poate tăia tăcut. */
export const ANALYTICS_MAX_CUSTOM_DAYS = 366

export interface YmdRange {
  from: string
  to: string
}

const YMD = /^\d{4}-\d{2}-\d{2}$/

/** Un șir YYYY-MM-DD care e o dată REALĂ (fără 30 februarie): normalizarea pe
 *  miezul nopții UTC (`addDaysYmd(v, 0)`) îl lasă neatins. Un câmp `<input
 *  type="date">` golit dă „”, care nu trece. */
function isRealYmd(v: string): boolean {
  return YMD.test(v) && addDaysYmd(v, 0) === v
}

/**
 * Intervalul de zile (ambele capete INCLUSIVE) cerut serverului.
 *   - „Azi”      → [azi, azi]
 *   - N zile     → ultimele N date, inclusiv azi
 *   - interval   → cel ales, normalizat: o dată invalidă cade pe azi, capetele
 *                  inversate se schimbă între ele, nimic după azi (ziua de mâine
 *                  n-are comenzi, dar ar lărgi tăcut „perioada” afișată), iar un
 *                  interval mai lung de `ANALYTICS_MAX_CUSTOM_DAYS` păstrează
 *                  ultimele zile ale lui.
 */
export function analyticsRange(period: AnalyticsPeriod, custom: YmdRange, todayYmd: string): YmdRange {
  if (period === 'today') return { from: todayYmd, to: todayYmd }
  if (period !== 'custom') return { from: lastDaysStartYmd(todayYmd, period), to: todayYmd }
  let from = isRealYmd(custom.from) ? custom.from : todayYmd
  let to = isRealYmd(custom.to) ? custom.to : todayYmd
  if (from > to) [from, to] = [to, from]
  if (to > todayYmd) to = todayYmd
  if (from > to) from = to
  const earliest = addDaysYmd(to, 1 - ANALYTICS_MAX_CUSTOM_DAYS)
  if (from < earliest) from = earliest
  return { from, to }
}
