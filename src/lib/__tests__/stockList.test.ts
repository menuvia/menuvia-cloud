// Lista de ingrediente din Stocuri (lotul C4f) — logica PURĂ din lib/stockList.ts.
//
//   C4F1  căutarea ignoră diacriticele, majusculele și spațiile de la capete,
//         caută și în categorie, iar mai multe cuvinte trebuie să apară TOATE.
//         Mutația care pică: căutare cu `toLowerCase().includes` brut („faina”
//         nu mai găsește „Făină”) sau doar pe nume (categoria „Lactate”).
//         Control pozitiv: interogarea goală întoarce TOT.
//   C4F2  filtrul „sub minim” păstrează DOAR ce e strict sub prag (la prag fix
//         sau fără prag nu intră). Mutația care pică: `<=` în `isBelowMin` sau
//         filtrul ignorat.
//   C4F3  sortarea „stoc” compară în unitatea de bază (2 kg după 500 g), cu
//         numele ca departajare. Mutația care pică: comparația pe
//         `current_stock` brut (2 kg ar ieși înaintea a 500 g).
//   C4F4  „cele mai urgente”: întâi cel mai mic raport stoc/prag (stoc negativ
//         în față), apoi cei peste prag, la coadă cei fără prag. Mutația care
//         pică: sortare doar pe `current_stock` sau fără prag în față.
//   C4F5  sortarea pe nume urmează localul (ș după s în română), nu codurile.
//   C4F6  preferințele: rundă dus-întors per restaurant (control pozitiv), alt
//         restaurant are implicitul, valorile necunoscute/JSON stricat cad pe
//         implicit, iar un storage care ARUNCĂ (RESID-15) nu aruncă mai departe.
//         Mutația care pică: try/catch scos sau cheia fără `restaurantId`.
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import type { Ingredient } from '../stocks'
import {
  DEFAULT_STOCK_LIST_PREFS,
  filterSortIngredients,
  isBelowMin,
  readStockListPrefs,
  writeStockListPrefs,
  type StockListQuery,
} from '../stockList'

function ing(id: string, name: string, over: Partial<Ingredient> = {}): Ingredient {
  return {
    id,
    restaurant_id: 'r1',
    name,
    unit: 'kg',
    current_stock: 10,
    min_stock_alert: null,
    cost_per_unit: 1,
    vat_group: 1,
    emoji: null,
    category: null,
    is_active: true,
    created_at: '2026-10-01T10:00:00Z',
    updated_at: '2026-10-01T10:00:00Z',
    ...over,
  }
}

const q = (over: Partial<StockListQuery> = {}): StockListQuery => ({
  query: '',
  filter: 'all',
  sort: 'name',
  locale: 'ro-RO',
  ...over,
})

const names = (xs: Ingredient[]) => xs.map((x) => x.name)

describe('filterSortIngredients — căutare', () => {
  const items = [
    ing('1', 'Făină albă'),
    ing('2', 'Lapte', { category: 'Lactate' }),
    ing('3', 'Smântână', { category: 'Lactate' }),
    ing('4', 'Ulei de floarea-soarelui'),
  ]

  it('C4F1 fără diacritice, majuscule, spații; în categorie; toate cuvintele', () => {
    expect(names(filterSortIngredients(items, q({ query: '  FAINA ' })))).toEqual(['Făină albă'])
    expect(names(filterSortIngredients(items, q({ query: 'smantana' })))).toEqual(['Smântână'])
    expect(names(filterSortIngredients(items, q({ query: 'lactate' })))).toEqual(['Lapte', 'Smântână'])
    expect(names(filterSortIngredients(items, q({ query: 'ulei soarelui' })))).toEqual([
      'Ulei de floarea-soarelui',
    ])
    expect(filterSortIngredients(items, q({ query: 'ulei lapte' }))).toEqual([])
    // Control pozitiv: fără interogare, tot.
    expect(filterSortIngredients(items, q())).toHaveLength(4)
  })
})

