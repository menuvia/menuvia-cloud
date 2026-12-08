// lib/pickupPending — instantaneul comenzii cu ridicare al cărei rezultat e
// NECUNOSCUT (recenzia #414, retry-to-resolve). Testele componentei
// (PickupCheckoutSheet.test.tsx, PKW5–PKW14) acoperă fluxul; aici stau
// regulile pure de care depinde: amprenta, clasificarea erorii, finalitatea
// unui refuz și stocarea.
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import {
  PICKUP_IN_FLIGHT_GRACE_MS,
  PICKUP_PENDING_PREFIX,
  PICKUP_PENDING_TTL_MS,
  beginPickupAttempt,
  clearPickupPending,
  isFinalServerRefusal,
  isPickupPendingStale,
  markPickupAttemptAnswered,
  markPickupAttemptEnded,
  newPickupPendingRecord,
  pickupAttemptsInFlight,
  pickupFingerprint,
  pickupItemsFingerprint,
  pickupQuietSince,
  pickupRecordForSend,
  readPickupPending,
  refusalIsFinal,
  resetPickupAttempts,
  writePickupPending,
} from '../pickupPending'
import type { CartItem } from '../orders'

const line = (o: Partial<CartItem> = {}): CartItem => ({
  _key: 'k',
  product_id: 'p1',
  product_name_snapshot: 'Cafea',
  unit_price_snapshot: 10,
  quantity: 1,
  selected_modifiers: [],
  notes: null,
  ...o,
})
const mod = (option_id: string) => ({ group_id: 'g', group_name: 'G', option_id, option_name: option_id, price_delta: 0 })
const payload = (cart: CartItem[] = [line()]) => ({
  cart,
  pickup_time: '2026-09-07T10:00:00.000Z',
  customer_name: 'Ana Pop',
  customer_phone: '+40722000111',
})

describe('pickupPending — amprenta', () => {
  // PF1: prețul (repriceCart pe meniu reîmprospătat), `_key`, ordinea liniilor
  // și a opțiunilor NU schimbă comanda. Mutația care pică: prețul în amprentă.
  it('PF1 prețul, _key și ordinea nu contează', () => {
    const a = [line({ _key: 'a', selected_modifiers: [mod('o1'), mod('o2')] }), line({ product_id: 'p2', _key: 'b' })]
    const b = [
      line({ product_id: 'p2', _key: 'z', unit_price_snapshot: 99 }),
      line({ _key: 'y', unit_price_snapshot: 12, selected_modifiers: [mod('o2'), mod('o1')] }),
    ]
    expect(pickupItemsFingerprint(a)).toBe(pickupItemsFingerprint(b))
    expect(pickupFingerprint(payload(a))).toBe(pickupFingerprint(payload(b)))
  })

  // PF2: ce pleacă în p_items contează (cantitate, opțiune, extra, notă,
  // sursa de upsell), iar amprenta întreagă cuprinde ora, numele și telefonul.
  it('PF2 cantitatea, opțiunile, extra-urile, nota și datele de ridicare contează', () => {
    const base = pickupItemsFingerprint([line()])
    expect(pickupItemsFingerprint([line({ quantity: 2 })])).not.toBe(base)
    expect(pickupItemsFingerprint([line({ selected_modifiers: [mod('o1')] })])).not.toBe(base)
    expect(pickupItemsFingerprint([line({ selected_extras: [{ id: 'e1', name: 'E', price: 1 }] })])).not.toBe(base)
    expect(pickupItemsFingerprint([line({ notes: 'fără zahăr' })])).not.toBe(base)
    expect(pickupItemsFingerprint([line({ upsell_source: 'pairing' })])).not.toBe(base)
    const full = pickupFingerprint(payload())
    expect(pickupFingerprint({ ...payload(), pickup_time: '2026-09-07T10:30:00.000Z' })).not.toBe(full)
    expect(pickupFingerprint({ ...payload(), customer_name: 'Ion' })).not.toBe(full)
    expect(pickupFingerprint({ ...payload(), customer_phone: '+40722000112' })).not.toBe(full)
    expect(pickupFingerprint({ ...payload(), customer_name: '  Ana Pop ' })).toBe(full)
  })
})

