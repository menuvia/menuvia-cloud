// ─────────────────────────────────────────────────────────────
// stockList.ts — lista de ingrediente din Stocuri (lotul C4f)
//
// Un local cu 100+ ingrediente nu-și găsea făina într-o grilă alfabetică fără
// căutare și nu putea vedea doar ce e sub prag. Aici stă logica PURĂ:
// predicatul „sub minim” (sursă unică pentru banner, statistici, card și
// filtru), căutarea fără diacritice, sortările și preferințele per restaurant.
// Componenta rămâne subțire.
// ─────────────────────────────────────────────────────────────
import type { Ingredient, IngredientUnit } from './stocks'
import { normalizeMenuSearch } from './i18nMenu'

export type StockFilter = 'all' | 'low'
export type StockSort = 'name' | 'stock' | 'urgent'

export interface StockListPrefs {
  filter: StockFilter
  sort: StockSort
}

export const DEFAULT_STOCK_LIST_PREFS: StockListPrefs = { filter: 'all', sort: 'name' }

type StockFields = Pick<Ingredient, 'current_stock' | 'min_stock_alert'>

/** Sub prag = are prag ȘI stocul e STRICT sub el (la prag fix nu alarmează),
 *  exact predicatul de dinainte din StocksTab. */
export function isBelowMin(ing: StockFields): boolean {
  return ing.min_stock_alert != null && ing.current_stock < ing.min_stock_alert
}

// Cantitatea în unitatea de bază, ca „stoc crescător” să nu pună 2 kg după
// 500 g. buc/pachet rămân ca atare (nu au echivalent în greutate).
const BASE_FACTOR: Record<IngredientUnit, number> = { g: 1, kg: 1000, ml: 1, l: 1000, buc: 1, pachet: 1 }

function baseAmount(ing: Pick<Ingredient, 'current_stock' | 'unit'>): number {
  return ing.current_stock * (BASE_FACTOR[ing.unit] ?? 1)
}

// Urgența: cât din prag mai e în stoc (0.2 = 20%). Sub prag < 1; fără prag =
// +∞ (la coadă). Un prag ≤ 0 nu dă un raport cu sens: sub el → −∞ (în față).
function urgency(ing: StockFields): number {
  const min = ing.min_stock_alert
  if (min == null) return Number.POSITIVE_INFINITY
  if (min <= 0) return ing.current_stock < min ? Number.NEGATIVE_INFINITY : Number.POSITIVE_INFINITY
  return ing.current_stock / min
}

export interface StockListQuery {
  query: string
  filter: StockFilter
  sort: StockSort
  /** Localul pentru ordinea alfabetică (limba personalului). */
  locale: string
}

/** Filtrează și sortează. Căutarea: pe nume și categorie, fără diacritice și
 *  fără spațiile de la capete; mai multe cuvinte = TOATE trebuie să apară. */
export function filterSortIngredients<T extends Ingredient>(items: readonly T[], q: StockListQuery): T[] {
  const tokens = normalizeMenuSearch(q.query.trim()).split(/\s+/).filter(Boolean)
  const byName = (a: T, b: T) => a.name.localeCompare(b.name, q.locale, { sensitivity: 'base' })

  const out = items.filter((ing) => {
    if (q.filter === 'low' && !isBelowMin(ing)) return false
    if (tokens.length === 0) return true
    const hay = normalizeMenuSearch(`${ing.name} ${ing.category ?? ''}`)
    return tokens.every((tok) => hay.includes(tok))
  })

  if (q.sort === 'name') return out.sort(byName)
  if (q.sort === 'stock') return out.sort((a, b) => baseAmount(a) - baseAmount(b) || byName(a, b))
  return out.sort((a, b) => {
    const ua = urgency(a)
    const ub = urgency(b)
    if (ua !== ub) return ua < ub ? -1 : 1
    return byName(a, b)
  })
}

// ── Preferințele per restaurant (localStorage) ──────────────────
// Storage-ul poate ARUNCA (Safari „Block All Cookies”, RESID-15): fail-open pe
// implicit la citire, tăcut la scriere. Căutarea NU se păstrează (e efemeră).
const PREFS_PREFIX = 'menuvia_stock_list:'

const FILTERS: readonly StockFilter[] = ['all', 'low']
const SORTS: readonly StockSort[] = ['name', 'stock', 'urgent']

export function readStockListPrefs(restaurantId: string): StockListPrefs {
  try {
    const raw = localStorage.getItem(PREFS_PREFIX + restaurantId)
    if (!raw) return DEFAULT_STOCK_LIST_PREFS
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return DEFAULT_STOCK_LIST_PREFS
    const rec = parsed as Record<string, unknown>
    const filter = FILTERS.find((f) => f === rec.filter) ?? DEFAULT_STOCK_LIST_PREFS.filter
    const sort = SORTS.find((s) => s === rec.sort) ?? DEFAULT_STOCK_LIST_PREFS.sort
    return { filter, sort }
  } catch {
    return DEFAULT_STOCK_LIST_PREFS
  }
}

export function writeStockListPrefs(restaurantId: string, prefs: StockListPrefs): void {
  try {
    localStorage.setItem(PREFS_PREFIX + restaurantId, JSON.stringify(prefs))
  } catch {
    /* storage blocat: preferința rămâne doar pe sesiunea curentă */
  }
}
