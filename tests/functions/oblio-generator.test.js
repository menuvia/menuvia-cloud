// tests/functions/oblio-generator.test.js
// Testele generatorului de FACTURI FISCALE Oblio. Invariantul central (mig 218):
// un eșec AMBIGUU (POST atins și niciun răspuns care să dovedească refuzul, sau
// factură emisă dar neînregistrată) e TERMINAL — mark_ambiguous, FĂRĂ requeue —
// fiindcă un retry automat poate produce un DUPLICAT fiscal real. Refuzurile
// clare (4xx Oblio) și erorile PRE-POST rămân retryabile prin mark_failed.
//
// fetch-ul global e înlocuit per-test cu un router pe URL; tokenCache-ul e la
// nivel de MODUL în funcție (persistă între teste) → fiecare test folosește un
// api_email UNIC, mai puțin testele care verifică exact cache-ul.

'use strict'

const { describe, it, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const { state, resetMocks, loadFunction, rpcCallsFor } = require('./helpers/mocks')

const { handler } = loadFunction('netlify/functions/oblio-generator.js')

const realFetch = globalThis.fetch
let fetchCalls = []

function setEnv() {
  process.env.SUPABASE_URL = 'https://x.supabase.co'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'srk'
}

function jsonRes(status, obj) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => JSON.stringify(obj),
    json: async () => obj,
  }
}

// Router implicit: auth OK + emitere OK (seria MNV, numărul 42).
function scriptFetch({ auth, invoice } = {}) {
  globalThis.fetch = async (url, opts) => {
    fetchCalls.push({ url: String(url), opts })
    if (String(url).includes('/authorize/token')) {
      if (auth) return auth(url, opts)
      return jsonRes(200, { access_token: 'tok_1', expires_in: 3600 })
    }
    if (String(url).includes('/docs/invoice')) {
      if (invoice) return invoice(url, opts)
      return jsonRes(200, {
        status: 200, statusMessage: 'Success',
        data: { seriesName: 'MNV', number: '42', link: 'https://oblio/x.pdf' },
      })
    }
    throw new Error(`fetch neașteptat: ${url}`)
  }
}

let emailSeq = 0
function makeInvoice(overrides = {}) {
  emailSeq++
  return {
    invoice_id: `inv-${emailSeq}`,
    order_id: `ord-${emailSeq}`,
    api_email: `firma${emailSeq}@test.ro`, // unic → cache-ul de token nu se lovește între teste
    api_secret: 'secret',
    test_mode: false,
    vat_included: true,
    default_series: 'MNV',
    company_cif: 'RO123',
    customer_name: 'Client SRL',
    customer_cif: 'RO999',
    is_b2b: true,
    send_email: false,
    ...overrides,
  }
}

// Comandă simplă: 1 linie, fără discount, TVA 19% configurată.
function scriptOrderData({ items, order, vatRates } = {}) {
  state.fromHandlers.order_items = () => ({
    data: items ?? [{
      quantity: 2, unit_price_snapshot: 10, item_total: 20,
      products: { name: 'Pizza', vat_group: 1 },
    }],
    error: null,
  })
  state.fromHandlers.orders = () => ({
    data: order ?? { restaurant_id: 'r1', total: 20, discount_amount: 0 },
    error: null,
  })
  state.fromHandlers.vat_rates = () => ({
    data: vatRates ?? [{ vat_group: 1, rate_percent: '19' }],
    error: null,
  })
}

function queued(...invoices) {
  state.rpcHandlers.bridge_oblio_get_queued = () => ({ data: invoices, error: null })
}

function postedPayload() {
  const call = fetchCalls.find((c) => c.url.includes('/docs/invoice'))
  return call ? JSON.parse(call.opts.body) : null
}

beforeEach(() => { resetMocks(); setEnv(); fetchCalls = [] })
afterEach(() => { globalThis.fetch = realFetch })

describe('oblio-generator: coada', () => {
  it('claim eșuat → 500', async () => {
    state.rpcHandlers.bridge_oblio_get_queued = () => ({ data: null, error: { message: 'db down' } })
    const res = await handler()
    assert.equal(res.statusCode, 500)
  })

  it('coadă goală → 200 fără apeluri Oblio', async () => {
    queued()
    scriptFetch()
    const res = await handler()
    assert.equal(res.statusCode, 200)
    assert.equal(fetchCalls.length, 0)
  })
})

