// src/lib/reportChoice.ts — perioada aleasă pe Vânzări (ReportsTab) și pe
// Statistici (AnalyticsTab), păstrată în `sessionStorage` prin
// `useSessionChoice` (lotul C6a): cheile (una per ecran) și VALIDAREA a ce se
// citește înapoi. Pur. O valoare care nu trece validarea dă implicitul
// ecranului, nu o perioadă imposibilă (un interval care se termină „mâine”, o
// dată stricată, un număr de zile pe care ecranul nu-l oferă).
import { isValidYmd } from './dates'
import type { ReportPeriod } from './reportsExport'
import {
  ANALYTICS_DEFAULT_PERIOD,
  ANALYTICS_LAST_DAYS,
  type AnalyticsPeriod,
  type YmdRange,
} from './analyticsPeriod'

export const REPORTS_CHOICE_KEY = 'menuvia:reports:period'
export const ANALYTICS_CHOICE_KEY = 'menuvia:analytics:period'

const REPORT_PERIODS: readonly ReportPeriod[] = ['today', 'week', 'month', 'custom']

export interface ReportsChoice {
  period: ReportPeriod
  custom: YmdRange
}

/** Un interval salvat valid: două date REALE cu `from` ≤ `to` ≤ azi. */
function parseRange(raw: unknown, todayYmd: string): YmdRange | null {
  if (!raw || typeof raw !== 'object') return null
  const { from, to } = raw as Record<string, unknown>
  return isValidYmd(from) && isValidYmd(to) && from <= to && to <= todayYmd ? { from, to } : null
}

/** Implicitul filei Vânzări: „Azi”, cu intervalul personalizat pe ziua de azi. */
export function defaultReportsChoice(todayYmd: string): ReportsChoice {
  return { period: 'today', custom: { from: todayYmd, to: todayYmd } }
}

/**
 * Alegerea citită din stocare, validată pe ziua de azi în fusul zilei de
 * raportare: perioada în enum, intervalul personalizat două date REALE cu
 * `from` ≤ `to` ≤ azi. Un interval invalid pe o perioadă fixă („7 zile”)
 * păstrează perioada și resetează intervalul pe azi; pe „Alt interval”
 * invalidează tot (null → implicitul).
 */
export function parseReportsChoice(raw: unknown, todayYmd: string): ReportsChoice | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const period = REPORT_PERIODS.find((p) => p === r.period)
  if (!period) return null
  const custom = parseRange(r.custom, todayYmd)
  if (custom) return { period, custom }
  return period === 'custom' ? null : { period, custom: { from: todayYmd, to: todayYmd } }
}

// ── Statistici: „Azi”, 7/14/30 de zile sau un interval ales (lotul C6b) ──
const ANALYTICS_PERIODS: readonly AnalyticsPeriod[] = ['today', ...ANALYTICS_LAST_DAYS, 'custom']

export interface AnalyticsChoice {
  period: AnalyticsPeriod
  custom: YmdRange
}

/** Implicitul filei Statistici: ultimele 30 de zile, intervalul pe ziua de azi. */
export function defaultAnalyticsChoice(todayYmd: string): AnalyticsChoice {
  return { period: ANALYTICS_DEFAULT_PERIOD, custom: { from: todayYmd, to: todayYmd } }
}

/** Alegerea citită din stocare, cu ACEEAȘI regulă ca `parseReportsChoice`: doar
 *  una dintre perioadele ecranului (zilele ca NUMĂR), iar un interval invalid
 *  invalidează doar „Alt interval” (null → implicitul). */
export function parseAnalyticsChoice(raw: unknown, todayYmd: string): AnalyticsChoice | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const period = ANALYTICS_PERIODS.find((p) => p === r.period)
  if (period === undefined) return null
  const custom = parseRange(r.custom, todayYmd)
  if (custom) return { period, custom }
  return period === 'custom' ? null : { period, custom: { from: todayYmd, to: todayYmd } }
}
