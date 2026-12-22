// tests/functions/helpers/mocks.js
// Harness zero-dependențe pentru funcțiile Netlify testate direct — cele de BANI
// (stripe-webhook, table-payment, oblio-generator) și /health (alarma de
// stocare): interceptează require('@supabase/supabase-js')
// și require('stripe') prin Module._load, ca handler-ele să ruleze NESCHIMBATE
// (Lambda-style, exports.handler(event)) contra unor fake-uri scriptabile.
//
// Aceeași filozofie ca bridge/test (node --test, zero deps): testele acoperă
// LOGICA NOASTRĂ (mapări de hint→status, idempotență, ambiguu vs. retryabil,
// fail-closed pe bani), nu bibliotecile vendorilor. Se rulează cu
// `node --test` din tests/functions/ — local (fără node_modules) și în CI.

'use strict'

const Module = require('module')

// ── Stare scriptabilă per-test ───────────────────────────────────────────────
// Testele setează handler-e înainte de a chema handler-ul funcției; fiecare
// beforeEach cheamă resetMocks(). Toate apelurile sunt înregistrate pentru
// asserțiuni (cine, cu ce argumente, în ce ordine).
const state = {
  // supabase.rpc(name, args) → handler-ul întoarce {data, error}
  rpcHandlers: Object.create(null),
  rpcCalls: [],
  // supabase.from(table)... → handler-ul primește lista de operații din lanț
  // (ex. [{m:'update',args:[...]},{m:'eq',...}]) și întoarce {data, error}
  fromHandlers: Object.create(null),
  fromCalls: [],
  // Stripe: impls['paymentIntents.create'] = async (...args) => ...
  stripeImpls: Object.create(null),
  stripeCalls: [],
  stripeCtors: [],
  // supabase.auth.getUser(token): userul întors, sau o funcție (token) =>
  // {data,error}. `null` (implicit) = token invalid — fail-closed, ca un test
  // care uită să scripteze autentificarea să nu treacă din greșeală.
  authUser: null,
  authCalls: [],
  // supabase.storage.from(bucket).upload(path, body, opts) → handler-ul
  // (bucket, path) întoarce {data, error}; nescriptat = succes. getPublicUrl
  // întoarce `https://storage.test/<bucket>/<path>` (ai-generate-image).
  storageHandler: null,
  storageCalls: [],
  // web-push (send-push.js): sendNotification(sub, payload) se înregistrează cu
  // payload-ul PARSAT; `webpushImpl(sub, payload)` (opțional) poate respinge
  // (ex. 410 Gone). setVapidDetails se înregistrează în `webpushVapid`.
  webpushImpl: null,
  webpushCalls: [],
  webpushVapid: null,
}

function resetMocks() {
  state.rpcHandlers = Object.create(null)
  state.rpcCalls = []
  state.fromHandlers = Object.create(null)
  state.fromCalls = []
  state.stripeImpls = Object.create(null)
  state.stripeCalls = []
  state.stripeCtors = []
  state.authUser = null
  state.authCalls = []
  state.storageHandler = null
  state.storageCalls = []
  state.webpushImpl = null
  state.webpushCalls = []
  state.webpushVapid = null
}

// ── Fake supabase-js ─────────────────────────────────────────────────────────
// Query builder minimal: orice metodă din lanț se înregistrează și întoarce
// builder-ul; builder-ul e thenable, deci `await` îl rezolvă prin handler-ul
// tabelei. Handler-ul vede TOT lanțul, ca testul să distingă insert/update/
// select(.single()) pe aceeași tabelă.
// `abortSignal` e in lant fiindca /health il foloseste pe ping-ul DB si pe
// prospetimea cron-ului (timeout defensiv, nu Promise.race).
const CHAIN_METHODS = [
  'insert',
  'update',
  'select',
  'eq',
  'neq',
  'single',
  'limit',
  'order',
  'is',
  'in',
  // send-invite: invitațiile neexpirate (`gt expires_at`, locurile din echipă).
  'gt',
  'gte',
  'lte',
  // automation-cron (scanarea stripe_events blocate, founder-alert.test.js).
  'lt',
  // automation-cron: rapoartele deja puse în coadă (`dedup_key like`, intl-canary.test.js).
  'like',
  'abortSignal',
  // send-invite / stripe-connect (testele de origine din app-url-callsites).
  'delete',
  'ilike',
  'maybeSingle',
  // stripe-webhook: UPDATE condiționat pe profil (abonament unic la finalizare).
  'or',
  // sitemap: restaurantele cu slug (`.not('slug', 'is', null)`, sitemap.test.js).
  'not',
]

