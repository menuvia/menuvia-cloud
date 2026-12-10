// Editarea liniei din coșul oaspetelui (lotul C8d) — funcțiile pure din
// `lib/cartEdit`.
//
//   CLE1  linia editată se ÎNLOCUIEȘTE pe loc: aceeași `_key`, aceeași poziție,
//        noile opțiuni/extra-uri/cantitate/mențiune; restul coșului neatins.
//        [PICĂ: înlocuirea transformată în adăugare (`addOrMergeCartItem`) —
//        linia veche rămânea în coș alături de cea nouă, adică dublura pe care
//        o repară lotul]
//   CLE2  `upsell_source` al liniei VECHI supraviețuiește editării (atribuirea
//        sugestiei rămâne corectă); o linie fără sursă nu primește una.
//   CLE3  editată până devine IDENTICĂ cu altă linie → cele două se UNESC
//        (paritate OPT-8); peste MAX_LINE_QTY rămân separate (nimic pierdut).
//        [PICĂ: unirea scoasă — bucătăria vedea două rânduri pentru același lucru]
//   CLE4  linia dispărută între timp (coș golit de o trimitere) → se ADAUGĂ.
//   CLE5  cantitatea ± între 1 și MAX_LINE_QTY, doar pe linia cerută.
//   CLE6  editableLineProduct: produs epuizat / scos din meniu → null; opțiuni
//        schimbate → produsul (editarea e chiar reparația); linie validă →
//        produsul (control pozitiv).
//   CLE7  funcțiile nu mută coșul primit (setCart cere o listă nouă).
import { describe, it, expect } from 'vitest'
import { changeCartLineQty, editableLineProduct, replaceCartLine } from '../cartEdit'
import { productIndex } from '../cartReconcile'
import { MAX_LINE_QTY, type CartItem } from '../orders'
import {
  makeCartItem,
  makeCategory,
  makeGroup,
  makeOption,
  makeProduct,
} from '../../components/__tests__/fixtures'

const blat = makeGroup({
  id: 'g-blat',
  name: 'Blat',
  modifier_options: [
    makeOption({ id: 'o-sub', name: 'Subțire', modifier_group_id: 'g-blat' }),
    makeOption({ id: 'o-puf', name: 'Pufos', price_delta: 2, modifier_group_id: 'g-blat' }),
  ],
})
const pizza = makeProduct({ id: 'p-pizza', name: 'Pizza', price: 30, modifier_groups: [blat] })
const supa = makeProduct({ id: 'p-supa', name: 'Supă', price: 15 })

const SUB = { group_id: 'g-blat', group_name: 'Blat', option_id: 'o-sub', option_name: 'Subțire', price_delta: 0 }
const PUF = { group_id: 'g-blat', group_name: 'Blat', option_id: 'o-puf', option_name: 'Pufos', price_delta: 2 }

function pizzaLine(over: Partial<CartItem> = {}): CartItem {
  return makeCartItem({
    product_id: 'p-pizza',
    product_name_snapshot: 'Pizza',
    unit_price_snapshot: 30,
    selected_modifiers: [SUB],
    ...over,
  })
}

