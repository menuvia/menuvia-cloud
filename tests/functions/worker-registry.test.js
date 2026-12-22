// tests/functions/worker-registry.test.js
// Registrul de funcții al Worker-ului (cloudflare/lib/registry.cjs). Un Worker e
// un singur fișier împachetat: o funcție care lipsește din registru ar răspunde
// 404 în producție, deși fișierul ei există și toate testele ei trec.
//
//   WR1  registrul comis = ce generează scriptul din directorul de funcții.
//   WR2  cheile = fișierele din netlify/functions, în ambele sensuri; `lib` și
//        manifestul de schemă nu sunt rutabile.
//   WR3  încărcarea e leneșă: registrul singur nu încarcă nicio funcție.
//   WR4  fiecare intrare întoarce propriul fișier, cu un `handler`.
//
// Rulează în jobul „Bridge tests" (node --test, fără dependențe).
'use strict'

const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const { installModuleMocks } = require('./helpers/mocks')

const ROOT = path.join(__dirname, '..', '..')
const FUNCTIONS = path.join(ROOT, 'netlify', 'functions')
const REGISTRY = path.join(ROOT, 'cloudflare', 'lib', 'registry.cjs')

const files = fs
  .readdirSync(FUNCTIONS)
  .filter((f) => f.endsWith('.js'))
  .map((f) => f.slice(0, -'.js'.length))
  .sort()

describe('registrul Worker-ului', () => {
  it('WR1: fișierul comis e cel generat', () => {
    const generated = execFileSync(process.execPath, [path.join(ROOT, 'cloudflare/scripts/gen-registry.mjs'), '--stdout'], {
      encoding: 'utf8',
    })
    assert.equal(
      fs.readFileSync(REGISTRY, 'utf8'),
      generated,
      'registrul e DESINCRONIZAT — rulează: node cloudflare/scripts/gen-registry.mjs',
    )
  })

  it('WR2: aceleași nume ca fișierele din netlify/functions', () => {
    const registry = require(REGISTRY)
    assert.ok(files.length >= 23, `prea puține funcții văzute: ${files.length}`)
    assert.deepEqual([...registry.keys()].sort(), files)
    for (const name of ['lib', 'schema-manifest', 'package']) assert.equal(registry.has(name), false, name)
  })

  it('WR3: registrul nu încarcă nicio funcție până la cerere', () => {
    delete require.cache[REGISTRY]
    require(REGISTRY)
    const loaded = Object.keys(require.cache).filter((f) => f.startsWith(FUNCTIONS + path.sep))
    assert.deepEqual(loaded, [])
  })

  it('WR4: fiecare intrare întoarce propriul fișier, cu handler', () => {
    installModuleMocks()
    for (const [name, load] of require(REGISTRY)) {
      const mod = load()
      assert.equal(typeof mod.handler, 'function', name)
      assert.equal(mod, require(path.join(FUNCTIONS, `${name}.js`)), name)
    }
  })
})