function makeBuilder(table) {
  const ops = []
  const builder = {}
  for (const m of CHAIN_METHODS) {
    builder[m] = (...args) => {
      ops.push({ m, args })
      return builder
    }
  }
  builder.then = (resolve, reject) => {
    state.fromCalls.push({ table, ops })
    const handler = state.fromHandlers[table]
    let out
    try {
      out = handler ? handler(ops) : { data: null, error: null }
    } catch (e) {
      return Promise.reject(e).then(resolve, reject)
    }
    return Promise.resolve(out).then(resolve, reject)
  }
  return builder
}

const fakeSupabaseModule = {
  createClient: () => ({
    // rpc(...) intoarce un THENABLE, nu un Promise: clientul real permite
    // `.abortSignal(...)` in lant inainte de await (asa face /health). `await`
    // functioneaza identic, deci apelantii care nu inlantuie nimic nu se schimba.
    rpc: (name, args) => {
      state.rpcCalls.push({ name, args })
      const run = () => {
        const handler = state.rpcHandlers[name]
        if (!handler) return { data: null, error: null }
        return handler(args)
      }
      const thenable = {
        abortSignal: () => thenable,
        then: (resolve, reject) => {
          let out
          try {
            out = run()
          } catch (e) {
            return Promise.reject(e).then(resolve, reject)
          }
          return Promise.resolve(out).then(resolve, reject)
        },
      }
      return thenable
    },
    from: (table) => makeBuilder(table),
    storage: {
      from: (bucket) => ({
        upload: async (path, body, opts) => {
          state.storageCalls.push({ bucket, path, body, opts })
          const h = state.storageHandler
          return h ? h(bucket, path) : { data: { path }, error: null }
        },
        getPublicUrl: (path) => ({ data: { publicUrl: `https://storage.test/${bucket}/${path}` } }),
      }),
    },
    auth: {
      getUser: async (token) => {
        state.authCalls.push({ token })
        const h = state.authUser
        if (typeof h === 'function') return h(token)
        if (h) return { data: { user: h }, error: null }
        return { data: { user: null }, error: { message: 'invalid token' } }
      },
    },
  }),
}

// ── Fake Stripe ──────────────────────────────────────────────────────────────
// new Stripe(key, opts) → obiect cu namespace-urile folosite de funcții.
// Fiecare metodă caută state.stripeImpls['<ns>.<metodă>']; nescriptată → throw
// (testul care o atinge fără s-o scripteze e un test greșit, nu un fallback).
//
// CONVENȚIA DE ARGUMENTE a stripe-node ≥ 22 e impusă AICI, nu doar în SDK:
// params și options NU se mai amestecă. Metodele pe un id primesc
// (id, params, options), celelalte (params, options); o cheie de options pusă în
// slotul de params (ex. `cancel(id, { stripeAccount })`) pleacă în CORPUL cererii
// și nu mai devine antet — v14 o accepta, v22 o trimite tăcut pe contul
// PLATFORMEI. Fake-ul aruncă, ca testul să pice exact cum ar pica producția.
// Lista = OPTIONS_KEYS din stripe-node 22 (src/utils.ts).
const STRIPE_OPTIONS_KEYS = [
  'apiKey', 'idempotencyKey', 'stripeAccount', 'apiVersion', 'maxNetworkRetries',
  'timeout', 'apiBase', 'authenticator', 'stripeContext', 'headers',
  'additionalHeaders', 'streaming',
]
const STRIPE_ID_METHODS = new Set([
  'subscriptions.cancel', 'invoices.retrieve',
  'paymentIntents.cancel', 'paymentIntents.retrieve', 'subscriptions.retrieve',
  'customers.del', 'customers.retrieve', 'charges.retrieve', 'accounts.retrieve',
  'checkout.sessions.expire', 'checkout.sessions.retrieve',
])
function assertStripeArgs(name, args) {
  const params = STRIPE_ID_METHODS.has(name) ? args[1] : args[0]
  if (params && typeof params === 'object') {
    const leaked = Object.keys(params).filter((k) => STRIPE_OPTIONS_KEYS.includes(k))
    if (leaked.length) {
      throw new Error(
        `stripe mock: '${name}' primește chei de options în slotul de params (${leaked.join(', ')}) — ` +
        'stripe-node ≥ 22 le trimite în corp; mută-le în argumentul options',
      )
    }
  }
}
function stripeMethod(name) {
  return async (...args) => {
    assertStripeArgs(name, args)
    state.stripeCalls.push({ name, args })
    const impl = state.stripeImpls[name]
    if (!impl) throw new Error(`stripe mock: '${name}' nescriptat în acest test`)
    return impl(...args)
  }
}