describe('filterSortIngredients — filtrul „sub minim”', () => {
  it('C4F2 doar strict sub prag', () => {
    const items = [
      ing('1', 'Sub', { current_stock: 1, min_stock_alert: 2 }),
      ing('2', 'La prag', { current_stock: 2, min_stock_alert: 2 }),
      ing('3', 'Fără prag', { current_stock: 0, min_stock_alert: null }),
      ing('4', 'Peste', { current_stock: 5, min_stock_alert: 2 }),
    ]
    expect(isBelowMin(items[0])).toBe(true)
    expect(isBelowMin(items[1])).toBe(false)
    expect(isBelowMin(items[2])).toBe(false)
    expect(names(filterSortIngredients(items, q({ filter: 'low' })))).toEqual(['Sub'])
    // Control pozitiv: fără filtru apar toate.
    expect(filterSortIngredients(items, q({ filter: 'all' }))).toHaveLength(4)
    // Căutarea și filtrul se cumulează.
    expect(filterSortIngredients(items, q({ filter: 'low', query: 'peste' }))).toEqual([])
  })
})

describe('filterSortIngredients — sortări', () => {
  it('C4F3 „stoc” în unitatea de bază, departajat pe nume', () => {
    const items = [
      ing('1', 'Zahăr', { unit: 'kg', current_stock: 2 }),
      ing('2', 'Piper', { unit: 'g', current_stock: 500 }),
      ing('3', 'Vin', { unit: 'l', current_stock: 1 }),
      ing('4', 'Oțet', { unit: 'ml', current_stock: 1000 }),
    ]
    expect(names(filterSortIngredients(items, q({ sort: 'stock' })))).toEqual([
      'Piper',
      'Oțet',
      'Vin',
      'Zahăr',
    ])
  })

  it('C4F4 „cele mai urgente”: raport stoc/prag, apoi fără prag', () => {
    const items = [
      ing('1', 'Fără prag A', { current_stock: 0, min_stock_alert: null }),
      ing('2', 'Peste prag', { current_stock: 30, min_stock_alert: 10 }),
      ing('3', 'Aproape gol', { current_stock: 1, min_stock_alert: 10 }),
      ing('4', 'Negativ', { current_stock: -2, min_stock_alert: 5 }),
      ing('5', 'Jumătate', { current_stock: 5, min_stock_alert: 10 }),
    ]
    expect(names(filterSortIngredients(items, q({ sort: 'urgent' })))).toEqual([
      'Negativ',
      'Aproape gol',
      'Jumătate',
      'Peste prag',
      'Fără prag A',
    ])
  })

  it('C4F5 numele urmează localul', () => {
    const items = [ing('1', 'Țelină'), ing('2', 'Sare'), ing('3', 'Șuncă'), ing('4', 'Ton')]
    expect(names(filterSortIngredients(items, q({ sort: 'name' })))).toEqual([
      'Sare',
      'Șuncă',
      'Ton',
      'Țelină',
    ])
  })

  it('nu modifică lista primită', () => {
    const items = [ing('1', 'B'), ing('2', 'A')]
    filterSortIngredients(items, q())
    expect(names(items)).toEqual(['B', 'A'])
  })
})

describe('preferințele per restaurant (localStorage)', () => {
  beforeEach(() => {
    localStorage.clear()
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('C4F6 rundă dus-întors per restaurant, implicit pe gunoi și pe storage ostil', () => {
    expect(readStockListPrefs('r1')).toEqual(DEFAULT_STOCK_LIST_PREFS)
    writeStockListPrefs('r1', { filter: 'low', sort: 'urgent' })
    // Control pozitiv: se citește înapoi.
    expect(readStockListPrefs('r1')).toEqual({ filter: 'low', sort: 'urgent' })
    // Alt restaurant: implicitul.
    expect(readStockListPrefs('r2')).toEqual(DEFAULT_STOCK_LIST_PREFS)

    localStorage.setItem('menuvia_stock_list:r3', '{nu e json')
    expect(readStockListPrefs('r3')).toEqual(DEFAULT_STOCK_LIST_PREFS)
    localStorage.setItem('menuvia_stock_list:r4', JSON.stringify({ filter: 'x', sort: 'stock' }))
    expect(readStockListPrefs('r4')).toEqual({ filter: 'all', sort: 'stock' })

    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })
    expect(readStockListPrefs('r1')).toEqual(DEFAULT_STOCK_LIST_PREFS)
    expect(() => writeStockListPrefs('r1', { filter: 'low', sort: 'name' })).not.toThrow()
  })
})
