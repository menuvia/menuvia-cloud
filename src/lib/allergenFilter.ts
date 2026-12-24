// ─────────────────────────────────────────────────────────────
// Filtrul de alergeni al oaspetelui (lotul C8d).
//
// Oaspetele alege alergenii pe care îi EVITĂ; produsele care îi conțin sunt
// implicit ESTOMPATE și marcate „Conține: …” (rămân vizibile — „fără gluten”
// nu înseamnă că oaspetele nu vrea să vadă restul meniului), iar un comutator
// le ASCUNDE de tot.
//
// Disciplina:
//   * id-urile sunt cele din `ALLERGENS` (constants), aceleași pe care le
//     scrie personalul pe produs și le traduce `allergenLabel`; un id
//     necunoscut din storage se aruncă;
//   * filtrul trăiește în `sessionStorage` (moare cu tab-ul), sub o cheie
//     GLOBALĂ, nu per restaurant: alergia e a oaspetelui, nu a localului;
//   * TOATE accesele la storage sunt în try/catch, fail-open (RESID-15): un
//     storage care aruncă lasă filtrul doar în memorie, nu omoară meniul —
//     memoria e un instantaneu la nivel de MODUL (nu starea hook-ului), ca
//     filtrul să supraviețuiască remontării paginii (alt token QR în același
//     tab remontează QrMenuPage, App.tsx);
//   * comparația pe id-ul produsului e după `trim()`, ca `allergenEntries`;
//   * absența alergenilor pe un produs NU e o garanție — UI-ul spune asta
//     (`allergen_filter_disclaimer`): datele le declară localul. Cu filtrul
//     pornit, un produs FĂRĂ alergeni declarați e marcat „neconfirmat”
//     (`allergensUnconfirmed`): nemarcat, ar arăta exact ca unul verificat.
// Funcții PURE peste storage, fără React.
// ─────────────────────────────────────────────────────────────
import { ALLERGENS } from './constants'

export interface AllergenFilterState {
  /** Id-urile evitate, în ordinea canonică din ALLERGENS. */
  avoid: string[]
  /** true = produsele cu conflict se ascund; false = se estompează + se marchează. */
  hide: boolean
}

export const EMPTY_ALLERGEN_FILTER: AllergenFilterState = { avoid: [], hide: false }

export const ALLERGEN_FILTER_KEY = 'menuvia_allergen_avoid'

const KNOWN: readonly string[] = ALLERGENS.map((a) => a.id)

/** Id-uri cunoscute, fără dubluri, în ordinea canonică. Funcție PURĂ. */
export function normalizeAvoid(ids: readonly unknown[]): string[] {
  const set = new Set(ids.filter((x): x is string => typeof x === 'string').map((x) => x.trim()))
  return KNOWN.filter((id) => set.has(id))
}

/** Alergenii evitați pe care îi conține produsul (ordinea canonică). */
export function allergenConflicts(
  productAllergens: readonly string[] | null | undefined,
  avoid: readonly string[],
): string[] {
  if (avoid.length === 0 || !productAllergens || productAllergens.length === 0) return []
  const has = new Set(productAllergens.map((a) => (typeof a === 'string' ? a.trim() : '')))
  return avoid.filter((id) => has.has(id))
}

/**
 * true = filtrul NU poate judeca produsul: localul nu a declarat niciun alergen
 * sau a declarat unul pe care nu-l recunoaștem. Coloana are implicit `{}`, iar
 * importul din CSV și cel cu AI nu o completează, deci „nu conține” și „nimeni
 * nu a completat” arată la fel în date. Un astfel de produs nu e în conflict,
 * dar nici sigur: rămâne în listă, marcat „neconfirmat”. Fără filtru → false.
 * Funcție PURĂ.
 */
export function allergensUnconfirmed(
  productAllergens: readonly string[] | null | undefined,
  avoid: readonly string[],
): boolean {
  if (avoid.length === 0 || allergenConflicts(productAllergens, avoid).length > 0) return false
  const ids = (productAllergens ?? [])
    .map((a) => (typeof a === 'string' ? a.trim() : ''))
    .filter((a) => a !== '')
  return ids.length === 0 || ids.some((id) => !KNOWN.includes(id))
}