function FakeStripe(key, opts) {
  state.stripeCtors.push({ key, opts })
  return {
    paymentIntents: {
      create: stripeMethod('paymentIntents.create'),
      cancel: stripeMethod('paymentIntents.cancel'),
    },
    subscriptions: {
      retrieve: stripeMethod('subscriptions.retrieve'),
      cancel: stripeMethod('subscriptions.cancel'),
      // `list()` NU e async în stripe-node: întoarce un obiect paginabil, iar
      // stripe-checkout cheamă `.autoPagingToArray({limit})` pe el. Impl-ul
      // scriptat primește argumentele listei + opțiunile de paginare.
      list: (...args) => {
        assertStripeArgs('subscriptions.list', args)
        state.stripeCalls.push({ name: 'subscriptions.list', args })
        return {
          autoPagingToArray: async (opts) => {
            const impl = state.stripeImpls['subscriptions.list']
            if (!impl) throw new Error("stripe mock: 'subscriptions.list' nescriptat în acest test")
            return impl(...args, opts)
          },
        }
      },
    },
    customers: {
      create: stripeMethod('customers.create'),
      del: stripeMethod('customers.del'),
    },
    checkout: {
      sessions: {
        create: stripeMethod('checkout.sessions.create'),
        // Sesiunile deschise ale clientului (stripe-checkout, „o singură sesiune
        // deschisă per client”). EXCEPȚIE deliberată de la „nescriptată →
        // throw”: implicit lista e GOALĂ (`{ data: [], has_more: false }`, forma
        // unei pagini Stripe), ca testele care nu se ocupă de sesiunile deschise
        // să rămână neschimbate. Apelul se înregistrează oricum în stripeCalls.
        list: async (...args) => {
          assertStripeArgs('checkout.sessions.list', args)
          state.stripeCalls.push({ name: 'checkout.sessions.list', args })
          const impl = state.stripeImpls['checkout.sessions.list']
          return impl ? impl(...args) : { object: 'list', data: [], has_more: false }
        },
        expire: stripeMethod('checkout.sessions.expire'),
        // Recitirea unei sesiuni întoarse de un REPLAY al cheii (stripe-checkout).
        retrieve: stripeMethod('checkout.sessions.retrieve'),
      },
    },
    billingPortal: { sessions: { create: stripeMethod('billingPortal.sessions.create') } },
    accounts: {
      create: stripeMethod('accounts.create'),
      retrieve: stripeMethod('accounts.retrieve'),
    },
    accountLinks: { create: stripeMethod('accountLinks.create') },
    refunds: { list: stripeMethod('refunds.list'), create: stripeMethod('refunds.create') },
    invoices: { retrieve: stripeMethod('invoices.retrieve'), list: stripeMethod('invoices.list') },
    charges: { retrieve: stripeMethod('charges.retrieve') },
    webhooks: {
      // constructEvent e SINCRON în stripe-node — nu-l trecem prin stripeMethod
      // (care e async). Funcțiile NU-l mai folosesc (clichet SAS1); rămâne pentru
      // ramurile deschise care încă scriu forma sincronă.
      constructEvent: (...args) => {
        state.stripeCalls.push({ name: 'webhooks.constructEvent', args })
        const impl = state.stripeImpls['webhooks.constructEvent']
        if (!impl) throw new Error("stripe mock: 'webhooks.constructEvent' nescriptat")
        return impl(...args)
      },
      // Forma folosită de handler-e (pe build-ul de Worker al SDK-ului singura
      // care merge). ACEEAȘI cheie de script și ACELAȘI nume înregistrat ca forma
      // sincronă, deliberat: testele scriu/citesc 'webhooks.constructEvent'
      // indiferent de formă. `form: 'async'` e singurul semn care le distinge
      // (SAS3). Un impl care aruncă devine promisiune RESPINSĂ, ca în SDK.
      constructEventAsync: async (...args) => {
        state.stripeCalls.push({ name: 'webhooks.constructEvent', args, form: 'async' })
        const impl = state.stripeImpls['webhooks.constructEvent']
        if (!impl) throw new Error("stripe mock: 'webhooks.constructEvent' nescriptat")
        return impl(...args)
      },
    },
  }
}

