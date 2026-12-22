// cloudflare/lib/dispatch.cjs
// Rutarea cererilor și a tick-urilor de cron spre funcțiile din registru.
//
// HTTP:  /health, /sitemap.xml și /.netlify/functions/<nume> → funcția.
//        Orice nume care nu e în registru → 404, niciodată mai departe spre
//        assets: în modul SPA un nume greșit ar întoarce index.html cu 200, iar
//        un monitor sau un webhook ar crede că a reușit.
//        /assets/* → fișierul, iar un fișier care nu există → 404 (fetchAsset).
// Cron:  o expresie = o funcție (cron-map.json). Fiecare job are invocarea lui,
//        deci plafoanele de conexiuni și de CPU nu se împart: un POST la Oblio
//        care stă la coadă în spatele altui job și expiră ar fi marcat „POSIBIL
//        DUPLICAT" fără să fi plecat vreodată.
//
// Funcțiile doar de cron nu au autentificare proprie: poarta de aici (404 fără
// `x-cron-key` corect) e singura lor protecție pe HTTP. Setul lor e DERIVAT din
// cron-map.json, nu scris de mână.
'use strict'

const {
  MAX_BODY_BYTES,
  BodyTooLargeError,
  InvocationTimeoutError,
  toEvent,
  toResponse,
  jsonResponse,
  notFound,
  unknownFunction,
  withTimeout,
} = require('./adapter.cjs')

const FN_PREFIX = '/.netlify/functions/'
const ASSETS_PREFIX = '/assets/'
const FN_NAME = /^[a-z0-9-]+$/
// `/health/` stă aici explicit: fără el, un monitor configurat cu slash final ar
// primi pagina aplicației cu 200 și ar tăcea la orice cădere.
const ALIASES = new Map([
  ['/health', 'health'],
  ['/health/', 'health'],
  ['/sitemap.xml', 'sitemap'],
])

const HTTP_TIMEOUT_MS = 30_000
// Funcțiile care așteaptă un furnizor AI: plafonul trebuie să fie PESTE cel
// propriu al funcției (60 s, respectiv 25 s), altfel clientul ar primi 504 pentru
// o cerere care reușește și se contorizează.
const HTTP_TIMEOUT_BY_FUNCTION = Object.freeze({ 'ai-generate-image': 75_000, 'ai-proxy': 40_000 })
const CRON_TIMEOUT_MS = 300_000

// Funcții care NU rulează pe un runtime ale cărui date de limbă/fus nu sunt cele
// așteptate: data livrării de pe factură vine din `Intl` (oblio-generator).
// automation-cron își verifică singur canarul.
const NEEDS_INTL = new Set(['oblio-generator'])

/** Egalitate în timp constant (fără scurtcircuit pe primul octet diferit). */
function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? ''))
  const y = Buffer.from(String(b ?? ''))
  if (x.length !== y.length) return false
  let diff = 0
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i]
  return diff === 0
}

/**
 * Variabilele Worker-ului, copiate în `process.env`, de unde le citesc funcțiile.
 * Platforma face deja asta la data de compatibilitate din wrangler.json; copia e a
 * doua plasă și rulează ÎNAINTEA primei încărcări a unei funcții, fiindcă patru
 * dintre ele citesc mediul la încărcarea modulului.
 */
function bridgeEnv(env, target) {
  for (const [key, value] of Object.entries(env || {})) {
    if (typeof value === 'string' && target[key] !== value) target[key] = value
  }
}

/**
 * Fișierele cu amprentă din build. În modul SPA, unul care nu există primește
 * index.html cu 200, iar regula din `_headers` pentru /assets/* îi pune și cache
 * nelimitat. După o revenire la o versiune veche, un browser care ceruse între timp
 * un fișier de atunci ar rămâne un an cu HTML în locul scriptului. Build-ul nu pune
 * HTML în /assets/, deci HTML înseamnă „nu există".
 */
async function fetchAsset(request, env) {
  const res = await env.ASSETS.fetch(request)
  if (!/^text\/html\b/i.test(res.headers.get('content-type') ?? '')) return res
  await res.body?.cancel()
  return notFound('Fișier inexistent')
}

/**
 * @param {object} deps
 * @param {Map<string, () => { handler?: Function }>} deps.registry nume → încărcare leneșă
 * @param {Record<string, string>} [deps.cronMap] expresie cron → numele funcției
 * @param {() => { ok: boolean, mismatches: object[] }} [deps.intlCanary]
 * @param {Record<string, string|undefined>} [deps.processEnv]
 * @param {number} [deps.maxBodyBytes]
 * @param {(name: string) => number} [deps.httpTimeoutMs]
 * @param {number} [deps.cronTimeoutMs]
 * @param {Pick<Console, 'log'|'error'>} [deps.logger]
 */
