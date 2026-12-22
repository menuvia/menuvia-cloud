#!/usr/bin/env node
// Verificarea de după publicare, pe adresa publică:
//   1. /cf-release.txt e commit-ul tocmai publicat. Fișierul e scris la build și
//      urcă odată cu versiunea; fără el, o adresă care duce încă la Netlify sau la
//      versiunea dinainte ar trece, fiindcă /health are aceeași formă peste tot;
//   2. /health răspunde din Worker, cu forma publică {status, checks, ts}.
//
// NU cere HTTP 200: cu cron-urile oprite sau cheile încă nepuse, 503 cu corpul
// corect e răspunsul așteptat. Ce prinde: Worker-ul nu pornește, ruta cade pe
// pagina aplicației (200, HTML), adresa servește altceva.
//   node cloudflare/scripts/smoke-health.mjs <adresa> <commit> [încercări] [pauză ms]
const [origin, release, attempts = '10', pauseMs = '3000'] = process.argv.slice(2)

async function get(path) {
  const res = await fetch(`${origin}${path}`, { redirect: 'manual', signal: AbortSignal.timeout(15_000) })
  return { status: res.status, text: await res.text() }
}

async function probe() {
  const marker = await get('/cf-release.txt')
  if (!release || marker.status !== 200 || marker.text.trim() !== release) {
    throw new Error(`adresa nu servește commit-ul publicat (HTTP ${marker.status} la /cf-release.txt)`)
  }

  const { status, text } = await get('/health')
  let body
  try {
    body = JSON.parse(text)
  } catch {
    throw new Error(`HTTP ${status} la /health, dar corpul nu e JSON`)
  }
  const shape = Object.keys(body ?? {}).sort().join()
  if (shape !== 'checks,status,ts' || typeof body.checks?.db !== 'string') {
    throw new Error(`HTTP ${status} la /health, formă neașteptată: {${shape}}`)
  }
  return `HTTP ${status}, status=${body.status}, checks=${JSON.stringify(body.checks)}`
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
  console.error('::error::adresa publică nu servește versiunea publicată')
  process.exitCode = 1
}