describe('replaceCartLine — linia se înlocuiește pe loc', () => {
  it('CLE1 aceeași cheie, aceeași poziție, conținut nou; restul neatins', () => {
    const a = makeCartItem({ _key: 'a', product_id: 'p-supa', product_name_snapshot: 'Supă' })
    const b = pizzaLine({ _key: 'b', quantity: 1 })
    const c = makeCartItem({ _key: 'c', product_id: 'p-cafea' })
    // Fișa trimite o cheie oarecare: înlocuirea o ignoră și o păstrează pe a liniei.
    const edited = pizzaLine({ _key: 'altceva', quantity: 3, selected_modifiers: [PUF], notes: 'fără ceapă' })

    const next = replaceCartLine([a, b, c], 'b', edited)

    expect(next).toHaveLength(3)
    expect(next.map((i) => i._key)).toEqual(['a', 'b', 'c'])
    expect(next[1].quantity).toBe(3)
    expect(next[1].selected_modifiers).toEqual([PUF])
    expect(next[1].notes).toBe('fără ceapă')
    expect(next[0]).toBe(a)
    expect(next[2]).toBe(c)
  })

  it('CLE2 sursa de upsell a liniei vechi rămâne; fără sursă nu se inventează', () => {
    const withSource = pizzaLine({ _key: 'u', upsell_source: 'checkout_suggestion' })
    const next = replaceCartLine([withSource], 'u', pizzaLine({ selected_modifiers: [PUF] }))
    expect(next[0].upsell_source).toBe('checkout_suggestion')

    const plain = pizzaLine({ _key: 'p' })
    // Chiar dacă linia nouă ar aduce o sursă, editarea nu schimbă atribuirea.
    const next2 = replaceCartLine([plain], 'p', pizzaLine({ upsell_source: 'checkout_suggestion' }))
    expect('upsell_source' in next2[0]).toBe(false)
  })

  it('CLE3 devenită identică cu altă linie → se unesc; peste plafon rămân separate', () => {
    const sub = pizzaLine({ _key: 'sub', quantity: 2, selected_modifiers: [SUB] })
    const puf = pizzaLine({ _key: 'puf', quantity: 1, selected_modifiers: [PUF] })
    // Linia „puf” e editată pe „Subțire” → identică cu „sub”.
    const merged = replaceCartLine([sub, puf], 'puf', pizzaLine({ quantity: 1, selected_modifiers: [SUB] }))
    expect(merged).toHaveLength(1)
    expect(merged[0]._key).toBe('sub')
    expect(merged[0].quantity).toBe(3)

    // Control: peste plafonul pe linie nimic nu se pierde — rămân două.
    const big = pizzaLine({ _key: 'big', quantity: MAX_LINE_QTY, selected_modifiers: [SUB] })
    const kept = replaceCartLine([big, puf], 'puf', pizzaLine({ quantity: 1, selected_modifiers: [SUB] }))
    expect(kept).toHaveLength(2)
    expect(kept.map((i) => i.quantity)).toEqual([MAX_LINE_QTY, 1])
  })

  it('CLE4 linia dispărută între timp se adaugă', () => {
    const other = makeCartItem({ _key: 'x', product_id: 'p-supa' })
    const next = replaceCartLine([other], 'lipsă', pizzaLine({ _key: 'nou' }))
    expect(next).toHaveLength(2)
    expect(next[1].product_id).toBe('p-pizza')
  })
})

describe('changeCartLineQty — cantitatea din coș', () => {
  it('CLE5 între 1 și MAX_LINE_QTY, doar pe linia cerută', () => {
    const a = pizzaLine({ _key: 'a', quantity: 1 })
    const b = pizzaLine({ _key: 'b', quantity: MAX_LINE_QTY - 1, selected_modifiers: [PUF] })
    expect(changeCartLineQty([a, b], 'a', -1)[0].quantity).toBe(1)
    expect(changeCartLineQty([a, b], 'a', 1)[0].quantity).toBe(2)
    expect(changeCartLineQty([a, b], 'a', 1)[1]).toBe(b)
    expect(changeCartLineQty([a, b], 'b', 5)[1].quantity).toBe(MAX_LINE_QTY)
  })
})

describe('editableLineProduct — ce linie se poate redeschide', () => {
  const menu = productIndex([makeCategory({ id: 'c1', products: [pizza, supa] })])

  it('CLE6 epuizat / scos → null; opțiuni schimbate și linie validă → produsul', () => {
    // Control pozitiv: linia validă se redeschide.
    expect(editableLineProduct(pizzaLine(), menu, true)?.id).toBe('p-pizza')

    // Opțiune scoasă din meniu → linia se poate REPARA din fișă.
    const stale = pizzaLine({
      selected_modifiers: [{ ...SUB, option_id: 'o-dispărut' }],
    })
    expect(editableLineProduct(stale, menu, true)?.id).toBe('p-pizza')

    // Produsul nu mai e în meniu.
    expect(editableLineProduct(makeCartItem({ product_id: 'p-scos' }), menu, true)).toBeNull()

    // Produs epuizat.
    const soldOutMenu = productIndex([
      makeCategory({ id: 'c1', products: [{ ...pizza, is_sold_out: true }] }),
    ])
    expect(editableLineProduct(pizzaLine(), soldOutMenu, true)).toBeNull()
  })

  it('CLE7 funcțiile nu mută coșul primit', () => {
    const cart = [pizzaLine({ _key: 'a', quantity: 2 })]
    const snapshot = JSON.stringify(cart)
    replaceCartLine(cart, 'a', pizzaLine({ quantity: 5 }))
    changeCartLineQty(cart, 'a', 3)
    expect(JSON.stringify(cart)).toBe(snapshot)
  })
})
