#!/usr/bin/env node
// cloudflare/probe/run.mjs — execută Worker-ul sub workerd-ul local și verifică
// ce nu poate dovedi nici Node 22, nici `wrangler deploy --dry-run` (acela doar
// împachetează). Rulat din .github/workflows/cloudflare.yml, unde stau pornite:
//   :8787  configurația de PRODUCȚIE (cloudflare/wrangler.json), fără nicio cheie;
//   :8788  Worker-ul de PROBĂ (cloudflare/probe/wrangler.json), cu chei inventate.
// Scriptul mai pornește, pe :8799, un Supabase fals care înregistrează cererile.
//
// Fără dependențe. Iese cu 1 dacă pică vreo verificare; le rulează pe toate, ca
// o singură rulare să arate tot ce nu merge.
import { strict as assert } from 'node:assert'
import crypto from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const PROD = 8787
const PROBE = 8788
const FAKE = 8799
const PROD_LOG = process.argv[2]
assert.ok(PROD_LOG, 'utilizare: run.mjs <jurnalul wrangler dev de pe :8787>')

const cronMap = JSON.parse(readFileSync(join(ROOT, 'cloudflare/cron-map.json'), 'utf8'))
const cronOnly = Object.values(cronMap)
const functions = readdirSync(join(ROOT, 'netlify/functions'))
  .filter((f) => f.endsWith('.js'))
  .map((f) => f.slice(0, -3))

// ── Unelte ───────────────────────────────────────────────────────────────────

// node:http, nu fetch(): fetch adaugă singur sec-fetch-mode și n-ar lăsa cererea
// să arate ca o navigare din browser.
// `chunks`: corp trimis pe bucăți, fără Content-Length. `headersOnly`: doar antetele,
// fără să trimită corpul anunțat. `hangUpAfter`: apelantul închide după atâtea ms.
function call(port, path, { method = 'GET', headers = {}, body, chunks, headersOnly, hangUpAfter } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path, method, headers }, (res) => {
      const parts = []
      res.on('data', (c) => parts.push(c))
      res.on('error', reject)
      res.on('end', () =>
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(parts).toString('utf8') }),
      )
      res.on('end', () => headersOnly && req.destroy())
    })
    req.setTimeout(60_000, () => req.destroy(new Error(`${method} ${path}: fără răspuns în 60 s`)))
    req.on('error', reject)
    if (hangUpAfter) {
      setTimeout(() => {
        resolve(null)
        req.destroy()
      }, hangUpAfter)
    }
    if (headersOnly) return req.flushHeaders()
    if (chunks) for (const c of chunks) req.write(c)
    req.end(body)
  })
}

