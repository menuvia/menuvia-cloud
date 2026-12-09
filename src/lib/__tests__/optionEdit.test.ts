// Partea pură a editării pe loc și a ordinii opțiunilor / extra-urilor (lotul
// C4c). Prefixul C4C-P: verificat cu grep în src/, tests/, e2e/, supabase/,
// docs/ și CLAUDE.md, nefolosit înainte.
//
//   C4C-P1  prețul cu virgulă sau punct, cu minus ASCII sau tipografic, rotunjit
//           la cenți ca `numeric(…, 2)`; gol → null; orice altceva → NaN.
//           [PICĂ: `parseFloat` — „4,50” devenea 4, „abc” devenea NaN tăcut 0]
//           Control pozitiv: „4.50” dă tot 4.5.
//   C4C-P2  minusul e refuzat acolo unde nu e permis (extra-ul, CHECK `>= 0`):
//           „-5” NU devine 5. [PICĂ: `Math.abs` / minus ignorat]
//   C4C-P3  validarea: numele tăiat și ne-gol; la opțiune câmpul gol = „Inclus”
//           (0), la extra e obligatoriu; plafonul de preț; lungimea numelui.
//           [PICĂ: gol → 0 și la extra (un extra gratuit nevoit)]
//   C4C-P4  mutarea RENUMEROTEAZĂ 0…n-1 și întoarce doar rândurile schimbate —
//           inclusiv pe poziții DUBLATE (rânduri vechi), unde schimbul a două
//           valori egale n-ar fi mutat nimic. [PICĂ: swap pe display_order]
//           Control: la margine sau pe id necunoscut → null (nimic de scris).
//   C4C-P5  ciorna unui editor e „nesalvată” DOAR dacă diferă de rând: prețul
//           ca valoare („5,00” = „5”), numele/emoji-ul tăiate. [PICĂ: comparare
//           pe text — „5,00” cerea confirmare la ✕ pe un editor doar atins]
//           Control pozitiv: un preț sau un nume schimbat contează.
//   C4C-P6  la EXTRA (golul e invalid, `emptyIsZero=false`) un preț salvat 0
//           șters e o modificare — altfel ✕ închidea fișa fără întrebare
//           (recenzia CodeRabbit pe #421). [PICĂ: echivalența gol≡0
//           necondiționată] Control pozitiv: la opțiune gol≡0 rămâne, iar
//           „5,00”≡„5” rămâne la amândouă.
//   C4C-P7  editările în aer se suprapun peste o citire: câmpurile și pozițiile
//           unei reordonări (cu sortare stabilă); `restoreOrder` readuce DOAR
//           ordinea, cu câmpurile actuale. [PICĂ: `reconcilePending` fără
//           sortare / `restoreOrder` care întoarce `prev`] Control pozitiv:
//           fără nimic în aer, citirea rămâne neatinsă.
import { describe, expect, it } from 'vitest'
import {
  EXTRA_NAME_MAX,
  EXTRA_PRICE_RULES,
  OPTION_PRICE_RULES,
  createPendingEdits,
  itemDraftDirty,
  moveInOrder,
  parseItemPrice,
  priceEditText,
  reconcilePending,
  restoreOrder,
  validateItemEdit,
} from '../optionEdit'