describe('oblio-generator: data LIVRĂRII (mig 269)', () => {
  // Data livrării determină exigibilitatea TVA — ea așază factura într-o
  // perioadă fiscală. Contează exact când emiterea și încasarea se despart:
  // cron peste miezul nopții, retry cu backoff, sau retrimitere MANUALĂ a
  // fondatorului la zile distanță (mig 218/239).
  const roDay = (iso) =>
    new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Bucharest' }).format(new Date(iso))

  it('deliveryDate = ziua ÎNCASĂRII, nu ziua emiterii; issueDate/dueDate rămân azi', async () => {
    const paidAt = '2026-03-10T21:55:00Z' // 23:55 EET pe 10 martie
    queued(makeInvoice({ order_paid_at: paidAt }))
    scriptOrderData()
    scriptFetch()
    state.rpcHandlers.bridge_oblio_mark_issued = () => ({ data: null, error: null })

    await handler()
    const payload = postedPayload()
    const today = roDay(new Date().toISOString())

    assert.equal(payload.deliveryDate, '2026-03-10', 'livrarea nu s-a așezat pe ziua încasării')
    assert.notEqual(payload.deliveryDate, today, 'livrarea a rămas pe ziua emiterii')
    // O scadență anterioară emiterii poate fi respinsă de Oblio — deci NU le mutăm.
    assert.equal(payload.issueDate, today)
    assert.equal(payload.dueDate, today)
  })

  it('fusul contează: 21:30 UTC e ZIUA URMĂTOARE în România', async () => {
    // 2026-09-04T21:30:00Z = 00:30 EEST pe 5 septembrie. Un
    // `toISOString().slice(0,10)` ar da „2026-09-04" — o zi înapoi, iar peste
    // granița de lună ar muta factura în ALTĂ perioadă fiscală.
    queued(makeInvoice({ order_paid_at: '2026-09-04T21:30:00Z' }))
    scriptOrderData()
    scriptFetch()
    state.rpcHandlers.bridge_oblio_mark_issued = () => ({ data: null, error: null })

    await handler()
    assert.equal(
      postedPayload().deliveryDate,
      '2026-09-05',
      'data s-a calculat în UTC, nu în Europe/Bucharest',
    )
  })

  it('fără order_paid_at → cade pe ziua curentă (comportamentul dinainte)', async () => {
    queued(makeInvoice({ order_paid_at: null }))
    scriptOrderData()
    scriptFetch()
    state.rpcHandlers.bridge_oblio_mark_issued = () => ({ data: null, error: null })

    await handler()
    const payload = postedPayload()
    assert.equal(payload.deliveryDate, roDay(new Date().toISOString()))
    assert.equal(payload.deliveryDate, payload.issueDate)
  })
})

describe('oblio-generator: cota TVA de la VÂNZARE (mig 272 / RES-20)', () => {
  // Factura se emite la EMITERE — la 2 min de încasare în cazul bun, la zile
  // distanță la un retry manual (mig 218/239). Cota trebuie să fie cea de la
  // vânzare, adică snapshot-ul liniei, nu products.vat_group + vat_rates citite
  // acum. Toate cele patru cazuri de mai jos dădeau cota CURENTĂ pe codul vechi.
  function issueOk() {
    scriptFetch()
    state.rpcHandlers.bridge_oblio_mark_issued = () => ({ data: null, error: null })
  }
  function orderItemsSelect() {
    const call = state.fromCalls.find((c) => c.table === 'order_items')
    const sel = call && call.ops.find((o) => o.m === 'select')
    return sel ? String(sel.args[0]) : ''
  }

  it('OV1: cota grupei s-a schimbat după vânzare (11 → 9) → factura ține 11 (Redusa)', async () => {
    queued(makeInvoice())
    scriptOrderData({
      items: [{
        quantity: 1, unit_price_snapshot: 111, item_total: 111,
        product_name_snapshot: 'Supă', vat_group_snapshot: 1, vat_rate_snapshot: '11.00',
        products: { name: 'Supă', vat_group: 1 },
      }],
      order: { restaurant_id: 'r1', total: 111, discount_amount: 0 },
      vatRates: [{ vat_group: 1, rate_percent: '9' }], // cota CURENTĂ, schimbată după vânzare
    })
    issueOk()
    await handler()
    const p = postedPayload().products[0]
    assert.equal(p.vatPercentage, 11, 'factura a urmat cota curentă a grupei, nu cea de la vânzare')
    assert.equal(p.vatName, 'Redusa')
  })

  it('OV2: produsul a fost RECLASIFICAT după vânzare (2 → 1) → factura ține 21 (Normala)', async () => {
    queued(makeInvoice())
    scriptOrderData({
      items: [{
        quantity: 1, unit_price_snapshot: 121, item_total: 121,
        product_name_snapshot: 'Bere', vat_group_snapshot: 2, vat_rate_snapshot: '21.00',
        products: { name: 'Bere', vat_group: 1 }, // acum în grupa 1
      }],
      order: { restaurant_id: 'r1', total: 121, discount_amount: 0 },
      vatRates: [{ vat_group: 1, rate_percent: '11' }, { vat_group: 2, rate_percent: '21' }],
    })
    issueOk()
    await handler()
    const p = postedPayload().products[0]
    assert.equal(p.vatPercentage, 21)
    assert.equal(p.vatName, 'Normala')
  })

  it('OV3: produs ȘTERS după vânzare (products null) → cota + numele din snapshot, prețul NET corect', async () => {
    queued(makeInvoice({ vat_included: false }))
    scriptOrderData({
      items: [{
        quantity: 1, unit_price_snapshot: 121, item_total: 121,
        product_name_snapshot: 'Bere', vat_group_snapshot: 2, vat_rate_snapshot: '21.00',
        products: null,
      }],
      order: { restaurant_id: 'r1', total: 121, discount_amount: 0 },
      vatRates: [{ vat_group: 1, rate_percent: '11' }, { vat_group: 2, rate_percent: '21' }],
    })
    issueOk()
    await handler()
    const p = postedPayload().products[0]
    assert.equal(p.name, 'Bere', 'numele liniei a căzut pe „Produs" deși există product_name_snapshot')
    assert.equal(p.vatPercentage, 21, 'produsul șters a căzut pe grupa 1 (11%)')
    assert.ok(Math.abs(p.price - 100) < 1e-9, 'prețul net nu s-a derivat din cota de la vânzare (121/1.21)')
  })

  it('OV4: rând istoric FĂRĂ snapshot → cota CURENTĂ a grupei (fallback documentat), grupă lipsă → eșec explicit', async () => {
    queued(makeInvoice())
    scriptOrderData({
      items: [{ quantity: 1, unit_price_snapshot: 10, item_total: 10, products: { name: 'Apă', vat_group: 1 } }],
      order: { restaurant_id: 'r1', total: 10, discount_amount: 0 },
      vatRates: [{ vat_group: 1, rate_percent: '11' }],
    })
    issueOk()
    await handler()
    assert.equal(postedPayload().products[0].vatPercentage, 11)

    // fără snapshot ȘI fără grupa în configurație → nu presupunem nimic
    fetchCalls = []
    resetMocks()
    queued(makeInvoice())
    scriptOrderData({
      items: [{ quantity: 1, unit_price_snapshot: 10, item_total: 10, vat_group_snapshot: 3, vat_rate_snapshot: null, products: null }],
      order: { restaurant_id: 'r1', total: 10, discount_amount: 0 },
      vatRates: [{ vat_group: 1, rate_percent: '11' }],
    })
    scriptFetch()
    state.rpcHandlers.bridge_oblio_mark_failed = () => ({ data: null, error: null })
    await handler()
    const mark = rpcCallsFor('bridge_oblio_mark_failed')[0]
    assert.ok(mark && mark.args.p_error.includes('Grupă TVA 3'), 'grupa lipsă (din snapshot) nu a eșuat explicit')
    assert.equal(fetchCalls.filter((c) => c.url.includes('/docs/invoice')).length, 0)
  })

  it('OV5 (clichet): select-ul pe order_items CERE coloanele de snapshot', async () => {
    // Fake-ul întoarce ce i se dă, deci OV1–OV3 ar trece și cu un select care
    // nu mai cere coloanele — PostgREST le-ar omite, iar fallback-ul ar reciti
    // cota curentă TĂCUT. Contractul e select-ul, nu doar logica.
    queued(makeInvoice())
    scriptOrderData()
    issueOk()
    await handler()
    const sel = orderItemsSelect()
    for (const col of ['vat_rate_snapshot', 'vat_group_snapshot', 'product_name_snapshot']) {
      assert.ok(sel.includes(col), `select-ul pe order_items nu cere ${col}: ${sel}`)
    }
  })
})