async function probe(name, input = {}) {
  const res = await call(PROBE, `/__probe/${name}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(input),
  })
  return JSON.parse(res.body)
}

async function probeOk(name, input) {
  const out = await probe(name, input)
  assert.ok(out.ok, `${out.error}\n${out.stack}`)
  return out.result
}

const seen = []
const fakeSupabase = http.createServer((req, res) => {
  const parts = []
  req.on('data', (c) => parts.push(c))
  req.on('end', () => {
    const { pathname } = new URL(req.url, 'http://fake')
    seen.push({ method: req.method, path: pathname, headers: req.headers, body: Buffer.concat(parts).toString('utf8') })
    const rpc = pathname.match(/^\/rest\/v1\/rpc\/(\w+)$/)?.[1]
    let status = 200
    let payload = []
    if (rpc === 'check_rate_limit') payload = false
    else if (rpc && !rpc.startsWith('claim_')) payload = null
    else if (pathname.startsWith('/v1/payment_intents/')) payload = { id: 'pi_probe', object: 'payment_intent' }
    else if (req.method === 'POST') status = 201
    else if (String(req.headers.accept).includes('vnd.pgrst.object')) {
      status = 406
      payload = { code: 'PGRST116', message: 'zero rows' }
    }
    // Un răspuns lent al bazei: lasă timp apelantului să închidă conexiunea.
    const delay = req.method === 'POST' && seen.at(-1).body.includes('evt_lent') ? 1500 : 0
    setTimeout(() => {
      res.writeHead(status, { 'content-type': 'application/json' })
      res.end(JSON.stringify(payload))
    }, delay)
  })
})

const results = []
async function check(name, fn) {
  try {
    const note = await fn()
    results.push({ name, ok: true })
    console.log(`ok    ${name}${note ? ` — ${note}` : ''}`)
  } catch (err) {
    results.push({ name, ok: false })
    console.log(`PICĂ  ${name}\n      ${String(err?.message || err).split('\n').join('\n      ')}`)
  }
}

async function waitFor(port) {
  const deadline = Date.now() + 120_000
  for (;;) {
    try {
      return await call(port, '/health')
    } catch (err) {
      if (Date.now() > deadline) throw new Error(`Worker-ul de pe :${port} nu a pornit: ${err.message}`)
      await new Promise((r) => setTimeout(r, 500))
    }
  }
}

/** Declanșează un cron local; întoarce `{ outcome, noRetry }`. */
async function fireCron(port, expr) {
  const query = `cron=${encodeURIComponent(expr)}&format=json`
  const res = await call(port, `/cdn-cgi/local/scheduled?${query}`)
  try {
    return JSON.parse(res.body)
  } catch {
    throw new Error(`răspuns neașteptat (${res.status}): ${res.body.slice(0, 300)}`)
  }
}

const b64u = (buf) => Buffer.from(buf).toString('base64url')

/** Decriptarea RFC 8291 (aes128gcm), din partea abonatului. */
function decryptPush(body, receiver, auth) {
  const salt = body.subarray(0, 16)
  const keyLength = body[20]
  const senderKey = body.subarray(21, 21 + keyLength)
  const data = body.subarray(21 + keyLength)
  const hkdf = (ikm, s, info, length) => Buffer.from(crypto.hkdfSync('sha256', ikm, s, info, length))
  const ikm = hkdf(
    receiver.computeSecret(senderKey),
    auth,
    Buffer.concat([Buffer.from('WebPush: info\0'), receiver.getPublicKey(), senderKey]),
    32,
  )
  const key = hkdf(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16)
  const nonce = hkdf(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12)
  const decipher = crypto.createDecipheriv('aes-128-gcm', key, nonce)
  decipher.setAuthTag(data.subarray(-16))
  const plain = Buffer.concat([decipher.update(data.subarray(0, -16)), decipher.final()])
  return plain.subarray(0, plain.lastIndexOf(2)).toString('utf8')
}

/** Verifică antetul VAPID și conținutul unei notificări construite de web-push. */
function assertPush(details, { vapidPublic, receiver, auth, payload }) {
  const [, token, key] = details.headers.Authorization.match(/^vapid t=([^,]+), k=(.+)$/)
  assert.equal(key, b64u(vapidPublic))
  const [head, claims, signature] = token.split('.')
  assert.equal(JSON.parse(Buffer.from(head, 'base64url')).alg, 'ES256')
  assert.equal(JSON.parse(Buffer.from(claims, 'base64url')).aud, 'https://push.example.com')
  const publicKey = crypto.createPublicKey({
    format: 'jwk',
    key: { kty: 'EC', crv: 'P-256', x: b64u(vapidPublic.subarray(1, 33)), y: b64u(vapidPublic.subarray(33, 65)) },
  })
  assert.ok(
    crypto.verify(
      'sha256',
      Buffer.from(`${head}.${claims}`),
      { key: publicKey, dsaEncoding: 'ieee-p1363' },
      Buffer.from(signature, 'base64url'),
    ),
    'semnătura VAPID nu se verifică',
  )
  assert.equal(details.headers['Content-Encoding'], 'aes128gcm')
  assert.equal(decryptPush(Buffer.from(details.body, 'base64'), receiver, auth), payload)
}

// ── Producție: rutare, antete, porți ─────────────────────────────────────────

const PAGE_HEADERS = {
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
  'strict-transport-security': 'max-age=31536000; includeSubDomains; preload',
  'cross-origin-opener-policy': 'same-origin-allow-popups',
}

function assertPage(res) {
  assert.equal(res.status, 200)
  assert.match(res.headers['content-type'], /^text\/html/)
  assert.match(res.body, /<div id="root"/)
  for (const [name, value] of Object.entries(PAGE_HEADERS)) assert.equal(res.headers[name], value, name)
  assert.match(res.headers['content-security-policy-report-only'], /^default-src 'self';.*frame-ancestors 'none'/)
}

function assertHealth(res) {
  assert.match(res.headers['content-type'], /^application\/json/)
  const body = JSON.parse(res.body)
  assert.deepEqual(Object.keys(body).sort(), ['checks', 'status', 'ts'])
  assert.equal(typeof body.checks.db, 'string')
  return body
}

async function productionChecks() {
  await check('pagina de start: SPA + antete', async () => assertPage(await call(PROD, '/')))
  await check('link adânc, cu și fără navigare de browser', async () => {
    assertPage(await call(PROD, '/dashboard/orders'))
    assertPage(await call(PROD, '/q/un-token', { headers: { 'sec-fetch-mode': 'navigate' } }))
  })
  await check('/assets/*: cache nelimitat', async () => {
    const file = readdirSync(join(ROOT, 'dist/assets')).find((f) => f.endsWith('.js'))
    const res = await call(PROD, `/assets/${file}`)
    assert.equal(res.status, 200)
    assert.match(res.headers['content-type'], /javascript/)
    assert.equal(res.headers['cache-control'], 'public, max-age=31536000, immutable')
    assert.equal(res.headers['x-content-type-options'], 'nosniff')
  })
  await check('/assets/ inexistent (informativ)', async () => {
    const res = await call(PROD, '/assets/lipsa-00000000.js')
    return `${res.status} ${res.headers['content-type']} cache-control=${res.headers['cache-control']}`
  })
  await check('/sw.js și /manifest.json: fără cache', async () => {
    const sw = await call(PROD, '/sw.js')
    assert.equal(sw.status, 200)
    assert.equal(sw.headers['cache-control'], 'no-cache, no-store, must-revalidate')
    assert.equal(sw.headers['service-worker-allowed'], '/')
    const manifest = await call(PROD, '/manifest.json')
    assert.equal(manifest.status, 200)
    assert.equal(manifest.headers['cache-control'], 'no-cache, no-store, must-revalidate')
  })
  await check('/preturi → 301 /pricing, cu parametrii păstrați', async () => {
    for (const path of ['/preturi', '/preturi/']) {
      const res = await call(PROD, path)
      assert.equal(res.status, 301, path)
      assert.equal(res.headers.location, '/pricing', path)
    }
    const res = await call(PROD, '/preturi?utm_source=afis')
    assert.equal(res.status, 301)
    assert.equal(res.headers.location, '/pricing?utm_source=afis')
  })
  await check('/health și /health/ ajung în Worker, cu forma publică înghețată', async () => {
    for (const path of ['/health', '/health/']) {
      for (const headers of [{}, { 'sec-fetch-mode': 'navigate' }]) {
        const res = await call(PROD, path, { headers })
        // Fără chei configurate, 503 cu forma corectă e răspunsul sănătos.
        assert.equal(res.status, 503)
        assert.equal(assertHealth(res).checks.db, 'down')
        assert.equal(res.headers['x-content-type-options'], 'nosniff')
        assert.equal(res.headers['cache-control'], 'no-store')
      }
    }
    assert.equal((await call(PROD, '/health', { method: 'HEAD' })).status, 503)
  })
  await check('/sitemap.xml ajunge în Worker', async () => {
    const res = await call(PROD, '/sitemap.xml')
    assert.equal(res.status, 200)
    assert.match(res.headers['content-type'], /^application\/xml/)
    assert.match(res.body, /<urlset/)
  })
  await check('nume necunoscute → 404, niciodată pagina aplicației', async () => {
    for (const name of ['nu-exista', 'constructor', '__proto__', 'toString', 'lib', 'schema-manifest', '%68ealth', '']) {
      const res = await call(PROD, `/.netlify/functions/${name}`, { headers: { 'sec-fetch-mode': 'navigate' } })
      assert.equal(res.status, 404, name)
      assert.match(res.headers['content-type'], /^text\/plain/, name)
    }
  })
  await check('funcțiile de cron: 404 identic cu un nume necunoscut', async () => {
    for (const name of cronOnly) {
      const res = await call(PROD, `/.netlify/functions/${name}`, { method: 'POST', headers: { 'x-cron-key': 'x' } })
      assert.equal(res.status, 404, name)
      assert.equal(res.body, `Funcție necunoscută: ${name}`)
    }
  })
  await check('corp peste 6 MB → 413, cu și fără Content-Length', async () => {
    const limit = 6 * 1024 * 1024
    const path = '/.netlify/functions/stripe-webhook'
    // Corpurile trec de plafon la limită, nu cu mult: proxy-ul lui `wrangler dev`
    // pierde răspunsul dacă Worker-ul se oprește din citit cu mult înaintea
    // clientului. Că un corp uriaș nu se citește până la capăt o arată WA3.
    const declared = await call(PROD, path, { method: 'POST', headers: { 'content-length': limit + 1 }, headersOnly: true })
    assert.equal(declared.status, 413)
    const chunked = await call(PROD, path, { method: 'POST', chunks: [Buffer.alloc(limit, 97), Buffer.from('a')] })
    assert.equal(chunked.status, 413)
    // Control: exact 6 MB trece de plafon și ajunge la funcție (500: fără chei).
    const allowed = await call(PROD, path, { method: 'POST', body: Buffer.alloc(limit, 97) })
    assert.equal(allowed.status, 500)
    assert.deepEqual(JSON.parse(allowed.body), { error: 'Server config error' })
  })
  await check('cron-urile sunt oprite: fiecare expresie e un no-op', async () => {
    for (const expr of Object.keys(cronMap)) assert.equal((await fireCron(PROD, expr)).outcome, 'ok', expr)
    // Jurnalul lui wrangler ajunge pe disc cu o mică întârziere.
    const count = () => readFileSync(PROD_LOG, 'utf8').match(/oprit \(CRON_ENABLED nu e "true"\)/g)?.length ?? 0
    for (let i = 0; i < 20 && count() < cronOnly.length; i++) await new Promise((r) => setTimeout(r, 250))
    assert.equal(count(), cronOnly.length)
  })
}

// ── Proba: ce rulează cu adevărat sub workerd ────────────────────────────────

// Prima cerere a fiecărui job spre bază: dovada că expresia a ajuns la funcția ei.
const FIRST_RPC = {
  'process-email-queue': 'claim_email_batch',
  'automation-cron': 'process_lifecycle_events',
  'oblio-generator': 'bridge_oblio_get_queued',
  'send-reservation-reminders': 'claim_reservation_reminders',
  'send-health-slack-alerts': 'claim_pending_slack_alerts',
  'process-sms-queue': 'claim_sms_batch',
}

async function runtimeChecks() {
  await check('process.env e populat de platformă', async () => {
    const out = await probeOk('env')
    assert.equal(out.inRequest, 'string')
    return `la pornire: ${out.atStartup}`
  })
  for (const name of functions) {
    await check(`se încarcă: ${name}`, async () => {
      assert.equal((await probeOk('load', { name })).handler, 'function')
    })
  }
  await check('/health complet, cu supabase-js peste fetch', async () => {
    const res = await call(PROBE, '/health')
    assert.equal(assertHealth(res).checks.db, 'ok')
    assert.equal(res.status, 200)
  })
  const stripeEvent = (id) =>
    JSON.stringify(
      { id, object: 'event', type: 'probe.necunoscut', livemode: false, data: { object: { nume: 'Șaorma „mică" €😀' } } },
      null,
      2,
    )
  const signStripe = (payload) => {
    const t = Math.floor(Date.now() / 1000)
    return { t, v1: crypto.createHmac('sha256', 'whsec_probe').update(`${t}.${payload}`).digest('hex') }
  }
  const sendStripe = (signature, body, opts = {}) =>
    call(PROBE, '/.netlify/functions/stripe-webhook', {
      method: 'POST',
      ...opts,
      headers: { 'content-type': 'application/json', 'stripe-signature': signature, ...opts.headers },
      body,
    })
  await check('webhook Stripe: semnătura bună trece, cea stricată nu', async () => {
    const payload = stripeEvent('evt_probe')
    const { t, v1 } = signStripe(payload)
    const good = await sendStripe(`t=${t},v1=${v1}`, payload)
    assert.equal(good.status, 200, good.body)
    assert.equal(JSON.parse(good.body).received, true)
    const flipped = v1.replace(/^./, (c) => (c === '0' ? '1' : '0'))
    assert.equal((await sendStripe(`t=${t},v1=${flipped}`, payload)).status, 400)
    assert.equal((await sendStripe(`t=${t},v1=${v1}`, `${payload} `)).status, 400)
  })
  await check('apelantul închide după 300 ms, funcția merge până la capăt', async () => {
    const payload = stripeEvent('evt_lent')
    const { t, v1 } = signStripe(payload)
    // Baza răspunde la prima scriere după 1,5 s; ultima scriere a funcției
    // (evenimentul marcat ca procesat) vine abia după.
    const finishes = async (headers) => {
      seen.length = 0
      await sendStripe(`t=${t},v1=${v1}`, payload, { headers, hangUpAfter: 300 })
      await new Promise((r) => setTimeout(r, 4000))
      assert.ok(seen.some((r) => r.method === 'POST' && r.path === '/rest/v1/stripe_events'), 'cererea nu a pornit funcția')
      return seen.some((r) => r.method === 'PATCH' && r.path === '/rest/v1/stripe_events')
    }
    assert.equal(await finishes({}), true)
    // Control: fără `waitUntil`, aceeași cerere se oprește la mijloc.
    assert.equal(await finishes({ 'x-probe-no-wait': '1' }), false, 'proba nu distinge: și fără waitUntil funcția termină')
  })
  await check('SDK-ul Stripe pe fetch: versiunea fixată și contul conectat', async () => {
    await probeOk('stripeOutbound', { port: FAKE })
    const req = seen.find((r) => r.path === '/v1/payment_intents/pi_probe/cancel')
    assert.ok(req, 'cererea nu a ajuns la serverul fals')
    assert.equal(req.headers['stripe-version'], '2023-10-16')
    assert.equal(req.headers['stripe-account'], 'acct_probe')
    assert.equal(req.body, '')
  })
  await check('AES-256-GCM: decriptarea unui text cifrat de Node', async () => {
    const secret = 'un secret de proba, lung de peste 32 de caractere'
    const plain = 'sk-cheie-client-ăîșț'
    const iv = crypto.randomBytes(12)
    const cipher = crypto.createCipheriv('aes-256-gcm', crypto.createHash('sha256').update(secret).digest(), iv)
    const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
    const payload = ['v1', ...[iv, cipher.getAuthTag(), data].map((b) => b.toString('base64'))].join(':')
    assert.equal(await probeOk('aes', { payload, secret }), plain)
    assert.equal((await probe('aes', { payload, secret: `${secret}!` })).ok, false, 'un secret greșit nu a fost refuzat')
  })
  await check('dns.lookup(host, { all: true }): forma pe care o citește garda SSRF', async () => {
    const addrs = await probeOk('lookup', { host: 'one.one.one.one' })
    assert.ok(Array.isArray(addrs) && addrs.length > 0, JSON.stringify(addrs))
    for (const a of addrs) assert.equal(typeof a.address, 'string', JSON.stringify(addrs))
    return JSON.stringify(addrs)
  })
  await check('dns.lookup pe un host inexistent respinge (altfel garda SSRF ar trece)', async () => {
    const out = await probe('lookup', { host: 'nu-exista.invalid' })
    assert.equal(out.ok, false, `a întors ${JSON.stringify(out.result)}`)
    return out.error
  })
  await check('Intl: canarul funcțiilor + aceleași texte ca Node', async () => {
    const { canary, samples } = await probeOk('intl')
    assert.deepEqual(canary, { ok: true, mismatches: [] })
    const { intlSamples } = require('./intl-samples.cjs')
    assert.deepEqual(samples, intlSamples())
  })
  await check('web-push: JWT VAPID valid și conținut decriptabil', async () => {
    const vapid = crypto.createECDH('prime256v1')
    vapid.generateKeys()
    const receiver = crypto.createECDH('prime256v1')
    receiver.generateKeys()
    const auth = crypto.randomBytes(16)
    const payload = JSON.stringify({ title: 'Comandă nouă', body: 'Masa 4' })
    const input = {
      subscription: {
        endpoint: 'https://push.example.com/abonament',
        keys: { p256dh: b64u(receiver.getPublicKey()), auth: b64u(auth) },
      },
      payload,
      publicKey: b64u(vapid.getPublicKey()),
      privateKey: b64u(vapid.getPrivateKey()),
    }
    const expected = { vapidPublic: vapid.getPublicKey(), receiver, auth, payload }
    // Control: aceeași verificare, pe ce construiește biblioteca sub Node.
    assertPush(await require('./checks.cjs').webpush(input), expected)
    assertPush(await probeOk('webpush', input), expected)
  })
  await check('adresa clientului nu se poate falsifica prin antete', async () => {
    const res = await call(PROBE, '/.netlify/functions/recrutare-contact', {
      method: 'POST',
      headers: { 'x-forwarded-for': '6.6.6.6', 'x-nf-client-connection-ip': '6.6.6.6' },
      body: JSON.stringify({ name: 'Probă', cafe: 'Probă', phone: '0700', email: 'proba@example.com' }),
    })
    assert.equal(res.status, 429, res.body)
    const key = JSON.parse(seen.findLast((r) => r.path.endsWith('/check_rate_limit')).body).p_scope_key
    assert.notEqual(key, '6.6.6.6')
    return `cheia limitei: ${key}`
  })
  for (const [expr, name] of Object.entries(cronMap)) {
    await check(`cron "${expr}" pornește ${name}, și numai pe el`, async () => {
      seen.length = 0
      const out = await fireCron(PROBE, expr)
      assert.equal(out.outcome, 'ok', JSON.stringify(out))
      assert.equal(out.noRetry, true, 'reîncercarea automată nu e oprită')
      const called = Object.entries(FIRST_RPC).filter(([, rpc]) => seen.some((r) => r.path.endsWith(`/rpc/${rpc}`)))
      assert.deepEqual(called.map(([fn]) => fn), [name])
    })
  }
  await check('o expresie de cron necunoscută apare ca eșec', async () => {
    assert.notEqual((await fireCron(PROBE, '1 2 3 4 *')).outcome, 'ok')
  })
}

await new Promise((resolve) => fakeSupabase.listen(FAKE, '127.0.0.1', resolve))
await Promise.all([waitFor(PROD), waitFor(PROBE)])
await productionChecks()
await runtimeChecks()
fakeSupabase.close()
fakeSupabase.closeAllConnections()

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length} din ${results.length} verificări trec`)
for (const { name } of failed) console.log(`::error::workerd: ${name}`)
process.exitCode = failed.length ? 1 : 0
