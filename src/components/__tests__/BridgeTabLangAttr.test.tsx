// Atributul `lang` al filei Bridge = limba dicționarului SERVIT (recenzia
// CodeRabbit pe #398). Pe Planul 2 învelișul din DashboardPage nu declară
// limba, deci fără atribut pe rădăcina filei textul moștenește `<html lang>`
// (limba personalului) — iar dacă încărcarea germanei pică, textele rămân în
// română și cititorul de ecran le-ar pronunța pe reguli germane. Prefixul BLA:
// verificat cu grep în src/, tests/, e2e/, supabase/, docs/, bridge/ și
// CLAUDE.md, nefolosit înainte.
//
//   BLA1 Planul 2, personal în germană, dicționarul german NU se încarcă:
//        textele sunt în română ȘI rădăcina filei are `lang="ro"`.
//        Mutația care pică: `<div style={{ maxWidth: 1100 }}>` fără `lang`
//        (atributul lipsește → `null`).
//   BLA2 control POZITIV: Planul 2 în engleză (dicționar încărcat) → textele în
//        engleză și `lang="en"` — fără el, BLA1 ar trece și cu un `lang="ro"`
//        scris fix pe rădăcină.
//   BLA3 Planul 3 cu personalul în engleză: ecran fiscal, `lang="ro"`.
//   BLA4 textele COMUNE au dicționarul lor: Planul 2 în germană, Bridge-ul
//        căzut pe română, comunul german încărcat → butonul „Abbrechen” din
//        dialogul de înregistrare stă sub `lang="de"`, iar textul Bridge rămâne
//        sub `lang="ro"`. Mutația care pică: butoanele fără `lang={tcLang}`
//        (moștenesc `lang="ro"` al rădăcinii).
//   BLA5 starea de ÎNCĂRCARE (interogările încă în așteptare): spinnerul e
//        returnat înaintea rădăcinii, deci are propriul `lang` — Planul 2 în
//        germană cu Bridge-ul căzut → „Se încarcă imprimanta...” sub `lang="ro"`.
//        Mutația care pică: spinnerul fără înveliș (moștenește limba paginii).
import { Suspense } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'

// `pending`: interogările nu se rezolvă niciodată (starea de încărcare, BLA5).
const dbState = vi.hoisted(() => ({ pending: false }))
vi.mock('../../lib/supabase', () => {
  function chain() {
    const b: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'order', 'limit', 'delete', 'update', 'insert']) {
      b[m] = vi.fn(() => b)
    }
    b.then = (
      onFulfilled: (v: { data: unknown[]; error: null }) => unknown,
      onRejected?: (e: unknown) => unknown,
    ) =>
      (dbState.pending
        ? new Promise<{ data: unknown[]; error: null }>(() => undefined)
        : Promise.resolve({ data: [], error: null })
      ).then(onFulfilled, onRejected)
    return b
  }
  return {
    supabase: {
      from: vi.fn(() => chain()),
      rpc: vi.fn(() => Promise.resolve({ data: null, error: null })),
    },
  }
})
vi.mock('../../lib/bridgeSetup', async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  getBridgeDownloadUrl: () => 'https://files.example.org/menuvia-bridge-setup.exe',
  getBridgePublicConfig: () => ({ supabaseUrl: 'https://proj.supabase.co', supabaseAnonKey: 'anon-test' }),
}))
// Germana „nu se încarcă” (chunk indisponibil): readNamespace cade pe română.
vi.mock('../../i18n/ns/bridge', async () => {
  const { defineNamespace } = await import('../../i18n/core')
  const ro = (await import('../../i18n/ns/bridge/ro')).default
  return {
    bridgeNs: defineNamespace('bridge', ro, {
      en: () => import('../../i18n/ns/bridge/en'),
      de: () => Promise.reject(new Error('chunk indisponibil')),
    }),
  }
})

import BridgeTab from '../BridgeTab'
import { UiLangScope } from '../../i18n/UiLangContext'
import type { StaffLang } from '../../i18n/langs'
import bridgeRo from '../../i18n/ns/bridge/ro'
import bridgeEn from '../../i18n/ns/bridge/en'
import commonDe from '../../i18n/ns/common/de'

function renderTab(lang: StaffLang, fiscal: boolean) {
  return render(
    <UiLangScope lang={lang}>
      <Suspense fallback={null}>
        <BridgeTab restaurantId="r1" fiscalEnabled={fiscal} />
      </Suspense>
    </UiLangScope>,
  )
}

/** Rădăcina filei = elementul cu atributul `lang` care conține textul. */
function rootLangOf(text: string): string | null {
  const el = screen.getByText(text)
  return el.closest('[lang]')?.getAttribute('lang') ?? null
}

describe('BridgeTab — atributul lang urmează dicționarul servit', () => {
  it('BLA1 Planul 2 în germană cu dicționarul căzut: text român, lang="ro"', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    renderTab('de', false)
    const intro = String(bridgeRo.intro_kitchen)
    expect(await screen.findByText(intro)).toBeInTheDocument()
    expect(rootLangOf(intro)).toBe('ro')
    warn.mockRestore()
  })

  it('BLA2 control pozitiv: Planul 2 în engleză → lang="en"', async () => {
    renderTab('en', false)
    const intro = String(bridgeEn.intro_kitchen)
    expect(await screen.findByText(intro)).toBeInTheDocument()
    expect(rootLangOf(intro)).toBe('en')
  })

  it('BLA3 Planul 3 cu personalul în engleză: ecran fiscal, lang="ro"', async () => {
    renderTab('en', true)
    // Pe Planul 3 secțiunea de dispozitive are titlul fiscal (doar română).
    const title = 'Case de marcat înregistrate'
    expect(await screen.findByText(title)).toBeInTheDocument()
    expect(rootLangOf(title)).toBe('ro')
  })

  it('BLA4 textele comune poartă limba dicționarului lor (germana comună, Bridge căzut)', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    renderTab('de', false)
    const intro = String(bridgeRo.intro_kitchen)
    expect(await screen.findByText(intro)).toBeInTheDocument()
    expect(rootLangOf(intro)).toBe('ro')
    fireEvent.click(screen.getAllByText(String(bridgeRo.register_device))[0])
    const cancel = await screen.findByText(String(commonDe.cancel))
    expect(cancel.closest('[lang]')?.getAttribute('lang')).toBe('de')
    warn.mockRestore()
  })

  it('BLA5 spinnerul de încărcare poartă limba dicționarului servit', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    dbState.pending = true
    try {
      renderTab('de', false)
      const label = String(bridgeRo.loading_printer)
      expect(await screen.findByText(label)).toBeInTheDocument()
      expect(rootLangOf(label)).toBe('ro')
    } finally {
      dbState.pending = false
      warn.mockRestore()
    }
  })
})