// ── Fake web-push ────────────────────────────────────────────────────────────
// Pachetul real nu e instalat în tests/functions (zero deps); send-push.js
// cheamă doar setVapidDetails + sendNotification.
const fakeWebPushModule = {
  setVapidDetails: (...args) => {
    state.webpushVapid = args
  },
  sendNotification: async (subscription, payload) => {
    state.webpushCalls.push({ subscription, payload: JSON.parse(payload) })
    return state.webpushImpl ? state.webpushImpl(subscription, payload) : { statusCode: 201 }
  },
}

// ── Interceptarea require-urilor ─────────────────────────────────────────────
// `stripe: 'real'` lasă require('stripe') să ajungă la pachetul REAL (folosit de
// tests/stripe-contract/, care rulează după `npm ci`); supabase rămâne fake.
// Modul se fixează la PRIMA instalare: o a doua cerere cu alt mod aruncă, ca un
// fișier de test să nu amestece tăcut fake-ul cu SDK-ul real.
let installedMode = null
function installModuleMocks({ stripe = 'fake' } = {}) {
  if (stripe !== 'fake' && stripe !== 'real') throw new Error(`mod stripe necunoscut: ${stripe}`)
  if (installedMode) {
    if (installedMode !== stripe) {
      throw new Error(`mocks deja instalate cu stripe='${installedMode}', nu '${stripe}'`)
    }
    return
  }
  installedMode = stripe
  const originalLoad = Module._load
  Module._load = function (request, parent, isMain) {
    if (request === '@supabase/supabase-js') return fakeSupabaseModule
    if (request === 'web-push') return fakeWebPushModule
    if (request === 'stripe' && stripe === 'fake') return FakeStripe
    return originalLoad.apply(this, arguments)
  }
}

// Încarcă o funcție Netlify cu mock-urile instalate. path relativ la repo root.
function loadFunction(relPath, opts) {
  installModuleMocks(opts)
  return require(require('path').join(__dirname, '..', '..', '..', relPath))
}

// ── Utilitare de asserțiune ──────────────────────────────────────────────────
function rpcCallsFor(name) {
  return state.rpcCalls.filter((c) => c.name === name)
}
function stripeCallsFor(name) {
  return state.stripeCalls.filter((c) => c.name === name)
}
// Primul argument al unei operații dintr-un lanț from() (ex. payload-ul lui insert).
function opArg(ops, method) {
  const found = ops.find((o) => o.m === method)
  return found ? found.args[0] : undefined
}
function hasOp(ops, method) {
  return ops.some((o) => o.m === method)
}

function parseBody(res) {
  return JSON.parse(res.body)
}

