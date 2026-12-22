// Lotul C8b — totalul unei comenzi DUPĂ trimitere e al SERVERULUI.
// `create_order` întoarce suma DINAINTEA reducerii (contract mig 191, HH1:
// 24.00 vs 21.60 după COMMIT), iar Happy Hour se aplică printr-un trigger amânat
// (mig 077). Clientul citește numărul din get_order_public_status și îl duce în
// lista sesiunii; reducerea nu se recalculează local. Funcțiile de aici sunt
// PURE: citirea payload-ului, înlocuirea totalului și a statusului în listă,
// suma de pe „Plătește masa” și nota din coș.
//
// Mutațiile care pică:
//   SVT8  payload-ul MINIM (fără sesiune, mig 092) tratat ca total 0 → oaspetele
//         ar vedea „0.00 lei” și butonul „Plătește masa” ar scădea suma;
//   SVT9  `discount_amount` lipsă/stricat tratat ca NaN → rândul de reducere
//         ar afișa „−NaN lei”;
//   SVT10 lista re-creată la fiecare poll fără schimbare → re-randări + restart
//         de polling în ActiveOrdersBanner (identitatea TREBUIE păstrată);
//   SVT11 nota din coș legată doar de procente sau fără potrivire pe scope.
//   SVS4  statusul serverului scris peste toată lista sau o listă nouă la
//         fiecare poll fără schimbare (restart de polling în banner);
//   SVS5  „Plătește masa” care însumează și rundele anulate / încasate la casă
//         (A = 100 servită + B = 40 anulată → 140, serverul încasează 100 — a
//         doua recenzie adversarială a lotului C8b) sau care uită rundele
//         plătite online (`paidOrderIds`);
//   SVS7  `closed` tratat ca „plătit” (a treia recenzie): pe Planurile 1–2
//         ospătarul închide runda după servire, plata se face la casă, deci
//         „Cere nota · X” și baza bacșișului coborau la 40 în loc de 140 (A =
//         100 închisă + B = 40 servită), iar cu toate rundele închise la 0.
//         Mutația care pică: 'closed' readăugat în NOT_CHARGED_STATUSES.
// Controale pozitive: payload complet cu number ȘI cu string (PostgREST poate
// întoarce numeric ca string), înlocuirea reală a totalului, rundele deschise
// (inclusiv un status necunoscut, încasat și de server) rămân însumate; în
// SVS7, filtrul pe `paid`/`cancelled` lucrează în continuare lângă `closed`.
import { describe, it, expect } from 'vitest'
import {
  serverOrderDiscount,
  serverOrderTotal,
  type OrderConfirmationPayload,
  type OrderStatus,
  type PublicOrderStatus,
} from '../orders'
import { payableTableTotal, withServerOrderStatus, withServerOrderTotal } from '../qrSession'
import { happyHourCoversProduct, type HappyHourRule } from '../qr'

function status(extra: Record<string, unknown>): PublicOrderStatus {
  return { id: 'o1', status: 'preparing', created_at: '2026-09-07T10:00:00Z', ...extra } as unknown as PublicOrderStatus
}

