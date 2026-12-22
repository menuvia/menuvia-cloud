// tests/functions/worker-adapter.test.js
// Adaptorul Worker-ului Cloudflare (cloudflare/lib/adapter.cjs + rutarea din
// dispatch.cjs): funcțiile din netlify/functions trebuie să primească și să
// răspundă pe Workers EXACT ca pe Netlify și pe VPS, fără să fie modificate.
//
//   WA1  evenimentul: cheile Lambda, antete cu litere mici, `host` cu litere mici.
//   WA2  corpul e text brut fidel: octeți invalizi, BOM, CRLF — aceeași amprentă
//        HMAC ca octeții trimiși (Stripe semnează octeții exacți).
//   WA3  plafonul de 6 MB: 413 cu Content-Length, fără el și cu unul mincinos; un
//        corp uriaș se oprește din citit, nu se adună în memorie; 6 MB exact trece.
//   WA4  răspunsul: 200 și JSON implicite, base64, 204/205/304 fără corp, antete
//        multiple, `nosniff` + `no-store` doar unde funcția n-a spus altceva.
//   WA5  excepție → 500 generic, fără text intern; peste plafonul de timp → 504.
//   WA6  poarta de cron: cheie nesetată / lipsă / greșită → 404 identic cu un nume
//        necunoscut, fără să încarce funcția; cheia corectă o pornește.
//   WA7  rutarea: aliasurile, nume moștenite (`constructor`) → 404, nimic nu cade
//        pe assets sub prefix.
//   WA8  adresa clientului vine doar de la platformă; valorile trimise se ignoră.
//   WA9  `waitUntil` primește lucrul funcției și nu respinge niciodată, nici după 504.
//   WA10 variabilele Worker-ului ajung în `process.env` ÎNAINTEA încărcării funcției.
//   WA11 plafoanele de timp: AI-ul are peste plafonul propriu al funcției, iar
//        dispecerul chiar le aplică, fără nicio opțiune dată din test.
//   WA12 intrarea REALĂ (index.mjs) + funcțiile reale: /health și semnătura Stripe.
//   WA13 DIFERENȚIAL: aceleași cereri, prin shim-ul de VPS (deploy/server.js, pe
//        HTTP) și prin adaptor → același eveniment și același răspuns.
//   WA14 un fișier lipsă din /assets/ → 404 fără cache, nu pagina aplicației cu
//        cache de un an; un fișier care există trece neatins.
//
// Rulează în jobul „Bridge tests" (node --test, fără dependențe).
'use strict'

const { describe, it, before, after, beforeEach } = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { state, resetMocks, installModuleMocks } = require('./helpers/mocks')
const { createWorker, HTTP_TIMEOUT_MS, HTTP_TIMEOUT_BY_FUNCTION } = require('../../cloudflare/lib/dispatch.cjs')
const { MAX_BODY_BYTES } = require('../../cloudflare/lib/adapter.cjs')

const ROOT = path.join(__dirname, '..', '..')
const FUNCTIONS = path.join(ROOT, 'netlify', 'functions')
const ORIGIN = 'https://exemplu.test'
const quiet = { log() {}, error() {} }

/** Un Worker peste funcțiile date (`nume → handler`), fără rețea și fără mediu. */
function workerOf(handlers, opts = {}) {
  const registry = new Map(Object.entries(handlers).map(([name, handler]) => [name, () => ({ handler })]))
  return createWorker({ registry, cronMap: {}, processEnv: {}, logger: quiet, ...opts })
}

/** Trimite o cerere unei singure funcții `echo` și întoarce evenimentul primit de ea. */
async function eventFor(request) {
  let seen
  const worker = workerOf({
    echo: async (event) => {
      seen = event
      return { statusCode: 200, body: '' }
    },
  })
  const res = await worker.fetch(request, {}, undefined)
  return { event: seen, res }
}

const post = (body, init = {}) =>
  new Request(`${ORIGIN}/.netlify/functions/echo`, { method: 'POST', body, duplex: 'half', ...init })

