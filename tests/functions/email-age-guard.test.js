// tests/functions/email-age-guard.test.js
// Un planificator oprit care revine nu trimite emailuri vechi de luni.
//
// De ce există: coada se umple și cu worker-ul oprit, iar claim_email_batch ia
// toate rândurile scadente. Fără gardă, primul tick după revenire ar fi trimis
// „Rezervare nouă" pentru seri trecute, „Ieri: …" pentru zile din vară și
// „Trial-ul se termină în 3 zile" după ce s-a terminat. SMS-ul avea deja o
// asemenea gardă (`expiryReason`), emailul nu.
//
//   AG1  fiecare șablon e așezat în EXACT una dintre cele două tabele din
//        lib/emailExpiry.js (expiră / nu expiră niciodată), cu motiv.
//        [PICĂ: un tip nou fără decizie]
//   AG2  limita fiecărui tip cu vârstă: la limită pleacă, imediat peste nu.
//        [PICĂ: orice cifră schimbată; `created_at` în loc de `scheduled_for`]
//   AG3  tipurile legate de un moment (ora rezervării, sfârșitul trialului):
//        contează momentul, nu vârsta în coadă; grația de 2 ore a localului.
//        [PICĂ: graniță doar pe vârstă; grația scoasă; `ends_at` citit ca ms]
//   AG4  prin handler: proaspătul pleacă, vechiul sensibil la timp se închide
//        `cancelled` cu motiv (rândul NU se șterge, dedup_key și contorul de
//        încercări neatinse), vechiul care nu depinde de timp pleacă.
//        [PICĂ pe worker-ul vechi: toate cinci pleacă la Resend]
//   AG5  retrimiterea cerută de fondator (admin_retry_email mută scheduled_for
//        pe acum) pleacă, oricât de vechi e rândul. [PICĂ: vârstă pe created_at]
//        Excepție: rezervarea trecută și trialul încheiat se închid și la
//        retrimitere. [PICĂ: momentul ignorat pe un rând retrimis]
//   AG6  închiderea care eșuează în DB nu trimite emailul și se numără la
//        `failed`. [PICĂ: eroarea UPDATE-ului ignorată]
//
// Rulează în jobul „Bridge tests" (vitest nu vede tests/functions).
'use strict'

const { describe, it, beforeEach, afterEach, mock } = require('node:test')
const assert = require('node:assert/strict')
const { state, resetMocks, loadFunction } = require('./helpers/mocks')
const { EMAIL_EXPIRY, EMAIL_NEVER_EXPIRES, emailExpiryReason } = require('../../netlify/functions/lib/emailExpiry')

const REL = 'netlify/functions/process-email-queue.js'
const NOW = Date.parse('2026-12-22T10:00:00Z')
const HOUR = 60 * 60_000
const DAY = 24 * HOUR
const iso = (ms) => new Date(ms).toISOString()

// ── AG1 ──────────────────────────────────────────────────────────────────────
describe('AG1: fiecare tip de email are o decizie de expirare', () => {
  it('TEMPLATES = expiră ∪ nu expiră, fără suprapuneri și fără chei moarte', () => {
    const { TEMPLATES } = loadFunction(REL)
    const expiring = Object.keys(EMAIL_EXPIRY)
    const never = Object.keys(EMAIL_NEVER_EXPIRES)
    assert.deepEqual(expiring.filter((k) => never.includes(k)), [], 'tip în ambele tabele')
    assert.deepEqual([...expiring, ...never].sort(), Object.keys(TEMPLATES).sort())
  })

  it('fiecare regulă are motiv și cel puțin o limită; fiecare scutire are motiv', () => {
    for (const [kind, rule] of Object.entries(EMAIL_EXPIRY)) {
      assert.ok(rule.reason && rule.reason.length > 10, kind)
      assert.ok(rule.momentKey || rule.maxAgeMs > 0, `${kind}: regulă fără limită`)
    }
    for (const [kind, why] of Object.entries(EMAIL_NEVER_EXPIRES)) assert.ok(why.length > 10, kind)
  })

  it('banii, deconturile și alertele fondatorului nu expiră', () => {
    for (const kind of [
      'subscription_cancelled', 'invoice_ready', 'founder_alert',
      'affiliate_payout_statement', 'affiliate_payout_sent', 'affiliate_payout_blocked',
    ]) {
      assert.ok(kind in EMAIL_NEVER_EXPIRES, kind)
      assert.equal(emailExpiryReason({ template_kind: kind, scheduled_for: iso(NOW - 900 * DAY) }, NOW), null, kind)
    }
  })
})

