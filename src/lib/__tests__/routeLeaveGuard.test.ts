// Garda de ieșire din panou pe Back/Forward între rute (lotul C5a, recenzia
// CodeRabbit pe #416): AppRouter rutează un `popstate` prin `guardedPop`.
//   C5A-RL1 control pozitiv: fără gardă înregistrată, sau cu una care n-are
//        nimic nesalvat (`null`), traversarea se rutează IMEDIAT și URL-ul nu
//        se atinge. Mutația care pică: `guardedPop` care ține traversarea și
//        fără ceva de pierdut (Back mort pe tot site-ul).
//   C5A-RL2 cu ceva nesalvat: URL-ul vederii curente se pune la loc
//        (replace, nu push), vederea NU se schimbă cât omul decide; la „Rămân"
//        rămâne așa. Mutația care pică: `commit()` chemat înainte de decizie
//        (App demonta panoul cu ciornă cu tot — defectul raportat).
//   C5A-RL3 la „Pleacă": intrarea se rescrie înapoi pe URL-ul cerut, apoi
//        se rutează. Mutația care pică: commit fără `replaceUrl(targetUrl)`
//        (vederea nouă pe URL-ul panoului).
//   C5A-RL4 o traversare ÎN vederea păzită (`leaving: false`, ex. între
//        tab-uri — le păzește DashboardPage) nu consultă garda. Mutația care
//        pică: garda consultată necondiționat (dialog dublu la Back între tab-uri).
//   C5A-RL5 dezînregistrarea unei gărzi vechi nu o șterge pe cea nouă
//        (remontare / StrictMode). Mutația care pică: `active = null`
//        necondiționat în funcția de dezînregistrare.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { askRouteLeave, guardedPop, setRouteLeaveGuard } from '../routeLeaveGuard'

let cleanup: (() => void) | null = null
afterEach(() => {
  cleanup?.()
  cleanup = null
})

function harness(start: string, target: string) {
  let url = target
  const commit = vi.fn(() => url)
  const replaceUrl = vi.fn((u: string) => {
    url = u
  })
  return {
    commit,
    replaceUrl,
    url: () => url,
    opts: (leaving: boolean) => ({
      leaving,
      targetUrl: target,
      currentUrl: () => url,
      replaceUrl,
      commit,
    }),
    start,
  }
}

function deferred() {
  let resolve: (v: boolean) => void = () => {}
  const promise = new Promise<boolean>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

const flush = () => new Promise<void>((r) => setTimeout(r, 0))

describe('routeLeaveGuard — Back/Forward care iese din panou', () => {
  it('C5A-RL1: fără gardă sau fără ceva nesalvat → rutează imediat', () => {
    const h = harness('/dashboard?tab=arhitectura', '/m/bistro')
    expect(guardedPop(h.opts(true))).toBe('committed')
    expect(h.commit).toHaveBeenCalledTimes(1)
    expect(h.replaceUrl).not.toHaveBeenCalled()

    cleanup = setRouteLeaveGuard(() => null)
    const h2 = harness('/dashboard?tab=arhitectura', '/m/bistro')
    expect(guardedPop(h2.opts(true))).toBe('committed')
    expect(h2.commit).toHaveBeenCalledTimes(1)
    expect(h2.url()).toBe('/m/bistro')
  })

  it('C5A-RL2: cu ciornă nesalvată → URL-ul pus la loc, vederea rămâne; la „Rămân" nimic', async () => {
    const d = deferred()
    cleanup = setRouteLeaveGuard(() => ({ restoreUrl: '/dashboard?tab=arhitectura', decision: d.promise }))
    const h = harness('/dashboard?tab=arhitectura', '/m/bistro')
    expect(guardedPop(h.opts(true))).toBe('held')
    expect(h.url()).toBe('/dashboard?tab=arhitectura')
    expect(h.commit).not.toHaveBeenCalled()

    d.resolve(false)
    await flush()
    expect(h.commit).not.toHaveBeenCalled()
    expect(h.url()).toBe('/dashboard?tab=arhitectura')
  })

  it('C5A-RL3: la „Pleacă" → intrarea revine pe URL-ul cerut, apoi se rutează', async () => {
    const d = deferred()
    cleanup = setRouteLeaveGuard(() => ({ restoreUrl: '/dashboard?tab=arhitectura', decision: d.promise }))
    const h = harness('/dashboard?tab=arhitectura', '/m/bistro')
    guardedPop(h.opts(true))
    d.resolve(true)
    await flush()
    expect(h.url()).toBe('/m/bistro')
    expect(h.commit).toHaveBeenCalledTimes(1)
    // Rutarea vede deja URL-ul cerut (replace ÎNAINTE de commit).
    expect(h.commit.mock.results[0]?.value).toBe('/m/bistro')
  })

  it('C5A-RL4: traversare în interiorul panoului → garda nu e consultată', () => {
    const guard = vi.fn(() => ({ restoreUrl: '/dashboard', decision: Promise.resolve(false) }))
    cleanup = setRouteLeaveGuard(guard)
    const h = harness('/dashboard?tab=arhitectura', '/dashboard?tab=raport')
    expect(guardedPop(h.opts(false))).toBe('committed')
    expect(guard).not.toHaveBeenCalled()
    expect(h.commit).toHaveBeenCalledTimes(1)
  })

  it('C5A-RL5: dezînregistrarea gărzii vechi nu o șterge pe cea nouă', () => {
    const oldOff = setRouteLeaveGuard(() => null)
    const ask = { restoreUrl: '/dashboard', decision: Promise.resolve(false) }
    cleanup = setRouteLeaveGuard(() => ask)
    oldOff()
    expect(askRouteLeave()).toBe(ask)
    cleanup()
    cleanup = null
    expect(askRouteLeave()).toBeNull()
  })
})
