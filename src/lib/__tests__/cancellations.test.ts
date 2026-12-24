// Contractul „automat” dintre client și janitorul de comenzi (mig 288/342).
//   CX1  `describeCanceller` numește „Anulată automat” DOAR rândurile cu
//        motivul janitorului (`AUTO_EXPIRE_CANCEL_REASON`). Literalul TREBUIE
//        să fie exact cel scris de ULTIMA definiție a `expire_stale_orders` —
//        dacă migrația schimbă textul, eticheta „automat” ar dispărea tăcut
//        (toate anulările janitorului ar deveni „autor necunoscut”).
//        Se citește DOAR corpul funcției, fără comentarii: antetul migrației
//        repetă literalul, deci o căutare în tot fișierul trecea și cu textul
//        din corp schimbat. Control pozitiv: definiția TREBUIE găsită.
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect, vi } from 'vitest'

vi.mock('../supabase', () => ({ supabase: { rpc: vi.fn() } }))

import { AUTO_EXPIRE_CANCEL_REASON } from '../cancellations'

// Din `process.cwd()` (rădăcina repo-ului), ca quickSetup.test.ts.
const MIGRATIONS_DIR = resolve(process.cwd(), 'supabase/migrations')

/** Corpul ultimei definiții a lui `expire_stale_orders`, fără comentariile SQL. */
function latestJanitorBody(): string {
  const bodies = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith('.sql'))
    .sort()
    .flatMap((f) => {
      const sql = readFileSync(resolve(MIGRATIONS_DIR, f), 'utf8').replace(/--[^\n]*/g, '')
      const defs = sql.matchAll(
        /create\s+(?:or\s+replace\s+)?function\s+public\.expire_stale_orders\s*\([\s\S]*?\bas\s+(\$\w*\$)([\s\S]*?)\1/gi,
      )
      return [...defs].map((m) => m[2])
    })
  expect(bodies.length).toBeGreaterThan(0)
  return bodies[bodies.length - 1]
}

describe('motivul anulării automate', () => {
  it('CX1 literalul clientului == motivul scris de ultima definiție a expire_stale_orders', () => {
    expect(latestJanitorBody()).toContain(`cancel_reason = '${AUTO_EXPIRE_CANCEL_REASON}'`)
  })
})