describe('oblio-generator: emitere reușită', () => {
  it('happy path: mark_issued cu seria+numărul din răspuns; payload cu vatName derivat', async () => {
    queued(makeInvoice())
    scriptOrderData()
    scriptFetch()
    state.rpcHandlers.bridge_oblio_mark_issued = () => ({ data: null, error: null })

    const res = await handler()
    assert.equal(res.statusCode, 200)
    assert.deepEqual(JSON.parse(res.body), { processed: 1, issued: 1, failed: 0 })
    const mark = rpcCallsFor('bridge_oblio_mark_issued')[0]
    assert.equal(mark.args.p_series, 'MNV')
    assert.equal(mark.args.p_number, '42')

    const payload = postedPayload()
    assert.equal(payload.products.length, 1)
    assert.equal(payload.products[0].vatName, 'Normala') // 19% → cota standard
    assert.equal(payload.products[0].price, 10) // item_total 20 / qty 2, fără discount
    assert.equal(payload.internalNote, `order:${queuedOrderId()}`)
  })

  it('discount de comandă: liniile se scalează cu total/subtotal (factura = ce s-a plătit)', async () => {
    queued(makeInvoice())
    scriptOrderData({
      items: [
        { quantity: 2, unit_price_snapshot: 10, item_total: 20, products: { name: 'Pizza', vat_group: 1 } },
        { quantity: 1, unit_price_snapshot: 10, item_total: 10, products: { name: 'Limonadă', vat_group: 2 } },
      ],
      // subtotal 30, discount 3 → total 27 → factor 0.9
      order: { restaurant_id: 'r1', total: 27, discount_amount: 3 },
      vatRates: [{ vat_group: 1, rate_percent: '19' }, { vat_group: 2, rate_percent: '9' }],
    })
    scriptFetch()
    state.rpcHandlers.bridge_oblio_mark_issued = () => ({ data: null, error: null })

    await handler()
    const payload = postedPayload()
    assert.ok(Math.abs(payload.products[0].price - 9) < 1e-9)  // 10 × 0.9
    assert.ok(Math.abs(payload.products[1].price - 9) < 1e-9)
    assert.equal(payload.products[1].vatName, 'Redusa') // 9% → cota redusă
    // Σ linii = order.total (ce a plătit clientul, post-discount)
    const sum = payload.products.reduce((s, p) => s + p.price * p.quantity, 0)
    assert.ok(Math.abs(sum - 27) < 1e-9)
  })

  it('BF-8: discount cu factor PERIODIC (2/3) — Σ preț×cantitate == order.total, prețuri la 2 zecimale', async () => {
    queued(makeInvoice())
    scriptOrderData({
      items: [{ quantity: 3, unit_price_snapshot: 10, item_total: 30, products: { name: 'Pizza', vat_group: 1 } }],
      // subtotal 30, discount 10 → total 20 → factor 0.6666…: 6,6667 × 3 → Oblio vede 6,67 × 3 = 20,01
      order: { restaurant_id: 'r1', total: 20, discount_amount: 10 },
    })
    scriptFetch()
    state.rpcHandlers.bridge_oblio_mark_issued = () => ({ data: null, error: null })

    await handler()
    const payload = postedPayload()
    const cents = (x) => Math.round(Number((x * 100).toFixed(6)))
    for (const p of payload.products) {
      assert.equal(cents(p.price) / 100, p.price, `preț cu mai mult de 2 zecimale: ${p.price}`)
    }
    // Σ în bani ÎNTREGI (nu cu toleranță): exact 20,00
    const sumCents = payload.products.reduce((s, p) => s + cents(p.price) * p.quantity, 0)
    assert.equal(sumCents, 2000)
  })

  it('BF-8: reziduul de rotunjire dintre linii egale se absoarbe pe ultima dintre ele (3 linii × 1/3)', async () => {
    queued(makeInvoice())
    scriptOrderData({
      items: [
        { quantity: 1, unit_price_snapshot: 10, item_total: 10, products: { name: 'A', vat_group: 1 } },
        { quantity: 1, unit_price_snapshot: 10, item_total: 10, products: { name: 'B', vat_group: 1 } },
        { quantity: 1, unit_price_snapshot: 10, item_total: 10, products: { name: 'C', vat_group: 1 } },
      ],
      // factor 20/30: fiecare linie 6,67 → Σ 20,01; ultima trebuie să fie 6,66
      order: { restaurant_id: 'r1', total: 20, discount_amount: 10 },
    })
    scriptFetch()
    state.rpcHandlers.bridge_oblio_mark_issued = () => ({ data: null, error: null })

    await handler()
    const payload = postedPayload()
    const cents = (x) => Math.round(Number((x * 100).toFixed(6)))
    assert.deepEqual(payload.products.map((p) => cents(p.price)), [667, 667, 666])
  })

  it('BF-8r1: ultima linie de 0 lei NU primește reziduul negativ (fără preț negativ), totalul rămâne exact', async () => {
    queued(makeInvoice())
    scriptOrderData({
      items: [
        { quantity: 1, unit_price_snapshot: 10, item_total: 10, products: { name: 'A', vat_group: 1 } },
        { quantity: 1, unit_price_snapshot: 10, item_total: 10, products: { name: 'B', vat_group: 1 } },
        { quantity: 1, unit_price_snapshot: 0, item_total: 0, products: { name: 'Garnitură gratuită', vat_group: 1 } },
      ],
      // factor 13,33/20: 6,665 → 667 + 667 + 0 = 1334 ≠ 1333 → reziduu −1 ban.
      // Pe ultima linie oarbă: garnitura ar fi ieșit la −0,01 lei.
      order: { restaurant_id: 'r1', total: 13.33, discount_amount: 6.67 },
    })
    scriptFetch()
    state.rpcHandlers.bridge_oblio_mark_issued = () => ({ data: null, error: null })

    await handler()
    const payload = postedPayload()
    const cents = (x) => Math.round(Number((x * 100).toFixed(6)))
    for (const p of payload.products) {
      assert.ok(p.price >= 0, `preț NEGATIV pe factură: ${p.name} = ${p.price}`)
    }
    assert.deepEqual(payload.products.map((p) => cents(p.price)), [667, 666, 0])
    const sumCents = payload.products.reduce((s, p) => s + cents(p.price) * p.quantity, 0)
    assert.equal(sumCents, 1333)
  })

  it('BF-8r3: linie cu cantitate mare și total mic → rândul-rest NU e negativ', async () => {
    queued(makeInvoice())
    scriptOrderData({
      items: [
        { quantity: 10, unit_price_snapshot: 1, item_total: 10, products: { name: 'Apă', vat_group: 1 } },
      ],
      // factor 0,07/10 → linia are 7 bani pe 10 bucăți. Cu Math.round unitarul
      // ieșea 1 ban, iar rândul-rest 7 − 9 = −2 bani (preț negativ pe factură).
      order: { restaurant_id: 'r1', total: 0.07, discount_amount: 9.93 },
    })
    scriptFetch()
    state.rpcHandlers.bridge_oblio_mark_issued = () => ({ data: null, error: null })

    await handler()
    const payload = postedPayload()
    const cents = (x) => Math.round(Number((x * 100).toFixed(6)))
    for (const p of payload.products) {
      assert.ok(p.price >= 0, `preț NEGATIV pe factură: ${p.name} = ${p.price}`)
    }
    const sumCents = payload.products.reduce((s, p) => s + cents(p.price) * p.quantity, 0)
    assert.equal(sumCents, 7)
    assert.equal(payload.products.reduce((s, p) => s + p.quantity, 0), 10)
  })

  it('BF-8r2: reziduul merge pe linia CEA MAI MARE, nu pe ultima', async () => {
    queued(makeInvoice())
    scriptOrderData({
      items: [
        { quantity: 1, unit_price_snapshot: 50, item_total: 50, products: { name: 'Mare', vat_group: 1 } },
        { quantity: 1, unit_price_snapshot: 10, item_total: 10, products: { name: 'Mică 1', vat_group: 2 } },
        { quantity: 1, unit_price_snapshot: 10, item_total: 10, products: { name: 'Mică 2', vat_group: 2 } },
      ],
      // factor 46,67/70: 3334 + 667 + 667 = 4668 ≠ 4667 → −1 ban pe linia de 50 lei
      order: { restaurant_id: 'r1', total: 46.67, discount_amount: 23.33 },
      vatRates: [{ vat_group: 1, rate_percent: '21' }, { vat_group: 2, rate_percent: '11' }],
    })
    scriptFetch()
    state.rpcHandlers.bridge_oblio_mark_issued = () => ({ data: null, error: null })

    await handler()
    const payload = postedPayload()
    const cents = (x) => Math.round(Number((x * 100).toFixed(6)))
    assert.deepEqual(payload.products.map((p) => cents(p.price)), [3333, 667, 667])
    const sumCents = payload.products.reduce((s, p) => s + cents(p.price) * p.quantity, 0)
    assert.equal(sumCents, 4667)
  })

  it('vat_included=false: prețul trimis e NET (gross/(1+cota)), Oblio adaugă TVA la loc', async () => {
    queued(makeInvoice({ vat_included: false }))
    scriptOrderData({
      items: [{ quantity: 1, unit_price_snapshot: 11.9, item_total: 11.9, products: { name: 'Pizza', vat_group: 1 } }],
      order: { restaurant_id: 'r1', total: 11.9, discount_amount: 0 },
    })
    scriptFetch()
    state.rpcHandlers.bridge_oblio_mark_issued = () => ({ data: null, error: null })

    await handler()
    const payload = postedPayload()
    assert.ok(Math.abs(payload.products[0].price - 10) < 1e-9) // 11.9 / 1.19
    assert.equal(payload.products[0].vatIncluded, false)
  })

  it('cota 0% → vatName SFDD (nu Normala hardcodat)', async () => {
    queued(makeInvoice())
    scriptOrderData({
      items: [{ quantity: 1, unit_price_snapshot: 10, item_total: 10, products: { name: 'Apă', vat_group: 3 } }],
      order: { restaurant_id: 'r1', total: 10, discount_amount: 0 },
      vatRates: [{ vat_group: 3, rate_percent: '0' }],
    })
    scriptFetch()
    state.rpcHandlers.bridge_oblio_mark_issued = () => ({ data: null, error: null })

    await handler()
    assert.equal(postedPayload().products[0].vatName, 'SFDD')
  })
})