describe('prețul unei opțiuni / al unui extra', () => {
  it('C4C-P1 virgula, punctul, minusul, cenții', () => {
    expect(parseItemPrice('4,50', true)).toBe(4.5)
    expect(parseItemPrice('4.50', true)).toBe(4.5)
    expect(parseItemPrice('-1,5', true)).toBe(-1.5)
    expect(parseItemPrice('−2', true)).toBe(-2)
    expect(parseItemPrice('1.005', true)).toBe(1.01)
    expect(parseItemPrice(' 3 ', true)).toBe(3)
    expect(parseItemPrice('', true)).toBeNull()
    expect(parseItemPrice('-0', true)).toBe(0)
    for (const bad of ['abc', '-', '--5', '4,5,0', '12 50']) expect(parseItemPrice(bad, true)).toBeNaN()
  })

  it('C4C-P2 minusul refuzat la extra', () => {
    expect(parseItemPrice('-5', false)).toBeNaN()
    expect(parseItemPrice('5', false)).toBe(5)
  })

  it('C4C-P3 validarea editării', () => {
    expect(validateItemEdit({ name: '  Picant  ', price: '' }, OPTION_PRICE_RULES)).toEqual({
      ok: true,
      name: 'Picant',
      price: 0,
    })
    expect(validateItemEdit({ name: 'Bacon', price: '' }, EXTRA_PRICE_RULES)).toEqual({ ok: false, error: 'priceInvalid' })
    expect(validateItemEdit({ name: '   ', price: '1' }, OPTION_PRICE_RULES)).toEqual({ ok: false, error: 'nameRequired' })
    expect(validateItemEdit({ name: 'X', price: '10000,01' }, OPTION_PRICE_RULES)).toEqual({
      ok: false,
      error: 'priceInvalid',
    })
    expect(validateItemEdit({ name: 'X', price: '-10000' }, OPTION_PRICE_RULES)).toEqual({ ok: true, name: 'X', price: -10000 })
    expect(validateItemEdit({ name: 'x'.repeat(EXTRA_NAME_MAX + 1), price: '1' }, EXTRA_PRICE_RULES, EXTRA_NAME_MAX)).toEqual({
      ok: false,
      error: 'nameTooLong',
    })
    expect(validateItemEdit({ name: 'Bacon', price: '5,5' }, EXTRA_PRICE_RULES, EXTRA_NAME_MAX)).toEqual({
      ok: true,
      name: 'Bacon',
      price: 5.5,
    })
    // Câmpul de pornire: opțiunea inclusă pornește goală, extra-ul cu „0”.
    expect(priceEditText(0, true)).toBe('')
    expect(priceEditText(0, false)).toBe('0')
    expect(priceEditText(-1.5, true)).toBe('-1.5')
  })
})

describe('ordinea', () => {
  it('C4C-P4 renumerotare, inclusiv pe poziții dublate', () => {
    const dup = [
      { id: 'a', display_order: 0 },
      { id: 'b', display_order: 0 },
      { id: 'c', display_order: 0 },
    ]
    const r = moveInOrder(dup, 'c', -1)
    expect(r?.items.map((x) => x.id)).toEqual(['a', 'c', 'b'])
    expect(r?.updates).toEqual([
      { id: 'c', display_order: 1 },
      { id: 'b', display_order: 2 },
    ])
    const clean = [
      { id: 'a', display_order: 0 },
      { id: 'b', display_order: 1 },
      { id: 'c', display_order: 2 },
    ]
    expect(moveInOrder(clean, 'a', 1)?.updates).toEqual([
      { id: 'b', display_order: 0 },
      { id: 'a', display_order: 1 },
    ])
    // Intrarea nu se modifică (starea React e imuabilă).
    expect(clean.map((x) => x.display_order)).toEqual([0, 1, 2])
    expect(moveInOrder(clean, 'a', -1)).toBeNull()
    expect(moveInOrder(clean, 'c', 1)).toBeNull()
    expect(moveInOrder(clean, 'zz', 1)).toBeNull()
  })
})

