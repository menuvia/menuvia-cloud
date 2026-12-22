#!/usr/bin/env node
// După o verificare picată: servește adresa publică versiunea tocmai publicată?
// Tipărește `revert=true` sau `revert=false` (pentru $GITHUB_OUTPUT); explicația
// merge pe stderr. Iese mereu cu 0: decizia e în ieșire, nu în cod.
//
// Revenirea are sens doar dacă versiunea nouă chiar e la vizitatori și e stricată.
// Când adresa arată altceva, cauza e în altă parte (domeniul încă nelegat, o
// publicare oprită înainte de activare) și o revenire ar da jos o versiune bună.
//   node cloudflare/scripts/needs-rollback.mjs <adresa> <commit> [încercări] [pauză ms]
const [origin, release, attempts = '5', pauseMs = '2000'] = process.argv.slice(2)

async function servesRelease() {
  const res = await fetch(`${origin}/cf-release.txt`, { redirect: 'manual', signal: AbortSignal.timeout(10_000) })
  return res.status === 200 && (await res.text()).trim() === release
}

let live = false
for (let i = 1; i <= Number(attempts) && !live && release; i++) {
  if (i > 1) await new Promise((resolve) => setTimeout(resolve, Number(pauseMs)))
  live = await servesRelease().catch(() => false)
}
console.log(`revert=${live}`)
console.error(
  live
    ? '::error::Versiunea nouă e la vizitatori și nu trece verificarea: revine versiunea dinainte.'
    : '::error::Adresa publică nu arată versiunea nouă, deci nu dau nimic înapoi. Uită-te în Cloudflare, la Deployments, care versiune e activă (docs/CLOUDFLARE_RUNBOOK.md, secțiunea 6).',
)
