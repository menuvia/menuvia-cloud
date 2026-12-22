// tests/web-push-contract/contract.test.js
// Contractul cu pachetul REAL `web-push` (din node_modules-ul de la rădăcină,
// instalat de `npm ci`), fără rețea. tests/functions/ înlocuiește modulul cu un
// fake, deci trece identic pe orice versiune — e ORB la un bump. Cazul care a
// cerut suita: web-push 4.0.0 (Dependabot #408) a trecut pe ESM-only
// („type": „module"), iar netlify/functions/send-push.js îl încarcă din
// CommonJS cu `require('web-push')`. Pe Netlify esbuild leagă modulul în
// bundle; pe VPS (deploy/server.js rulează funcțiile NESCHIMBATE) Node 22 îl
// încarcă prin require(esm). Ambele merg DOAR dacă exporturile cu nume pe care
// le folosim există și se pot apela din obiectul modulului.
//
//   WPC1  send-push.js se încarcă din CommonJS cu modulul real și își expune
//         handler-ul. [PICĂ: un Node fără require(esm) — ERR_REQUIRE_ESM —
//         sau un pachet fără exporturile cu nume]
//   WPC2  clichet de descoperire: setul de apeluri `webpush.<x>(` din
//         send-push.js e înghețat și fiecare e o funcție pe modulul real.
//         [PICĂ: un apel nou nedeclarat aici; o funcție scoasă din pachet]
//   WPC3  setVapidDetails cu subiectul construit EXACT ca în send-push.js
//         (`mailto:${VAPID_EMAIL || NOREPLY_EMAIL}`) și chei generate de
//         pachet — v4 validează subiectul cu `new URL` și cere https:/mailto:.
//         Control: un subiect fără schemă e refuzat (validarea chiar rulează).
//         [PICĂ: forma subiectului din send-push.js schimbată într-una pe care
//         pachetul o respinge — notificările ar muri la PRIMA comandă]
//   WPC4  generateRequestDetails: antetul VAPID (`vapid t=<jwt>, k=<cheia
//         publică>`) cu aud = originea endpoint-ului și sub = subiectul,
//         aes128gcm, corp criptat — dovada că detaliile setate ajung în cerere.
//   WPC5  sendNotification: 201 → rezolvă cu statusCode; 410/404 → respinge
//         cu `statusCode` pe eroare (send-push.js șterge abonamentul expirat
//         citind FIX acest câmp). Transport fals: `https.request` interceptat
//         la apel (pachetul îl citește per cerere, în ambele versiuni).
//         [PICĂ: eroarea fără `statusCode` — abonamentele moarte n-ar mai fi
//         șterse niciodată]

'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
const https = require('node:https')
const { EventEmitter } = require('node:events')

const ROOT = path.resolve(__dirname, '..', '..')
const SEND_PUSH = path.join(ROOT, 'netlify', 'functions', 'send-push.js')
const SEND_PUSH_SRC = fs.readFileSync(SEND_PUSH, 'utf8')

const webpush = require('web-push')
const { NOREPLY_EMAIL } = require(path.join(ROOT, 'netlify', 'functions', 'lib', 'appUrl.js'))

const ENDPOINT = 'https://updates.push.services.mozilla.com/wpush/v2/contract-test'

function subscription() {
  const ecdh = crypto.createECDH('prime256v1')
  ecdh.generateKeys()
  return {
    endpoint: ENDPOINT,
    keys: {
      p256dh: ecdh.getPublicKey().toString('base64url'),
      auth: crypto.randomBytes(16).toString('base64url'),
    },
  }
}

function freshVapid() {
  const keys = webpush.generateVAPIDKeys()
  const subject = `mailto:${NOREPLY_EMAIL}`
  webpush.setVapidDetails(subject, keys.publicKey, keys.privateKey)
  return { keys, subject }
}

// Transport fals: înregistrează cererea și răspunde cu `status`. Restaurează
// https.request la final, indiferent de rezultat.
async function withFakeHttps(status, fn) {
  const original = https.request
  const calls = []
  https.request = function fakeRequest(opts, onResponse) {
    const req = new EventEmitter()
    const chunks = []
    req.setTimeout = () => req
    req.destroy = () => {}
    req.write = (c) => {
      if (c) chunks.push(Buffer.from(c))
    }
    req.end = () => {
      calls.push({ opts, body: Buffer.concat(chunks) })
      setImmediate(() => {
        const res = new EventEmitter()
        res.statusCode = status
        res.headers = {}
        onResponse(res)
        res.emit('data', '')
        res.emit('end')
      })
    }
    return req
  }
  try {
    return await fn(calls)
  } finally {
    https.request = original
  }
}