describe('pickupPending — clasificarea erorii', () => {
  // PF3: doar un răspuns al SERVERULUI (SQLSTATE/hint) e refuz final; rețeaua,
  // plafonul și o eroare fără cod (504 cu HTML) sunt NECUNOSCUTE.
  it('PF3 refuz de server vs. necunoscut', () => {
    expect(isFinalServerRefusal(Object.assign(new Error('x'), { hint: 'pickup_time_too_soon' }))).toBe(true)
    expect(isFinalServerRefusal(Object.assign(new Error('x'), { code: '23514' }))).toBe(true)
    expect(isFinalServerRefusal(new TypeError('Failed to fetch'))).toBe(false)
    expect(isFinalServerRefusal(new Error('Load failed'))).toBe(false)
    expect(isFinalServerRefusal(new TypeError('network-error'))).toBe(false)
    expect(isFinalServerRefusal(new Error('upstream request timeout'))).toBe(false)
    expect(isFinalServerRefusal(Object.assign(new Error('x'), { code: '', hint: '' }))).toBe(false)
    expect(isFinalServerRefusal(null)).toBe(false)
  })

  // PF4: un refuz e final doar fără altă cerere în zbor pe pagină ȘI fie la
  // prima trimitere, fie după fereastra de grație. Mutațiile care pică: fără
  // contorul în zbor; fără fereastră.
  beforeEach(() => {
    resetPickupAttempts()
  })

  it('PF4 finalitatea unui refuz', () => {
    const now = 1_000_000
    expect(refusalIsFinal('s1', null, now)).toBe(true)
    expect(refusalIsFinal('s1', now - 5_000, now)).toBe(false)
    expect(refusalIsFinal('s1', now - PICKUP_IN_FLIGHT_GRACE_MS, now)).toBe(true)
    const done = beginPickupAttempt('s1', now)
    expect(refusalIsFinal('s1', null, now)).toBe(false)
    expect(refusalIsFinal('s2', null, now)).toBe(true)
    done()
    done() // idempotent
    expect(refusalIsFinal('s1', null, now)).toBe(true)
  })

  // PF9 (recenzia #414, runda 3): o cerere AGĂȚATĂ (fetch neomorât de browser)
  // nu ține refuzurile ne-finale pe veci — marcajul „în zbor” expiră la
  // PICKUP_IN_FLIGHT_GRACE_MS de la plecare. Mutația care pică: contorul
  // neplafonat (oaspetele rămânea în bucla „neconfirmat” până la reîncărcare).
  it('PF9 marcajul „în zbor” e plafonat de fereastra de grație', () => {
    const t0 = 5_000_000
    beginPickupAttempt('hung', t0) // nu se încheie niciodată
    expect(pickupAttemptsInFlight('hung', t0 + PICKUP_IN_FLIGHT_GRACE_MS - 1)).toBe(1)
    expect(refusalIsFinal('hung', null, t0 + PICKUP_IN_FLIGHT_GRACE_MS - 1)).toBe(false)
    expect(pickupAttemptsInFlight('hung', t0 + PICKUP_IN_FLIGHT_GRACE_MS)).toBe(0)
    expect(refusalIsFinal('hung', null, t0 + PICKUP_IN_FLIGHT_GRACE_MS)).toBe(true)
  })

  // PF10: resetul de test golește harta (izolarea suitelor). Mutația care
  // pică: reset fără efect.
  it('PF10 resetPickupAttempts golește cererile în zbor', () => {
    beginPickupAttempt('demo', Date.now())
    expect(pickupAttemptsInFlight('demo')).toBe(1)
    resetPickupAttempts()
    expect(pickupAttemptsInFlight('demo')).toBe(0)
  })
})

