// tests/functions/stripe-async-signature-ratchet.test.js
// CLICHET: semnătura webhook-urilor Stripe se verifică DOAR prin forma
// asincronă, `await stripe.webhooks.constructEventAsync(…)`.
//
// De ce: același cod trebuie să ruleze pe Netlify/Node, pe shim-ul de VPS
// (deploy/server.js) și pe Cloudflare Workers. Pe build-ul de Worker al SDK-ului
// criptografia e WebCrypto, care are doar varianta asincronă, deci forma sincronă
// ARUNCĂ la fiecare apel. Aruncarea cade în `catch`-ul semnăturii, adică fiecare
// webhook ar primi 400 „Invalid signature”: abonamentele, plățile de la masă și
// comisioanele s-ar opri, cu un mesaj care arată spre secretul de webhook, nu spre
// cauză. Pe Node ambele forme merg, deci nicio altă suită n-ar vedea revenirea:
// fake-ul din helpers/mocks.js înregistrează deliberat ambele forme sub același nume.
//
//   SAS0 CONTROL POZITIV pe surse SINTETICE: scanerul prinde apelul direct, pe mai
//        multe rânduri, cu `?.`, prin paranteze drepte, prin destructurare, după un
//        comentariu-bloc închis pe același rând și după un șir care conține `//`;
//        NU prinde `constructEventAsync`, alt identificator care doar îl conține
//        și mențiunile din comentarii (rând întreg, bloc, la capăt de rând).
//        [PICĂ: tokenul căutat fără graniță; `//` dintr-un șir luat drept comentariu]
//   SAS1 niciun fișier din netlify/functions (cu lib/) nu pomenește `constructEvent`
//        în afara unui comentariu. Și un șir numără, deliberat: accesul prin
//        paranteze drepte e un șir.
//        [PICĂ: oricare dintre cele două webhook-uri readus la forma sincronă]
//   SAS2 registru EXACT: ambele webhook-uri cheamă forma asincronă, o dată fiecare,
//        cu `await` în față (fără el, un eveniment nesemnat nu mai e respins aici).
//        E și anti-vacuitatea lui SAS1: un scan pe un director gol n-ar pica.
//        [PICĂ: `await` scos; un al treilea webhook nedeclarat]
//   SAS3 pe handler-ele REALE: apelul înregistrat e cel asincron, cu corpul, antetul
//        și secretul AȘTEPTATE, iar o promisiune RESPINSĂ dă 400 fără niciun efect.
//        [PICĂ: forma sincronă; `await` scos; alt secret decât al endpoint-ului]
//
// Forma reală a SDK-ului (promisiune, tipul erorii) e în tests/stripe-contract/
// (SDK2–SDK4, SDK10), care rulează doar după `npm ci`.
'use strict'

const { describe, it, beforeEach, afterEach } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { state, resetMocks, loadFunction } = require('./helpers/mocks')

const ROOT = path.join(__dirname, '..', '..')
const FN_DIR = 'netlify/functions'

// Fișier → secretul de semnătură pe care trebuie să-l folosească.
const WEBHOOKS = {
  'netlify/functions/stripe-connect-webhook.js': 'STRIPE_CONNECT_WEBHOOK_SECRET',
  'netlify/functions/stripe-webhook.js': 'STRIPE_WEBHOOK_SECRET',
}

function codeFiles(dir = FN_DIR) {
  const out = []
  for (const e of fs.readdirSync(path.join(ROOT, dir), { withFileTypes: true })) {
    if (e.name === 'node_modules') continue
    const rel = `${dir}/${e.name}`
    if (e.isDirectory()) out.push(...codeFiles(rel))
    else if (/\.[cm]?[jt]s$/.test(e.name)) out.push(rel)
  }
  return out.sort()
}
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

// Mențiunea de la `col` stă într-un comentariu? Decizia e pe RÂND și fail-closed:
// scutim doar formele evidente, orice altceva se raportează. Un eliminator de
// comentarii pe tot fișierul poate face invers: un `/*` dintr-un șir sau dintr-un
// regex ar ascunde tăcut tot codul de după el.
function inComment(line, col) {
  const before = line.slice(0, col)
  const head = before.trimStart()
  if (head.startsWith('//')) return true
  if ((head.startsWith('/*') || /^\*(\s|$)/.test(head)) && !before.includes('*/')) return true
  // Comentariu la capăt de rând: `//` după un spațiu, în afara șirurilor.
  const noStrings = before.replace(/'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`/g, "''")
  return !/['"`]/.test(noStrings.replaceAll("''", '')) && /\s\/\//.test(noStrings)
}

// Mențiunile lui `constructEvent` (token întreg) din afara comentariilor.
function syncMentions(src) {
  const hits = []
  src.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(/(?<![\w$])constructEvent(?![\w$])/g)) {
      if (!inComment(line, m.index)) hits.push({ line: i + 1, text: line.trim() })
    }
  })
  return hits
}