/** Produsele rămase după filtru: pe „ascunde” scoate conflictele, altfel nimic. */
export function applyAllergenFilter<P extends { allergens?: readonly string[] | null }>(
  products: readonly P[],
  state: AllergenFilterState,
): P[] {
  if (!state.hide || state.avoid.length === 0) return [...products]
  return products.filter((p) => allergenConflicts(p.allergens, state.avoid).length === 0)
}

/**
 * Suprafețele de UPSELL (fereastra de asocieri după adăugare, sugestiile din
 * coș) urmează ACELAȘI contract ca lista meniului: pe „ascunde” produsele cu
 * conflict nu sunt oferite deloc, altfel rămân, cu alergenii în conflict
 * alături ca să fie marcate. Fără asta, exact fluxurile care împing o
 * cumpărare în plus ofereau — la un singur tap — un produs pe care oaspetele
 * a spus că îl evită. Funcție PURĂ; păstrează ordinea.
 */
export function allergenOffers<P extends { allergens?: readonly string[] | null }>(
  products: readonly P[],
  state: AllergenFilterState,
): { product: P; conflicts: string[] }[] {
  const out: { product: P; conflicts: string[] }[] = []
  for (const product of products) {
    const conflicts = allergenConflicts(product.allergens, state.avoid)
    if (state.hide && conflicts.length > 0) continue
    out.push({ product, conflicts })
  }
  return out
}

/** true = produsul NU are voie să fie oferit (filtru pe „ascunde” + conflict). */
export function allergenBlocksOffer(
  productAllergens: readonly string[] | null | undefined,
  state: AllergenFilterState,
): boolean {
  return state.hide && allergenConflicts(productAllergens, state.avoid).length > 0
}

/** Comută un alergen în lista evitată. Funcție PURĂ. */
export function toggleAvoid(state: AllergenFilterState, id: string): AllergenFilterState {
  const on = state.avoid.includes(id)
  return { ...state, avoid: normalizeAvoid(on ? state.avoid.filter((x) => x !== id) : [...state.avoid, id]) }
}

// Instantaneul din memorie: setat când ultima scriere în storage a EȘUAT,
// golit când a reușit (atunci storage-ul e din nou sursa de adevăr). Fără el,
// pe un storage care aruncă filtrul trăia doar în starea hook-ului și se
// pierdea la remontarea paginii, cu tab-ul încă deschis.
let memorySnapshot: AllergenFilterState | null = null

/** Filtrul salvat în sesiune; orice formă stricată sau storage indisponibil → gol. */
export function loadAllergenFilter(): AllergenFilterState {
  if (memorySnapshot) return memorySnapshot
  try {
    const raw = sessionStorage.getItem(ALLERGEN_FILTER_KEY)
    if (!raw) return EMPTY_ALLERGEN_FILTER
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return EMPTY_ALLERGEN_FILTER
    const rec = parsed as Record<string, unknown>
    const avoid = Array.isArray(rec.avoid) ? normalizeAvoid(rec.avoid) : []
    return { avoid, hide: rec.hide === true }
  } catch {
    return EMPTY_ALLERGEN_FILTER
  }
}

/** Scrie filtrul; un filtru gol (fără alergeni, fără „ascunde”) șterge intrarea. */
export function saveAllergenFilter(state: AllergenFilterState): void {
  try {
    if (state.avoid.length === 0 && !state.hide) {
      sessionStorage.removeItem(ALLERGEN_FILTER_KEY)
      memorySnapshot = null
      return
    }
    sessionStorage.setItem(
      ALLERGEN_FILTER_KEY,
      JSON.stringify({ avoid: normalizeAvoid(state.avoid), hide: state.hide }),
    )
    memorySnapshot = null
  } catch {
    /* storage indisponibil: filtrul rămâne în instantaneul din memorie */
    memorySnapshot = { avoid: normalizeAvoid(state.avoid), hide: state.hide }
  }
}
