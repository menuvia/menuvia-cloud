// Țara de onboarding NESALVATĂ — lib/pendingCountry.ts (review #288).
//   PC-A  pe 'RO' (și cod necunoscut) nu se păstrează NIMIC — fluxul .ro neatins
//   PC-B  UPDATE reușit → intenția se ȘTERGE; UPDATE picat (error SAU throw) →
//         intenția RĂMÂNE pentru următoarea încărcare
//   PC-C  restaurantul are deja țara → fără UPDATE, intenția se șterge
//   PC-D  non-owner → fără UPDATE, intenția rămâne (trigger-ul din DB ar respinge)
//   PC-E  storage care ARUNCĂ (Safari „Block All Cookies") → fail-open, fără excepție
//   PC-F  cheie per restaurant: intenția lui A nu se aplică pe B
//   PR1   (lotul G1, recenzia CodeRabbit pe #358) locația nouă păstrează patch-ul
//         regional ÎNTREG — și dintr-o sursă românească cu monedă/fus propriu
//         (fără țară); o valoare stricată sau străină se citește ca null.
//   PR2   reîncercarea trimite DOAR câmpurile care încă diferă (moneda și fusul
//         aleși de mână la sursă, nu default-urile țării); totul deja la locul
//         lui → fără UPDATE, intenția se șterge. Mutația care pică: reîncercarea
//         doar cu țara (fusul și limba sursei pierdute).
//   PR3   UPDATE picat → intenția rămâne; reușit → se șterge
//   PR4   o țară de schimbat fără owner → fără UPDATE (mig 296); fără țară → merge
import { describe, it, expect } from 'vitest'
import {
  PENDING_COUNTRY_PREFIX,
  clearPendingCountry,
  readPendingCountry,
  retryPendingCountry,
  storePendingCountry,
  clearPendingRegional,
  readPendingRegional,
  retryPendingRegional,
  storePendingRegional,
  type CountryPatch,
  type KeyValueStorage,
} from '../pendingCountry'
import type { RegionalPatch } from '../countries'

function memStorage(): KeyValueStorage & { map: Map<string, string> } {
  const map = new Map<string, string>()
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  }
}

const throwing: KeyValueStorage = {
  getItem: () => {
    throw new Error('SecurityError')
  },
  setItem: () => {
    throw new Error('SecurityError')
  },
  removeItem: () => {
    throw new Error('SecurityError')
  },
}

describe('pendingCountry', () => {
  it('PC-A: RO / cod necunoscut → nimic păstrat', () => {
    const s = memStorage()
    storePendingCountry('r1', 'RO', s)
    storePendingCountry('r1', 'XX', s)
    expect(s.map.size).toBe(0)
    storePendingCountry('r1', 'DE', s)
    expect(s.map.get(PENDING_COUNTRY_PREFIX + 'r1')).toBe('DE')
    expect(readPendingCountry('r1', s)).toBe('DE')
  })

  it('PC-B: succes → șters; eșec (error sau throw) → păstrat', async () => {
    const s = memStorage()
    storePendingCountry('r1', 'DE', s)
    const calls: CountryPatch[] = []

    const failed = await retryPendingCountry({
      restaurantId: 'r1',
      currentCountry: 'RO',
      isOwner: true,
      update: async (p) => {
        calls.push(p)
        return { error: { message: 'network' } }
      },
      storage: s,
    })
    expect(failed).toBe('failed')
    expect(readPendingCountry('r1', s)).toBe('DE')

    const thrown = await retryPendingCountry({
      restaurantId: 'r1',
      currentCountry: 'RO',
      isOwner: true,
      update: async () => {
        throw new Error('offline')
      },
      storage: s,
    })
    expect(thrown).toBe('failed')
    expect(readPendingCountry('r1', s)).toBe('DE')

    const saved = await retryPendingCountry({
      restaurantId: 'r1',
      currentCountry: 'RO',
      isOwner: true,
      update: async (p) => {
        calls.push(p)
        return { error: null }
      },
      storage: s,
    })
    expect(saved).toBe('saved')
    expect(readPendingCountry('r1', s)).toBeNull()
    // Patch-ul complet: țară + monedă + fus (ca la onboarding).
    expect(calls[calls.length - 1]).toEqual({
      country: 'DE',
      currency: 'EUR',
      timezone: 'Europe/Berlin',
    })
  })

  it('PC-C: țara deja salvată → fără UPDATE, intenția se șterge', async () => {
    const s = memStorage()
    storePendingCountry('r1', 'DE', s)
    let called = false
    const res = await retryPendingCountry({
      restaurantId: 'r1',
      currentCountry: 'de',
      isOwner: true,
      update: async () => {
        called = true
        return { error: null }
      },
      storage: s,
    })
    expect(res).toBe('already_set')
    expect(called).toBe(false)
    expect(s.map.size).toBe(0)
  })

  it('PC-D: non-owner → fără UPDATE, intenția rămâne', async () => {
    const s = memStorage()
    storePendingCountry('r1', 'DE', s)
    let called = false
    const res = await retryPendingCountry({
      restaurantId: 'r1',
      currentCountry: 'RO',
      isOwner: false,
      update: async () => {
        called = true
        return { error: null }
      },
      storage: s,
    })
    expect(res).toBe('not_owner')
    expect(called).toBe(false)
    expect(readPendingCountry('r1', s)).toBe('DE')
  })

  it('PC-E: storage care aruncă → fail-open', async () => {
    expect(() => storePendingCountry('r1', 'DE', throwing)).not.toThrow()
    expect(readPendingCountry('r1', throwing)).toBeNull()
    expect(() => clearPendingCountry('r1', throwing)).not.toThrow()
    const res = await retryPendingCountry({
      restaurantId: 'r1',
      currentCountry: 'RO',
      isOwner: true,
      update: async () => ({ error: null }),
      storage: throwing,
    })
    expect(res).toBe('none')
    expect(
      await retryPendingCountry({
        restaurantId: 'r1',
        currentCountry: 'RO',
        isOwner: true,
        update: async () => ({ error: null }),
        storage: null,
      }),
    ).toBe('none')
  })

  it('PC-F: cheie per restaurant', async () => {
    const s = memStorage()
    storePendingCountry('rA', 'FR', s)
    let called = false
    const res = await retryPendingCountry({
      restaurantId: 'rB',
      currentCountry: 'RO',
      isOwner: true,
      update: async () => {
        called = true
        return { error: null }
      },
      storage: s,
    })
    expect(res).toBe('none')
    expect(called).toBe(false)
    expect(readPendingCountry('rA', s)).toBe('FR')
  })
})