describe('ciorna unui editor deschis (recenzia C4c)', () => {
  it('C4C-P5 nesalvată doar când diferă de rând', () => {
    const saved = { name: 'Bacon', price: '5', emoji: '' }
    expect(itemDraftDirty({ ...saved }, saved)).toBe(false)
    expect(itemDraftDirty({ name: ' Bacon ', price: '5,00', emoji: ' ' }, saved)).toBe(false)
    // Opțiunea inclusă: câmp gol = 0.
    expect(itemDraftDirty({ name: 'Sos', price: '0', emoji: '' }, { name: 'Sos', price: '', emoji: '' })).toBe(false)
    // Control pozitiv.
    expect(itemDraftDirty({ ...saved, price: '6,50' }, saved)).toBe(true)
    expect(itemDraftDirty({ ...saved, name: 'Bacon crocant' }, saved)).toBe(true)
    expect(itemDraftDirty({ ...saved, emoji: '🥓' }, saved)).toBe(true)
    expect(itemDraftDirty({ ...saved, price: 'abc' }, saved)).toBe(true)
    expect(itemDraftDirty({ ...saved, price: '' }, saved)).toBe(true)
  })
})

describe('ciorna extra-ului: golul nu e zero (recenzia CodeRabbit pe #421)', () => {
  it('C4C-P6 prețul 0 șters la extra e o modificare', () => {
    const saved = { name: 'Apă', price: '0', emoji: '' }
    expect(itemDraftDirty({ ...saved, price: '' }, saved, false)).toBe(true)
    expect(itemDraftDirty({ ...saved, price: '0' }, { ...saved, price: '' }, false)).toBe(true)
    // Control pozitiv: la opțiune (implicit) golul rămâne „Inclus” = 0.
    expect(itemDraftDirty({ ...saved, price: '' }, saved)).toBe(false)
    expect(itemDraftDirty({ ...saved, price: '' }, saved, true)).toBe(false)
    // Echivalența numerică rămâne la amândouă.
    expect(itemDraftDirty({ ...saved, price: '5,00' }, { ...saved, price: '5' }, false)).toBe(false)
    expect(itemDraftDirty({ ...saved, price: '0,00' }, saved, false)).toBe(false)
  })
})

describe('editările în aer peste o citire (recenzia CodeRabbit pe #421)', () => {
  type Row = { id: string; display_order: number; price: number }
  const read: Row[] = [
    { id: 'a', display_order: 0, price: 1 },
    { id: 'b', display_order: 1, price: 2 },
    { id: 'c', display_order: 2, price: 3 },
  ]

  it('C4C-P7 câmpuri, poziții și revenirea doar a ordinii', () => {
    const p = createPendingEdits<Row>()
    // Control pozitiv: nimic în aer → aceleași rânduri, aceeași ordine.
    expect(reconcilePending(read, p)).toEqual(read)
    p.fields.set('b', { price: 9 })
    expect(reconcilePending(read, p).map((r) => r.price)).toEqual([1, 9, 3])
    // Reordonare pe jumătate scrisă: citirea are încă ordinea veche.
    p.order.set('c', 1)
    p.order.set('b', 2)
    const r = reconcilePending(read, p)
    expect(r.map((x) => x.id)).toEqual(['a', 'c', 'b'])
    expect(r.map((x) => x.display_order)).toEqual([0, 1, 2])
    expect(r.find((x) => x.id === 'b')?.price).toBe(9)
    // Intrarea nu se modifică.
    expect(read.map((x) => x.id)).toEqual(['a', 'b', 'c'])

    // restoreOrder: ordinea din `prev`, câmpurile din starea actuală.
    const cur: Row[] = [
      { id: 'a', display_order: 0, price: 1 },
      { id: 'c', display_order: 1, price: 3 },
      { id: 'b', display_order: 2, price: 9 },
    ]
    const back = restoreOrder(cur, read)
    expect(back.map((x) => x.id)).toEqual(['a', 'b', 'c'])
    expect(back.map((x) => x.display_order)).toEqual([0, 1, 2])
    expect(back.find((x) => x.id === 'b')?.price).toBe(9)
    // Un rând nou (absent din `prev`) rămâne la coadă.
    expect(restoreOrder([...cur, { id: 'z', display_order: 5, price: 0 }], read).map((x) => x.id)).toEqual([
      'a',
      'b',
      'c',
      'z',
    ])
  })
})
