// Regulile pure ale acțiunilor în lot din fila Produse (lotul C4e).
//
//   BKL1  ținta = bifele ∩ ce e AFIȘAT, în ordinea listei; o bifă ascunsă de
//        filtru/căutare NU intră în acțiune. [PICĂ: ținta = toată selecția]
//   BKL2  „Selectează tot” bifează tot ce e afișat FĂRĂ să atingă bifele ascunse;
//        a doua apăsare (tot afișatul bifat) le scoate DOAR pe cele afișate.
//        [PICĂ: toggle care golește/umple toată selecția]
//   BKL3  lista goală: apăsarea nu atinge bifele existente (no-op). Bifa „tot”
//        din bară se calculează separat în ProductsTab, cu `filtered.length > 0`.
//   BKL4  bucăți de cel mult BULK_CHUNK id-uri, fără pierderi, în ordine; o
//        dimensiune nevalidă nu produce buclă infinită.
//   BKL5  rezultatul unui lot: eroarea serverului câștigă; mai puține rânduri
//        decât cerute FĂRĂ eroare = refuz (42501), nu „gata”; control pozitiv:
//        tot scris → null. [PICĂ: `done < requested` ignorat → refuz RLS tăcut]
import { describe, it, expect } from 'vitest'
import {
  BULK_CHUNK,
  chunkIds,
  visibleSelection,
  toggleAllVisible,
  bulkOutcomeError,
} from '../productBulk'

const rows = (...ids: string[]) => ids.map((id) => ({ id }))

describe('productBulk', () => {
  it('BKL1 ținta = selecția ∩ afișat, în ordinea listei', () => {
    const selected = new Set(['c', 'hidden', 'a'])
    expect(visibleSelection(selected, rows('a', 'b', 'c'))).toEqual(['a', 'c'])
    expect(visibleSelection(new Set(), rows('a'))).toEqual([])
  })

  it('BKL2 „Selectează tot” nu atinge bifele ascunse', () => {
    const start = new Set(['hidden'])
    const on = toggleAllVisible(start, rows('a', 'b'))
    expect([...on].sort()).toEqual(['a', 'b', 'hidden'])
    const off = toggleAllVisible(on, rows('a', 'b'))
    expect([...off]).toEqual(['hidden'])
    // Parțial bifat → completează, nu golește.
    expect([...toggleAllVisible(new Set(['a']), rows('a', 'b'))].sort()).toEqual(['a', 'b'])
    // Intrarea nu e mutată (React compară referințe).
    expect([...start]).toEqual(['hidden'])
  })

  it('BKL3 listă goală: no-op', () => {
    expect([...toggleAllVisible(new Set(['x']), [])]).toEqual(['x'])
  })

  it('BKL4 bucăți de cel mult BULK_CHUNK, fără pierderi', () => {
    const ids = Array.from({ length: BULK_CHUNK * 2 + 5 }, (_, i) => `p${i}`)
    const chunks = chunkIds(ids)
    expect(chunks.map((c) => c.length)).toEqual([BULK_CHUNK, BULK_CHUNK, 5])
    expect(chunks.flat()).toEqual(ids)
    expect(chunkIds([])).toEqual([])
    expect(chunkIds(['a', 'b', 'c'], 0)).toEqual([['a'], ['b'], ['c']])
  })

  it('BKL5 refuzul tăcut e eroare, eroarea serverului câștigă', () => {
    expect(bulkOutcomeError(3, 3, null, 'nu')).toBeNull()
    expect(bulkOutcomeError(1, 3, null, 'nu')).toEqual({ message: 'nu', code: '42501' })
    expect(bulkOutcomeError(0, 3, { message: 'limit', code: 'P0001' }, 'nu')).toEqual({
      message: 'limit',
      code: 'P0001',
    })
    expect(bulkOutcomeError(0, 1, { message: 'net' }, 'nu')).toEqual({ message: 'net', code: '' })
  })
})
