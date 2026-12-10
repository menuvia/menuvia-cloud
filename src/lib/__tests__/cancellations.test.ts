// Contractul „automat” dintre client și janitorul de comenzi (mig 288/342).
//   CX1  `describeCanceller` numește „Anulată automat” DOAR rândurile cu
//        motivul janitorului (`AUTO_EXPIRE_CANCEL_REASON`). Literalul TREBUIE
//        să fie exact cel scris de ULTIMA definiție a `expire_stale_orders` —
//        dacă migrația schimbă textul, eticheta „automat” ar dispărea tăcut
//        (toate anulările janitorului ar deveni „autor necunoscut”).
//        Control pozitiv: fișierul care definește funcția TREBUIE găsit.
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect, vi } from 'vitest'

vi.mock('../supabase', () => ({ supabase: { rpc: vi.fn() } }))

import { AUTO_EXPIRE_CANCEL_REASON } from '../cancellations'

// Din `process.cwd()` (rădăcina repo-ului), ca quickSetup.test.ts.
const MIGRATIONS_DIR = resolve(process.cwd(), 'supabase/migrations')

describe('motivul anulării automate', () => {
  it('CX1 literalul clientului == motivul scris de ultima definiție a expire_stale_orders', () => {
    const defining = readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .filter((f) =>
        /create\s+(or\s+replace\s+)?function\s+public\.expire_stale_orders\s*\(/i.test(
          readFileSync(resolve(MIGRATIONS_DIR, f), 'utf8'),
        ),
      )
    expect(defining.length).toBeGreaterThan(0)
    const src = readFileSync(resolve(MIGRATIONS_DIR, defining[defining.length - 1]), 'utf8')
    expect(src).toContain(`cancel_reason = '${AUTO_EXPIRE_CANCEL_REASON}'`)
  })
})