describe('oblio-generator: politica de eșec (mig 218 — ambiguu e TERMINAL)', () => {
  it('4xx clar de la Oblio → mark_failed (retry auto sigur), fără marker de duplicat', async () => {
    queued(makeInvoice())
    scriptOrderData()
    scriptFetch({ invoice: () => jsonRes(400, { status: 400, statusMessage: 'CIF invalid' }) })
    state.rpcHandlers.bridge_oblio_mark_failed = () => ({ data: null, error: null })

    const res = await handler()
    assert.equal(res.statusCode, 500) // tot batch-ul (1/1) a eșuat
    const mark = rpcCallsFor('bridge_oblio_mark_failed')[0]
    assert.ok(mark, 'trebuia mark_failed, nu mark_ambiguous')
    assert.equal(rpcCallsFor('bridge_oblio_mark_ambiguous').length, 0)
    assert.ok(!mark.args.p_error.includes('POSIBIL DUPLICAT'))
  })

  it('eroare de rețea DUPĂ POST → mark_ambiguous cu marker POSIBIL DUPLICAT (fără requeue)', async () => {
    queued(makeInvoice())
    scriptOrderData()
    scriptFetch({ invoice: () => { throw new TypeError('fetch failed') } })
    state.rpcHandlers.bridge_oblio_mark_ambiguous = () => ({ data: null, error: null })

    await handler()
    const mark = rpcCallsFor('bridge_oblio_mark_ambiguous')[0]
    assert.ok(mark, 'trebuia mark_ambiguous')
    assert.ok(mark.args.p_error.startsWith('POSIBIL DUPLICAT'))
    assert.equal(rpcCallsFor('bridge_oblio_mark_failed').length, 0)
  })

  it('eroare de rețea ÎNAINTE de POST (auth) → mark_failed (factura sigur NU există la Oblio)', async () => {
    queued(makeInvoice())
    scriptOrderData()
    scriptFetch({ auth: () => { throw new TypeError('fetch failed') } })
    state.rpcHandlers.bridge_oblio_mark_failed = () => ({ data: null, error: null })

    await handler()
    assert.equal(rpcCallsFor('bridge_oblio_mark_failed').length, 1)
    assert.equal(rpcCallsFor('bridge_oblio_mark_ambiguous').length, 0)
  })

  it('factură EMISĂ dar mark_issued eșuează (blip DB) → mark_ambiguous (retry = duplicat)', async () => {
    queued(makeInvoice())
    scriptOrderData()
    scriptFetch()
    state.rpcHandlers.bridge_oblio_mark_issued = () => ({ data: null, error: { message: 'db blip' } })
    state.rpcHandlers.bridge_oblio_mark_ambiguous = () => ({ data: null, error: null })

    await handler()
    const mark = rpcCallsFor('bridge_oblio_mark_ambiguous')[0]
    assert.ok(mark)
    assert.ok(mark.args.p_error.includes('EMISĂ'))
  })

  it('răspuns 200 FĂRĂ număr de factură → eșec (succesul se confirmă POZITIV), dar AMBIGUU, nu retryabil', async () => {
    // Până la inversarea clasificării cazul era retryabil. Un „Success" fără
    // număr nu dovedește că factura NU s-a creat — dimpotrivă.
    queued(makeInvoice())
    scriptOrderData()
    scriptFetch({ invoice: () => jsonRes(200, { status: 200, statusMessage: 'Success', data: {} }) })
    state.rpcHandlers.bridge_oblio_mark_ambiguous = () => ({ data: null, error: null })

    await handler()
    assert.equal(rpcCallsFor('bridge_oblio_mark_issued').length, 0)
    assert.equal(rpcCallsFor('bridge_oblio_mark_ambiguous').length, 1)
    assert.equal(rpcCallsFor('bridge_oblio_mark_failed').length, 0)
  })

  it('grupă TVA lipsă din configurație → eșec explicit, NU cotă presupusă', async () => {
    queued(makeInvoice())
    scriptOrderData({ vatRates: [] })
    scriptFetch()
    state.rpcHandlers.bridge_oblio_mark_failed = () => ({ data: null, error: null })

    await handler()
    const mark = rpcCallsFor('bridge_oblio_mark_failed')[0]
    assert.ok(mark.args.p_error.includes('Grupă TVA'))
    // POST-ul spre Oblio nu s-a făcut deloc.
    assert.equal(fetchCalls.filter((c) => c.url.includes('/docs/invoice')).length, 0)
  })
})

