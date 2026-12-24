// e2e/08-staff-header-mobile.spec.ts
// Antetul Ospătarului și al Bucătăriei pe telefon și pe tableta în portret
// (lotul C7, lib/staffHeaderLayout.ts). `#root` și `body` au `overflow-x:
// hidden` (global.css), deci un control care iese din antet NU produce bară
// de derulare — pur și simplu dispare din ecran. De aceea testul nu se uită
// la scroll, ci la DREPTUNGHIUL fiecărui control din antet: întreg în ecran
// și cu ținta de atingere de cel puțin 40px.
// Pe codul de dinainte (grupul de acțiuni cu `flexShrink: 0`) „Ieși din cont”
// și comutatorul de limbă cădeau în afara ecranului la 360px.
import { test, expect, type Page } from '@playwright/test'
import { login, requireCreds, dumpOverlaysOnFailure, TEST_EMAIL, TEST_PASSWORD } from './helpers'

const VIEWPORTS = [
  { name: 'telefon 360', width: 360, height: 740 },
  { name: 'tabletă portret 820', width: 820, height: 1180 },
] as const

const SCREENS = [
  { path: '/waiter', id: 'waiter' },
  { path: '/kitchen', id: 'kitchen' },
] as const

interface ControlBox {
  label: string
  left: number
  right: number
  height: number
}

async function headerControls(page: Page, id: string): Promise<{
  viewport: number
  overflow: number
  controls: ControlBox[]
}> {
  return page.evaluate((headerId) => {
    const header = document.querySelector<HTMLElement>(`[data-staff-header="${headerId}"]`)
    if (header == null) throw new Error('antetul lipsește')
    const controls = Array.from(header.querySelectorAll<HTMLElement>('button, select, a[href]'))
      .filter((el) => {
        const r = el.getBoundingClientRect()
        return r.width > 0 && r.height > 0
      })
      .map((el) => {
        const r = el.getBoundingClientRect()
        return {
          label: el.getAttribute('aria-label') ?? el.textContent?.trim() ?? el.tagName,
          left: r.left,
          right: r.right,
          height: r.height,
        }
      })
    return {
      viewport: document.documentElement.clientWidth,
      overflow: header.scrollWidth - header.clientWidth,
      controls,
    }
  }, id)
}

for (const vp of VIEWPORTS) {
  test.describe(`Antetul personalului — ${vp.name}`, () => {
    test.skip(!requireCreds(), 'Requires E2E_EMAIL + E2E_PASSWORD env vars')
    test.use({ viewport: { width: vp.width, height: vp.height } })
    test.afterEach(dumpOverlaysOnFailure)

    // Un singur login per lățime (ambele ecrane în același test): sign-in-ul
    // GoTrue are plafon pe IP, iar suita rulează pe două proiecte Playwright.
    test('Ospătar și Bucătărie: toate controalele încap în ecran, ținte ≥ 40px', async ({ page }) => {
      await login(page, TEST_EMAIL, TEST_PASSWORD)
      for (const screen of SCREENS) {
        await page.goto(screen.path)
        const header = page.locator(`[data-staff-header="${screen.id}"]`)
        await expect(header).toBeVisible({ timeout: 15_000 })
        // „Ieși din cont” e mereu în antet (orice rol) — control pozitiv că
        // lista de controale nu e goală din motive de selector.
        await expect(header.getByRole('button', { name: 'Ieși din cont' })).toBeVisible()

        const { viewport, overflow, controls } = await headerControls(page, screen.id)
        const where = `${screen.path} @ ${vp.width}px`
        expect(controls.length, `${where}: antetul trebuie să aibă controale`).toBeGreaterThanOrEqual(2)
        expect(overflow, `${where}: conținutul antetului depășește lățimea lui`).toBeLessThanOrEqual(1)
        for (const c of controls) {
          expect(c.left, `${where}: „${c.label}” iese din ecran la stânga`).toBeGreaterThanOrEqual(-0.5)
          expect(c.right, `${where}: „${c.label}” iese din ecran la dreapta`).toBeLessThanOrEqual(
            viewport + 0.5,
          )
          expect(c.height, `${where}: „${c.label}” are ținta de atingere sub 40px`).toBeGreaterThanOrEqual(40)
        }
      }
    })
  })
}
