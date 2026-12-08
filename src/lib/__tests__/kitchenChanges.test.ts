// Bucătăria, lotul C3b — logica pură „ce s-a schimbat” (lib/kitchenChanges).
// Prefixul C3B (lotul C3b) — verificat cu grep, nefolosit înainte.
//   C3B1  editarea rescrie TOATE rândurile (update_order_items = DELETE+INSERT,
//         id-uri noi): aceleași produse cu id-uri noi NU sunt o modificare.
//         Mutația care pică: cheia liniei pe `item.id` (orice editare ar ieși
//         „totul scos + totul adăugat”). Control pozitiv: cantitatea schimbată
//         pe același conținut iese `qty`.
//   C3B2  felurile diferenței (adăugat / scos / cantitate), în ordinea de
//         lucru, iar opțiunile / extra / nota fac parte din conținut (o opțiune
//         schimbată = linia veche scoasă + cea nouă adăugată). Mutația care pică:
//         cheia doar pe nume (bucătarul n-ar vedea „fără ceapă” nou).
//   C3B3  un snapshot dă baza DOAR comenzilor noi; cele cunoscute păstrează
//         baza (altfel „MODIFICAT” n-ar apărea niciodată), iar cele plecate o
//         pierd. Mutația care pică: re-bazarea la fiecare snapshot.
//   C3B4  „Am văzut” mută baza pe liniile curente → nicio modificare.
//   C3B5  candidatele la „ANULAT” sunt doar comenzile plecate cât erau încă de
//         pregătit; plecarea din `ready` (ridicarea de către ospătar) nu.
//   C3B6  cardul „ANULAT”: idempotent (a doua marcare nu-l reîntinerește),
//         expiră după TTL, se scoate la confirmare. Mutația care pică: `at`
//         suprascris la fiecare marcare (cardul n-ar mai expira cât timp se
//         re-citește statusul).
//   C3B7  baza persistată se VALIDEAZĂ la citire: JSON stricat / formă străină
//         = bază goală, nu crash. Control pozitiv: dus-întors identic.
import { describe, it, expect } from 'vitest'
import {
  EMPTY_KITCHEN_WATCH,
  KITCHEN_CANCELLED_TTL_MS,
  acknowledgeKitchenOrder,
  diffKitchenLines,
  dismissKitchenCancelled,
  expireKitchenCancelled,
  kitchenChangesFor,
  kitchenLineSnapshot,
  markKitchenCancelled,
  observeKitchenOrders,
  parseKitchenSeen,
  serializeKitchenSeen,
  vanishedPendingOrders,
} from '../kitchenChanges'
import { KITCHEN_PENDING_STATUSES } from '../orderAge'
import { makeOrder, makeOrderItem } from '../../components/__tests__/fixtures'

const line = (id: string, name: string, quantity: number, notes: string | null = null) =>
  makeOrderItem({ id, product_name_snapshot: name, quantity, notes })

describe('kitchenChanges — diferența pe conținut', () => {
  it('C3B1 id-uri noi, același conținut → nicio modificare; cantitate schimbată → qty', () => {
    const before = kitchenLineSnapshot([line('a1', 'Pizza', 1), line('a2', 'Supă', 1)])
    const rewritten = kitchenLineSnapshot([line('b1', 'Pizza', 1), line('b2', 'Supă', 1)])
    expect(diffKitchenLines(before, rewritten)).toEqual([])
    const more = kitchenLineSnapshot([line('c1', 'Pizza', 3), line('c2', 'Supă', 1)])
    expect(diffKitchenLines(before, more)).toEqual([
      { kind: 'qty', name: 'Pizza', detail: '', from: 1, to: 3 },
    ])
  })

  it('C3B2 adăugat / scos / cantitate; opțiunea și nota fac parte din linie', () => {
    const before = kitchenLineSnapshot([
      line('a1', 'Pizza', 1),
      line('a2', 'Pizza', 1), // două rânduri identice = cantitate 2
      line('a3', 'Supă', 1),
      line('a4', 'Burger', 1),
    ])
    const after = kitchenLineSnapshot([
      line('b1', 'Pizza', 3),
      line('b2', 'Burger', 1, 'fără ceapă'),
      makeOrderItem({
        id: 'b3',
        product_name_snapshot: 'Paste',
        quantity: 2,
        selected_modifiers: [
          { group_id: 'g', group_name: 'Sos', option_id: 'o', option_name: 'Picant', price_delta: 0 },
        ],
        extras_added: [{ extra_id: 'x', extra_name: 'Parmezan', price: 3 }],
      }),
    ])
    expect(diffKitchenLines(before, after)).toEqual([
      { kind: 'qty', name: 'Pizza', detail: '', from: 2, to: 3 },
      { kind: 'added', name: 'Burger', detail: '✎ fără ceapă', qty: 1 },
      { kind: 'added', name: 'Paste', detail: 'Picant · + Parmezan', qty: 2 },
      { kind: 'removed', name: 'Supă', detail: '', qty: 1 },
      { kind: 'removed', name: 'Burger', detail: '', qty: 1 },
    ])
  })
})

