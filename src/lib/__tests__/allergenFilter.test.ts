// Filtrul de alergeni al oaspetelui (lotul C8d) — funcțiile pure + storage.
//
//   AVD1  normalizeAvoid: doar id-uri din ALLERGENS, fără dubluri, după trim,
//        în ordinea canonică; id-uri necunoscute / non-string aruncate.
//   AVD2  allergenConflicts: intersecția (cu trim pe datele produsului, ca
//        `allergenEntries`); fără filtru sau fără alergeni → nimic.
//        [PICĂ: comparația fără trim — „ gluten” scris de personal scăpa]
//   AVD3  applyAllergenFilter: implicit NU ascunde nimic (doar marchează);
//        pe „ascunde” scoate exact produsele cu conflict.
//        [PICĂ: filtrul aplicat mereu — produsele dispăreau fără ca oaspetele
//        să fi cerut asta; sau ignorarea lui `hide`]
//   AVD4  toggleAvoid comută și păstrează ordinea canonică + `hide`.
//   AVD5  persistă în SESIUNE (sessionStorage, nu localStorage), sub o cheie
//        GLOBALĂ; filtrul gol șterge intrarea.
//   AVD6  storage stricat / formă greșită → filtru gol, fără excepție.
//   AVD7  storage care ARUNCĂ (Safari „Block All Cookies”, RESID-15) → citirea
//        dă filtrul gol, scrierea nu aruncă; meniul nu moare.
//        [PICĂ: try/catch scos — SecurityError la prima randare a meniului]
//   AVD9  storage care ARUNCĂ: filtrul scris trăiește într-un instantaneu la
//        nivel de MODUL, deci o citire ULTERIOARĂ (inițializatorul unei pagini
//        remontate — alt token QR în același tab) îl regăsește; control: pe
//        storage sănătos, o scriere reușită golește instantaneul și storage-ul
//        redevine sursa de adevăr.
//        [PICĂ: fără instantaneu — citirea după remontare dădea filtrul GOL]
//   AVD8  allergenOffers / allergenBlocksOffer (suprafețele de upsell):
//        pe „ascunde” conflictele NU se oferă, altfel rămân cu alergenii în
//        conflict alături; ordinea se păstrează; control: fără filtru, tot.
//        [PICĂ: `hide` ignorat — fereastra de asocieri oferea produsul evitat]
//   AVD10 allergensUnconfirmed: cu filtrul pornit, un produs FĂRĂ alergeni
//        declarați (implicitul `{}` din bază, null, șiruri goale) sau cu un id
//        necunoscut e „neconfirmat”, nu sigur; controale: un conflict nu e
//        „neconfirmat”, un produs cu alergeni declarați care nu se ating de
//        filtru e curat, iar fără filtru nimic nu se marchează.
//        [PICĂ: `return false` pe lista goală — importul CSV/AI nu completează
//        alergenii, deci pâinea importată arăta ca un produs fără gluten]
import { afterEach, describe, it, expect, vi } from 'vitest'
import {
  ALLERGEN_FILTER_KEY,
  EMPTY_ALLERGEN_FILTER,
  allergenBlocksOffer,
  allergenConflicts,
  allergenOffers,
  allergensUnconfirmed,
  applyAllergenFilter,
  loadAllergenFilter,
  normalizeAvoid,
  saveAllergenFilter,
  toggleAvoid,
} from '../allergenFilter'
import { ALLERGENS } from '../constants'

afterEach(() => {
  vi.restoreAllMocks()
  // Golește instantaneul de modul lăsat de un test cu storage care aruncă.
  saveAllergenFilter(EMPTY_ALLERGEN_FILTER)
  sessionStorage.clear()
  localStorage.clear()
})