describe('oblio-generator: după POST, doar un refuz DOVEDIT se reia (orice runtime)', () => {
  // Clasificarea veche căuta în mesaj cuvinte din erorile undici/Node. Alt
  // runtime are alte mesaje, iar unul necunoscut trecea drept eșec clar → requeue
  // → a doua factură fiscală. Regex-ul stă aici doar ca martor: OBA1 cere ca
  // formele testate să NU se potrivească pe el, altfel cazul ar trece și pe codul
  // vechi („Network connection lost." din workerd se potrivea, prin „network").
  const OLD_REGEX =
    /aborted|timeout|terminated|socket|other side closed|network|fetch failed|ECONNRESET|ETIMEDOUT|EPIPE|UND_ERR/i

  function textRes(status, body, extra = {}) {
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => body,
      json: async () => JSON.parse(body),
      ...extra,
    }
  }

  async function run({ fetch: fetchScript, order, markIssued } = {}) {
    resetMocks()
    setEnv()
    fetchCalls = []
    queued(makeInvoice())
    scriptOrderData(order)
    scriptFetch(fetchScript)
    state.rpcHandlers.bridge_oblio_mark_issued = markIssued || (() => ({ data: null, error: null }))
    state.rpcHandlers.bridge_oblio_mark_ambiguous = () => ({ data: null, error: null })
    state.rpcHandlers.bridge_oblio_mark_failed = () => ({ data: null, error: null })
    const res = await handler()
    return { res, posts: fetchCalls.filter((c) => c.url.includes('/docs/invoice')).length }
  }

  function assertAmbiguous(label) {
    assert.equal(rpcCallsFor('bridge_oblio_mark_failed').length, 0, `${label}: s-a repus în coadă → duplicat posibil`)
    const marks = rpcCallsFor('bridge_oblio_mark_ambiguous')
    assert.equal(marks.length, 1, `${label}: trebuia marcată ambiguă (terminal)`)
    // PREFIX, nu substring: enqueue_invoice_for_order (mig 262) și
    // IssueInvoiceModal recunosc eșecul ambiguu după începutul textului.
    assert.ok(marks[0].args.p_error.startsWith('POSIBIL DUPLICAT'), `${label}: lipsește prefixul`)
  }

  function assertClear(label) {
    assert.equal(rpcCallsFor('bridge_oblio_mark_ambiguous').length, 0, `${label}: blocată degeaba ca ambiguă`)
    const marks = rpcCallsFor('bridge_oblio_mark_failed')
    assert.equal(marks.length, 1, `${label}: trebuia retry automat`)
    assert.ok(!marks[0].args.p_error.includes('POSIBIL DUPLICAT'), `${label}: marker de duplicat pe un refuz clar`)
  }

  it('OBA1: excepție de formă NECUNOSCUTĂ din POST → ambiguu, un singur POST, fără requeue', async () => {
    const thrown = [
      new Error('internal error; reference = 8f2k1m'), // forma generică din workerd
      new TypeError('Load failed'),
      new Error(''),
      'conexiune pierdută', // throw de ne-Error
      { code: 'X' },
      null,
      undefined,
    ]
    for (const value of thrown) {
      const text = value instanceof Error ? value.message : String(value)
      const label = `throw ${value instanceof Error ? value.name : typeof value} „${text}"`
      assert.ok(!OLD_REGEX.test(text), `${label}: se potrivea pe regex-ul vechi, deci nu testează nimic`)
      const { posts } = await run({ fetch: { invoice: () => { throw value } } })
      assert.equal(posts, 1, label)
      assertAmbiguous(label)
    }
  })

  it('OBA2: răspunsul a început, dar corpul nu s-a putut citi → ambiguu (și pe un status 4xx)', async () => {
    for (const status of [200, 400]) {
      const broken = textRes(status, '', { text: async () => { throw new Error('Stream was cancelled.') } })
      assert.ok(!OLD_REGEX.test('Stream was cancelled.'))
      await run({ fetch: { invoice: () => broken } })
      assertAmbiguous(`corp necitit pe ${status}`)
    }
  })

  it('OBA3: 2xx cu corp gol / HTML / trunchiat / fără număr → ambiguu', async () => {
    const bodies = [
      '',
      '<html><body>Mentenanta</body></html>',
      '{"status":200,"data":{"seriesName":"MNV","num', // tăiat la mijloc
      'null',
      '"ok"',
      '{}',
      '{"status":200,"statusMessage":"Success","data":{"number":"  "}}',
    ]
    for (const body of bodies) {
      await run({ fetch: { invoice: () => textRes(200, body) } })
      assert.equal(rpcCallsFor('bridge_oblio_mark_issued').length, 0, `„${body}" a trecut drept emisă`)
      assertAmbiguous(`200 „${body}"`)
      // Mesajul spune ce a răspuns Oblio, nu o eroare internă de parsare.
      const { p_error: stored } = rpcCallsFor('bridge_oblio_mark_ambiguous')[0].args
      assert.ok(stored.includes('Oblio invoice 200'), `„${body}": mesaj fără statusul Oblio: ${stored}`)
    }
  })

  it('OBA4: 5xx → ambiguu (nu dovedește că factura nu s-a creat)', async () => {
    for (const status of [500, 502, 503, 504, 520]) {
      await run({ fetch: { invoice: () => jsonRes(status, { status, statusMessage: 'Eroare interna' }) } })
      assertAmbiguous(`HTTP ${status} JSON`)
      await run({ fetch: { invoice: () => textRes(status, '<html>eroare</html>') } })
      assertAmbiguous(`HTTP ${status} HTML`)
    }
    // Același verdict când 5xx-ul vine doar în JSON, sub un HTTP 200.
    await run({ fetch: { invoice: () => jsonRes(200, { status: 500, statusMessage: 'Eroare interna' }) } })
    assertAmbiguous('HTTP 200 cu status 500 în JSON')
  })

  it('OBA5: 4xx → refuz clar, retry automat; textul mesajului NU mai schimbă verdictul', async () => {
    for (const status of [400, 401, 403, 404, 422, 429]) {
      await run({ fetch: { invoice: () => jsonRes(status, { status, statusMessage: 'CIF invalid' }) } })
      assertClear(`HTTP ${status}`)
    }
    // Un 400 al cărui text pomenește „timeout"/„network" rămâne refuz.
    await run({ fetch: { invoice: () => jsonRes(400, { status: 400, statusMessage: 'Session timeout, network id lipsa' }) } })
    assertClear('HTTP 400 cu „timeout" în mesaj')
    // Corp fără JSON util: statusul HTTP e destul.
    for (const body of ['', 'null', '<html>Forbidden</html>']) {
      await run({ fetch: { invoice: () => textRes(403, body) } })
      assertClear(`HTTP 403 „${body}"`)
    }
    // Refuzul poate veni și ca `status` în JSON, sub un HTTP 200.
    await run({ fetch: { invoice: () => jsonRes(200, { status: 400, statusMessage: 'CIF invalid' }) } })
    assertClear('HTTP 200 cu status 400 în JSON')
  })

  it('OBA6: 4xx care NU dovedește refuzul (408, contradictoriu, după redirectare) → ambiguu', async () => {
    const withNumber = { seriesName: 'MNV', number: '42' }
    const cases = [
      ['HTTP 408', jsonRes(408, { statusMessage: 'Cerere expirata' })],
      ['408 în JSON', jsonRes(200, { status: 408, statusMessage: 'Cerere expirata' })],
      ['HTTP 400, dar 500 în JSON', jsonRes(400, { status: 500, statusMessage: 'Eroare interna' })],
      ['HTTP 400, dar 200 în JSON', jsonRes(400, { status: 200, statusMessage: 'Success' })],
      ['HTTP 400 cu număr de factură', jsonRes(400, { status: 400, statusMessage: 'x', data: withNumber })],
      ['HTTP 200 cu status 400 și număr de factură', jsonRes(200, { status: 400, statusMessage: 'x', data: withNumber })],
      ['HTTP 404 după redirectare', textRes(404, 'Not found', { redirected: true })],
      ['HTTP 302', textRes(302, '')],
    ]
    for (const [label, response] of cases) {
      await run({ fetch: { invoice: () => response } })
      assertAmbiguous(label)
    }
  })

  it('OBA7: orice eșec DINAINTEA POST-ului rămâne retry automat, indiferent de formă', async () => {
    const cases = [
      ['auth: excepție necunoscută', { fetch: { auth: () => { throw new Error('internal error; reference = 1') } } }],
      ['auth: Network connection lost.', { fetch: { auth: () => { throw new Error('Network connection lost.') } } }],
      ['auth: throw de ne-Error', { fetch: { auth: () => { throw 'oprit' } } }],
      ['auth: 503', { fetch: { auth: () => textRes(503, 'indisponibil') } }],
      ['comandă fără linii', { order: { items: [] } }],
    ]
    for (const [label, script] of cases) {
      const { posts } = await run(script)
      assert.equal(posts, 0, `${label}: POST-ul a plecat`)
      assertClear(label)
    }
  })

  it('OBA8: factură emisă, iar înregistrarea ARUNCĂ (nu întoarce {error}) → ambiguu', async () => {
    const { posts } = await run({ markIssued: () => { throw new Error('internal error; reference = 2') } })
    assert.equal(posts, 1)
    assert.equal(rpcCallsFor('bridge_oblio_mark_issued').length, 1)
    assertAmbiguous('mark_issued a aruncat')
  })

  it('OBA9: verdictul e PER factură — POST-ul uneia nu contaminează restul lotului', async () => {
    // Trei conturi diferite, deci trei autentificări: A pică necunoscut în POST,
    // B pică la autentificare (POST-ul lui n-a plecat), C primește un refuz clar.
    const [a, b, c] = [makeInvoice(), makeInvoice(), makeInvoice()]
    queued(a, b, c)
    scriptOrderData()
    let auths = 0
    let posts = 0
    scriptFetch({
      auth: () => {
        auths++
        if (auths === 2) throw new Error('internal error; reference = 3')
        return jsonRes(200, { access_token: `tok_${auths}`, expires_in: 3600 })
      },
      invoice: () => {
        posts++
        if (posts === 1) throw new Error('internal error; reference = 4')
        return jsonRes(400, { status: 400, statusMessage: 'CIF invalid' })
      },
    })
    state.rpcHandlers.bridge_oblio_mark_ambiguous = () => ({ data: null, error: null })
    state.rpcHandlers.bridge_oblio_mark_failed = () => ({ data: null, error: null })

    await handler()
    assert.equal(posts, 2, 'B nu trebuia să ajungă la POST')
    const ids = (name) => rpcCallsFor(name).map((call) => call.args.p_invoice_id)
    assert.deepEqual(ids('bridge_oblio_mark_ambiguous'), [a.invoice_id])
    assert.deepEqual(ids('bridge_oblio_mark_failed'), [b.invoice_id, c.invoice_id])
  })
})