/** Corp pe flux, deci fără Content-Length; numără câte bucăți s-au citit. */
function streamOf(chunk, count) {
  const stats = { pulled: 0, cancelled: false }
  const stream = new ReadableStream(
    {
      pull(controller) {
        if (stats.pulled === count) return controller.close()
        stats.pulled++
        controller.enqueue(chunk)
      },
      cancel() {
        stats.cancelled = true
      },
    },
    { highWaterMark: 0 },
  )
  return { stream, stats }
}

describe('Worker Cloudflare — evenimentul', () => {
  it('WA1: forma Lambda, cu antete și gazdă cu litere mici', async () => {
    const { event } = await eventFor(
      new Request('https://EXEMPLU.test:8443/.netlify/functions/echo?a=1&a=2&b=%C8%99', {
        headers: { 'X-Webhook-Secret': 'S', Cookie: 'a=1' },
      }),
    )
    assert.deepEqual(Object.keys(event).sort(), [
      'body',
      'headers',
      'httpMethod',
      'isBase64Encoded',
      'path',
      'queryStringParameters',
    ])
    assert.equal(event.httpMethod, 'GET')
    assert.equal(event.path, '/.netlify/functions/echo')
    assert.deepEqual(event.queryStringParameters, { a: '2', b: 'ș' })
    assert.equal(event.body, null)
    assert.equal(event.isBase64Encoded, false)
    assert.equal(event.headers['x-webhook-secret'], 'S')
    assert.equal(event.headers.cookie, 'a=1')
    assert.equal(event.headers.host, 'exemplu.test:8443')
    // Un corp gol e tot `null`, ca pe shim.
    assert.equal((await eventFor(post(''))).event.body, null)
  })

  it('WA2: corpul rămâne fidel octeților trimiși', async () => {
    const sign = (data) => crypto.createHmac('sha256', 'whsec').update(data).digest('hex')
    const text = Buffer.from('\uFEFF{"nume":"Șaorma „mică" €😀"}\r\n\r\n')
    const { event } = await eventFor(post(text))
    assert.equal(event.body.charCodeAt(0), 0xfeff, 'BOM-ul s-a pierdut')
    assert.equal(sign(event.body), sign(text))
    // Octeți care nu sunt UTF-8: aceeași înlocuire ca Buffer.toString('utf8').
    for (let i = 0; i < 200; i++) {
      const bytes = crypto.randomBytes(1 + (i % 40))
      assert.equal((await eventFor(post(bytes))).event.body, bytes.toString('utf8'), bytes.toString('hex'))
    }
  })

  it('WA8: adresa clientului vine doar din cf-connecting-ip', async () => {
    const spoofed = { 'X-Forwarded-For': '6.6.6.6, 7.7.7.7', 'x-nf-client-connection-ip': '6.6.6.6' }
    const real = (await eventFor(post('x', { headers: { ...spoofed, 'cf-connecting-ip': '198.51.100.7' } }))).event
    assert.equal(real.headers['x-nf-client-connection-ip'], '198.51.100.7')
    assert.equal(real.headers['x-forwarded-for'], '198.51.100.7')
    const absent = (await eventFor(post('x', { headers: spoofed }))).event
    assert.equal('x-nf-client-connection-ip' in absent.headers, false)
    assert.equal('x-forwarded-for' in absent.headers, false)
  })
})

describe('Worker Cloudflare — plafonul de corp', () => {
  const chunk = new Uint8Array(1024 * 1024).fill(97)

  it('WA3: peste 6 MB → 413, oricum ar fi declarat; funcția nu pornește', async () => {
    assert.equal(MAX_BODY_BYTES, 6 * 1024 * 1024)
    const declared = await eventFor(post('mic', { headers: { 'content-length': String(MAX_BODY_BYTES + 1) } }))
    assert.equal(declared.res.status, 413)
    assert.equal(declared.event, undefined)
    assert.deepEqual(await declared.res.json(), { error: 'Payload too large' })

    for (const headers of [{}, { 'content-length': '10' }]) {
      const { stream, stats } = streamOf(chunk, 100)
      const { res, event } = await eventFor(post(stream, { headers }))
      assert.equal(res.status, 413)
      assert.equal(event, undefined)
      // Se oprește la prima bucată de peste plafon: 7 MB citiți din 100.
      assert.equal(stats.pulled, 7)
      assert.equal(stats.cancelled, true)
    }
  })

  it('WA3: exact 6 MB trece', async () => {
    const { res, event } = await eventFor(post(streamOf(chunk, 6).stream))
    assert.equal(res.status, 200)
    assert.equal(event.body.length, MAX_BODY_BYTES)
  })
})

