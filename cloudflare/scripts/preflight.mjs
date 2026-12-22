#!/usr/bin/env node
// Poarta dinaintea publicării pe Cloudflare. Tipărește `origin=<adresa>` (pentru
// $GITHUB_OUTPUT) sau iese cu 1, cu motivul pe stderr.
//
// Adresa publică are o singură sursă: `vars` din cloudflare/wrangler.json. De
// acolo o iau funcțiile la rulare ȘI build-ul paginii, prin ieșirea de aici, ca
// linkurile din emailuri și cele din pagină să nu poată arăta în locuri diferite.
// Până când fondatorul are o adresă, valoarea e un substituent `.invalid`
// (domeniu care prin standard nu există), iar publicarea e refuzată.
import { readFileSync } from 'node:fs'

const config = JSON.parse(readFileSync(new URL('../wrangler.json', import.meta.url), 'utf8'))
const { APP_URL, VITE_APP_URL, URL: SITE_URL } = config.vars

function refuse(reason) {
  console.error(`::error::${reason}`)
  process.exit(1)
}

if (APP_URL !== VITE_APP_URL || APP_URL !== SITE_URL) {
  refuse('APP_URL, VITE_APP_URL și URL din cloudflare/wrangler.json trebuie să fie identice.')
}
if (!URL.canParse(APP_URL)) refuse('Adresa din cloudflare/wrangler.json nu e un URL.')
const { protocol, origin, hostname } = new URL(APP_URL)
if (hostname.endsWith('.invalid')) {
  refuse('cloudflare/wrangler.json are încă adresa-substituent. Pune adresa reală (docs/CLOUDFLARE_RUNBOOK.md, pasul 5).')
}
if (protocol !== 'https:' || APP_URL !== origin) {
  refuse('Adresa din cloudflare/wrangler.json trebuie să fie https://gazda, fără cale și fără slash final.')
}
console.log(`origin=${origin}`)
