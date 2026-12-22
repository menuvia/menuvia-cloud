// tests/functions/worker-cron.test.js
// Cron-urile Worker-ului: harta expresie → funcție (cloudflare/cron-map.json),
// programările din wrangler.json și `scheduled()` din cloudflare/lib/dispatch.cjs.
//
// netlify.toml rămâne sursa programărilor: îl citesc Netlify, shim-ul de VPS și
// clichetele OC*/SCH*. Harta de aici diferă într-un singur fel, deliberat: fiecare
// funcție are expresia ei, deci invocarea ei. Pe Workers, joburile dintr-o invocare
// împart plafonul de conexiuni; un POST la Oblio rămas la coadă în spatele altui
// job ar expira și ar fi marcat „POSIBIL DUPLICAT" fără să fi plecat.
//
//   WS1  aceleași funcții și aceeași frecvență ca în netlify.toml; automation-cron
//        are EXACT aceeași expresie (gate-urile lui sunt pe minutul tick-ului).
//   WS2  șase expresii distincte (și în textul JSON, unde o cheie dublă s-ar pierde
//        tăcut), doar pe câmpul de minut: cron-urile Workers sunt pe UTC.
//   WS3  wrangler.json și configurația de probă programează exact expresiile din hartă.
//   WS4  fiecare expresie pornește o singură funcție, a ei, cu evenimentul shim-ului.
//   WS5  întrerupătorul: orice în afară de șirul "true" → un rând de jurnal, nimic
//        încărcat, nicio eroare.
//   WS6  eșecurile se văd: excepție, plafon de timp, status ≥ 500, expresie
//        necunoscută → promisiune respinsă; `noRetry()` e chemat întâi.
//   WS7  canarul Intl picat oprește oblio-generator (și la pornirea manuală pe
//        HTTP), nu și restul. Dispecerul din producție folosește canarul REAL.
//   WS8  plafonul de timp al unui cron e 300 s în dispecerul din producție, și pe
//        programare, și la pornirea manuală pe HTTP: tăiat la 30 s, un lot ar rămâne
//        cu rânduri luate din coadă și neterminate.
//
// Rulează în jobul „Bridge tests" (node --test, fără dependențe).
'use strict'

const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createWorker } = require('../../cloudflare/lib/dispatch.cjs')

const ROOT = path.join(__dirname, '..', '..')
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')
const MAP_TEXT = read('cloudflare/cron-map.json')
const cronMap = JSON.parse(MAP_TEXT)

/** Aceeași citire ca `readSchedules` din deploy/server.js. */
function netlifySchedules() {
  const re = /\[functions\."([\w-]+)"\]\s*[\r\n]+\s*schedule\s*=\s*"([^"]+)"/g
  return new Map([...read('netlify.toml').matchAll(re)].map((m) => [m[1], m[2]]))
}

/** Minutele din oră la care se declanșează o expresie; aruncă pe orice altă formă. */
function firingMinutes(expr) {
  const m = expr.match(/^(\*\/\d+|\d+(?:,\d+)*) \* \* \* \*$/)
  assert.ok(m, `expresie care nu e doar pe minut: ${expr}`)
  if (m[1].startsWith('*/')) {
    const step = Number(m[1].slice(2))
    return Array.from({ length: 60 }, (_, i) => i).filter((i) => i % step === 0)
  }
  return m[1].split(',').map(Number)
}

const canaryOk = () => ({ ok: true, mismatches: [] })
const canaryBroken = () => ({
  ok: false,
  mismatches: [{ check: 'zi1', instant: 'i', expected: 'a', actual: 'b' }],
})

/** Worker peste registrul dat; întoarce și jurnalul, și funcțiile încărcate. */
function setup({ handlers = {}, ...opts } = {}) {
  const loaded = []
  const logs = []
  const registry = new Map(
    Object.values(cronMap).map((name) => [
      name,
      () => {
        loaded.push(name)
        return { handler: handlers[name] ?? (async () => ({ statusCode: 200 })) }
      },
    ]),
  )
  const worker = createWorker({
    registry,
    cronMap,
    processEnv: {},
    intlCanary: canaryOk,
    logger: { log: (m) => logs.push(m), error: (m) => logs.push(m) },
    ...opts,
  })
  return { worker, loaded, logs }
}