describe('serverOrderTotal / serverOrderDiscount — citirea payload-ului', () => {
  it('SVT8 total din payload complet (number și string); minim/stricat → null', () => {
    expect(serverOrderTotal(status({ total: 21.6 }))).toBe(21.6)
    expect(serverOrderTotal(status({ total: '21.60' }))).toBe(21.6)
    expect(serverOrderTotal(status({ total: 0 }))).toBe(0)
    // Payload-ul minim (mig 092): {id, short_id, status}, fără cheia `total`.
    expect(serverOrderTotal({ id: 'o1', short_id: 'o1', status: 'new' } as unknown as PublicOrderStatus)).toBeNull()
    expect(serverOrderTotal(null)).toBeNull()
    expect(serverOrderTotal(undefined)).toBeNull()
    expect(serverOrderTotal(status({ total: null }))).toBeNull()
    expect(serverOrderTotal(status({ total: '' }))).toBeNull()
    expect(serverOrderTotal(status({ total: 'abc' }))).toBeNull()
    expect(serverOrderTotal(status({ total: -5 }))).toBeNull()
  })

  it('SVT9 reducerea: valoarea serverului, altfel 0 (niciodată NaN)', () => {
    expect(serverOrderDiscount(status({ total: 21.6, discount_amount: 2.4 }))).toBe(2.4)
    expect(serverOrderDiscount(status({ total: 21.6, discount_amount: '2.40' }))).toBe(2.4)
    expect(serverOrderDiscount(status({ total: 24 }))).toBe(0)
    expect(serverOrderDiscount(status({ total: 24, discount_amount: null }))).toBe(0)
    expect(serverOrderDiscount(status({ total: 24, discount_amount: 'x' }))).toBe(0)
    expect(serverOrderDiscount(null)).toBe(0)
  })
})

function conf(id: string, total: number): OrderConfirmationPayload {
  return { id, short_id: id.toUpperCase(), status: 'new', total, created_at: '2026-09-07T10:00:00Z' }
}

describe('withServerOrderTotal — totalul serverului în lista sesiunii', () => {
  it('SVT10 înlocuiește doar comanda vizată; fără schimbare → ACEEAȘI listă', () => {
    const list = [conf('a', 24), conf('b', 10)]
    const next = withServerOrderTotal(list, 'a', 21.6)
    expect(next).not.toBe(list)
    expect(next.map((o) => o.total)).toEqual([21.6, 10])
    expect(next[1]).toBe(list[1])
    // Același total, id necunoscut, valoare invalidă → aceeași referință.
    expect(withServerOrderTotal(next, 'a', 21.6)).toBe(next)
    expect(withServerOrderTotal(next, 'zzz', 5)).toBe(next)
    expect(withServerOrderTotal(next, 'b', Number.NaN)).toBe(next)
    expect(withServerOrderTotal(next, 'b', -1)).toBe(next)
  })
})

function withStatus(o: OrderConfirmationPayload, st: OrderStatus): OrderConfirmationPayload {
  return { ...o, status: st }
}

describe('withServerOrderStatus — statusul serverului în lista sesiunii', () => {
  it('SVS4 înlocuiește doar comanda vizată, fără să atingă banii; fără schimbare → ACEEAȘI listă', () => {
    const list = [conf('a', 100), conf('b', 40)]
    const next = withServerOrderStatus(list, 'b', 'cancelled')
    expect(next).not.toBe(list)
    expect(next.map((o) => o.status)).toEqual(['new', 'cancelled'])
    expect(next.map((o) => o.total)).toEqual([100, 40])
    expect(next[0]).toBe(list[0])
    // Funcție PURĂ: intrarea rămâne neatinsă.
    expect(list.map((o) => o.status)).toEqual(['new', 'new'])
    // Același status, id necunoscut, valoare invalidă → aceeași referință.
    expect(withServerOrderStatus(next, 'b', 'cancelled')).toBe(next)
    expect(withServerOrderStatus(next, 'zzz', 'paid')).toBe(next)
    expect(withServerOrderStatus(next, 'a', '' as unknown as OrderStatus)).toBe(next)
    expect(withServerOrderStatus(next, 'a', null as unknown as OrderStatus)).toBe(next)
  })
})

