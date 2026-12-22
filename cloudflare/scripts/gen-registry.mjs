#!/usr/bin/env node
// Generează cloudflare/lib/registry.cjs — harta nume → funcție pentru Worker.
//
// De ce e nevoie de ea: shim-ul de VPS face `require(path.join(...))` la rulare,
// iar un Worker e un singur fișier împachetat dinainte, deci fiecare funcție
// trebuie numită explicit. Fișierul e COMIS; clichetul WR1 (tests/functions/
// worker-registry.test.js) pică dacă directorul și registrul nu mai coincid:
//   node cloudflare/scripts/gen-registry.mjs            scrie fișierul
//   node cloudflare/scripts/gen-registry.mjs --stdout   doar îl tipărește (WR1)
import { readdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const OUT = join(ROOT, 'cloudflare', 'lib', 'registry.cjs')

// Aceeași regulă ca Netlify și shim-ul: fișierele .js din rădăcina directorului.
const names = readdirSync(join(ROOT, 'netlify', 'functions'))
  .filter((f) => f.endsWith('.js'))
  .map((f) => f.slice(0, -'.js'.length))
  .sort()

const source = `// cloudflare/lib/registry.cjs — GENERAT, nu se editează de mână.
// Regenerare: node cloudflare/scripts/gen-registry.mjs
//
// Încărcările sunt LENEȘE deliberat: pornirea Worker-ului nu evaluează nicio
// funcție (platforma dă 1 s la pornire), citirile de mediu de la nivelul
// modulului se fac în timpul unei cereri, iar o dependență care nu se încarcă
// strică o singură funcție, nu tot Worker-ul.
'use strict'

module.exports = new Map([
${names.map((n) => `  ['${n}', () => require('../../netlify/functions/${n}.js')],`).join('\n')}
])
`

if (process.argv.includes('--stdout')) {
  process.stdout.write(source)
} else {
  writeFileSync(OUT, source)
  console.log(`${names.length} funcții → ${OUT}`)
}