const ON = { CRON_ENABLED: 'true' }
const tick = (cron) => ({ cron, scheduledTime: 0, noRetry() {} })

describe('programările Worker-ului', () => {
  it('WS1: aceleași funcții și aceeași frecvență ca în netlify.toml', () => {
    const netlify = netlifySchedules()
    assert.ok(netlify.size >= 6, `parserul vede prea puține programări: ${netlify.size}`)
    assert.deepEqual(Object.values(cronMap).sort(), [...netlify.keys()].sort())
    for (const [expr, name] of Object.entries(cronMap)) {
      const ours = firingMinutes(expr)
      const theirs = firingMinutes(netlify.get(name))
      assert.equal(ours.length, theirs.length, `${name}: altă frecvență`)
      // …și la fel de rar: același pas între două tick-uri.
      const gaps = (ms) => ms.map((m, i) => (ms[(i + 1) % ms.length] - m + 60) % 60)
      assert.deepEqual(gaps(ours), gaps(theirs), `${name}: tick-uri neechidistante`)
    }
    const [automation] = Object.entries(cronMap).find(([, name]) => name === 'automation-cron')
    assert.equal(automation, netlify.get('automation-cron'))
  })

  it('WS2: o expresie per funcție, toate diferite', () => {
    const inText = [...MAP_TEXT.matchAll(/^\s*"([^"]+)":/gm)].map((m) => m[1])
    assert.equal(inText.length, new Set(inText).size, 'expresie repetată în cron-map.json')
    assert.equal(inText.length, Object.keys(cronMap).length)
    assert.equal(new Set(Object.values(cronMap)).size, inText.length, 'aceeași funcție pe două expresii')
    // oblio-generator nu pornește în același minut cu vreun job care ar putea
    // întârzia baza de date sub el: are minutele lui.
    const minutesOf = (name) => firingMinutes(Object.entries(cronMap).find(([, n]) => n === name)[0])
    const others = Object.values(cronMap).filter((n) => n !== 'oblio-generator').flatMap(minutesOf)
    assert.deepEqual(minutesOf('oblio-generator').filter((m) => others.includes(m)), [])
  })

  it('WS3: wrangler.json și proba programează exact expresiile din hartă', () => {
    for (const file of ['cloudflare/wrangler.json', 'cloudflare/probe/wrangler.json']) {
      const { crons } = JSON.parse(read(file)).triggers
      assert.deepEqual([...crons].sort(), Object.keys(cronMap).sort(), file)
    }
  })
})