describe('payableTableTotal — suma de pe „Plătește masa” și baza bacșișului', () => {
  const none = new Set<string>()

  it('SVS5 rundele anulate, încasate la casă sau plătite online ies din sumă', () => {
    // Exemplul recenziei: A = 100 servită, B = 40 anulată → 100, nu 140.
    expect(
      payableTableTotal(
        [withStatus(conf('a', 100), 'served'), withStatus(conf('b', 40), 'cancelled')],
        none,
      ),
    ).toBe(100)
    // Rundă încasată de ospătar la casă (mark_paid, Planul 3).
    expect(payableTableTotal([conf('a', 100), withStatus(conf('b', 40), 'paid')], none)).toBe(100)
    // Plătită online, confirmată de server (`paidOrderIds`) — chiar dacă
    // statusul din listă n-a apucat să devină `paid`.
    expect(payableTableTotal([conf('a', 100), conf('b', 40)], new Set(['b']))).toBe(100)
    // Nimic de plătit → 0, nu NaN.
    expect(payableTableTotal([withStatus(conf('a', 100), 'cancelled')], none)).toBe(0)
    expect(payableTableTotal([], none)).toBe(0)
  })

  it('SVS5b control pozitiv: toate rundele deschise se însumează (și un status necunoscut)', () => {
    const open = (['new', 'confirmed', 'preparing', 'ready', 'served'] as const).map((s, i) =>
      withStatus(conf('o' + i, 10 + i), s),
    )
    // Un status pe care clientul nu-l cunoaște (server mai nou) e încasat și de
    // begin_table_payment (`status not in (...)`), deci rămâne în sumă.
    const unknown = withStatus(conf('x', 7), 'on_hold' as unknown as OrderStatus)
    expect(payableTableTotal([...open, unknown], none)).toBe(10 + 11 + 12 + 13 + 14 + 7)
  })

  it('SVS7 o rundă `closed` (Planurile 1–2) se plătește tot la casă: rămâne în sumă', () => {
    // Scenariul recenziei: A = 100 închisă de ospătar după servire, B = 40
    // servită → „Cere nota · 140” și bacșișul pe 140, nu pe 40.
    expect(
      payableTableTotal(
        [withStatus(conf('a', 100), 'closed'), withStatus(conf('b', 40), 'served')],
        none,
      ),
    ).toBe(140)
    // Toate rundele închise → suma lor, nu „Cere nota · 0,00 lei” (și nu
    // presetările fixe de bacșiș în loc de procente).
    expect(
      payableTableTotal(
        [withStatus(conf('a', 100), 'closed'), withStatus(conf('b', 40), 'closed')],
        none,
      ),
    ).toBe(140)
    // Control pozitiv: lângă o rundă închisă, cele anulate / încasate / plătite
    // online ies în continuare.
    expect(
      payableTableTotal(
        [
          withStatus(conf('a', 100), 'closed'),
          withStatus(conf('b', 40), 'cancelled'),
          withStatus(conf('c', 25), 'paid'),
          conf('d', 10),
        ],
        new Set(['d']),
      ),
    ).toBe(100)
  })
})

describe('happyHourCoversProduct — doar nota din coș, fără sumă', () => {
  const product = { id: 'p1', category_id: 'c1' }
  function rule(overrides: Partial<HappyHourRule>): HappyHourRule {
    return {
      id: 'r',
      name: 'HH',
      scope: 'all',
      category_id: null,
      product_id: null,
      discount_type: 'percent',
      discount_value: 10,
      max_discount: null,
      ...overrides,
    }
  }

  it('SVT11 potrivire pe scope, pe ambele tipuri de reducere', () => {
    expect(happyHourCoversProduct(product, [rule({})])).toBe(true)
    expect(happyHourCoversProduct(product, [rule({ discount_type: 'amount', discount_value: 5 })])).toBe(true)
    expect(happyHourCoversProduct(product, [rule({ scope: 'category', category_id: 'c1' })])).toBe(true)
    expect(happyHourCoversProduct(product, [rule({ scope: 'category', category_id: 'c2' })])).toBe(false)
    expect(happyHourCoversProduct(product, [rule({ scope: 'product', product_id: 'p1' })])).toBe(true)
    expect(happyHourCoversProduct(product, [rule({ scope: 'product', product_id: 'p2' })])).toBe(false)
    expect(happyHourCoversProduct(product, [rule({ discount_value: 0 })])).toBe(false)
    expect(happyHourCoversProduct(product, [])).toBe(false)
  })
})
