// tests/functions/intl-canary.test.js
// Cron-ul nu are voie să ghicească ora când `Intl` dă alt text decât pe Node 22.
//
// De ce există: automation-cron citea ora și ziua săptămânii dintr-un format
// `ro-RO` cu ceasul implicit al limbii. Pe un runtime fără datele de română,
// `Intl` cade TĂCUT pe en-US: ceas de 12 ore („03 PM" → 3) și „Fri" în loc de
// „vin.". Fereastra ștergerilor GDPR s-ar deschide și la 15:30, raportul zilnic
// ar pleca și seara, iar cel săptămânal niciodată. Suita rulează pe Node 22,
// unde nimic din toate astea nu se vede, deci runtime-urile stricate se
// SIMULEAZĂ (Intl.DateTimeFormat înlocuit).
//
//   IC1  canarul e verde pe Node-ul de aici și nu depinde de datele de română.
//   IC2  fiecare defect simulat îl înroșește: limbă greșită, ceas de 12 ore,
//        miezul nopții „24", fus ignorat, altă dată de schimbare a orei, sv-SE
//        lipsă (în oricare dintre cele două forme), Intl care aruncă (fără ca
//        vreo excepție să scape).
//        [PICĂ: CLOCK_CASES sau DAY_CASES golite; rândurile de schimbare a orei
//         scoase; oricare set din DAY_OPTION_SETS scos; `safely` scos]
//   IC3  ora, ziua și ziua săptămânii pe o tabelă de instante (miezul nopții,
//        ambele schimbări de oră, schimbarea anului), valori scrise de mână.
//   IC4  fiecare tick de 15 minute din 2026 dă EXACT ce dădea vechea formulă.
//        [PICĂ: `hourCycle` h12 sau h24; ziua săptămânii calculată pe UTC]
//   IC5  gate-urile din automation-cron, prin handler: aceleași ore ca înainte,
//        atât pe un runtime sănătos, cât și pe unul fără română.
//        [PICĂ pe codul vechi, runtime fără română: ștergerile GDPR rulează la
//         15:35, raportul zilnic la 20:05, cel săptămânal niciodată, iar
//         batch-ul de comisioane și la 17:45. PICĂ: fereastra `day <= 2 &&
//         hour < 6` lărgită pe oră sau pe zi]
//   IC6  canar roșu → 500 `intl_canary_failed`, log clar și NICIUN apel la baza
//        de date. [PICĂ: verificarea canarului scoasă din handler]
//
// Rulează în jobul „Bridge tests" (vitest nu vede tests/functions).
'use strict'

const { describe, it, beforeEach, afterEach, mock } = require('node:test')
const assert = require('node:assert/strict')
const { state, resetMocks, loadFunction, rpcCallsFor } = require('./helpers/mocks')
const { intlCanary } = require('../../netlify/functions/lib/intlCanary')
const { bucharestClock, FRIDAY, RO_WEEKDAYS_SHORT } = require('../../netlify/functions/lib/bucharestClock')

const CRON = 'netlify/functions/automation-cron.js'
const RealDTF = Intl.DateTimeFormat

// Un runtime cu alt `Intl`: limba și opțiunile trec printr-o deformare înainte
// de formatorul real, cum ar face un build ICU redus.
function runtime({ locale = (l) => l, options = (o) => o }) {
  return function DateTimeFormat(l, o) {
    return new RealDTF(locale(l, { ...o }), options({ ...o }))
  }
}
const without = (key) => (o) => {
  delete o[key]
  return o
}
const NO_ROMANIAN = runtime({ locale: (l) => (/^ro\b/.test(l) ? 'en-US' : l) })
const BROKEN = {
  'orice limbă cade pe en-US': runtime({ locale: () => 'en-US' }),
  'ceas de 12 ore (hourCycle ignorat)': runtime({ options: without('hourCycle') }),
  'miezul nopții ca „24"': runtime({ options: (o) => (o.hourCycle ? { ...o, hourCycle: 'h24' } : o) }),
  'fusul ignorat (UTC)': runtime({ options: (o) => ({ ...o, timeZone: 'UTC' }) }),
  // Beirutul are aceleași +2/+3 ca Bucureștiul, dar schimbă ora la alt moment al
  // zilei: se vede DOAR pe rândurile de schimbare a orei.
  'altă dată de schimbare a orei': runtime({ options: (o) => ({ ...o, timeZone: 'Asia/Beirut' }) }),
  'sv-SE lipsă': runtime({ locale: (l) => (/^sv\b/.test(l) ? 'en-US' : l) }),
  // Câte un defect pentru fiecare set de opțiuni al zilei (cel cu câmpuri
  // explicite și cel doar cu fusul, din oblio-generator).
  'sv-SE greșit cu câmpuri explicite': runtime({ locale: (l, o) => (/^sv\b/.test(l) && o.year ? 'en-US' : l) }),
  'sv-SE greșit doar cu fusul': runtime({ locale: (l, o) => (/^sv\b/.test(l) && !o.year ? 'en-US' : l) }),
  'Intl aruncă': function DateTimeFormat() {
    throw new RangeError('Invalid time zone specified: Europe/Bucharest')
  },
}

