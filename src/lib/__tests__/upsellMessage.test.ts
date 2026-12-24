// src/lib/__tests__/upsellMessage.test.ts
// Mesajul sugestiilor din coș: implicitul VECHI (cu emoji) nu mai ajunge la
// oaspete, dar textul scris de restaurant rămâne neatins. (Prefixul QU:
// verificat cu grep în src/, tests/, e2e/, nefolosit înainte.)
//   QU1  valoarea implicită a coloanei, citită DIN mig 023, e recunoscută.
//        Mutația care pică: româna scoasă din LEGACY_DEFAULTS.
//   QU2  ce salva Setări în cele 7 limbi ale meniului e recunoscut. Mutația
//        care pică: oricare dintre cele 7 texte scos sau schimbat.
//   QU3  potrivirea e EXACTĂ: textul restaurantului trece neschimbat, cu
//        emoji-urile lui, iar implicitul de azi (fără emoji) la fel. Mutația
//        care pică: orice mesaj care începe cu emoji tratat drept implicit.
//   QU4  implicitul NOU al coloanei, citit DIN mig 345, e același text pe care îl
//        salvează Setări în română; pe un meniu cu altă limbă de bază nu e un
//        mesaj al localului, deci oaspetele primește textul în limba meniului,
//        nu unul românesc. Mutația care pică: garda pe limbă scoasă.
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, it, expect } from 'vitest'
import { customUpsellMessage } from '../upsellMessage'
import { checkoutSuggestionDefaultMessage } from '../settingsLang'
import { MENU_LANGS } from '../i18nMenu'

const MIG_023 = 'supabase/migrations/20260525002100_migration_023_product_extras.sql'
const MIG_345 =
  'supabase/migrations/20261224230000_migration_345_cart_suggestion_default_no_emoji.sql'

// Istorie: textele salvate de Setări până la scoaterea emoji-ului. Nu se
// recalculează din implicitele de azi — acelea se pot schimba, rândurile nu.
const SAVED_BEFORE: Readonly<Record<string, string>> = {
  ro: '🍰 Înainte să trimiți... ai vrea ceva în plus?',
  en: '🍰 Before you send… would you like anything else?',
  de: '🍰 Bevor du bestellst … darf es noch etwas sein?',
  fr: '🍰 Avant d’envoyer… envie d’autre chose ?',
  it: '🍰 Prima di inviare… vuoi qualcos’altro?',
  hu: '🍰 Mielőtt elküldöd… kérsz még valamit?',
  es: '🍰 Antes de enviar… ¿quieres algo más?',
}

describe('mesajul sugestiilor din coș (customUpsellMessage)', () => {
  it('QU1 implicitul coloanei din mig 023 nu e un mesaj al restaurantului', () => {
    const sql = readFileSync(resolve(process.cwd(), MIG_023), 'utf8')
    const stored = /"message":\s*"([^"]+)"/.exec(sql)?.[1]
    expect(stored).toBe(SAVED_BEFORE.ro)
    expect(customUpsellMessage(stored, 'ro')).toBeUndefined()
  })

  it('QU2 nici implicitele salvate de Setări, în cele 7 limbi', () => {
    expect(Object.keys(SAVED_BEFORE).sort()).toEqual(MENU_LANGS.map((l) => l.code).sort())
    for (const [lang, saved] of Object.entries(SAVED_BEFORE)) {
      expect(customUpsellMessage(saved, lang), lang).toBeUndefined()
    }
  })

  it('QU3 textul restaurantului rămâne întocmai, inclusiv emoji-urile lui', () => {
    for (const own of [
      '🍕 Încă o felie?',
      '🍰 Tortul zilei: ciocolată',
      '🍕 Înainte să trimiți... ai vrea ceva în plus?',
      'Un espresso la final?',
      '',
    ]) {
      for (const lang of ['ro', 'de']) expect(customUpsellMessage(own, lang), lang).toBe(own)
    }
    for (const { code } of MENU_LANGS) {
      const today = checkoutSuggestionDefaultMessage(code)
      expect(customUpsellMessage(today, code), code).toBe(today)
    }
    expect(customUpsellMessage(null, 'ro')).toBeUndefined()
    expect(customUpsellMessage(undefined, 'ro')).toBeUndefined()
  })

  it('QU4 implicitul nou al coloanei: textul românesc nu ajunge pe un meniu în altă limbă', () => {
    const sql = readFileSync(resolve(process.cwd(), MIG_345), 'utf8')
    const stored = /"message":\s*"([^"]+)"/.exec(sql)?.[1]
    expect(stored).toBe(checkoutSuggestionDefaultMessage('ro'))
    expect(customUpsellMessage(stored, 'ro')).toBe(stored)
    for (const { code } of MENU_LANGS.filter((l) => l.code !== 'ro')) {
      expect(customUpsellMessage(stored, code), code).toBeUndefined()
    }
  })
})