describe('oblio-generator: batch + cache de token', () => {
  it('eșec parțial → 200 cu detalii; eșec total → 500', async () => {
    // Două facturi pe același cont: prima emite, a doua ia 4xx.
    const inv1 = makeInvoice()
    const inv2 = makeInvoice({ api_email: inv1.api_email })
    queued(inv1, inv2)
    scriptOrderData()
    let posts = 0
    scriptFetch({
      invoice: () => {
        posts++
        return posts === 1
          ? jsonRes(200, { status: 200, data: { seriesName: 'MNV', number: '43' } })
          : jsonRes(400, { status: 400, statusMessage: 'CIF invalid' })
      },
    })
    state.rpcHandlers.bridge_oblio_mark_issued = () => ({ data: null, error: null })
    state.rpcHandlers.bridge_oblio_mark_failed = () => ({ data: null, error: null })

    const res = await handler()
    assert.equal(res.statusCode, 200)
    assert.deepEqual(JSON.parse(res.body), { processed: 2, issued: 1, failed: 1 })
    // Token-ul s-a cerut O dată pentru ambele facturi (cache pe email+test_mode).
    assert.equal(fetchCalls.filter((c) => c.url.includes('/authorize/token')).length, 1)
  })

  it('eroare 401 la POST → cache-ul de token se golește (re-auth la următoarea rulare)', async () => {
    const inv = makeInvoice()
    queued(inv)
    scriptOrderData()
    scriptFetch({ invoice: () => jsonRes(401, { status: 401, statusMessage: 'Unauthorized' }) })
    state.rpcHandlers.bridge_oblio_mark_failed = () => ({ data: null, error: null })
    await handler()
    const authCallsFirstRun = fetchCalls.filter((c) => c.url.includes('/authorize/token')).length
    assert.equal(authCallsFirstRun, 1)

    // A doua rulare pe ACELAȘI cont: fără evicție, cache-ul ar sări peste auth.
    fetchCalls = []
    queued(makeInvoice({ api_email: inv.api_email }))
    scriptFetch({ invoice: () => jsonRes(401, { status: 401, statusMessage: 'Unauthorized' }) })
    await handler()
    assert.equal(fetchCalls.filter((c) => c.url.includes('/authorize/token')).length, 1)
  })
})