// ── IC1 / IC2 ────────────────────────────────────────────────────────────────
describe('intlCanary', () => {
  it('IC1: verde pe runtime-ul de aici și pe unul fără datele de română', () => {
    assert.deepEqual(intlCanary(), { ok: true, mismatches: [] })
    assert.deepEqual(intlCanary({ DateTimeFormat: NO_ROMANIAN }), { ok: true, mismatches: [] })
  })

  for (const [name, DateTimeFormat] of Object.entries(BROKEN)) {
    it(`IC2: ${name} → roșu, cu nepotrivirile numite`, () => {
      const r = intlCanary({ DateTimeFormat })
      assert.equal(r.ok, false)
      assert.ok(r.mismatches.length > 0)
      for (const m of r.mismatches) {
        assert.deepEqual(Object.keys(m).sort(), ['actual', 'check', 'expected', 'instant'])
        assert.notEqual(m.actual, m.expected)
      }
    })
  }
})

// ── IC3 / IC4 ────────────────────────────────────────────────────────────────
// Vechea formulă din automation-cron.js, copiată ca oracol.
function legacyClock(fmt, date) {
  const t = fmt.formatToParts(date).reduce((a, p) => ({ ...a, [p.type]: p.value }), {})
  return {
    year: t.year,
    month: t.month,
    day: parseInt(t.day, 10),
    hour: parseInt(t.hour, 10),
    minute: parseInt(t.minute, 10),
    time: `${t.hour}:${t.minute}`,
    label: t.weekday,
    friday: t.weekday.startsWith('vin'),
  }
}

describe('bucharestClock', () => {
  it('IC3: tabela de instante (miezul nopții, schimbarea orei, schimbarea anului)', () => {
    // [instant, an, lună, zi, oră, minut, ziua săptămânii (0 = duminică)]
    const TABLE = [
      ['2026-01-15T21:59:00Z', '2026', '01', 15, 23, 59, 4],
      ['2026-01-15T22:00:00Z', '2026', '01', 16, 0, 0, 5],
      ['2026-06-30T21:00:00Z', '2026', '07', 1, 0, 0, 3],
      // Primăvara: 03:00–03:59 nu există.
      ['2026-03-29T00:45:00Z', '2026', '03', 29, 2, 45, 0],
      ['2026-03-29T01:00:00Z', '2026', '03', 29, 4, 0, 0],
      // Toamna: 03:30 există de două ori.
      ['2026-10-25T00:30:00Z', '2026', '10', 25, 3, 30, 0],
      ['2026-10-25T01:30:00Z', '2026', '10', 25, 3, 30, 0],
      ['2026-10-25T02:00:00Z', '2026', '10', 25, 4, 0, 0],
      // Vineri la 18:00, vara și iarna; joi și sâmbătă la aceeași oră.
      ['2026-09-04T15:00:00Z', '2026', '09', 4, 18, 0, 5],
      ['2026-10-30T16:00:00Z', '2026', '10', 30, 18, 0, 5],
      ['2026-10-29T16:00:00Z', '2026', '10', 29, 18, 0, 4],
      ['2026-10-31T16:00:00Z', '2026', '10', 31, 18, 0, 6],
      // Vineri în România, încă joi în UTC.
      ['2026-09-03T21:30:00Z', '2026', '09', 4, 0, 30, 5],
      ['2026-12-31T21:59:00Z', '2026', '12', 31, 23, 59, 4],
      ['2026-12-31T22:00:00Z', '2027', '01', 1, 0, 0, 5],
    ]
    for (const [iso, year, month, day, hour, minute, weekday] of TABLE) {
      for (const DTF of [RealDTF, NO_ROMANIAN]) {
        const c = bucharestClock(new Date(iso), DTF)
        const time = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
        assert.deepEqual(c, { year, month, day, hour, minute, weekday, time }, iso)
      }
    }
  })

  it('IC4: fiecare tick de 15 minute din 2026 = vechea formulă ro-RO', () => {
    const legacyFmt = new RealDTF('ro-RO', {
      timeZone: 'Europe/Bucharest',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', weekday: 'short',
    })
    // Formatorul nou se refolosește (altfel 35.000 de construcții); opțiunile
    // rămân cele cerute de bucharestClock.
    let cached
    const Cached = function DateTimeFormat(l, o) {
      return (cached ??= new RealDTF(l, o))
    }
    let n = 0
    let fridays = 0
    for (let ms = Date.parse('2026-01-01T00:00:00Z'); ms < Date.parse('2027-01-01T00:00:00Z'); ms += 15 * 60_000) {
      const c = bucharestClock(ms, Cached)
      const actual = {
        year: c.year, month: c.month, day: c.day, hour: c.hour, minute: c.minute, time: c.time,
        label: RO_WEEKDAYS_SHORT[c.weekday],
        friday: c.weekday === FRIDAY,
      }
      const expected = legacyClock(legacyFmt, ms)
      if (JSON.stringify(actual) !== JSON.stringify(expected)) {
        assert.deepEqual(actual, expected, new Date(ms).toISOString())
      }
      n++
      if (actual.friday) fridays++
    }
    // Anti-vacuitate: 365 de zile × 96 de tick-uri. Vineri: 52 de zile întregi,
    // plus primele două ore din 1 ianuarie 2027 (încă 2026 în UTC).
    assert.equal(n, 365 * 96)
    assert.equal(fridays, 52 * 96 + 8)
  })
})