describe('pendingCountry — setările regionale ale locației noi (lotul G1)', () => {
  it('PR1 patch-ul întreg, și dintr-o sursă românească; gunoiul → null', () => {
    const s = memStorage()
    storePendingRegional('r1', { country: 'DE', currency: 'USD', timezone: 'Europe/Berlin', language: 'de' }, s)
    expect(readPendingRegional('r1', s)).toEqual({
      country: 'DE',
      currency: 'USD',
      timezone: 'Europe/Berlin',
      language: 'de',
    })
    storePendingRegional('r2', { currency: 'EUR', timezone: 'Europe/London' }, s)
    expect(readPendingRegional('r2', s)).toEqual({ currency: 'EUR', timezone: 'Europe/London' })
    // Nimic de copiat → nimic păstrat.
    storePendingRegional('r3', { country: 'RO', currency: 'RON' }, s)
    expect(readPendingRegional('r3', s)).toBeNull()
    s.map.set('menuvia_pending_regional:r4', '{nu e json')
    expect(readPendingRegional('r4', s)).toBeNull()
    s.map.set('menuvia_pending_regional:r5', JSON.stringify({ timezone: 'Marte/Olimp', currency: 'XXX' }))
    expect(readPendingRegional('r5', s)).toBeNull()
    clearPendingRegional('r1', s)
    expect(readPendingRegional('r1', s)).toBeNull()
  })

  it('PR2 doar câmpurile care încă diferă; totul la locul lui → fără UPDATE', async () => {
    const s = memStorage()
    storePendingRegional('r1', { country: 'DE', currency: 'USD', timezone: 'Europe/Berlin', language: 'de' }, s)
    const sent: RegionalPatch[] = []
    const res = await retryPendingRegional({
      restaurantId: 'r1',
      current: { country: 'DE', currency: 'RON', timezone: 'Europe/Bucharest', language: 'de' },
      isOwner: true,
      update: async (p) => {
        sent.push(p)
        return { error: null }
      },
      storage: s,
    })
    expect(res).toBe('saved')
    expect(sent).toEqual([{ currency: 'USD', timezone: 'Europe/Berlin' }])
    expect(readPendingRegional('r1', s)).toBeNull()

    storePendingRegional('r2', { currency: 'EUR' }, s)
    const none: RegionalPatch[] = []
    const done = await retryPendingRegional({
      restaurantId: 'r2',
      current: { country: 'RO', currency: 'EUR' },
      isOwner: true,
      update: async (p) => {
        none.push(p)
        return { error: null }
      },
      storage: s,
    })
    expect(done).toBe('already_set')
    expect(none).toEqual([])
    expect(readPendingRegional('r2', s)).toBeNull()
  })

  it('PR3 UPDATE picat → intenția rămâne', async () => {
    const s = memStorage()
    storePendingRegional('r1', { timezone: 'Europe/London' }, s)
    const failed = await retryPendingRegional({
      restaurantId: 'r1',
      current: { timezone: 'Europe/Bucharest' },
      isOwner: true,
      update: async () => ({ error: { message: 'boom' } }),
      storage: s,
    })
    expect(failed).toBe('failed')
    expect(readPendingRegional('r1', s)).toEqual({ timezone: 'Europe/London' })
    const thrown = await retryPendingRegional({
      restaurantId: 'r1',
      current: { timezone: 'Europe/Bucharest' },
      isOwner: true,
      update: async () => {
        throw new Error('net')
      },
      storage: s,
    })
    expect(thrown).toBe('failed')
    expect(readPendingRegional('r1', s)).not.toBeNull()
    expect(await retryPendingRegional({ restaurantId: 'nimic', current: {}, isOwner: true, update: async () => ({ error: null }), storage: s })).toBe('none')
  })

  it('PR4 țara cere owner-ul; fără țară, reîncercarea merge', async () => {
    const s = memStorage()
    storePendingRegional('r1', { country: 'FR', currency: 'EUR' }, s)
    let calls = 0
    const res = await retryPendingRegional({
      restaurantId: 'r1',
      current: { country: 'RO', currency: 'RON' },
      isOwner: false,
      update: async () => {
        calls += 1
        return { error: null }
      },
      storage: s,
    })
    expect(res).toBe('not_owner')
    expect(calls).toBe(0)
    storePendingRegional('r2', { currency: 'EUR' }, s)
    const ok = await retryPendingRegional({
      restaurantId: 'r2',
      current: { currency: 'RON' },
      isOwner: false,
      update: async () => {
        calls += 1
        return { error: null }
      },
      storage: s,
    })
    expect(ok).toBe('saved')
    expect(calls).toBe(1)
  })
})