// ── AG2 / AG3 ────────────────────────────────────────────────────────────────
describe('AG2/AG3: limitele', () => {
  // Cifrele, scrise încă o dată: o limită schimbată trebuie să fie o decizie.
  const MAX_AGE = {
    trial_ending_3d: 3 * DAY,
    trial_ending_1d: DAY,
    payment_failed: 7 * DAY,
    payment_recovered: 30 * DAY,
    daily_report: DAY,
    weekly_report: 7 * DAY,
    founder_weekly_digest: 7 * DAY,
    win_back_7d: 7 * DAY,
    win_back_30d: 7 * DAY,
    agent_client_at_risk: 7 * DAY,
    welcome: 30 * DAY,
    milestone_first_month: 30 * DAY,
    milestone_100_orders: 30 * DAY,
  }

  it('AG2: la limită pleacă, imediat peste se închide; vârsta e de la scheduled_for', () => {
    const withAge = Object.keys(EMAIL_EXPIRY).filter((k) => EMAIL_EXPIRY[k].maxAgeMs)
    assert.deepEqual(withAge.sort(), Object.keys(MAX_AGE).sort())
    for (const [kind, limit] of Object.entries(MAX_AGE)) {
      const row = (age, extra) => ({ template_kind: kind, template_data: {}, scheduled_for: iso(NOW - age), ...extra })
      assert.equal(emailExpiryReason(row(limit), NOW), null, `${kind} la limită`)
      const reason = emailExpiryReason(row(limit + 1000), NOW)
      assert.ok(reason && reason.startsWith(EMAIL_EXPIRY[kind].reason), `${kind}: ${reason}`)
      // Creat demult, dar programat (sau retrimis) acum: nu e vechi.
      assert.equal(emailExpiryReason(row(0, { created_at: iso(NOW - 400 * DAY) }), NOW), null, kind)
    }
  })

  it('AG2: fără scheduled_for se folosește created_at; fără nicio dată citibilă, pleacă', () => {
    const old = { template_kind: 'daily_report', created_at: iso(NOW - 90 * DAY) }
    assert.match(emailExpiryReason(old, NOW), /în coadă de peste 1 zi\)$/)
    assert.equal(emailExpiryReason({ template_kind: 'daily_report' }, NOW), null)
    assert.equal(emailExpiryReason({ template_kind: 'daily_report', scheduled_for: 'x' }, NOW), null)
    assert.equal(emailExpiryReason({ template_kind: 'toString', scheduled_for: iso(0) }, NOW), null)
  })

  it('AG3: rezervările se judecă după ora lor, nu după vârsta în coadă', () => {
    const row = (kind, startsAt) => ({
      template_kind: kind,
      template_data: { starts_at: startsAt },
      scheduled_for: iso(NOW - 60 * DAY),
    })
    for (const kind of ['reservation_reminder', 'reservation_created', 'reservation_cancelled']) {
      assert.equal(emailExpiryReason(row(kind, iso(NOW + HOUR)), NOW), null, `${kind}: rezervare viitoare`)
      assert.equal(emailExpiryReason(row(kind, iso(NOW - 3 * HOUR)), NOW), 'ora rezervării a trecut', kind)
      // Fără oră citibilă: spre trimitere, ca la SMS.
      assert.equal(emailExpiryReason(row(kind, undefined), NOW), null, kind)
      assert.equal(emailExpiryReason({ template_kind: kind, template_data: null }, NOW), null, kind)
    }
    // Masă rezervată pe loc: ora trece înaintea tick-ului cozii. Localul trebuie
    // să afle; oaspetele nu mai are nevoie de reminder.
    const justPassed = iso(NOW - 10 * 60_000)
    assert.equal(emailExpiryReason(row('reservation_created', justPassed), NOW), null)
    assert.equal(emailExpiryReason(row('reservation_cancelled', justPassed), NOW), null)
    assert.equal(emailExpiryReason(row('reservation_reminder', justPassed), NOW), 'ora rezervării a trecut')
  })

  it('AG3: trialul se judecă după `ends_at` (secunde Unix, ca în stripe-webhook)', () => {
    for (const kind of ['trial_ending_3d', 'trial_ending_1d']) {
      const row = (endsAtMs) => ({
        template_kind: kind,
        template_data: { ends_at: Math.floor(endsAtMs / 1000) },
        scheduled_for: iso(NOW - 10 * DAY),
      })
      assert.equal(emailExpiryReason(row(NOW + DAY), NOW), null, `${kind}: trialul curge încă`)
      assert.equal(emailExpiryReason(row(NOW - HOUR), NOW), 'perioada de probă s-a încheiat', kind)
    }
  })
})