// ── IC5 / IC6: prin handler ──────────────────────────────────────────────────
describe('automation-cron: gate-urile de timp și canarul', () => {
  const ENV = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SLACK_WEBHOOK_URL']
  let saved
  let savedErr
  let errors

  beforeEach(() => {
    resetMocks()
    saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]))
    for (const k of ENV) delete process.env[k]
    Object.assign(process.env, { SUPABASE_URL: 'https://sb.example', SUPABASE_SERVICE_ROLE_KEY: 'service' })
    savedErr = console.error
    errors = []
    console.error = (...a) => errors.push(a.join(' '))
    // Un restaurant activ, fără raport deja pus în coadă: dispecerele de rapoarte
    // ajung la compute_*_report, care întoarce zero comenzi (fără email).
    state.fromHandlers.restaurants = () => ({
      data: [{ id: 'r1', owner_id: 'u1', name: 'Local', profiles: { email: 'p@x.test', full_name: 'P' } }],
      error: null,
    })
    state.fromHandlers.email_queue = () => ({ data: [], error: null })
    // Niciun draft de plată pe luna curentă: în fereastra lui, batch-ul rulează.
    state.fromHandlers.affiliate_payouts = () => ({ data: null, count: 0, error: null })
    for (const rpc of ['compute_weekly_report', 'compute_daily_report']) {
      state.rpcHandlers[rpc] = () => ({ data: { orders: 0 }, error: null })
    }
  })
  afterEach(() => {
    Intl.DateTimeFormat = RealDTF
    mock.timers.reset()
    console.error = savedErr
    for (const k of ENV) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  })

  async function runAt(iso, DateTimeFormat = RealDTF) {
    const { handler } = loadFunction(CRON)
    mock.timers.enable({ apis: ['Date'], now: new Date(iso) })
    Intl.DateTimeFormat = DateTimeFormat
    return handler({})
  }

  // Joburile a căror fereastră e o ORĂ din România, cu RPC-ul care le trădează.
  const GATED = [
    'cleanup_old_rate_limits',
    'process_account_deletions',
    'run_affiliate_payout_batch',
    'compute_weekly_report',
    'detect_winback_inactive',
    'detect_nps_due',
    'compute_daily_report',
  ]
  // [instant, ora României, joburile care TREBUIE să ruleze; restul NU]
  const TICKS = [
    ['2026-10-30T01:15:00Z', 'vin. 03:15', ['cleanup_old_rate_limits']],
    ['2026-10-30T01:35:00Z', 'vin. 03:35', ['process_account_deletions']],
    ['2026-10-30T02:15:00Z', 'vin. 04:15', ['process_account_deletions']],
    ['2026-10-30T06:05:00Z', 'vin. 08:05', ['compute_daily_report']],
    ['2026-10-30T07:05:00Z', 'vin. 09:05', ['detect_winback_inactive']],
    ['2026-10-30T08:05:00Z', 'vin. 10:05', ['detect_nps_due']],
    // Perechile de după-amiază ale orelor de mai sus: pe un ceas de 12 ore ar
    // rula a doua oară.
    ['2026-10-30T13:15:00Z', 'vin. 15:15', []],
    ['2026-10-30T13:35:00Z', 'vin. 15:35', []],
    ['2026-10-30T18:05:00Z', 'vin. 20:05', []],
    ['2026-10-30T19:05:00Z', 'vin. 21:05', []],
    ['2026-10-30T20:05:00Z', 'vin. 22:05', []],
    // Raportul săptămânal: vineri 18:00–20:00, nu joi și nu dimineața.
    ['2026-10-30T16:05:00Z', 'vin. 18:05', ['compute_weekly_report']],
    ['2026-09-04T16:45:00Z', 'vin. 19:45', ['compute_weekly_report']],
    ['2026-10-30T04:05:00Z', 'vin. 06:05', []],
    ['2026-10-29T16:05:00Z', 'joi 18:05', []],
    // Batch-ul de comisioane: zilele 1–2 ale lunii din ROMÂNIA, înainte de 06:00.
    // Primul tick e încă 31 octombrie în UTC, ultimul e încă 2 noiembrie.
    ['2026-10-31T22:05:00Z', 'dum. 00:05', ['run_affiliate_payout_batch']],
    ['2026-11-01T03:45:00Z', 'dum. 05:45', ['run_affiliate_payout_batch']],
    ['2026-11-01T04:05:00Z', 'dum. 06:05', []],
    ['2026-11-01T15:45:00Z', 'dum. 17:45', []],
    ['2026-11-02T22:05:00Z', 'mar. 00:05', []],
  ]

  for (const [runtimeName, DTF] of [['sănătos', RealDTF], ['fără română', NO_ROMANIAN]]) {
    it(`IC5: runtime ${runtimeName} — fiecare job rulează exact în fereastra lui`, async () => {
      // Toate tick-urile întâi, o singură comparație la final: la eșec se vede
      // fiecare fereastră mutată, nu doar prima.
      const ran = {}
      const labels = []
      const payoutPeriods = []
      for (const [iso, label] of TICKS) {
        state.rpcCalls = []
        const res = await runAt(iso, DTF)
        mock.timers.reset()
        Intl.DateTimeFormat = RealDTF
        assert.equal(res.statusCode, 200, `${label}: ${res.body}`)
        ran[label] = GATED.filter((rpc) => rpcCallsFor(rpc).length > 0)
        payoutPeriods.push(...rpcCallsFor('run_affiliate_payout_batch').map((c) => c.args.p_period_month))
        const body = JSON.parse(res.body)
        labels.push(`${body.weekday} ${body.bucharest_time}`)
      }
      assert.deepEqual(ran, Object.fromEntries(TICKS.map(([, label, expected]) => [label, expected])))
      assert.deepEqual(labels, TICKS.map(([, label]) => label))
      // Luna plății e cea din România, și în primele două ore ale zilei de 1.
      assert.deepEqual(payoutPeriods, ['2026-11-01', '2026-11-01'])
    })
  }

  for (const [name, DTF] of Object.entries(BROKEN)) {
    it(`IC6: ${name} → 500, log clar, niciun job`, async () => {
      // 03:35 vineri: fereastra ștergerilor GDPR, cea ireversibilă.
      const res = await runAt('2026-10-30T01:35:00Z', DTF)
      assert.equal(res.statusCode, 500)
      const body = JSON.parse(res.body)
      assert.equal(body.error, 'intl_canary_failed')
      assert.equal(body.jobs_run, false)
      assert.ok(body.mismatches.length > 0)
      assert.deepEqual(state.rpcCalls, [], 'un job a rulat cu ora necunoscută')
      assert.deepEqual(state.fromCalls, [])
      assert.ok(errors.some((e) => e.includes('CANAR INTL PICAT')), errors.join('\n'))
    })
  }
})