describe('normalizeAvoid / allergenConflicts', () => {
  it('AVD1 doar id-uri cunoscute, fără dubluri, ordinea canonică', () => {
    expect(normalizeAvoid(['lapte', ' gluten ', 'gluten', 'inventat', 42, null])).toEqual(['gluten', 'lapte'])
    // Ordinea vine din ALLERGENS, nu din ordinea alegerii.
    const ids = ALLERGENS.map((a) => a.id)
    expect(normalizeAvoid([...ids].reverse())).toEqual(ids)
  })

  it('AVD2 intersecția, cu trim pe datele produsului', () => {
    expect(allergenConflicts([' gluten', 'oua'], ['gluten', 'lapte'])).toEqual(['gluten'])
    expect(allergenConflicts(['lapte', 'gluten'], ['gluten', 'lapte'])).toEqual(['gluten', 'lapte'])
    expect(allergenConflicts(['gluten'], [])).toEqual([])
    expect(allergenConflicts([], ['gluten'])).toEqual([])
    expect(allergenConflicts(null, ['gluten'])).toEqual([])
  })
})

describe('allergensUnconfirmed — lipsa datelor nu e o garanție', () => {
  it('AVD10 gol sau necunoscut → neconfirmat; declarat sau conflict → nu', () => {
    for (const empty of [[], null, undefined, ['', '  ']]) {
      expect(allergensUnconfirmed(empty, ['gluten']), JSON.stringify(empty)).toBe(true)
    }
    // Un id pe care nu-l recunoaștem poate fi chiar alergenul evitat.
    expect(allergensUnconfirmed(['Grâu'], ['gluten'])).toBe(true)
    expect(allergensUnconfirmed(['lapte', 'Grâu'], ['gluten'])).toBe(true)
    // Controale.
    expect(allergensUnconfirmed(['lapte'], ['gluten'])).toBe(false)
    expect(allergensUnconfirmed([' lapte '], ['gluten'])).toBe(false)
    expect(allergensUnconfirmed(['gluten', 'Grâu'], ['gluten'])).toBe(false)
    expect(allergensUnconfirmed([], [])).toBe(false)
  })
})

describe('applyAllergenFilter — marchează implicit, ascunde la cerere', () => {
  const products = [
    { id: 'paine', allergens: ['gluten'] },
    { id: 'salata', allergens: [] as string[] },
    { id: 'cascaval', allergens: ['lapte'] },
    { id: 'fara-date', allergens: null },
  ]

  it('AVD3 fără „ascunde” lista rămâne întreagă; cu „ascunde” pleacă doar conflictele', () => {
    expect(applyAllergenFilter(products, { avoid: ['gluten'], hide: false }).map((p) => p.id)).toEqual([
      'paine',
      'salata',
      'cascaval',
      'fara-date',
    ])
    expect(applyAllergenFilter(products, { avoid: ['gluten'], hide: true }).map((p) => p.id)).toEqual([
      'salata',
      'cascaval',
      'fara-date',
    ])
    // „Ascunde” fără niciun alergen ales nu ascunde nimic.
    expect(applyAllergenFilter(products, { avoid: [], hide: true })).toHaveLength(4)
  })

  it('AVD4 toggleAvoid comută, păstrează ordinea canonică și `hide`', () => {
    let s = toggleAvoid({ avoid: [], hide: true }, 'lapte')
    s = toggleAvoid(s, 'gluten')
    expect(s).toEqual({ avoid: ['gluten', 'lapte'], hide: true })
    expect(toggleAvoid(s, 'gluten')).toEqual({ avoid: ['lapte'], hide: true })
  })
})

