// Regulile pure ale formularului de Setări (lotul C7c, lib/settingsForm.ts).
// (Prefixul SY: verificat cu grep în src/, tests/, e2e/, supabase/, docs și
// CLAUDE.md, nefolosit înainte.)
//   SY1  orele de ridicare: validarea acceptă ce CITEȘTE `buildPickupSlots`
//        (recenzia lotului C7c — varianta strictă HH:MM respingea „9:00" și
//        „24:00", valori salvate din câmpul vechi cu care oaspeții comandă).
//        Respinse: formele care dau ZERO sloturi („9", „9.00", „9 AM", gol,
//        ne-text) și cele fără sens („25:00", „09:60", „9:"). Testul
//        compară cu `buildPickupSlots` însuși, pe o oră fixă: orice oră
//        acceptată produce sloturi și ca deschidere, și ca închidere. Mutațiile
//        care pică: regexul strict de dinainte (`9:00`/`24:00` respinse) sau
//        unul slăbit la `/\d+:\d+/` / scos („9" ar trece cu zero sloturi).
//   SY6  valoarea pentru `<input type="time">` (care golește orice nu e
//        „HH:MM"): „9:00" → „09:00", „9:5" → „09:05", „24:00" → „00:00",
//        secundele cad; ilizibil → „" (câmp gol cu eroare). Mutația care pică:
//        valoarea brută dată câmpului (o oră bună ar apărea goală).
//   SY7  „24:MM" (după miezul nopții, salvat din câmpul vechi) și secundele cu
//        fracții sunt acceptate și produc sloturi; câmpul `type="time"` arată
//        „00:MM". Recenzia lotului C7c: „24:30" bloca „Salvează" pe „Comenzi"
//        deși oaspeții comandă cu el. Mutația care pică: garda veche
//        `hour === 24 && minute !== 0`. Control pozitiv: „25:00" rămâne
//        respins (mai strict decât `buildPickupSlots`, deliberat).
//   SY9  „24:MM” NU e aceeași fereastră ca „00:MM” (recenzia CodeRabbit pe
//        #415): la 00:10 cu deschiderea 08:00, `buildPickupSlots` dă pe
//        „24:30” sloturile de azi de la 08:00, iar pe „00:30” doar restul
//        serii de ieri — de aceea `pickupLegacyNextDay` semnalează valoarea
//        veche lângă câmpul `type="time"` (care le arată pe amândouă „00:30”).
//        Mutația care pică: `pickupLegacyNextDay` care întoarce mereu `null`
//        (sau și pentru „24:00”/„00:30”). Control pozitiv: „24:00” dă exact
//        fereastra lui „00:00”, deci nu e semnalat.
//   SY8  slug-ul se compară NORMALIZAT ca în RPC (mig 148): „bistro-test-",
//        „Bistro--Test" = slug-ul salvat → fără RPC și fără confirmare;
//        normalizarea dă adresa din titlu („pizza--roma" → „pizza-roma").
//        Mutația care pică: comparația pe textul brut (de dinainte). Control
//        pozitiv: un slug cu adevărat nou cere RPC și confirmare; un text care
//        se normalizează la gol tot pleacă la server (îl refuză cu mesaj).
//   SY2  minutele: doar un întreg ÎN plajă intră în formular; gol, fracție,
//        sub/peste plajă = `null` (câmpul păstrează textul, nu sare înapoi).
//        Mutația care pică: `parseInt` lejer („20.5" → 20, „45abc" → 45).
//   SY3  la ieșire: un întreg în afara plajei se aduce la capăt (300 → 240,
//        4 → 5); gol / ne-numeric rămâne `null` (eroare, nu o valoare ghicită).
//        Mutația care pică: `clampMinutes('')` → min (golul ar deveni 5).
//   SY4  „Salvează" de sus doar pe secțiunile cu formular: Restaurant și
//        Aspect meniu da (orice plan), Abonament & cont nu, iar „Comenzi" doar
//        cu ridicare sau comenzi — Planul 1, free și planul NECUNOSCUT nu.
//        Mutația care pică: regula veche `section !== 'account'`.
//   SY5  confirmarea slug-ului doar când moare o adresă VECHE: schimbare reală
//        da; același slug, slug nou gol sau niciun slug salvat nu.
import { describe, it, expect } from 'vitest'
import {
  PICKUP_LEAD_RANGE,
  PICKUP_SLOT_RANGE,
  clampMinutes,
  isPickupTime,
  parseMinutes,
  pickupTimeInputValue,
  pickupLegacyNextDay,
  normalizeSlugLikeServer,
  sectionHasFormFields,
  slugChangeNeedsConfirm,
  slugNeedsRpc,
} from '../settingsForm'
import { buildPickupSlots } from '../pickupSlots'
import { surfaceFor } from './planSurfaceFixtures'

