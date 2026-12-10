import { useCallback, useEffect, useState } from 'react'
import {
  EMPTY_ALLERGEN_FILTER,
  loadAllergenFilter,
  saveAllergenFilter,
  toggleAvoid,
  type AllergenFilterState,
} from '../lib/allergenFilter'

// Filtrul de alergeni al oaspetelui (lotul C8d), persistat în sesiunea
// tab-ului (`lib/allergenFilter`, fail-open pe storage indisponibil).
export function useAllergenFilter(): {
  filter: AllergenFilterState
  toggle: (id: string) => void
  setHide: (hide: boolean) => void
  clear: () => void
} {
  const [filter, setFilter] = useState<AllergenFilterState>(loadAllergenFilter)
  useEffect(() => {
    saveAllergenFilter(filter)
  }, [filter])
  const toggle = useCallback((id: string) => setFilter((f) => toggleAvoid(f, id)), [])
  const setHide = useCallback((hide: boolean) => setFilter((f) => ({ ...f, hide })), [])
  const clear = useCallback(() => setFilter(EMPTY_ALLERGEN_FILTER), [])
  return { filter, toggle, setHide, clear }
}