describe('Worker Cloudflare — răspunsul', () => {
  const respond = async (out, name = 'f') =>
    workerOf({ [name]: async () => out }).fetch(new Request(`${ORIGIN}/.netlify/functions/${name}`), {})

  it('WA4: status, antete și corp', async () => {
    const plain = await respond({ body: '{"a":1}' })
    assert.equal(plain.status, 200)
    assert.equal(plain.headers.get('content-type'), 'application/json')
    assert.equal(plain.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(plain.headers.get('cache-control'), 'no-store')
    assert.equal(await plain.text(), '{"a":1}')

    // Funcția care nu întoarce nimic: 200 gol, ca pe shim.
    assert.equal(await (await respond(undefined)).text(), '')

    const custom = await respond({
      statusCode: 201,
      headers: { 'content-type': 'application/xml', 'cache-control': 'public, max-age=3600', 'Set-Cookie': ['a=1', 'b=2'], Gol: undefined },
      body: '<a/>',
    })
    assert.equal(custom.status, 201)
    assert.equal(custom.headers.get('content-type'), 'application/xml')
    assert.equal(custom.headers.get('cache-control'), 'public, max-age=3600')
    assert.deepEqual(custom.headers.getSetCookie(), ['a=1', 'b=2'])
    assert.equal(custom.headers.has('gol'), false)

    const bytes = Buffer.from([0, 255, 128, 10])
    const binary = await respond({ headers: { 'Content-Type': 'image/png' }, body: bytes.toString('base64'), isBase64Encoded: true })
    assert.deepEqual(Buffer.from(await binary.arrayBuffer()), bytes)
  })

  it('WA4: statusurile fără corp nu aruncă', async () => {
    for (const statusCode of [204, 205, 304]) {
      const res = await respond({ statusCode, headers: { Vary: 'Origin' }, body: '' })
      assert.equal(res.status, statusCode)
      assert.equal(res.body, null)
      assert.equal(res.headers.get('vary'), 'Origin')
    }
  })

  it('WA5: excepția nu ajunge la client; plafonul de timp dă 504', async () => {
    const logged = []
    const worker = workerOf(
      {
        crapa: async () => {
          throw new Error('parola=secret la 10.0.0.1')
        },
        'fara-handler': undefined,
        'antet-invalid': async () => ({ headers: { X: 'a\nb' }, body: '' }),
        agatat: () => new Promise(() => {}),
      },
      { logger: { log() {}, error: (m) => logged.push(m) }, httpTimeoutMs: () => 20 },
    )
    for (const name of ['crapa', 'fara-handler', 'antet-invalid']) {
      const res = await worker.fetch(new Request(`${ORIGIN}/.netlify/functions/${name}`), {})
      assert.equal(res.status, 500, name)
      assert.equal(await res.text(), '{"error":"Internal error"}', name)
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
      assert.equal(res.headers.get('cache-control'), 'no-store')
    }
    assert.match(logged[0], /crapa: Error: parola=secret/, 'cauza trebuie să rămână în jurnal')
    const res = await worker.fetch(new Request(`${ORIGIN}/.netlify/functions/agatat`), {})
    assert.equal(res.status, 504)
    assert.deepEqual(await res.json(), { error: 'Function timeout' })
  })

  it('WA9: waitUntil ține funcția în viață și nu respinge', async () => {
    let release
    const waited = []
    const ctx = { waitUntil: (p) => waited.push(p) }
    let finished = false
    const worker = workerOf(
      {
        lent: () =>
          new Promise((_, reject) => {
            release = () => {
              finished = true
              reject(new Error('târziu'))
            }
          }),
      },
      { httpTimeoutMs: () => 10 },
    )
    const res = await worker.fetch(new Request(`${ORIGIN}/.netlify/functions/lent`), {}, ctx)
    assert.equal(res.status, 504)
    assert.equal(waited.length, 1)
    assert.equal(finished, false)
    release()
    await waited[0] // o respingere aici ar pica testul
    assert.equal(finished, true)
  })

  it('WA11: plafoanele de timp sunt peste cele proprii ale funcțiilor', () => {
    assert.equal(HTTP_TIMEOUT_MS, 30_000)
    const provider = (file) =>
      Number(fs.readFileSync(path.join(FUNCTIONS, file), 'utf8').match(/PROVIDER_TIMEOUT_MS = ([\d_]+)/)[1].replaceAll('_', ''))
    assert.ok(HTTP_TIMEOUT_BY_FUNCTION['ai-generate-image'] > provider('ai-generate-image.js'))
    assert.ok(HTTP_TIMEOUT_BY_FUNCTION['ai-proxy'] > provider('ai-proxy.js'))
  })

  it('WA11: dispecerul din producție le aplică pe fiecare funcție', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const limits = { 'ai-generate-image': 75_000, 'ai-proxy': 40_000, health: 30_000, 'stripe-webhook': 30_000 }
    // Fără `httpTimeoutMs`: exact ce primește index.mjs.
    const worker = createWorker({
      registry: new Map(Object.keys(limits).map((name) => [name, () => ({ handler: () => new Promise(() => {}) })])),
      processEnv: {},
      logger: quiet,
    })
    const settle = () => new Promise((resolve) => setImmediate(resolve))
    for (const [name, ms] of Object.entries(limits)) {
      let status = null
      worker.fetch(new Request(`${ORIGIN}/.netlify/functions/${name}`), {}).then((res) => (status = res.status))
      await settle()
      t.mock.timers.tick(ms - 1)
      await settle()
      assert.equal(status, null, `${name}: întreruptă înainte de ${ms} ms`)
      t.mock.timers.tick(1)
      await settle()
      assert.equal(status, 504, `${name}: încă pornită la ${ms} ms`)
    }
  })
})