describe('settingsForm — ridicarea', () => {
  it('SY1: ora de ridicare e acceptată exact când produce sloturi', () => {
    // 08:00 la București; 08:00–21:00 cu 20 min pregătire are sloturi.
    const now = new Date('2026-11-28T06:00:00Z')
    const slots = (start: string, end: string) =>
      buildPickupSlots(
        {
          min_lead_time_minutes: 20,
          slot_interval_minutes: 15,
          open_hours: { start, end },
        },
        now,
        'Europe/Bucharest',
      ).length
    const OK = ['09:00', '9:00', '9:5', '23:59', '00:00', '24:00', '21:00:00', '12:30', ' 09:00']
    for (const ok of OK) {
      expect(isPickupTime(ok), ok).toBe(true)
      // Paritate cu oaspeții: ce acceptă validarea, `buildPickupSlots` citește.
      expect(slots(ok, '23:00'), `${ok} ca deschidere`).toBeGreaterThan(0)
      expect(slots('08:00', ok), `${ok} ca închidere`).toBeGreaterThan(0)
    }
    // Zero sloturi pentru oaspeți — respinse (blochează „Salvează").
    for (const bad of ['9', '9.00', '9 AM', '']) {
      expect(isPickupTime(bad), bad).toBe(false)
      expect(slots(bad, '23:00'), `${bad} ca deschidere`).toBe(0)
    }
    // Fără sens (sau ne-text) — respinse, deși unele s-ar citi cumva.
    for (const bad of ['25:00', '24:60', '09:60', '9:', '-1:00', null, undefined, 900])
      expect(isPickupTime(bad), String(bad)).toBe(false)
  })

  it('SY6: valoarea dată câmpului `type="time"` e „HH:MM"', () => {
    expect(pickupTimeInputValue('09:00')).toBe('09:00')
    expect(pickupTimeInputValue('9:00')).toBe('09:00')
    expect(pickupTimeInputValue('9:5')).toBe('09:05')
    expect(pickupTimeInputValue('24:00')).toBe('00:00')
    expect(pickupTimeInputValue('21:00:00')).toBe('21:00')
    expect(pickupTimeInputValue(' 09:00')).toBe('09:00')
    for (const bad of ['9', '9.00', '', '25:00', null, undefined])
      expect(pickupTimeInputValue(bad), String(bad)).toBe('')
  })

  it('SY7: „24:MM" și secundele cu fracții sunt ore valide', () => {
    const now = new Date('2026-11-28T06:00:00Z')
    const slots = (start: string, end: string) =>
      buildPickupSlots(
        { min_lead_time_minutes: 20, slot_interval_minutes: 15, open_hours: { start, end } },
        now,
        'Europe/Bucharest',
      ).length
    for (const ok of ['24:30', '24:59', '12:30:15.250']) {
      expect(isPickupTime(ok), ok).toBe(true)
      expect(slots('08:00', ok), `${ok} ca închidere`).toBeGreaterThan(0)
    }
    expect(pickupTimeInputValue('24:30')).toBe('00:30')
    expect(pickupTimeInputValue('12:30:15.250')).toBe('12:30')
    // Control pozitiv: fără sens rămâne respins.
    expect(isPickupTime('25:00')).toBe(false)
    expect(isPickupTime('12:30:15.2500')).toBe(false)
  })

  it('SY9: închiderea veche „24:MM” e semnalată, fiindcă nu e „00:MM”', () => {
    // 00:10 la București (29 nov.), deschiderea 08:00.
    const now = new Date('2026-11-28T22:10:00Z')
    const slots = (end: string) =>
      buildPickupSlots(
        {
          min_lead_time_minutes: 0,
          slot_interval_minutes: 15,
          open_hours: { start: '08:00', end },
        },
        now,
        'Europe/Bucharest',
      )
    expect(slots('24:30')).not.toEqual(slots('00:30'))
    expect(slots('24:30').length).toBeGreaterThan(slots('00:30').length)
    expect(pickupLegacyNextDay('24:30')).toBe('24:30')
    expect(pickupLegacyNextDay('24:5')).toBe('24:05')
    expect(pickupLegacyNextDay(' 24:59:00')).toBe('24:59')
    // Control pozitiv: „24:00” = „00:00” (aceleași sloturi), deci nesemnalat.
    expect(slots('24:00')).toEqual(slots('00:00'))
    for (const plain of ['24:00', '00:30', '09:00', '9', '25:30', '', null, undefined])
      expect(pickupLegacyNextDay(plain), String(plain)).toBeNull()
  })

  it('SY2: minutele intră în formular doar ca întreg în plajă', () => {
    expect(parseMinutes('20', PICKUP_LEAD_RANGE)).toBe(20)
    expect(parseMinutes(' 45 ', PICKUP_LEAD_RANGE)).toBe(45)
    expect(parseMinutes('240', PICKUP_LEAD_RANGE)).toBe(240)
    expect(parseMinutes('5', PICKUP_LEAD_RANGE)).toBe(5)
    for (const bad of ['', '4', '241', '20.5', '45abc', '-10', 'abc'])
      expect(parseMinutes(bad, PICKUP_LEAD_RANGE), bad).toBeNull()
    expect(parseMinutes('60', PICKUP_SLOT_RANGE)).toBe(60)
    expect(parseMinutes('61', PICKUP_SLOT_RANGE)).toBeNull()
  })

  it('SY3: la ieșire, întregul se aduce în plajă; golul rămâne eroare', () => {
    expect(clampMinutes('300', PICKUP_LEAD_RANGE)).toBe(240)
    expect(clampMinutes('4', PICKUP_LEAD_RANGE)).toBe(5)
    expect(clampMinutes('45', PICKUP_LEAD_RANGE)).toBe(45)
    expect(clampMinutes('90', PICKUP_SLOT_RANGE)).toBe(60)
    for (const bad of ['', '  ', 'abc', '20.5'])
      expect(clampMinutes(bad, PICKUP_LEAD_RANGE), bad).toBeNull()
  })
})