describe('pickupPending — stocarea', () => {
  beforeEach(() => {
    sessionStorage.clear()
    clearPickupPending('demo')
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  // PF5: scriere/citire/ștergere; storage-ul e autoritatea (un instantaneu
  // șters de acolo nu învie din memorie). Mutația care pică: citirea care cade
  // pe hartă când storage-ul merge dar e gol.
  it('PF5 storage-ul e autoritatea', () => {
    const rec = newPickupPendingRecord('key-1', payload(), 1000)
    writePickupPending('demo', rec)
    expect(sessionStorage.getItem(PICKUP_PENDING_PREFIX + 'demo')).toBeTruthy()
    expect(readPickupPending('demo')?.key).toBe('key-1')
    sessionStorage.clear()
    expect(readPickupPending('demo')).toBeNull()
  })

  // PF6: storage care ARUNCĂ (Safari „Block All Cookies”) — instantaneul
  // trăiește în memorie, fără excepții. Mutația care pică: try/catch scos.
  it('PF6 storage care aruncă → harta din memorie', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError')
    })
    const rec = newPickupPendingRecord('key-2', payload(), 1000)
    expect(() => writePickupPending('demo', rec)).not.toThrow()
    expect(readPickupPending('demo')?.key).toBe('key-2')
    expect(() => clearPickupPending('demo')).not.toThrow()
    expect(readPickupPending('demo')).toBeNull()
  })

  // PF7 (recenzia #414, runda 3): vechimea se măsoară de la ULTIMA trimitere
  // și NU aruncă instantaneul (rotația oarbă = comandă dublă). Mutațiile care
  // pică: vechimea măsurată de la prima trimitere (sentAt); o citire care
  // aruncă instantaneul vechi.
  it('PF7 vechimea de 6 h, de la ultima trimitere, fără ștergere', () => {
    const rec = { ...newPickupPendingRecord('key-3', payload(), 0), lastSentAt: 1_000, sends: 2 }
    writePickupPending('demo', rec)
    expect(isPickupPendingStale(rec, PICKUP_PENDING_TTL_MS + 1)).toBe(false)
    expect(isPickupPendingStale(rec, 1_000 + PICKUP_PENDING_TTL_MS + 1)).toBe(true)
    expect(readPickupPending('demo')?.key).toBe('key-3')
  })

  // PF11: o cerere moartă fără răspuns își lasă momentul în instantaneu (doar
  // pe cheia LUI), iar fereastra de grație se măsoară și de acolo. Mutațiile
  // care pică: markPickupAttemptEnded fără efect; scris peste altă cheie.
  it('PF11 lastEndedAt — doar pe cheia lui, doar crescător', () => {
    writePickupPending('demo', newPickupPendingRecord('key-4', payload(), 0))
    markPickupAttemptEnded('demo', 'alta', 50_000)
    expect(readPickupPending('demo')?.lastEndedAt).toBeUndefined()
    markPickupAttemptEnded('demo', 'key-4', 50_000)
    markPickupAttemptEnded('demo', 'key-4', 40_000)
    expect(readPickupPending('demo')?.lastEndedAt).toBe(50_000)
    expect(refusalIsFinal('demo', 50_000, 50_000 + PICKUP_IN_FLIGHT_GRACE_MS - 1)).toBe(false)
    expect(refusalIsFinal('demo', 50_000, 50_000 + PICKUP_IN_FLIGHT_GRACE_MS)).toBe(true)
  })

  // PF12 (recenzia #414, runda 5): grația se măsoară doar de la trimiterile
  // rămase FĂRĂ răspuns de server. O trimitere care a primit un refuz nu mai
  // poate comite, deci nu prelungește grația la fiecare „Încearcă din nou”.
  // Mutațiile care pică: liniștea de la `lastSentAt` indiferent de răspuns;
  // markPickupAttemptAnswered fără efect sau scris peste altă cheie;
  // instantaneul vechi (fără listă) tratat ca „fără nimic deschis”.
  it('PF12 trimiterile cu răspuns de server nu mai țin grația', () => {
    const first = pickupRecordForSend(newPickupPendingRecord('key-5', payload(), 0), 1_000)
    writePickupPending('demo', first)
    // Prima trimitere: nimic altceva deschis.
    expect(pickupQuietSince(first, 1_000)).toBeNull()
    const second = pickupRecordForSend(first, 20_000)
    writePickupPending('demo', second)
    expect(second.sends).toBe(2)
    expect(second.lastSentAt).toBe(20_000)
    // Cât prima e fără răspuns, refuzul celei de-a doua se măsoară de la ea.
    expect(pickupQuietSince(second, 20_000)).toBe(1_000)
    // A doua a primit refuz; a treia pleacă: liniștea e tot de la PRIMA.
    markPickupAttemptAnswered('demo', 'alta', 20_000)
    expect(readPickupPending('demo')?.openSends).toEqual([1_000, 20_000])
    markPickupAttemptAnswered('demo', 'key-5', 20_000)
    const third = pickupRecordForSend(readPickupPending('demo') ?? second, 61_000)
    expect(pickupQuietSince(third, 61_000)).toBe(1_000)
    expect(refusalIsFinal('demo', pickupQuietSince(third, 61_000), 61_000)).toBe(true)
    // Prima a murit fără răspuns mai târziu: momentul morții contează.
    expect(pickupQuietSince({ ...third, lastEndedAt: 30_000 }, 61_000)).toBe(30_000)
    // Toate au primit răspuns: nimic nu mai poate comite.
    expect(pickupQuietSince({ ...third, openSends: [61_000] }, 61_000)).toBeNull()
    // Instantaneu al versiunii anterioare (fără listă): ultima trimitere rămâne
    // deschisă — nu știm dacă a primit răspuns.
    const legacy = { ...newPickupPendingRecord('key-6', payload(), 0), lastSentAt: 5_000, sends: 1 }
    expect(pickupRecordForSend(legacy, 9_000).openSends).toEqual([5_000, 9_000])
    expect(pickupQuietSince(pickupRecordForSend(legacy, 9_000), 9_000)).toBe(5_000)
  })

  // PF8: o formă necunoscută în storage nu e folosită ca instantaneu.
  it('PF8 formă necunoscută → ignorată', () => {
    sessionStorage.setItem(PICKUP_PENDING_PREFIX + 'demo', '{"v":2}')
    expect(readPickupPending('demo')).toBeNull()
    sessionStorage.setItem(PICKUP_PENDING_PREFIX + 'demo', 'nu e json')
    expect(readPickupPending('demo')).toBeNull()
  })
})