// ── Tabelă cu STARE și semantica WHERE a PostgREST ───────────────────────────
// installTable(name, rows) înlocuiește handler-ul tabelei cu un magazin de
// rânduri. Filtrele `eq` / `is(col, null)` / `or('a.is.null,a.eq.x')` se
// EVALUEAZĂ pe rânduri, iar `update(...).select()` întoarce DOAR rândurile
// atinse — exact ce citește un UPDATE condiționat. Un handler scriptat care
// întoarce „succes” orice ar fi WHERE-ul face orice test pe o gardă de
// concurență VACUU: condiția ar putea lipsi și testul tot ar trece.
//
// Evaluarea unei operații e SINCRONĂ (se face când handler-ul face `await` pe
// lanț, într-un singur pas al buclei de evenimente), deci două handler-e
// pornite în paralel se SERIALIZEAZĂ pe fiecare operație ca sub lacătul de rând
// din Postgres: al doilea UPDATE vede rândul scris de primul și își
// re-evaluează WHERE-ul pe el (EvalPlanQual, READ COMMITTED).
//
// `hooks.beforeUpdate` (o singură dată) rulează IMEDIAT înaintea următorului
// UPDATE: modelează o scriere concurentă COMISĂ între citirea și scrierea unui
// handler (read-then-write), deterministic.
// `hooks.afterUpdate` (o singură dată) rulează imediat DUPĂ evaluarea
// următorului UPDATE, înaintea oricărei alte operații: modelează o scriere
// concurentă comisă între un UPDATE condiționat ratat și citirea de după.
// Un cârlig se poate re-arma singur (`table.hooks.x = fn` din interiorul lui),
// ca să tragă la FIECARE UPDATE.
// `readError`: orice citire `.single()` / `.maybeSingle()` întoarce eroarea
// (blip de infra), scrierile rămân pe magazin.
// `table.failNextRead` / `table.failNextUpdate` (o singură dată, se pot arma și
// din interiorul unui cârlig): URMĂTOAREA citire `.single()`/`.maybeSingle()`,
// respectiv URMĂTORUL UPDATE, întoarce `{ data: null, error }` — blip de infra pe
// O SINGURĂ operație, fără să strice citirile/scrierile dinainte (cum ar face
// `readError`). UPDATE-ul eșuat nu atinge niciun rând și nu consumă cârligele
// (instrucțiunea n-a rulat); validarea filtrelor vine tot înaintea lor.
// Un filtru sau o operație nemodelată ARUNCĂ: testul pică zgomotos în loc să
// treacă pe o semantică inventată. Lista de operații se VALIDEAZĂ o dată,
// ÎNAINTEA scanării (compileFilters): validată pe rând, o expresie greșită pe o
// tabelă goală — sau după un `eq` care exclude tot — ar fi arătat ca „0 rânduri”
// valid, adică exact rezultatul unui UPDATE condiționat ratat.
// `columns` (OBLIGATORIU) = coloanele pe care fixtura le poate FILTRA. Orice
// coloană din `eq`/`is` sau dintr-un termen `or()` care nu e în listă aruncă,
// tot înaintea scanării (recenzie CodeRabbit pe #386, runda 2): altfel un nume
// greșit (`stripe_subcription_id`) se citea `undefined`, iar `is.null` îl
// potrivea pe ORICE rând — PostgREST respinge o coloană necunoscută, deci un
// test verde aici ar fi ascuns o interogare care pică în producție.
const TABLE_FILTERS = new Set(['eq', 'is', 'or'])
const TABLE_VERBS = new Set(['update', 'select', 'single', 'maybeSingle'])
function assertColumn(columns, col, where) {
  if (!columns.has(col)) throw new Error(`installTable: coloana '${col}' (${where}) nu e în coloanele fixturii`)
}
function parseOrFilter(expr, columns) {
  if (typeof expr !== 'string' || expr === '') throw new Error(`installTable: or() cere o expresie text, nu '${expr}'`)
  return expr.split(',').map((term) => {
    const m = /^([a-z_]+)\.(is|eq)\.(.+)$/.exec(term)
    if (!m) throw new Error(`installTable: termen or() nemodelat: '${term}'`)
    if (m[2] === 'is' && m[3] !== 'null') throw new Error(`installTable: doar is.null e modelat, nu '${term}'`)
    assertColumn(columns, m[1], `or '${term}'`)
    return { col: m[1], op: m[2], val: m[3] }
  })
}
// Lanțul de operații → predicat pe rând. Aruncă pe ORICE formă nemodelată,
// indiferent dacă vreun rând ar ajunge vreodată să fie evaluat.
function compileFilters(ops, columns) {
  const preds = []
  for (const o of ops) {
    if (TABLE_VERBS.has(o.m)) continue
    if (!TABLE_FILTERS.has(o.m)) throw new Error(`installTable: operația '${o.m}' nu e modelată`)
    const [col, val] = o.args
    if (o.m !== 'or' && (typeof col !== 'string' || col === '')) {
      throw new Error(`installTable: ${o.m}() cere numele coloanei, nu '${col}'`)
    }
    if (o.m !== 'or') assertColumn(columns, col, o.m)
    if (o.m === 'eq') preds.push((row) => row[col] === val)
    if (o.m === 'is') {
      if (val !== null) throw new Error(`installTable: doar is(col, null) e modelat`)
      preds.push((row) => row[col] == null)
    }
    if (o.m === 'or') {
      const terms = parseOrFilter(col, columns)
      preds.push((row) => terms.some((t) => (t.op === 'is' ? row[t.col] == null : row[t.col] === t.val)))
    }
  }
  return (row) => preds.every((p) => p(row))
}
function installTable(name, rows, { columns, defaults = {}, readError = null } = {}) {
  if (!Array.isArray(columns) || columns.length === 0 || !columns.every((c) => typeof c === 'string' && c !== '')) {
    throw new Error(`installTable(${name}): lipsește lista explicită de coloane filtrabile (columns)`)
  }
  const filterable = new Set(columns)
  const table = {
    rows: rows.map((r) => ({ ...defaults, ...r })),
    // Scrierile EFECTIVE (cel puțin un rând atins), în ordine: payload + id-urile atinse.
    writes: [],
    hooks: { beforeUpdate: null, afterUpdate: null },
    failNextRead: null,
    failNextUpdate: null,
  }
  state.fromHandlers[name] = (ops) => {
    // Validare ÎNAINTEA oricărui efect (cârlige, scanare, readError).
    const matches = compileFilters(ops, filterable)
    const upd = ops.find((o) => o.m === 'update')
    if (upd) {
      if (table.failNextUpdate) {
        const error = table.failNextUpdate
        table.failNextUpdate = null
        return { data: null, error }
      }
      const hook = table.hooks.beforeUpdate
      table.hooks.beforeUpdate = null
      if (hook) hook(table.rows)
      const hit = table.rows.filter(matches)
      for (const r of hit) Object.assign(r, upd.args[0])
      if (hit.length) table.writes.push({ payload: { ...upd.args[0] }, ids: hit.map((r) => r.id) })
      // RETURNING-ul se ia ÎNAINTEA cârligului: e ce a văzut UPDATE-ul, nu ce
      // a scris concurentul după el.
      const returned = hasOp(ops, 'select') ? hit.map((r) => ({ ...r })) : null
      const after = table.hooks.afterUpdate
      table.hooks.afterUpdate = null
      if (after) after(table.rows)
      return { data: returned, error: null }
    }
    if (!hasOp(ops, 'select')) throw new Error(`installTable(${name}): doar select/update sunt modelate`)
    const single = hasOp(ops, 'single') || hasOp(ops, 'maybeSingle')
    if (single && table.failNextRead) {
      const error = table.failNextRead
      table.failNextRead = null
      return { data: null, error }
    }
    if (single && readError) return { data: null, error: readError }
    const hit = table.rows.filter(matches)
    if (!single) return { data: hit.map((r) => ({ ...r })), error: null }
    if (hit.length === 1) return { data: { ...hit[0] }, error: null }
    if (hit.length === 0 && hasOp(ops, 'maybeSingle')) return { data: null, error: null }
    return { data: null, error: { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' } }
  }
  return table
}

module.exports = {
  state,
  resetMocks,
  installModuleMocks,
  loadFunction,
  rpcCallsFor,
  stripeCallsFor,
  opArg,
  hasOp,
  parseBody,
  installTable,
}