describe('Worker Cloudflare — rutarea', () => {
  const assets = { ASSETS: { fetch: async () => new Response('pagina aplicației') } }
  const cronMap = { '*/15 * * * *': 'job' }

  function gated(loads) {
    const registry = new Map(
      ['job', 'health', 'sitemap', 'f'].map((name) => [
        name,
        () => {
          loads.push(name)
          return { handler: async () => ({ body: name }) }
        },
      ]),
    )
    return createWorker({ registry, cronMap, processEnv: {}, logger: quiet })
  }

  it('WA7: aliasurile, numele necunoscute și restul', async () => {
    const worker = gated([])
    const text = async (p, init) => (await worker.fetch(new Request(ORIGIN + p, init), assets)).text()
    assert.equal(await text('/health'), 'health')
    assert.equal(await text('/health/'), 'health')
    assert.equal((await worker.fetch(new Request(`${ORIGIN}/health`, { method: 'HEAD' }), assets)).status, 200)
    assert.equal(await text('/sitemap.xml'), 'sitemap')
    assert.equal(await text('/.netlify/functions/f/in/plus'), 'f')
    assert.equal(await text('/orice'), 'pagina aplicației')
    for (const name of ['nu-exista', 'constructor', '__proto__', 'toString', 'hasOwnProperty', 'F', '%66', 'f.js', 'f%2F..', '']) {
      const res = await worker.fetch(new Request(`${ORIGIN}/.netlify/functions/${name}`), assets)
      assert.equal(res.status, 404, name)
      assert.equal(await res.text(), `Funcție necunoscută: ${name}`)
      assert.match(res.headers.get('content-type'), /^text\/plain/)
      assert.equal(res.headers.get('cache-control'), 'no-store')
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
    }
  })

  it('WA14: un fișier lipsă din /assets/ e 404, nu pagina aplicației', async () => {
    const immutable = { 'cache-control': 'public, max-age=31536000, immutable' }
    const script = new Response('export{}', { headers: { ...immutable, 'content-type': 'text/javascript' } })
    const files = new Map([['/assets/app-abc.js', script]])
    // Stratul de assets în modul SPA: orice cale necunoscută e index.html, cu
    // antetele regulii care se potrivește pe cale.
    const spa = {
      ASSETS: {
        fetch: async (req) => files.get(new URL(req.url).pathname) ?? new Response('<!doctype html>', { headers: { ...immutable, 'content-type': 'text/html; charset=utf-8' } }),
      },
    }
    const worker = gated([])
    assert.equal(await worker.fetch(new Request(`${ORIGIN}/assets/app-abc.js`), spa), script)
    for (const headers of [{}, { 'sec-fetch-mode': 'navigate' }]) {
      const res = await worker.fetch(new Request(`${ORIGIN}/assets/app-vechi.js`, { headers }), spa)
      assert.equal(res.status, 404)
      assert.equal(res.headers.get('cache-control'), 'no-store')
      assert.match(res.headers.get('content-type'), /^text\/plain/)
      assert.equal(await res.text(), 'Fișier inexistent')
    }
    // Restul paginii rămâne SPA.
    assert.equal((await worker.fetch(new Request(`${ORIGIN}/dashboard`), spa)).status, 200)
  })

  it('WA6: funcțiile de cron sunt invizibile pe HTTP fără cheie', async () => {
    const loads = []
    const worker = gated(loads)
    const hit = (key, env) =>
      worker.fetch(
        new Request(`${ORIGIN}/.netlify/functions/job`, { method: 'POST', headers: key === undefined ? {} : { 'x-cron-key': key } }),
        env,
      )
    const refused = [
      await hit('orice', {}),
      await hit('', { CRON_TRIGGER_KEY: '' }),
      await hit('undefined', {}),
      await hit(undefined, { CRON_TRIGGER_KEY: 'cheia' }),
      await hit('cheiA', { CRON_TRIGGER_KEY: 'cheia' }),
      await hit('cheia2', { CRON_TRIGGER_KEY: 'cheia' }),
    ]
    const unknown = await worker.fetch(new Request(`${ORIGIN}/.netlify/functions/nu-exista`), {})
    for (const res of refused) {
      assert.equal(res.status, 404)
      assert.deepEqual([...res.headers], [...unknown.headers])
      assert.equal(await res.text(), 'Funcție necunoscută: job')
    }
    assert.deepEqual(loads, [])
    assert.equal(await (await hit('cheia', { CRON_TRIGGER_KEY: 'cheia' })).text(), 'job')
  })

  it('WA10: mediul e în process.env înaintea încărcării funcției', async () => {
    const processEnv = { VECHE: 'rămâne', SCHIMBATA: 'vechi' }
    let atLoad
    const registry = new Map([
      [
        'f',
        () => {
          atLoad = { ...processEnv }
          return { handler: async () => ({ body: '' }) }
        },
      ],
    ])
    const worker = createWorker({ registry, cronMap: {}, processEnv, logger: quiet })
    await worker.fetch(new Request(`${ORIGIN}/.netlify/functions/f`), { SCHIMBATA: 'nou', NOUA: 'da', ASSETS: {}, JSON_VAR: { a: 1 } })
    assert.deepEqual(atLoad, { VECHE: 'rămâne', SCHIMBATA: 'nou', NOUA: 'da' })
  })
})