const ASYNC_CALL = /(?<![\w$])constructEventAsync\s*\(/g
const AWAITED_ASYNC_CALL = /\bawait\s+stripe\s*\.\s*webhooks\s*\.\s*constructEventAsync\s*\(/g
const count = (src, re) => (src.match(re) || []).length

describe('semnătura webhook-urilor Stripe: doar forma asincronă', () => {
  it('SAS0: control pozitiv — scanerul prinde forma sincronă și sare comentariile', () => {
    const caught = {
      'apel direct': 'ev = stripe.webhooks.constructEvent(body, sig, secret)',
      'pe mai multe rânduri': 'ev = stripe.webhooks\n  .constructEvent(\n    body, sig, secret)',
      'cu ?.': 'ev = stripe?.webhooks?.constructEvent?.(body)',
      'paranteze drepte': "ev = stripe.webhooks['constructEvent'](body)",
      destructurare: 'const { constructEvent } = stripe.webhooks',
      'după un comentariu-bloc închis': '/* v1 */ ev = stripe.webhooks.constructEvent(body)',
      'după un șir cu //': "log('a // b'); ev = stripe.webhooks.constructEvent(body)",
      'după un URL': "const u = 'https://x.ro'; ev = stripe.webhooks.constructEvent(body)",
      'după un /* dintr-un șir': "const g = 'src/* x'\nev = stripe.webhooks.constructEvent(body)",
      'cu un comentariu după': 'ev = stripe.webhooks.constructEvent(body) // vechi',
    }
    for (const [label, src] of Object.entries(caught)) {
      assert.equal(syncMentions(src).length, 1, `${label}: trebuia prins`)
    }
    const allowed = {
      'forma asincronă': 'ev = await stripe.webhooks.constructEventAsync(body, sig, secret)',
      'alt identificator': 'const myconstructEvent = 1; constructEvents()',
      'rând de comentariu': '  // înainte: stripe.webhooks.constructEvent(body)',
      'bloc pe un rând': '/* stripe.webhooks.constructEvent(body) */',
      'bloc pe mai multe rânduri': '/**\n * stripe.webhooks.constructEvent(body)\n */',
      'capăt de rând': 'const a = 1 // nu constructEvent(body)',
      'capăt de rând după un șir': "const a = 'x' // nu constructEvent(body)",
    }
    for (const [label, src] of Object.entries(allowed)) {
      assert.deepEqual(syncMentions(src), [], `${label}: nu trebuia prins`)
    }
    // Pe sursa REALĂ: readus la forma sincronă, fiecare webhook e prins.
    for (const rel of Object.keys(WEBHOOKS)) {
      const reverted = read(rel).replace(AWAITED_ASYNC_CALL, 'stripe.webhooks.constructEvent(')
      assert.equal(syncMentions(reverted).length, 1, `${rel}: forma veche trebuia prinsă`)
    }
  })

  it('SAS1: niciun fișier din netlify/functions nu folosește forma sincronă', () => {
    const files = codeFiles()
    assert.ok(files.some((f) => f.startsWith(`${FN_DIR}/lib/`)), 'scanul trebuie să intre și în lib/')
    const bad = files.flatMap((f) => syncMentions(read(f)).map((h) => `${f}:${h.line}: ${h.text}`))
    assert.deepEqual(bad, [],
      'pe Cloudflare Workers forma sincronă aruncă, deci fiecare webhook ar primi 400 — ' +
      'folosește `await stripe.webhooks.constructEventAsync(…)`')
  })

  it('SAS2: ambele webhook-uri, o dată fiecare, cu `await`', () => {
    const calls = {}
    for (const f of codeFiles()) {
      const src = read(f)
      const n = count(src, ASYNC_CALL)
      if (!n) continue
      calls[f] = n
      assert.equal(count(src, AWAITED_ASYNC_CALL), n,
        `${f}: constructEventAsync fără \`await\` — o semnătură greșită n-ar mai ajunge în catch`)
    }
    const expected = Object.fromEntries(Object.keys(WEBHOOKS).map((f) => [f, 1]))
    assert.deepEqual(calls, expected, 'webhook nou sau dispărut — actualizează registrul WEBHOOKS')
  })

  describe('SAS3: pe handler-ele reale', () => {
    const ENV = {
      STRIPE_SECRET_KEY: 'sk_test_x',
      STRIPE_WEBHOOK_SECRET: 'whsec_platforma',
      STRIPE_CONNECT_WEBHOOK_SECRET: 'whsec_connect',
      STRIPE_STARTER_PRICE_ID: 'price_starter',
      STRIPE_GROWTH_PRICE_ID: 'price_growth',
      STRIPE_PRO_PRICE_ID: 'price_pro',
      STRIPE_ENTERPRISE_PRICE_ID: 'price_ent',
      SUPABASE_URL: 'https://x.supabase.co',
      SUPABASE_SERVICE_ROLE_KEY: 'service',
    }
    const saved = {}
    const origError = console.error
    beforeEach(() => {
      resetMocks()
      for (const k of Object.keys(ENV)) saved[k] = process.env[k]
      Object.assign(process.env, ENV)
      console.error = () => {}
    })
    afterEach(() => {
      console.error = origError
      for (const k of Object.keys(ENV)) {
        if (saved[k] === undefined) delete process.env[k]
        else process.env[k] = saved[k]
      }
    })

    for (const [rel, secretEnv] of Object.entries(WEBHOOKS)) {
      it(`${path.basename(rel)}: apelul e cel asincron, iar respingerea dă 400 fără efecte`, async () => {
        const { handler } = loadFunction(rel)
        state.stripeImpls['webhooks.constructEvent'] = () => {
          throw Object.assign(new Error('semnătură greșită'), { type: 'StripeSignatureVerificationError' })
        }
        const res = await handler({
          httpMethod: 'POST', headers: { 'stripe-signature': 't=1,v1=x' }, body: '{"id":"evt_1"}',
        })
        assert.equal(res.statusCode, 400)
        assert.deepEqual(JSON.parse(res.body), { error: 'Invalid signature' })
        assert.deepEqual(state.stripeCalls, [{
          name: 'webhooks.constructEvent', form: 'async', args: ['{"id":"evt_1"}', 't=1,v1=x', ENV[secretEnv]],
        }])
        assert.equal(state.fromCalls.length, 0, 'nicio operație DB')
        assert.equal(state.rpcCalls.length, 0, 'niciun RPC')
      })
    }
  })
})