describe('settingsForm — secțiunile și slug-ul', () => {
  it('SY4: „Salvează" doar unde secțiunea are câmpuri de formular', () => {
    for (const surface of [null, surfaceFor('free'), surfaceFor('starter'), surfaceFor('pro')]) {
      expect(sectionHasFormFields('restaurant', surface)).toBe(true)
      expect(sectionHasFormFields('menu', surface)).toBe(true)
      expect(sectionHasFormFields('account', surface)).toBe(false)
    }
    // „Meniu QR" pe Planul 1 / free / plan necunoscut: doar carduri auto.
    expect(sectionHasFormFields('orders', null)).toBe(false)
    expect(sectionHasFormFields('orders', surfaceFor('free'))).toBe(false)
    expect(sectionHasFormFields('orders', surfaceFor('starter'))).toBe(false)
    // Control pozitiv: cu comenzi / ridicare, formularul există.
    expect(sectionHasFormFields('orders', surfaceFor('growth'))).toBe(true)
    expect(sectionHasFormFields('orders', surfaceFor('pro'))).toBe(true)
  })

  it('SY5: confirmarea slug-ului doar când moare o adresă veche', () => {
    expect(slugChangeNeedsConfirm('bistro-test', 'bistro-nou')).toBe(true)
    expect(slugChangeNeedsConfirm('bistro-test', 'bistro-test')).toBe(false)
    expect(slugChangeNeedsConfirm('bistro-test', '')).toBe(false)
    expect(slugChangeNeedsConfirm(null, 'bistro-nou')).toBe(false)
    expect(slugChangeNeedsConfirm(undefined, 'bistro-nou')).toBe(false)
    expect(slugChangeNeedsConfirm('', 'bistro-nou')).toBe(false)
  })
})

describe('settingsForm — slug-ul normalizat ca serverul', () => {
  it('SY8: slug-ul care se normalizează la cel salvat nu cere nici RPC, nici confirmare', () => {
    expect(normalizeSlugLikeServer('bistro-test-')).toBe('bistro-test')
    expect(normalizeSlugLikeServer(' Pizza--Roma ')).toBe('pizza-roma')
    expect(normalizeSlugLikeServer('pizza---bar')).toBe('pizza-bar')
    expect(normalizeSlugLikeServer(null)).toBe('')
    for (const same of ['bistro-test-', '-bistro-test', 'bistro--test', 'Bistro-Test', 'bistro-test']) {
      expect(slugNeedsRpc('bistro-test', same), same).toBe(false)
      expect(slugChangeNeedsConfirm('bistro-test', same), same).toBe(false)
    }
    // Control pozitiv: un slug cu adevărat nou.
    expect(slugNeedsRpc('bistro-test', 'bistro-nou-')).toBe(true)
    expect(slugChangeNeedsConfirm('bistro-test', 'bistro-nou-')).toBe(true)
    // Gol după normalizare: serverul îl refuză cu mesaj — nu se aruncă tăcut,
    // dar nici nu se confirmă o adresă care n-ar exista.
    expect(slugNeedsRpc('bistro-test', '---')).toBe(true)
    expect(slugChangeNeedsConfirm('bistro-test', '---')).toBe(false)
    // Câmp gol: nimic de trimis.
    expect(slugNeedsRpc('bistro-test', '  ')).toBe(false)
  })
})
