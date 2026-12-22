#!/usr/bin/env node
// Verificarea de după publicare: /health de pe adresa publică răspunde din Worker,
// cu forma publică {status, checks, ts}.
//
// NU cere HTTP 200: cu cron-urile oprite sau cheile încă nepuse, 503 cu corpul
// corect e răspunsul așteptat. Ce prinde: Worker-ul nu pornește, ruta cade pe
// pagina aplicației (200, HTML) sau adresa duce în altă parte.
//   node cloudflare/scripts/smoke-health.mjs https://adresa [încercări] [pauză ms]
const [origin, attempts = '10', pauseMs = '3000'] = process.argv.slice(2)

async function probe() {
  const res = await fetch(`${origin}/health`, { redirect: 'manual', signal: AbortSignal.timeout(15_000) })
  const text = await res.text()
  let body
  try {
    body = JSON.parse(text)
  } catch {
    throw new Error(`HTTP ${res.status}, dar corpul nu e JSON`)
  }
  const shape = Object.keys(body ?? {}).sort().join()
  if (shape !== 'checks,status,ts' || typeof body.checks?.db !== 'string') {
    throw new Error(`HTTP ${res.status}, formă neașteptată: {${shape}}`)
  }
  return `HTTP ${res.status}, status=${body.status}, checks=${JSON.stringify(body.checks)}`
}

let failure
for (let i = 1; i <= Number(attempts); i++) {
  try {
    console.log(`/health: ${await probe()}`)
    failure = null
    break
  } catch (err) {
    failure = err
    console.log(`încercarea ${i}: ${err.message}`)
    await new Promise((resolve) => setTimeout(resolve, Number(pauseMs)))
  }
}
if (failure !== null) {
  console.error('::error::/health nu răspunde cu forma așteptată')
  process.exitCode = 1
}
