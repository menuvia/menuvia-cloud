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
  loadPickupPending,
  newPickupPendingRecord,
  pickupFingerprint,
  pickupItemsFingerprint,
  readPickupPending,
  refusalIsFinal,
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
  it('PF4 finalitatea unui refuz', () => {
    const now = 1_000_000
    expect(refusalIsFinal('s1', null, now)).toBe(true)
    expect(refusalIsFinal('s1', now - 5_000, now)).toBe(false)
    expect(refusalIsFinal('s1', now - PICKUP_IN_FLIGHT_GRACE_MS, now)).toBe(true)
    const done = beginPickupAttempt('s1')
    expect(refusalIsFinal('s1', null, now)).toBe(false)
    expect(refusalIsFinal('s2', null, now)).toBe(true)
    done()
    done() // idempotent
    expect(refusalIsFinal('s1', null, now)).toBe(true)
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

  // PF7: TTL — instantaneul mai vechi de 6 h se aruncă și apelantul află
  // (trebuie să rotească cheia). Mutația care pică: fără TTL.
  it('PF7 TTL de 6 h', () => {
    writePickupPending('demo', newPickupPendingRecord('key-3', payload(), 0))
    expect(loadPickupPending('demo', PICKUP_PENDING_TTL_MS).record?.key).toBe('key-3')
    const late = loadPickupPending('demo', PICKUP_PENDING_TTL_MS + 1)
    expect(late).toEqual({ record: null, expired: true })
    expect(readPickupPending('demo')).toBeNull()
  })

  // PF8: o formă necunoscută în storage nu e folosită ca instantaneu.
  it('PF8 formă necunoscută → ignorată', () => {
    sessionStorage.setItem(PICKUP_PENDING_PREFIX + 'demo', '{"v":2}')
    expect(readPickupPending('demo')).toBeNull()
    sessionStorage.setItem(PICKUP_PENDING_PREFIX + 'demo', 'nu e json')
    expect(readPickupPending('demo')).toBeNull()
  })
})