// Refuzul MONEDEI la reîncercare (recenzia lotului M1, mig 334). Prefixul LCR
// verificat cu grep în src/, tests/, e2e/, supabase/, docs/ și CLAUDE.md.
//   LCR1 intenția are moneda + limba, serverul refuză moneda (hint
//        `fiscal_currency_ron_only`) → a doua cerere pleacă FĂRĂ monedă, cu
//        limba; rezultatul e 'saved_without_currency' și intenția se șterge.
//        Mutația care pică: reîncercarea fără fallback (rezultat 'failed',
//        intenția rămâne și se retrimite, refuzată, la fiecare încărcare).
//   LCR2 doar moneda de copiat → fără a doua cerere, intenția se șterge (bucla
//        se oprește). Mutația care pică: refuzul tratat ca eșec obișnuit.
//   LCR3 a doua cerere pică și ea → intenția rămâne, dar FĂRĂ monedă: următoarea
//        încărcare nu mai trimite moneda. Mutația care pică: intenția lăsată
//        neatinsă (cu moneda) până la succes.
//   LCR4 control POZITIV: un eșec cu ALT hint (sau fără hint) rămâne 'failed',
//        fără a doua cerere, cu intenția neatinsă — altfel orice blip ar
//        arunca tăcut moneda.
//   LCR5 (recenzia CodeRabbit pe #402) o salvare din Setări ȘTERGE sau
//        ÎNLOCUIEȘTE intenția cât prima cerere e în aer → refuzul monedei NU
//        mai declanșează fallback-ul: 'superseded', o SINGURĂ cerere, intenția
//        rămâne cum a lăsat-o Setările (ștearsă / cea nouă). Mutația care pică:
//        verificarea `readRawPendingRegional(...) !== raw` scoasă (a doua
//        cerere scrie limba veche 'en' peste 'de' salvat și repune intenția).
//        Control POZITIV: LCR1 (intenție neschimbată → fallback-ul normal).
describe('pendingCountry — moneda refuzată de server (mig 334)', () => {
  const REFUSED = { message: 'refuz', code: '23514', hint: 'fiscal_currency_ron_only' }

  it('LCR1 moneda refuzată → restul pleacă fără ea, intenția se șterge', async () => {
    const s = memStorage()
    storePendingRegional('r1', { currency: 'EUR', language: 'en' }, s)
    const sent: RegionalPatch[] = []
    const res = await retryPendingRegional({
      restaurantId: 'r1',
      current: { country: 'RO', currency: 'RON', timezone: 'Europe/Bucharest', language: 'ro' },
      isOwner: true,
      update: async (p) => {
        sent.push(p)
        return { error: p.currency ? REFUSED : null }
      },
      storage: s,
    })
    expect(res).toBe('saved_without_currency')
    expect(sent).toEqual([{ currency: 'EUR', language: 'en' }, { language: 'en' }])
    expect(readPendingRegional('r1', s)).toBeNull()
  })

  it('LCR2 doar moneda → fără a doua cerere, bucla se oprește', async () => {
    const s = memStorage()
    storePendingRegional('r1', { currency: 'EUR' }, s)
    const sent: RegionalPatch[] = []
    const res = await retryPendingRegional({
      restaurantId: 'r1',
      current: { country: 'RO', currency: 'RON' },
      isOwner: true,
      update: async (p) => {
        sent.push(p)
        return { error: REFUSED }
      },
      storage: s,
    })
    expect(res).toBe('saved_without_currency')
    expect(sent).toEqual([{ currency: 'EUR' }])
    expect(readPendingRegional('r1', s)).toBeNull()
  })

  it('LCR3 a doua cerere pică → intenția rămâne, fără monedă', async () => {
    const s = memStorage()
    storePendingRegional('r1', { currency: 'EUR', timezone: 'Europe/London', language: 'en' }, s)
    const res = await retryPendingRegional({
      restaurantId: 'r1',
      current: { country: 'RO', currency: 'RON', timezone: 'Europe/Bucharest', language: 'ro' },
      isOwner: true,
      update: async (p) => ({ error: p.currency ? REFUSED : { message: 'blip' } }),
      storage: s,
    })
    expect(res).toBe('failed')
    expect(readPendingRegional('r1', s)).toEqual({ timezone: 'Europe/London', language: 'en' })
    // Și o excepție la a doua cerere lasă tot intenția fără monedă.
    storePendingRegional('r2', { currency: 'EUR', language: 'en' }, s)
    const thrown = await retryPendingRegional({
      restaurantId: 'r2',
      current: { country: 'RO', currency: 'RON', language: 'ro' },
      isOwner: true,
      update: async (p) => {
        if (p.currency) return { error: REFUSED }
        throw new Error('net')
      },
      storage: s,
    })
    expect(thrown).toBe('failed')
    expect(readPendingRegional('r2', s)).toEqual({ language: 'en' })
  })

  it('LCR5 intenția ștearsă / înlocuită între timp → fără fallback', async () => {
    // (a) Setările salvează limba 'de' și ȘTERG intenția în timpul cererii.
    const s = memStorage()
    storePendingRegional('r1', { currency: 'EUR', language: 'en' }, s)
    const sent: RegionalPatch[] = []
    const res = await retryPendingRegional({
      restaurantId: 'r1',
      current: { country: 'RO', currency: 'RON', language: 'ro' },
      isOwner: true,
      update: async (p) => {
        sent.push(p)
        clearPendingRegional('r1', s)
        return { error: p.currency ? REFUSED : null }
      },
      storage: s,
    })
    expect(res).toBe('superseded')
    expect(sent).toEqual([{ currency: 'EUR', language: 'en' }])
    expect(readPendingRegional('r1', s)).toBeNull()

    // (b) intenția e ÎNLOCUITĂ (altă locație copiată peste) → rămâne cea nouă.
    storePendingRegional('r2', { currency: 'EUR', language: 'en' }, s)
    const sent2: RegionalPatch[] = []
    const res2 = await retryPendingRegional({
      restaurantId: 'r2',
      current: { country: 'RO', currency: 'RON', language: 'ro' },
      isOwner: true,
      update: async (p) => {
        sent2.push(p)
        storePendingRegional('r2', { timezone: 'Europe/Paris' }, s)
        return { error: p.currency ? REFUSED : null }
      },
      storage: s,
    })
    expect(res2).toBe('superseded')
    expect(sent2).toHaveLength(1)
    expect(readPendingRegional('r2', s)).toEqual({ timezone: 'Europe/Paris' })
  })

  it('LCR4 control: alt eșec rămâne eșec, intenția neatinsă', async () => {
    const s = memStorage()
    storePendingRegional('r1', { currency: 'EUR', language: 'en' }, s)
    for (const error of [{ message: 'blip' }, { message: 'refuz', hint: 'country_owner_only' }]) {
      const sent: RegionalPatch[] = []
      const res = await retryPendingRegional({
        restaurantId: 'r1',
        current: { country: 'RO', currency: 'RON', language: 'ro' },
        isOwner: true,
        update: async (p) => {
          sent.push(p)
          return { error }
        },
        storage: s,
      })
      expect(res).toBe('failed')
      expect(sent).toEqual([{ currency: 'EUR', language: 'en' }])
      expect(readPendingRegional('r1', s)).toEqual({ currency: 'EUR', language: 'en' })
    }
  })
})