describe('kitchenChanges — starea „ce a văzut bucătăria”', () => {
  it('C3B3 baza doar pentru comenzile noi; cele plecate o pierd; fără schimbare = aceeași stare', () => {
    const a1 = makeOrder({ id: 'A', order_items: [line('a1', 'Pizza', 1)] })
    const s1 = observeKitchenOrders(EMPTY_KITCHEN_WATCH, [a1])
    expect(kitchenChangesFor(s1, a1)).toEqual([])
    // Același snapshot → aceeași referință (fără re-randări degeaba).
    expect(observeKitchenOrders(s1, [a1])).toBe(s1)
    const a2 = makeOrder({ id: 'A', order_items: [line('a9', 'Pizza', 2)] })
    const s2 = observeKitchenOrders(s1, [a2])
    expect(kitchenChangesFor(s2, a2)).toEqual([
      { kind: 'qty', name: 'Pizza', detail: '', from: 1, to: 2 },
    ])
    const s3 = observeKitchenOrders(s2, [])
    expect(s3.seen.A).toBeUndefined()
  })

  it('C3B4 „Am văzut” mută baza pe liniile curente', () => {
    const a1 = makeOrder({ id: 'A', order_items: [line('a1', 'Pizza', 1)] })
    const a2 = makeOrder({ id: 'A', order_items: [line('a2', 'Pizza', 1), line('a3', 'Bere', 1)] })
    const s = observeKitchenOrders(EMPTY_KITCHEN_WATCH, [a1])
    expect(kitchenChangesFor(s, a2)).toHaveLength(1)
    expect(kitchenChangesFor(acknowledgeKitchenOrder(s, a2), a2)).toEqual([])
  })

  it('C3B5 doar comenzile plecate cât erau de pregătit sunt candidate la „ANULAT”', () => {
    const prev = [
      makeOrder({ id: 'N', status: 'new' }),
      makeOrder({ id: 'C', status: 'confirmed' }),
      makeOrder({ id: 'P', status: 'preparing' }),
      makeOrder({ id: 'R', status: 'ready' }),
      makeOrder({ id: 'S', status: 'preparing' }),
    ]
    const gone = vanishedPendingOrders(prev, [{ id: 'S' }], KITCHEN_PENDING_STATUSES)
    expect(gone.map((o) => o.id)).toEqual(['N', 'C', 'P'])
  })

  it('C3B6 „ANULAT”: idempotent, expiră după TTL, se scoate la confirmare', () => {
    const p = makeOrder({ id: 'P', status: 'preparing', cancel_reason: null })
    const s1 = markKitchenCancelled(EMPTY_KITCHEN_WATCH, p, 1_000, 'a plecat clientul')
    expect(s1.cancelled.P.order.status).toBe('cancelled')
    expect(s1.cancelled.P.order.cancel_reason).toBe('a plecat clientul')
    expect(s1.cancelled.P.lastStatus).toBe('preparing')
    // A doua marcare (citirea statusului după anularea de pe ecran) nu reîntinerește.
    expect(markKitchenCancelled(s1, p, 50_000, 'alt motiv')).toBe(s1)
    expect(expireKitchenCancelled(s1, 1_000 + KITCHEN_CANCELLED_TTL_MS - 1)).toBe(s1)
    expect(expireKitchenCancelled(s1, 1_000 + KITCHEN_CANCELLED_TTL_MS).cancelled.P).toBeUndefined()
    expect(dismissKitchenCancelled(s1, 'P').cancelled.P).toBeUndefined()
  })

  it('C3B7 baza persistată: dus-întors identic, formă stricată = goală', () => {
    const s = observeKitchenOrders(EMPTY_KITCHEN_WATCH, [
      makeOrder({ id: 'A', order_items: [line('a1', 'Pizza', 2, 'bine făcută')] }),
    ])
    expect(parseKitchenSeen(serializeKitchenSeen(s.seen))).toEqual(s.seen)
    expect(parseKitchenSeen(null)).toEqual({})
    expect(parseKitchenSeen('{stricat')).toEqual({})
    expect(parseKitchenSeen('[1,2]')).toEqual({})
    expect(parseKitchenSeen('{"A":[{"key":1}],"B":"x","C":[]}')).toEqual({ C: [] })
  })
})