// ── AG4–AG6: prin handler ────────────────────────────────────────────────────
describe('AG4–AG6: prin handler', () => {
  const ENV = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'RESEND_API_KEY']
  let saved
  let savedConsole
  let savedFetch
  let resend
  let queueOps
  let warnings
  let updateError

  beforeEach(() => {
    resetMocks()
    mock.timers.enable({ apis: ['Date'], now: NOW })
    saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]))
    Object.assign(process.env, {
      SUPABASE_URL: 'https://sb.example',
      SUPABASE_SERVICE_ROLE_KEY: 'service',
      RESEND_API_KEY: 're_test',
    })
    savedConsole = { warn: console.warn, error: console.error }
    warnings = []
    console.warn = (...a) => warnings.push(a.join(' '))
    console.error = (...a) => warnings.push(a.join(' '))
    savedFetch = global.fetch
    resend = []
    global.fetch = async (url, init) => {
      resend.push(JSON.parse(init.body).to[0])
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ id: 'em' }), text: async () => '' }
    }
    queueOps = []
    updateError = null
    state.fromHandlers.email_queue = (ops) => {
      queueOps.push(ops)
      return { data: null, error: updateError }
    }
  })
  afterEach(() => {
    mock.timers.reset()
    Object.assign(console, savedConsole)
    global.fetch = savedFetch
    for (const k of ENV) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  })

  async function run(rows) {
    state.rpcHandlers.claim_email_batch = () => ({
      data: rows.map((r) => ({
        status: 'sending',
        recipient_email: `${r.id}@x.test`,
        template_data: {},
        failed_attempts: 0,
        dedup_key: `k:${r.id}`,
        created_at: r.scheduled_for,
        ...r,
      })),
      error: null,
    })
    const res = await loadFunction(REL).handler({})
    assert.equal(res.statusCode, 200, res.body)
    return JSON.parse(res.body)
  }
  const updatesOf = (id) =>
    queueOps
      .filter((ops) => ops.some((o) => o.m === 'eq' && o.args[0] === 'id' && o.args[1] === id))
      .map((ops) => ops.find((o) => o.m === 'update').args[0])

  it('AG4: coada de după o pană de luni — vechiul sensibil la timp se închide, restul pleacă', async () => {
    const months = iso(NOW - 120 * DAY)
    const body = await run([
      { id: 'raport-vechi', template_kind: 'daily_report', scheduled_for: months },
      {
        id: 'rezervare-veche',
        template_kind: 'reservation_created',
        scheduled_for: months,
        template_data: { starts_at: iso(NOW - 119 * DAY) },
      },
      { id: 'raport-proaspat', template_kind: 'daily_report', scheduled_for: iso(NOW - 5 * 60_000) },
      { id: 'anulare-veche', template_kind: 'subscription_cancelled', scheduled_for: months },
      { id: 'alerta-veche', template_kind: 'founder_alert', scheduled_for: months },
    ])
    assert.deepEqual(resend, ['raport-proaspat@x.test', 'anulare-veche@x.test', 'alerta-veche@x.test'])
    assert.deepEqual(body, { processed: 5, sent: 3, failed: 0, authFailures: 0, released: 0, expired: 2 })

    const reasons = {
      'raport-vechi': 'Expirat înainte de trimitere: a apărut raportul zilei următoare (în coadă de peste 1 zi)',
      'rezervare-veche': 'Expirat înainte de trimitere: ora rezervării a trecut',
    }
    for (const [id, last_error] of Object.entries(reasons)) {
      // Exact aceste trei câmpuri: fără failed_attempts, scheduled_for, dedup_key.
      assert.deepEqual(updatesOf(id), [{ status: 'cancelled', claimed_at: null, last_error }])
      assert.ok(warnings.some((w) => w.includes(id) && w.includes('expirat')), `fără log pentru ${id}`)
    }
    for (const id of ['raport-proaspat', 'anulare-veche', 'alerta-veche']) {
      assert.deepEqual(updatesOf(id).map((u) => u.status), ['sent'])
    }
    assert.ok(!queueOps.some((ops) => ops.some((o) => o.m === 'delete')), 'rândul nu se șterge (dedup_key)')
    // Logul nu poartă adresa destinatarului.
    assert.ok(!warnings.some((w) => w.includes('@x.test')))
  })

  it('AG5: retrimiterea cerută de fondator pleacă, oricât de vechi e rândul', async () => {
    const body = await run([
      { id: 'retry', template_kind: 'daily_report', created_at: iso(NOW - 120 * DAY), scheduled_for: iso(NOW - 60_000) },
    ])
    assert.deepEqual(resend, ['retry@x.test'])
    assert.equal(body.expired, 0)
  })

  it('AG5: retrimiterea nu învie o rezervare trecută sau un trial încheiat', async () => {
    const retried = { created_at: iso(NOW - 120 * DAY), scheduled_for: iso(NOW - 60_000) }
    const past = NOW - 100 * DAY
    const body = await run([
      { id: 'rez', template_kind: 'reservation_created', template_data: { starts_at: iso(past) }, ...retried },
      { id: 'trial', template_kind: 'trial_ending_3d', template_data: { ends_at: Math.floor(past / 1000) }, ...retried },
    ])
    assert.deepEqual(resend, [])
    assert.equal(body.expired, 2)
    assert.deepEqual(updatesOf('rez').map((u) => u.last_error), ['Expirat înainte de trimitere: ora rezervării a trecut'])
    assert.deepEqual(updatesOf('trial').map((u) => u.last_error), ['Expirat înainte de trimitere: perioada de probă s-a încheiat'])
  })

  it('AG6: închiderea eșuată în DB → emailul NU pleacă, se numără la failed', async () => {
    updateError = { message: 'conn reset' }
    const body = await run([{ id: 'vechi', template_kind: 'weekly_report', scheduled_for: iso(NOW - 60 * DAY) }])
    assert.deepEqual(resend, [])
    assert.deepEqual(body, { processed: 1, sent: 0, failed: 1, authFailures: 0, released: 0, expired: 0 })
    assert.ok(warnings.some((w) => w.includes('închiderea a eșuat: conn reset')))
  })
})
