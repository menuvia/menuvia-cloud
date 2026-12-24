// cloudflare/index.mjs — intrarea Worker-ului Cloudflare.
//
// INERT cât timp Netlify e gazda de producție: nimic din aplicație nu trimite
// trafic aici, iar cron-urile sunt oprite din configurație (`CRON_ENABLED` din
// wrangler.json). Comutarea se face după docs/CLOUDFLARE_RUNBOOK.md.
//
// Aici stă DOAR legătura dintre platformă și cod; toată logica e în lib/*.cjs,
// care merge neschimbată și pe Node 22 (testele: tests/functions/worker-*.test.js).
// Worker-ul primește doar căile din `assets.run_worker_first`; restul (pagina,
// manifestul, imaginile din rădăcină) îl servește direct stratul de assets.
import dispatch from './lib/dispatch.cjs'
import registry from './lib/registry.cjs'

const worker = dispatch.createWorker({ registry })

export default {
  fetch: worker.fetch,
  scheduled: worker.scheduled,
}