describe('scheduled()', () => {
  it('WS4: fiecare expresie pornește doar funcția ei', async () => {
    for (const [expr, name] of Object.entries(cronMap)) {
      const events = []
      const { worker, loaded } = setup({
        handlers: { [name]: async (event) => (events.push(event), { statusCode: 200 }) },
      })
      const waited = []
      await worker.scheduled(tick(expr), ON, { waitUntil: (p) => waited.push(p) })
      assert.deepEqual(loaded, [name], expr)
      assert.equal(waited.length, 1)
      assert.deepEqual(events, [
        {
          httpMethod: 'POST',
          headers: {},
          body: '{"next_run":null}',
          queryStringParameters: {},
          path: `/.netlify/functions/${name}`,
          isBase64Encoded: false,
        },
      ])
    }
  })

  it('WS5: oprit → un rând de jurnal, fără să încarce nimic', async () => {
    for (const value of ['false', undefined, '', 'TRUE', '1', 'true ', true]) {
      const { worker, loaded, logs } = setup()
      await worker.scheduled(tick('*/15 * * * *'), { CRON_ENABLED: value }, {})
      assert.deepEqual(loaded, [], String(value))
      assert.equal(logs.length, 1)
      assert.match(logs[0], /oprit/)
    }
  })

  it('WS6: orice eșec respinge, după noRetry()', async () => {
    const expr = '*/5 * * * *'
    const name = cronMap[expr]
    const cases = {
      excepție: async () => {
        throw new Error('bum')
      },
      'status 500': async () => ({ statusCode: 500 }),
      'status 503 ca șir': async () => ({ statusCode: '503' }),
      agățat: () => new Promise(() => {}),
    }
    for (const [label, handler] of Object.entries(cases)) {
      const { worker, logs } = setup({ handlers: { [name]: handler }, cronTimeoutMs: 10 })
      const order = []
      const controller = { cron: expr, noRetry: () => order.push('noRetry') }
      await assert.rejects(() => worker.scheduled(controller, ON, {}), label)
      assert.deepEqual(order, ['noRetry'], label)
      assert.match(logs.at(-1), new RegExp(name), label)
    }
    const { worker } = setup()
    await assert.rejects(() => worker.scheduled(tick('1 2 3 4 *'), ON, {}), /cron necunoscut/)
    await assert.rejects(() => worker.scheduled(tick('constructor'), ON, {}), /cron necunoscut/)
    // Un 4xx al funcției nu e un eșec al tick-ului, iar lipsa lui noRetry() e tolerată.
    const calm = setup({ handlers: { [name]: async () => ({ statusCode: 404 }) } })
    await calm.worker.scheduled({ cron: expr }, ON, {})
  })

  it('WS7: canarul Intl picat oprește doar oblio-generator', async () => {
    for (const [expr, name] of Object.entries(cronMap)) {
      const { worker, loaded } = setup({ intlCanary: canaryBroken })
      const run = worker.scheduled(tick(expr), ON, {})
      if (name === 'oblio-generator') {
        await assert.rejects(run, /canarul Intl/)
        assert.deepEqual(loaded, [])
      } else {
        await run
        assert.deepEqual(loaded, [name])
      }
    }
    const { worker, loaded } = setup({ intlCanary: canaryBroken })
    const res = await worker.fetch(
      new Request('https://x.test/.netlify/functions/oblio-generator', { method: 'POST', headers: { 'x-cron-key': 'k' } }),
      { CRON_TRIGGER_KEY: 'k' },
    )
    assert.equal(res.status, 500)
    assert.deepEqual(loaded, [])
  })

  it('WS7: fără canar dat din test, dispecerul îl cheamă pe cel real', async () => {
    const file = require.resolve('../../netlify/functions/lib/intlCanary.js')
    const real = require(file)
    const { exports } = require.cache[file]
    try {
      const expr = Object.keys(cronMap).find((e) => cronMap[e] === 'oblio-generator')
      const healthy = setup({ intlCanary: undefined })
      await healthy.worker.scheduled(tick(expr), ON, {})
      assert.deepEqual(healthy.loaded, ['oblio-generator'])

      require.cache[file].exports = { ...real, intlCanary: canaryBroken }
      const { worker, loaded } = setup({ intlCanary: undefined })
      await assert.rejects(worker.scheduled(tick(expr), ON, {}), /canarul Intl/)
      assert.deepEqual(loaded, [])
    } finally {
      require.cache[file].exports = exports
    }
  })

  it('WS8: 300 s, pe programare și la pornirea manuală', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] })
    const settle = () => new Promise((resolve) => setImmediate(resolve))
    const hang = () => new Promise(() => {})
    for (const [expr, name] of Object.entries(cronMap)) {
      // Fără `cronTimeoutMs`: exact ce primește index.mjs.
      const { worker } = setup({ handlers: { [name]: hang } })
      const seen = {}
      worker.scheduled(tick(expr), ON, {}).then(
        () => (seen.cron = 'reușit'),
        (err) => (seen.cron = err.message),
      )
      worker
        .fetch(
          new Request(`https://x.test/.netlify/functions/${name}`, { method: 'POST', headers: { 'x-cron-key': 'k' } }),
          { CRON_TRIGGER_KEY: 'k' },
        )
        .then((res) => (seen.http = res.status))
      await settle()
      t.mock.timers.tick(299_999)
      await settle()
      assert.deepEqual(seen, {}, `${name}: întrerupt înainte de 300 s`)
      t.mock.timers.tick(1)
      await settle()
      assert.deepEqual(seen, { cron: 'invocare peste 300000 ms', http: 504 }, name)
    }
  })
})