describe('oblio-generator: mențiunea bonului fiscal (mig 276 / RES-18)', () => {
  // Contractul: bridge_oblio_get_queued aduce `receipt_bon_number` +
  // `receipt_printed_at` din pending_receipts (status='success'). Pe o DB
  // fără mig 276 coloanele lipsesc, deci OM2 e și testul de compatibilitate.
  function issue(overrides) {
    queued(makeInvoice(overrides))
    scriptOrderData()
    scriptFetch()
    state.rpcHandlers.bridge_oblio_mark_issued = () => ({ data: null, error: null })
  }

  it('OM1: bon reușit → mențiune TIPĂRITĂ cu numărul + ziua ROMÂNEASCĂ a tipăririi; internalNote poartă bonul', async () => {
    // 21:30 UTC = 00:30 EEST pe 5 septembrie — ziua bonului e 05.09, nu 04.09
    // (aceeași capcană de fus ca deliveryDate, mig 269).
    issue({ receipt_bon_number: '0042', receipt_printed_at: '2026-09-04T21:30:00Z' })
    const res = await handler()
    assert.equal(res.statusCode, 200)
    assert.deepEqual(JSON.parse(res.body), { processed: 1, issued: 1, failed: 0 })
    const payload = postedPayload()
    assert.equal(payload.mentions, 'Factura emisă în baza bonului fiscal nr. 0042 din 05.09.2026')
    assert.equal(payload.internalNote, `order:${queuedOrderId()}; bon:0042`)
  })

  it('OM2: fără coloanele de bon (DB dinaintea mig 276 sau comandă fără bon) → mentions gol, internalNote ca înainte', async () => {
    issue({})
    await handler()
    const payload = postedPayload()
    assert.equal(payload.mentions, '')
    assert.equal(payload.internalNote, `order:${queuedOrderId()}`)
  })

  it('OM3: bon FĂRĂ completed_at → mențiune fără dată; NU cade pe ziua de azi', async () => {
    issue({ receipt_bon_number: '0042', receipt_printed_at: null })
    await handler()
    const payload = postedPayload()
    assert.equal(payload.mentions, 'Factura emisă în baza bonului fiscal nr. 0042')
    assert.ok(!payload.mentions.includes(' din '), 'o dată inventată a apărut pe mențiunea fiscală')
    assert.ok(!payload.mentions.includes(new Date().getFullYear().toString()), 'mențiunea a căzut pe ziua curentă')
  })

  it('OM4: bon gol/blanc → tratat ca lipsă (fără mențiune, fără bon în internalNote)', async () => {
    issue({ receipt_bon_number: '   ', receipt_printed_at: '2026-09-04T21:30:00Z' })
    await handler()
    const payload = postedPayload()
    assert.equal(payload.mentions, '')
    assert.equal(payload.internalNote, `order:${queuedOrderId()}`)
  })
})

// order_id-ul ultimei facturi generate de makeInvoice (pentru asserția pe internalNote).
function queuedOrderId() {
  return `ord-${emailSeq}`
}