describe('Worker Cloudflare — intrarea reală, cu funcțiile reale', () => {
  let entry
  before(async () => {
    installModuleMocks()
    entry = (await import('../../cloudflare/index.mjs')).default
  })
  beforeEach(resetMocks)

  it('WA12: /health răspunde cu forma publică înghețată', async () => {
    assert.deepEqual(Object.keys(entry).sort(), ['fetch', 'scheduled'])
    const saved = { ...process.env }
    try {
      for (const key of ['SUPABASE_URL', 'VITE_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']) delete process.env[key]
      const res = await entry.fetch(new Request(`${ORIGIN}/health`), {})
      assert.equal(res.status, 503)
      assert.deepEqual(Object.keys(await res.json()).sort(), ['checks', 'status', 'ts'])

      // Cu mediul dat de Worker (nu de proces), funcția ajunge la bază.
      state.fromHandlers.restaurants = () => ({ data: [], error: null })
      const up = await entry.fetch(new Request(`${ORIGIN}/health`), {
        SUPABASE_URL: 'https://x.supabase.co',
        SUPABASE_SERVICE_ROLE_KEY: 'cheie',
      })
      assert.equal(up.status, 200)
      assert.equal((await up.json()).checks.db, 'ok')
    } finally {
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]
      Object.assign(process.env, saved)
    }
  })

  it('WA12: webhook-ul Stripe primește corpul brut și refuză semnătura greșită', async () => {
    const raw = '\uFEFF{ "id" : "evt_1" }\r\n'
    state.stripeImpls['webhooks.constructEvent'] = () => {
      throw new Error('semnătură greșită')
    }
    const env = Object.fromEntries(
      ['STRIPE_WEBHOOK_SECRET', 'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'STRIPE_STARTER_PRICE_ID', 'STRIPE_GROWTH_PRICE_ID', 'STRIPE_PRO_PRICE_ID', 'STRIPE_ENTERPRISE_PRICE_ID']
        .map((k) => [k, k.toLowerCase()]),
    )
    const saved = { ...process.env }
    try {
      const res = await entry.fetch(
        new Request(`${ORIGIN}/.netlify/functions/stripe-webhook`, { method: 'POST', body: raw, headers: { 'Stripe-Signature': 't=1,v1=x' } }),
        { ...env, STRIPE_SECRET_KEY: 'sk_test_x' },
      )
      assert.equal(res.status, 400)
      const [call] = state.stripeCalls.filter((c) => c.name === 'webhooks.constructEvent')
      assert.equal(call.args[0], raw)
      assert.equal(call.args[1], 't=1,v1=x')
    } finally {
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]
      Object.assign(process.env, saved)
    }
  })
})

