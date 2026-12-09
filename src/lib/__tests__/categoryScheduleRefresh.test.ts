// Programul categoriei pe paginile oaspetelui — runda de recenzie pe #423.
//
//   C4B-T1  `withFreshTimeZone` aplică fusul adus de reîncărcarea meniului:
//           obiect NOU doar când fusul chiar s-a schimbat; ACELAȘI obiect când
//           e identic sau răspunsul n-a adus un fus (cerere picată → null,
//           șir gol). Mutațiile care pică: întoarcerea mereu a lui `prev`
//           (fusul nou nu ajunge niciodată pe pagină) / mereu un obiect nou
//           (re-randări și efecte repornite la fiecare reîncărcare) / un fus
//           gol scris peste cel valid. Control pozitiv: New York → București
//           produce obiectul nou cu fusul nou.
//   C4B-T2  ambele pagini (QR, /m) reîncarcă fusul ODATĂ cu meniul și îl aplică
//           prin `withFreshTimeZone` — `get_menu_version` (mig 335) include
//           acum fusul, deci fără asta reîncărcarea ar judeca programul tot în
//           fusul vechi. Mutația care pică: `refreshMenu` doar cu
//           `fetchMenuForRestaurant` (corpul de dinainte).
//   C4B-T3  o cerere de fus PICATĂ nu mută baza versiunii (follow-up CodeRabbit
//           pe #423): `settleTimeZoneFetch` deosebește eșecul (`failed: true`)
//           de „nimic nou" (răspuns valid, inclusiv `null` = token/slug
//           inexistent, și același fus), iar ambele pagini întorc `!tz.failed`
//           după ce au aplicat meniul — `useMenuVersionRefetch` (MV4) păstrează
//           baza pe `false` și reîncearcă la următoarea revenire. Mutațiile care
//           pică: `.catch(() => null)` + `return true` în `refreshMenu` (corpul
//           de dinainte — o schimbare DOAR de fus era pierdută tot restul
//           vizitei) / un helper care tratează `null` sau răspunsul neschimbat
//           drept eșec (reîncercare la nesfârșit pe un token revocat) / unul
//           care aruncă la eșec (meniul proaspăt nu s-ar mai aplica). Control
//           pozitiv: o cerere reușită cu fusul neschimbat → `failed: false`, iar
//           `withFreshTimeZone` întoarce același obiect (fără re-randare).
//   C4B-L1  limbile oferite oaspetelui se derivă din meniul ÎNTREG
//           (`allCategories`), nu din cel filtrat pe program: o traducere care
//           stă doar în „Mic dejun” nu dispare la 11:00 (limba aleasă ar fi
//           resetată la română). Comportamental: `availableMenuLangs` pe lista
//           filtrată pierde `de`, pe cea întreagă îl păstrează (controlul care
//           arată de ce contează sursa). Structural: ambele pagini îl cheamă cu
//           `allCategories`. Mutația care pică: `availableMenuLangs(categories, …)`.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { guestVisibleCategories, settleTimeZoneFetch, withFreshTimeZone } from '../categorySchedule'
import { availableMenuLangs } from '../i18nMenu'

const read = (f: string): string => readFileSync(resolve(process.cwd(), f), 'utf8')

// Corpul lui `refreshMenu` dintr-o pagină (până la închiderea useCallback-ului).
function refreshMenuBody(src: string): string {
  const start = src.indexOf('const refreshMenu = useCallback(')
  expect(start).toBeGreaterThan(-1)
  const end = src.indexOf('useMenuVersionRefetch(menuRestaurantId, refreshMenu)', start)
  expect(end).toBeGreaterThan(start)
  return src.slice(start, end)
}

describe('C4B-T1 withFreshTimeZone', () => {
  const ny = { id: 'r1', timezone: 'America/New_York' }

  it('fus schimbat → obiect nou cu fusul nou (control pozitiv)', () => {
    const next = withFreshTimeZone(ny, 'Europe/Bucharest')
    expect(next).not.toBe(ny)
    expect(next).toEqual({ id: 'r1', timezone: 'Europe/Bucharest' })
  })

  it('același fus → același obiect (fără re-randare)', () => {
    expect(withFreshTimeZone(ny, 'America/New_York')).toBe(ny)
  })

  it('răspuns fără fus (cerere picată, gol, alt tip) → nimic schimbat', () => {
    expect(withFreshTimeZone(ny, undefined)).toBe(ny)
    expect(withFreshTimeZone(ny, null)).toBe(ny)
    expect(withFreshTimeZone(ny, '')).toBe(ny)
    expect(withFreshTimeZone(ny, '   ')).toBe(ny)
    expect(withFreshTimeZone(ny, 42)).toBe(ny)
  })

  it('un restaurant fără fus primește fusul proaspăt', () => {
    const bare: { id: string; timezone?: string | null } = { id: 'r2' }
    expect(withFreshTimeZone(bare, 'Europe/Bucharest').timezone).toBe('Europe/Bucharest')
  })
})