test('WPC1 send-push.js se încarcă din CommonJS cu web-push real', () => {
  const mod = require(SEND_PUSH)
  assert.equal(typeof mod.handler, 'function')
  assert.equal(typeof webpush.setVapidDetails, 'function')
  assert.equal(typeof webpush.sendNotification, 'function')
})

test('WPC2 apelurile webpush.<x>( din send-push.js există pe pachetul real (set înghețat)', () => {
  const used = [...new Set([...SEND_PUSH_SRC.matchAll(/\bwebpush\.(\w+)\s*\(/g)].map((m) => m[1]))].sort()
  // Un apel nou cere o verificare nouă AICI (formă, argumente, erori) — nu doar
  // existența funcției.
  assert.deepEqual(used, ['sendNotification', 'setVapidDetails'])
  for (const name of used) assert.equal(typeof webpush[name], 'function', `webpush.${name}`)
})

test('WPC3 setVapidDetails acceptă subiectul construit ca în send-push.js; control: fără schemă e refuzat', () => {
  // Forma din send-push.js, citită din sursă: dacă se schimbă, testul se
  // actualizează conștient, nu tăcut.
  assert.ok(
    SEND_PUSH_SRC.includes('`mailto:${VAPID_EMAIL || NOREPLY_EMAIL}`'),
    'send-push.js nu mai construiește subiectul VAPID ca `mailto:${VAPID_EMAIL || NOREPLY_EMAIL}`',
  )
  const keys = webpush.generateVAPIDKeys()
  assert.match(keys.publicKey, /^[A-Za-z0-9_-]+$/)
  assert.match(keys.privateKey, /^[A-Za-z0-9_-]+$/)
  for (const subject of [`mailto:${NOREPLY_EMAIL}`, 'mailto:contact@menuvia.ro']) {
    assert.doesNotThrow(() => webpush.setVapidDetails(subject, keys.publicKey, keys.privateKey), subject)
  }
  assert.throws(() => webpush.setVapidDetails(NOREPLY_EMAIL, keys.publicKey, keys.privateKey))
})

test('WPC4 generateRequestDetails: antet VAPID cu aud/sub corecte, aes128gcm, corp criptat', () => {
  const { keys, subject } = freshVapid()
  const d = webpush.generateRequestDetails(subscription(), JSON.stringify({ title: 'x' }))
  assert.equal(d.method, 'POST')
  assert.equal(d.endpoint, ENDPOINT)
  assert.equal(d.headers['Content-Encoding'], 'aes128gcm')
  assert.ok(Buffer.isBuffer(d.body) && d.body.length > 0)
  const m = /^vapid t=([^,]+), k=(.+)$/.exec(String(d.headers.Authorization))
  assert.ok(m, `antet Authorization neașteptat: ${d.headers.Authorization}`)
  assert.equal(m[2], keys.publicKey)
  const claims = JSON.parse(Buffer.from(m[1].split('.')[1], 'base64url').toString('utf8'))
  assert.equal(claims.aud, new URL(ENDPOINT).origin)
  assert.equal(claims.sub, subject)
  assert.ok(claims.exp > Math.floor(Date.now() / 1000))
})

test('WPC5 sendNotification: 201 rezolvă; 410 și 404 resping cu statusCode', async () => {
  freshVapid()
  const sub = subscription()
  await withFakeHttps(201, async (calls) => {
    const r = await webpush.sendNotification(sub, 'x')
    assert.equal(r.statusCode, 201)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].opts.method, 'POST')
    assert.equal(calls[0].opts.hostname, new URL(ENDPOINT).hostname)
    assert.match(String(calls[0].opts.headers.Authorization), /^vapid t=/)
    assert.ok(calls[0].body.length > 0)
  })
  for (const status of [410, 404]) {
    await withFakeHttps(status, async () => {
      await assert.rejects(webpush.sendNotification(sub, 'x'), (err) => err.statusCode === status)
    })
  }
})