describe('persistența pe sesiune', () => {
  it('AVD5 sessionStorage, cheie globală; filtrul gol șterge intrarea', () => {
    saveAllergenFilter({ avoid: ['lapte', 'gluten'], hide: true })
    expect(localStorage.getItem(ALLERGEN_FILTER_KEY)).toBeNull()
    expect(JSON.parse(sessionStorage.getItem(ALLERGEN_FILTER_KEY) ?? 'null')).toEqual({
      avoid: ['gluten', 'lapte'],
      hide: true,
    })
    expect(loadAllergenFilter()).toEqual({ avoid: ['gluten', 'lapte'], hide: true })

    saveAllergenFilter(EMPTY_ALLERGEN_FILTER)
    expect(sessionStorage.getItem(ALLERGEN_FILTER_KEY)).toBeNull()
    expect(loadAllergenFilter()).toEqual(EMPTY_ALLERGEN_FILTER)
  })

  it('AVD6 conținut stricat → filtru gol, fără excepție', () => {
    for (const raw of ['{nu e json', '[]', '"gluten"', '{"avoid":"gluten","hide":"da"}', 'null']) {
      sessionStorage.setItem(ALLERGEN_FILTER_KEY, raw)
      const f = loadAllergenFilter()
      expect(f.hide, raw).toBe(false)
      expect(f.avoid, raw).toEqual([])
    }
    sessionStorage.setItem(ALLERGEN_FILTER_KEY, JSON.stringify({ avoid: ['gluten', 'xyz'], hide: true }))
    expect(loadAllergenFilter()).toEqual({ avoid: ['gluten'], hide: true })
  })

  it('AVD7 storage care aruncă → citire goală, scriere fără excepție', () => {
    const boom = (): never => {
      throw new DOMException('blocked', 'SecurityError')
    }
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(boom)
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(boom)
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(boom)
    expect(loadAllergenFilter()).toEqual(EMPTY_ALLERGEN_FILTER)
    expect(() => saveAllergenFilter({ avoid: ['gluten'], hide: false })).not.toThrow()
    expect(() => saveAllergenFilter(EMPTY_ALLERGEN_FILTER)).not.toThrow()
  })

  it('AVD9 storage care aruncă → filtrul supraviețuiește remontării (memorie de modul)', () => {
    const boom = (): never => {
      throw new DOMException('blocked', 'SecurityError')
    }
    const get = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(boom)
    const set = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(boom)
    const rm = vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(boom)
    saveAllergenFilter({ avoid: ['lapte', 'gluten'], hide: true })
    // „Remontarea”: un inițializator nou citește din nou.
    expect(loadAllergenFilter()).toEqual({ avoid: ['gluten', 'lapte'], hide: true })

    // Control: storage-ul revine; o scriere reușită îl face din nou sursa.
    get.mockRestore()
    set.mockRestore()
    rm.mockRestore()
    saveAllergenFilter({ avoid: ['oua'], hide: false })
    sessionStorage.setItem(ALLERGEN_FILTER_KEY, JSON.stringify({ avoid: ['peste'], hide: false }))
    expect(loadAllergenFilter()).toEqual({ avoid: ['peste'], hide: false })
  })
})

describe('suprafețele de upsell', () => {
  const paine = { id: 'paine', allergens: ['gluten'] }
  const salata = { id: 'salata', allergens: [] as string[] }
  const tort = { id: 'tort', allergens: [' lapte ', 'oua'] }
  const all = [paine, salata, tort]

  it('AVD8 pe „ascunde” conflictele nu se oferă; altfel se marchează', () => {
    // Control: fără filtru — tot, fără conflicte.
    expect(allergenOffers(all, EMPTY_ALLERGEN_FILTER).map((o) => o.product.id)).toEqual([
      'paine',
      'salata',
      'tort',
    ])
    expect(allergenOffers(all, EMPTY_ALLERGEN_FILTER).every((o) => o.conflicts.length === 0)).toBe(true)

    const mark = { avoid: ['gluten', 'lapte'], hide: false }
    expect(allergenOffers(all, mark)).toEqual([
      { product: paine, conflicts: ['gluten'] },
      { product: salata, conflicts: [] },
      { product: tort, conflicts: ['lapte'] },
    ])
    expect(allergenBlocksOffer(paine.allergens, mark)).toBe(false)

    const hide = { avoid: ['gluten', 'lapte'], hide: true }
    expect(allergenOffers(all, hide)).toEqual([{ product: salata, conflicts: [] }])
    expect(allergenBlocksOffer(paine.allergens, hide)).toBe(true)
    expect(allergenBlocksOffer(tort.allergens, hide)).toBe(true)
    expect(allergenBlocksOffer(salata.allergens, hide)).toBe(false)
    expect(allergenBlocksOffer(null, hide)).toBe(false)
  })
})