describe('C4B-T2 reîncărcarea meniului aduce și fusul', () => {
  it('QR: refreshMenu cere fusul (resolveQrToken) și îl aplică pe ctx.restaurant', () => {
    const body = refreshMenuBody(read('src/pages/QrMenuPage.tsx'))
    expect(body).toMatch(/settleTimeZoneFetch\(resolveQrToken\(token\)\)/)
    expect(body).toMatch(/withFreshTimeZone\(prev\.restaurant, tz\.value\?\.restaurant\.timezone\)/)
  })

  it('/m: refreshMenu cere fusul (fetchRestaurantBySlug) și îl aplică pe restaurant', () => {
    const body = refreshMenuBody(read('src/pages/PublicMenuPage.tsx'))
    expect(body).toMatch(/settleTimeZoneFetch\(fetchRestaurantBySlug\(slug\)\)/)
    expect(body).toMatch(/withFreshTimeZone\(prev, tz\.value\?\.timezone\)/)
  })
})

describe('C4B-T3 fus necitit → baza versiunii rămâne, reîncercare la revenire', () => {
  it('cerere respinsă → failed: true, fără să arunce', async () => {
    const r = await settleTimeZoneFetch(Promise.reject(new Error('rețea')))
    expect(r).toEqual({ failed: true, value: null })
  })

  it('cerere reușită cu fusul neschimbat → failed: false (control pozitiv)', async () => {
    const prev: { id: string; timezone?: string | null } = { id: 'r1', timezone: 'Europe/Bucharest' }
    const r = await settleTimeZoneFetch(Promise.resolve({ timezone: 'Europe/Bucharest' }))
    expect(r.failed).toBe(false)
    expect(withFreshTimeZone(prev, r.value?.timezone)).toBe(prev)
  })

  it('răspuns null (token/slug inexistent) nu e eșec — nu reîncercăm la nesfârșit', async () => {
    const r = await settleTimeZoneFetch(Promise.resolve(null))
    expect(r).toEqual({ failed: false, value: null })
  })

  it('ambele pagini raportează succesul DOAR cu fusul citit', () => {
    for (const f of ['src/pages/QrMenuPage.tsx', 'src/pages/PublicMenuPage.tsx']) {
      const body = refreshMenuBody(read(f))
      expect(body, f).toMatch(/return !tz\.failed/)
      expect(body, f).not.toMatch(/\.catch\(\(\) => null\)/)
      expect(body, f).not.toMatch(/return true/)
    }
  })
})

describe('C4B-L1 limbile oferite nu depind de programul categoriilor', () => {
  // „Mic dejun” (07–11) e singura categorie tradusă în germană.
  // Tip explicit: altfel `{}` se inferă `{ de?: undefined }`, incompatibil cu Translations.
  const all: Array<{
    id: string
    available_from?: string
    available_until?: string
    translations: Record<string, { name: string }>
    products: never[]
  }> = [
    {
      id: 'c1',
      available_from: '07:00:00',
      available_until: '11:00:00',
      translations: { de: { name: 'Frühstück' } },
      products: [],
    },
    { id: 'c2', translations: {}, products: [] },
  ]

  it('meniul filtrat la 12:00 pierde limba; meniul întreg o păstrează', () => {
    const noon = new Date('2026-12-07T12:00:00+02:00')
    const shown = guestVisibleCategories(all, 'Europe/Bucharest', noon)
    expect(shown.map((c) => c.id)).toEqual(['c2'])
    expect(availableMenuLangs(shown, [], 'ro')).not.toContain('de')
    expect(availableMenuLangs(all, [], 'ro')).toContain('de')
  })

  it('ambele pagini derivă limbile din allCategories', () => {
    for (const f of ['src/pages/QrMenuPage.tsx', 'src/pages/PublicMenuPage.tsx']) {
      const src = read(f)
      expect(src, f).toMatch(/availableMenuLangs\(allCategories, /)
      expect(src, f).not.toMatch(/availableMenuLangs\(categories, /)
    }
  })
})
