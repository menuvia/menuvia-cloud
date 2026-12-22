// cloudflare/probe/index.mjs — intrarea de PROBĂ, rulată doar în CI, local.
//
// Nu se publică niciodată: are configurația ei (probe/wrangler.json, cu valori
// inventate) și e pornită doar de `wrangler dev` din .github/workflows/cloudflare.yml.
// Intrarea de producție (../index.mjs) nu conține nicio rută de test.
//
// Cererile obișnuite și cron-urile trec prin ACELAȘI dispecer și ACELAȘI registru
// ca în producție; în plus, /__probe/<verificare> rulează sub workerd bucățile de
// care depind funcțiile și care pe Node 22 nu dovedesc nimic despre Workers.
import dispatch from '../lib/dispatch.cjs'
import registry from '../lib/registry.cjs'
import checks from './checks.cjs'

const PREFIX = '/__probe/'
// La nivelul modulului, înaintea oricărei cereri: arată dacă platforma populează
// singură `process.env` (copia din dispecer nu a rulat încă).
const envAtStartup = typeof process.env.SUPABASE_URL
const worker = dispatch.createWorker({ registry })

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (!url.pathname.startsWith(PREFIX)) {
      // Controlul probei de deconectare: ce s-ar întâmpla fără `waitUntil`.
      return worker.fetch(request, env, request.headers.has('x-probe-no-wait') ? undefined : ctx)
    }

    const name = url.pathname.slice(PREFIX.length)
    if (!Object.hasOwn(checks, name)) return Response.json({ error: 'verificare necunoscută' }, { status: 404 })
    try {
      const input = request.method === 'POST' ? await request.json() : Object.fromEntries(url.searchParams)
      return Response.json({ ok: true, result: await checks[name](input, { registry, envAtStartup }) })
    } catch (err) {
      return Response.json({ ok: false, error: `${err?.name}: ${err?.message}`, stack: String(err?.stack) })
    }
  },
  scheduled: worker.scheduled,
}