describe('Worker Cloudflare — paritate cu shim-ul de VPS', () => {
  // Funcții de probă, scrise pe disc fiindcă shim-ul încarcă fișiere.
  const FIXTURES = {
    ecou: "exports.handler = async (e) => ({ statusCode: 200, headers: { 'X-Proba': 'da' }, body: JSON.stringify(e) })",
    simplu: "exports.handler = async () => ({ body: 'ok' })",
    gol: 'exports.handler = async () => undefined',
    antete: "exports.handler = async () => ({ statusCode: 418, headers: { 'content-type': 'text/csv', Vary: 'Origin' }, body: 'a;ș' })",
    base64: "exports.handler = async () => ({ headers: { 'Content-Type': 'image/png' }, body: 'AP+ACg==', isBase64Encoded: true })",
    preflight: "exports.handler = async () => ({ statusCode: 204, headers: { Vary: 'Origin' } })",
    crapa: "exports.handler = async () => { throw new Error('intern') }",
    'crapa-la-incarcare': "throw new Error('intern')",
    'fara-handler': 'exports.altceva = 1',
    agatat: 'exports.handler = () => new Promise(() => {})',
    job: "exports.handler = async () => ({ body: 'job' })",
  }
  let dir
  let server
  let port
  let worker
  const savedEnv = { ...process.env }

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'worker-paritate-'))
    for (const [name, src] of Object.entries(FIXTURES)) fs.writeFileSync(path.join(dir, `${name}.js`), src)
    fs.writeFileSync(path.join(dir, 'netlify.toml'), '[functions."job"]\n  schedule = "*/15 * * * *"\n')
    Object.assign(process.env, {
      FUNCTIONS_DIR: dir,
      NETLIFY_TOML: path.join(dir, 'netlify.toml'),
      HTTP_INVOKE_TIMEOUT_MS: '100',
      CRON_TRIGGER_KEY: 'cheia',
    })
    delete process.env.SLACK_WEBHOOK_URL
    ;({ server } = require('../../deploy/server.js'))
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    port = server.address().port
    worker = createWorker({
      registry: new Map(Object.keys(FIXTURES).map((n) => [n, () => require(path.join(dir, `${n}.js`))])),
      cronMap: { '*/15 * * * *': 'job' },
      processEnv: {},
      logger: quiet,
      httpTimeoutMs: () => 100,
    })
  })
  after(() => {
    server.close()
    server.closeAllConnections()
    fs.rmSync(dir, { recursive: true, force: true })
    for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key]
    Object.assign(process.env, savedEnv)
  })

  const viaShim = ({ target, method, headers, body }) =>
    new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: target, method, headers }, (res) => {
        const parts = []
        res.on('data', (c) => parts.push(c))
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts) }))
      })
      req.on('error', reject)
      req.end(body)
    })

  const viaWorker = async ({ target, method, headers, body }) => {
    const res = await worker.fetch(new Request(`http://127.0.0.1:${port}${target}`, { method, headers, body }), { CRON_TRIGGER_KEY: 'cheia' })
    return { status: res.status, headers: Object.fromEntries(res.headers), body: Buffer.from(await res.arrayBuffer()) }
  }

  const FN = '/.netlify/functions/'
  const BOM = Buffer.from('\uFEFF{"a":"ș"}\r\n')
  const REQUESTS = [
    { target: `${FN}ecou` },
    { target: `${FN}ecou?a=1&a=2&b=%C8%99&gol=` },
    { target: `${FN}ecou/sub/cale?x=1` },
    { target: `${FN}ecou`, method: 'POST', body: '{"a":1}', headers: { 'content-type': 'application/json' } },
    { target: `${FN}ecou`, method: 'POST', body: BOM },
    { target: `${FN}ecou`, method: 'POST', body: Buffer.from([0xc3, 0x28, 0xe2, 0x82, 0xff, 0x41, 0xf0, 0x9f, 0x98]) },
    { target: `${FN}ecou`, method: 'PUT', body: 'x' },
    { target: `${FN}simplu` },
    { target: `${FN}gol` },
    { target: `${FN}antete` },
    { target: `${FN}base64` },
    { target: `${FN}preflight`, method: 'OPTIONS' },
    { target: `${FN}crapa` },
    { target: `${FN}crapa-la-incarcare` },
    { target: `${FN}fara-handler` },
    { target: `${FN}agatat` },
    { target: `${FN}nu-exista` },
    { target: `${FN}constructor` },
    { target: `${FN}__proto__` },
    { target: `${FN}job`, method: 'POST' },
    { target: `${FN}job`, method: 'POST', headers: { 'x-cron-key': 'gresita' } },
    { target: `${FN}job`, method: 'POST', headers: { 'x-cron-key': 'cheia' } },
  ]

  it('WA13: aceleași cereri → același eveniment și același răspuns', async () => {
    const statuses = new Set()
    for (const spec of REQUESTS) {
      const request = { method: 'GET', headers: {}, ...spec }
      request.headers = { 'X-Webhook-Secret': 'Abc', ...request.headers }
      const [shim, ours] = [await viaShim(request), await viaWorker(request)]
      const label = `${request.method} ${request.target}`
      statuses.add(ours.status)
      assert.equal(ours.status, shim.status, label)
      const mediaType = (r) => r.headers['content-type'].split(';')[0]
      assert.equal(mediaType(ours), mediaType(shim), label)
      for (const name of ['vary', 'x-proba']) assert.equal(ours.headers[name], shim.headers[name], `${label}: ${name}`)

      if (request.target.startsWith(`${FN}ecou`)) {
        const parse = (r) => {
          const { headers, ...event } = JSON.parse(r.body)
          const { host, 'x-webhook-secret': secret, 'content-type': type } = headers
          // Un corp text primește implicit content-type de la `Request`, nu de la node:http.
          return { ...event, host, secret, type: request.headers['content-type'] ? type : undefined }
        }
        assert.deepEqual(parse(ours), parse(shim), label)
      } else {
        assert.deepEqual(ours.body, shim.body, label)
      }
    }
    // Anti-vacuitate: matricea chiar atinge ramurile diferite.
    assert.deepEqual([...statuses].sort(), [200, 204, 404, 418, 500, 504])
  })
})