function createWorker({
  registry,
  cronMap = require('../cron-map.json'),
  intlCanary = () => require('../../netlify/functions/lib/intlCanary.js').intlCanary(),
  processEnv = process.env,
  maxBodyBytes = MAX_BODY_BYTES,
  httpTimeoutMs = (name) =>
    Object.hasOwn(HTTP_TIMEOUT_BY_FUNCTION, name) ? HTTP_TIMEOUT_BY_FUNCTION[name] : HTTP_TIMEOUT_MS,
  cronTimeoutMs = CRON_TIMEOUT_MS,
  logger = console,
}) {
  const functionByCron = new Map(Object.entries(cronMap))
  const cronOnly = new Set(functionByCron.values())

  function runHandler(name, event) {
    if (NEEDS_INTL.has(name)) {
      const canary = intlCanary()
      if (!canary.ok) {
        const summary = canary.mismatches
          .slice(0, 3)
          .map((m) => `${m.check} ${m.instant}: așteptat „${m.expected}", primit „${m.actual}"`)
          .join('; ')
        throw new Error(`canarul Intl a picat, funcția nu rulează: ${summary}`)
      }
    }
    const mod = registry.get(name)()
    if (typeof mod?.handler !== 'function') throw new Error('lipsește exports.handler')
    return mod.handler(event)
  }

  /**
   * Pornește funcția și îi lasă timp să termine și după ce apelantul pleacă: fără
   * `waitUntil`, platforma oprește lucrul la deconectarea clientului (Supabase și
   * Stripe renunță după câteva secunde, iar pe Netlify funcția mergea până la capăt).
   * Prelungirea e de cel mult 30 s, deci NU acoperă o generare de imagine de 60 s
   * abandonată de client la început: aceea se poate opri după ce furnizorul a
   * facturat. Reziduu asumat, trecut în docs/CLOUDFLARE_RUNBOOK.md, secțiunea 14.
   */
  function start(name, event, ctx) {
    const work = (async () => runHandler(name, event))()
    // Copia prinsă există mereu: după un plafon depășit nu mai așteaptă nimeni
    // `work`, iar o respingere târzie ar fi un unhandled rejection.
    const settled = work.catch(() => {})
    ctx?.waitUntil?.(settled)
    return work
  }

  async function handleFetch(request, env, ctx) {
    const url = new URL(request.url)
    let name = ALIASES.get(url.pathname)
    if (name === undefined) {
      if (url.pathname.startsWith(ASSETS_PREFIX)) return fetchAsset(request, env)
      if (!url.pathname.startsWith(FN_PREFIX)) return env.ASSETS.fetch(request)
      name = url.pathname.slice(FN_PREFIX.length).split('/')[0]
    }
    if (!FN_NAME.test(name) || !registry.has(name)) return unknownFunction(name)

    bridgeEnv(env, processEnv)
    // Un cron pornit de mână are plafonul lui de cron: după răspuns platforma mai dă
    // cel mult 30 s, deci un 504 la 30 s ar tăia lotul la mijloc, cu rânduri luate din
    // coadă și neterminate.
    let timeoutMs = httpTimeoutMs(name)
    if (cronOnly.has(name)) {
      const expected = env.CRON_TRIGGER_KEY
      if (!expected || !safeEqual(request.headers.get('x-cron-key'), expected)) return unknownFunction(name)
      timeoutMs = cronTimeoutMs
    }

    try {
      const event = await toEvent(request, url, maxBodyBytes)
      return toResponse(await withTimeout(start(name, event, ctx), timeoutMs))
    } catch (err) {
      if (err instanceof BodyTooLargeError) return jsonResponse(413, { error: 'Payload too large' })
      logger.error(`[worker] ${name}: ${err?.stack || err}`)
      // 504 distinct de 500: se vede „agățat", nu „crăpat".
      if (err instanceof InvocationTimeoutError) return jsonResponse(504, { error: 'Function timeout' })
      return jsonResponse(500, { error: 'Internal error' })
    }
  }

  async function handleScheduled(controller, env, ctx) {
    // Politica de reîncercare a platformei nu e documentată, iar joburile
    // presupun că încercarea următoare e următorul tick.
    controller.noRetry?.()
    const { cron } = controller

    // Întrerupătorul: din configurația comisă, comutat prin PR. Orice altă
    // valoare decât șirul exact "true" înseamnă oprit, fără să încarce nimic.
    if (env.CRON_ENABLED !== 'true') {
      logger.log(`[worker] cron "${cron}": oprit (CRON_ENABLED nu e "true")`)
      return
    }

    const name = functionByCron.get(cron)
    if (name === undefined || !registry.has(name)) throw new Error(`cron necunoscut: "${cron}"`)

    bridgeEnv(env, processEnv)
    const startedAt = Date.now()
    try {
      // Aceeași formă de eveniment ca scheduler-ul din deploy/server.js.
      const event = {
        httpMethod: 'POST',
        headers: {},
        body: JSON.stringify({ next_run: null }),
        queryStringParameters: {},
        path: `${FN_PREFIX}${name}`,
        isBase64Encoded: false,
      }
      const result = await withTimeout(start(name, event, ctx), cronTimeoutMs)
      const status = Number(result?.statusCode) || 200
      if (status >= 500) throw new Error(`a răspuns ${status}`)
      logger.log(`[worker] cron ${name}: ${status} în ${Date.now() - startedAt} ms`)
    } catch (err) {
      logger.error(`[worker] cron ${name}: ${err?.stack || err}`)
      // Aruncat mai departe: altfel rularea ar apărea reușită în Cron Events.
      throw err
    }
  }

  return { fetch: handleFetch, scheduled: handleScheduled, cronOnly }
}

module.exports = {
  createWorker,
  safeEqual,
  ALIASES,
  FN_PREFIX,
  ASSETS_PREFIX,
  HTTP_TIMEOUT_MS,
  HTTP_TIMEOUT_BY_FUNCTION,
}
