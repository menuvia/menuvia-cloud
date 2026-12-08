// Garda de ieșire pe Back/Forward (lotul C5a, recenzia CodeRabbit pe #416):
// AppRouter rutează un `popstate` prin `guardedPop`; cu index de poziție în
// `history.state` traversarea se anulează EXACT (`history.go(-delta)`) și se
// re-aplică la „Pleacă" — nicio intrare nu-și pierde URL-ul.
//   C5A-RL1 control pozitiv: fără gardă, sau cu una care n-are nimic nesalvat
//        (`null`), traversarea se rutează IMEDIAT, fără `go` și fără rescrieri.
//        Mutația care pică: `guardedPop` care ține traversarea și fără ceva de
//        pierdut (Back mort pe tot site-ul).
//   C5A-RL2 cu ceva nesalvat + „Rămân": ne întoarcem pe intrarea de plecare cu
//        `go(-delta)`, vederea nu se rutează, iar URL-urile TUTUROR intrărilor
//        rămân cele originale. Mutația care pică: refacerea prin `replaceUrl`
//        pe intrarea vizitată (comportamentul vechi — intrarea pierdea URL-ul).
//   C5A-RL3 „Pleacă": traversarea se re-aplică și ajungem pe intrarea CERUTĂ,
//        rutată o singură dată, cu URL-urile neatinse. Mutația care pică:
//        `commit()` fără re-aplicare (vederea nouă pe intrarea panoului).
//   C5A-RL4 o traversare ÎN vederea păzită (`leaving: false`) nu consultă
//        garda. Mutația care pică: garda consultată necondiționat.
//   C5A-RL5 dezînregistrarea unei gărzi vechi nu o șterge pe cea nouă.
//        Mutația care pică: `active = null` necondiționat.
//   C5A-RL6 al doilea Back cu dialogul DESCHIS e întors acasă (pe index), fără
//        al doilea dialog și fără să rescrie intrarea străină
//        (`/dashboard?tab=home`); la „Pleacă" ajungi pe intrarea cerută de
//        PRIMUL Back. Mutația care pică: fără ramura `holding` din
//        clasificare (al doilea Back e tratat ca traversare nouă).
//   C5A-RL7 fallback FĂRĂ index: URL-ul se pune la loc pe aceeași intrare;
//        dacă omul mai traversează cât dialogul e deschis, la „Pleacă" NU se
//        rescrie intrarea pe care a ajuns (detectat pe EVENIMENTE, nu pe URL —
//        constatarea de verificare pe #416: ambele intrări purtau restoreUrl).
//        Control pozitiv: fără a doua traversare, „Pleacă" rescrie intrarea
//        înapoi pe URL-ul EXACT cerut. Mutația care pică: verificarea pe
//        `currentUrl() === restoreUrl` în loc de `moved` — a treia fixtură:
//        intrarea pe care aterizează al doilea Back are DEJA URL-ul vederii
//        (`/dashboard?tab=arhitectura`), deci verificarea pe URL ar scrie pe
//        ea `/m/b` (URL-ul cerut de PRIMUL Back); la fel „fără `moved`".
//   C5A-RL8 acordul dat ÎNAINTE să sosească refacerea (decizie deja rezolvată)
//        tot ajunge pe intrarea cerută, nu rămâne acasă cu vederea nouă.
//        Mutația care pică: re-aplicarea imediată, fără `afterRestore`.
//   C5A-RL9 `pushHistoryUrl`/`replaceHistoryUrl`/`initHistoryNav` scriu
//        indexul de poziție și PĂSTREAZĂ celelalte chei din `history.state`;
//        după Back + push, noua intrare ia poziția (nu un contor global).
//        Mutația care pică: `pushState({}, …)` (fără index) sau un contor
//        monoton (delta greșită după Back + push).
//   C5A-RL10 a doua traversare cu dialogul deschis care NU se poate întoarce
//        acasă pe index (fallback fără index; sau indexat, dar aterizat pe o
//        intrare fără index): URL-ul vederii se pune la loc și pe intrarea pe
//        care a aterizat — la „Rămân" bara arată panoul montat, nu `/m/a`; la
//        „Pleacă" intrarea primește URL-ul ei ORIGINAL și se rutează pe el.
//        Mutații care pică: fără `replaceUrl(restoreUrl)` în ramura
//        `absorbed` fără index („Rămân" lasă `/m/a` în bară); fără
//        `replaceUrl(landed)` la „Pleacă" (intrarea rămâne rescrisă, se
//        rutează pe panou în loc de `/m/a`).
//   C5A-RL11 Back/Forward repetat ÎNAINTE să sosească refacerea noastră
//        (`go` din istoricul fals e asincron), răspuns după ce totul s-a
//        așezat: la „Rămân" ajungem acasă, nimic rutat, nicio intrare
//        rescrisă; la „Pleacă" ajungem pe intrarea cerută de PRIMUL Back.
//        Mutație care pică: nicio corecție nouă cât o refacere e deja în zbor
//        (`if (to !== home && !expected)` în ramura `absorbed`) — refacerea
//        deplasată de al doilea Back aterizează pe `/m/b` și rămâne acolo.
//   C5A-RL12 același Back dublu, dar răspunsul vine ÎNAINTE să sosească
//        refacerea: garda rămâne ținută până ajungem acasă, apoi decizia se
//        aplică. Mutație care pică: eliberarea gărzii imediat la răspuns
//        (`holding = null` înaintea lui `afterRestore`) — „Rămân" rutează
//        trecător `/dashboard?tab=raport`, iar „Pleacă" rămâne pe panou.
//        Rezidual (cursă inerentă): un Forward care aterizează EXACT pe
//        intrarea de acasă cât refacerea e în zbor arată identic cu refacerea.
import { describe, it, expect, vi, afterEach } from 'vitest'
import {
  askRouteLeave,
  classifyPop,
  guardedPop,
  initHistoryNav,
  pushHistoryUrl,
  readHistoryIdx,
  replaceHistoryUrl,
  setHistoryForTests,
  setRouteLeaveGuard,
  type RouteLeaveAsk,
} from '../routeLeaveGuard'
import { FakeHistory, settleHistory } from './fakeHistory'

let cleanup: (() => void) | null = null
afterEach(() => {
  cleanup?.()
  cleanup = null
  setHistoryForTests(null)
})

function deferred() {
  let resolve: (v: boolean) => void = () => {}
  const promise = new Promise<boolean>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

/** Leagă istoricul fals de un ascultător ca cel din AppRouter. */
function wire(fake: FakeHistory) {
  setHistoryForTests(fake)
  initHistoryNav()
  const commits: string[] = []
  const results: string[] = []
  fake.dispatch = (e) => {
    results.push(
      guardedPop(e, {
        leaving: !fake.url().startsWith('/dashboard'),
        targetUrl: fake.url(),
        replaceUrl: replaceHistoryUrl,
        commit: () => commits.push(fake.url()),
        currentUrl: () => fake.url(),
      }),
    )
  }
  return { commits, results }
}

function guardWith(decision: Promise<boolean>) {
  const ask = vi.fn(
    (): RouteLeaveAsk => ({ restoreUrl: '/dashboard?tab=arhitectura', decision }),
  )
  cleanup = setRouteLeaveGuard(ask)
  return ask
}

const ORIGINAL = ['/m/bistro', '/dashboard?tab=arhitectura', '/dashboard?tab=raport']

describe('routeLeaveGuard — Back/Forward care iese din panou', () => {
  it('C5A-RL1: fără gardă sau fără ceva nesalvat → rutează imediat', () => {
    const fake = FakeHistory.indexed(ORIGINAL, 1)
    const w = wire(fake)
    fake.traverse(-1)
    expect(w.results).toEqual(['committed'])
    expect(w.commits).toEqual(['/m/bistro'])

    cleanup = setRouteLeaveGuard(() => null)
    fake.traverse(1)
    fake.traverse(-1)
    expect(w.results).toEqual(['committed', 'committed', 'committed'])
    expect(fake.goCalls).toEqual([])
    expect(fake.urls()).toEqual(ORIGINAL)
  })

  it('C5A-RL2: „Rămân" → înapoi pe intrarea de plecare, URL-urile originale intacte', async () => {
    const d = deferred()
    const ask = guardWith(d.promise)
    const fake = FakeHistory.indexed(ORIGINAL, 1)
    const w = wire(fake)
    fake.traverse(-1)
    expect(w.results).toEqual(['held'])
    expect(fake.goCalls).toEqual([1])
    await settleHistory()
    // Refacerea a sosit și e ignorată: vederea nu s-a rutat deloc.
    expect(fake.index).toBe(1)
    expect(w.results).toEqual(['held', 'ignored'])
    expect(w.commits).toEqual([])

    d.resolve(false)
    await settleHistory()
    expect(fake.index).toBe(1)
    expect(w.commits).toEqual([])
    expect(fake.urls()).toEqual(ORIGINAL)
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('C5A-RL3: „Pleacă" → traversarea se re-aplică pe intrarea cerută', async () => {
    const d = deferred()
    guardWith(d.promise)
    const fake = FakeHistory.indexed(ORIGINAL, 1)
    const w = wire(fake)
    fake.traverse(-1)
    await settleHistory()
    d.resolve(true)
    await settleHistory()
    expect(fake.goCalls).toEqual([1, -1])
    expect(fake.index).toBe(0)
    expect(w.commits).toEqual(['/m/bistro'])
    expect(fake.urls()).toEqual(ORIGINAL)
  })

  it('C5A-RL4: traversare în interiorul panoului → garda nu e consultată', () => {
    const ask = guardWith(Promise.resolve(false))
    const fake = FakeHistory.indexed(ORIGINAL, 1)
    const w = wire(fake)
    fake.traverse(1)
    expect(w.results).toEqual(['committed'])
    expect(ask).not.toHaveBeenCalled()
    expect(w.commits).toEqual(['/dashboard?tab=raport'])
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

  it('C5A-RL6: al doilea Back cu dialogul deschis e întors acasă, fără rescrieri', async () => {
    const urls = ['/dashboard?tab=home', '/m/bistro', '/dashboard?tab=arhitectura']
    const d = deferred()
    const ask = guardWith(d.promise)
    const fake = FakeHistory.indexed(urls, 2)
    const w = wire(fake)
    fake.traverse(-1)
    await settleHistory()
    expect(fake.index).toBe(2)

    // Al doilea Back, cu dialogul încă deschis.
    fake.traverse(-1)
    expect(w.results).toEqual(['held', 'ignored', 'ignored'])
    await settleHistory()
    expect(fake.index).toBe(2)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(fake.urls()).toEqual(urls)
    expect(w.commits).toEqual([])

    d.resolve(true)
    await settleHistory()
    expect(fake.index).toBe(1)
    expect(w.commits).toEqual(['/m/bistro'])
    expect(fake.urls()).toEqual(urls)
  })

  it('C5A-RL7: fallback fără index — o a doua traversare nu face rescrierea străină', async () => {
    // Control pozitiv: o singură traversare → URL pus la loc, apoi înapoi pe cel cerut.
    const d1 = deferred()
    guardWith(d1.promise)
    const f1 = FakeHistory.bare(['/m/a', '/m/b', '/dashboard?tab=arhitectura'], 2)
    const w1 = wire(f1)
    f1.traverse(-1)
    expect(f1.url()).toBe('/dashboard?tab=arhitectura')
    expect(f1.goCalls).toEqual([])
    d1.resolve(true)
    await settleHistory()
    expect(f1.urls()).toEqual(['/m/a', '/m/b', '/dashboard?tab=arhitectura'])
    expect(w1.commits).toEqual(['/m/b'])
    cleanup?.()
    setHistoryForTests(null)

    const d2 = deferred()
    const ask = guardWith(d2.promise)
    const f2 = FakeHistory.bare(['/m/a', '/m/b', '/dashboard?tab=arhitectura'], 2)
    const w2 = wire(f2)
    f2.traverse(-1)
    // Al doilea Back cu dialogul deschis: nicio întrebare; la „Pleacă" nu se
    // scrie URL-ul primului Back (`/m/b`) pe intrarea pe care a aterizat.
    f2.traverse(-1)
    expect(ask).toHaveBeenCalledTimes(1)
    d2.resolve(true)
    await settleHistory()
    expect(f2.urls()[0]).toBe('/m/a')
    expect(f2.index).toBe(0)
    expect(w2.commits).toEqual(['/m/a'])
    cleanup?.()
    setHistoryForTests(null)

    // Intrarea pe care aterizează al doilea Back are DEJA URL-ul vederii.
    const d3 = deferred()
    guardWith(d3.promise)
    const f3 = FakeHistory.bare(
      ['/dashboard?tab=arhitectura', '/m/b', '/dashboard?tab=arhitectura'],
      2,
    )
    const w3 = wire(f3)
    f3.traverse(-1)
    f3.traverse(-1)
    d3.resolve(true)
    await settleHistory()
    expect(f3.index).toBe(0)
    expect(f3.urls()[0]).toBe('/dashboard?tab=arhitectura')
    expect(w3.commits).toEqual(['/dashboard?tab=arhitectura'])
  })

  it('C5A-RL8: acord dat înainte să sosească refacerea → tot pe intrarea cerută', async () => {
    guardWith(Promise.resolve(true))
    const fake = FakeHistory.indexed(ORIGINAL, 1)
    const w = wire(fake)
    fake.traverse(-1)
    await settleHistory()
    expect(fake.index).toBe(0)
    expect(w.commits).toEqual(['/m/bistro'])
    expect(fake.urls()).toEqual(ORIGINAL)
  })

  it('C5A-RL9: push/replace scriu indexul de poziție și păstrează restul stării', () => {
    const fake = new FakeHistory([{ url: '/', state: { keep: 'da' } }], 0)
    setHistoryForTests(fake)
    // Ca în App: fiecare `popstate` e clasificat (actualizează poziția curentă).
    fake.dispatch = (e) => {
      classifyPop(e)
    }
    initHistoryNav()
    expect(fake.state).toEqual({ keep: 'da', __idx: 0 })

    pushHistoryUrl('/dashboard')
    pushHistoryUrl('/dashboard?tab=raport')
    expect(readHistoryIdx(fake.state)).toBe(2)

    // Back + push: noua intrare ia POZIȚIA 2, nu 3.
    fake.traverse(-1)
    pushHistoryUrl('/m/bistro')
    expect(fake.urls()).toEqual(['/', '/dashboard', '/m/bistro'])
    expect(readHistoryIdx(fake.state)).toBe(2)

    fake.replaceState({ ...(fake.state as object), other: 1 }, '')
    replaceHistoryUrl('/m/bistro?x=1')
    expect(fake.state).toEqual({ __idx: 2, other: 1 })
    expect(fake.url()).toBe('/m/bistro?x=1')
  })

  it('C5A-RL10: a doua traversare fără index → bara pune la loc vederea; „Pleacă" redă originalul', async () => {
    const urls = ['/m/a', '/m/b', '/dashboard?tab=arhitectura']

    // Fallback fără index, „Rămân".
    const d1 = deferred()
    guardWith(d1.promise)
    const f1 = FakeHistory.bare(urls, 2)
    const w1 = wire(f1)
    f1.traverse(-1)
    f1.traverse(-1)
    expect(f1.index).toBe(0)
    expect(f1.url()).toBe('/dashboard?tab=arhitectura')
    d1.resolve(false)
    await settleHistory()
    expect(f1.url()).toBe('/dashboard?tab=arhitectura')
    expect(w1.commits).toEqual([])
    expect(w1.results).toEqual(['held', 'ignored'])
    cleanup?.()
    setHistoryForTests(null)

    // Fallback fără index, „Pleacă": intrarea își recapătă URL-ul original.
    const d2 = deferred()
    guardWith(d2.promise)
    const f2 = FakeHistory.bare(urls, 2)
    const w2 = wire(f2)
    f2.traverse(-1)
    f2.traverse(-1)
    d2.resolve(true)
    await settleHistory()
    expect(f2.index).toBe(0)
    expect(f2.urls()[0]).toBe('/m/a')
    expect(w2.commits).toEqual(['/m/a'])
    cleanup?.()
    setHistoryForTests(null)

    // Indexat, dar al doilea Back (după refacere) sare pe o intrare FĂRĂ index.
    const mixed = () =>
      new FakeHistory(
        [
          { url: '/m/x', state: null },
          { url: '/m/b', state: { __idx: 1 } },
          { url: '/dashboard?tab=arhitectura', state: { __idx: 2 } },
        ],
        2,
      )
    for (const leave of [false, true]) {
      const d = deferred()
      guardWith(d.promise)
      const f = mixed()
      const w = wire(f)
      f.traverse(-1)
      await settleHistory()
      expect(f.index).toBe(2)
      f.traverse(-2)
      expect(f.index).toBe(0)
      expect(f.url()).toBe('/dashboard?tab=arhitectura')
      d.resolve(leave)
      await settleHistory()
      expect(f.index).toBe(0)
      expect(f.url()).toBe(leave ? '/m/x' : '/dashboard?tab=arhitectura')
      expect(w.commits).toEqual(leave ? ['/m/x'] : [])
      cleanup?.()
      setHistoryForTests(null)
    }
  })

  const FOUR = ['/m/a', '/m/b', '/dashboard?tab=arhitectura', '/dashboard?tab=raport']

  it('C5A-RL11: Back/Forward repetat înaintea refacerii → acasă la „Rămân", ținta primului Back la „Pleacă"', async () => {
    for (const presses of [
      [-1, -1],
      [-1, 1],
      [-1, -1, 1],
    ]) {
      for (const leave of [false, true]) {
        const d = deferred()
        const ask = guardWith(d.promise)
        const fake = FakeHistory.indexed(FOUR, 2)
        const w = wire(fake)
        // Toate apăsările sosesc înainte de primul `go` al nostru.
        for (const p of presses) fake.traverse(p)
        await settleHistory()
        await settleHistory()
        expect(fake.index).toBe(2)
        expect(w.commits).toEqual([])
        expect(ask).toHaveBeenCalledTimes(1)

        d.resolve(leave)
        await settleHistory()
        await settleHistory()
        expect(fake.index).toBe(leave ? 1 : 2)
        expect(w.commits).toEqual(leave ? ['/m/b'] : [])
        expect(fake.urls()).toEqual(FOUR)
        cleanup?.()
        setHistoryForTests(null)
      }
    }
  })

  it('C5A-RL12: răspuns dat înainte să sosească refacerea, după Back dublu → decizia se aplică acasă', async () => {
    for (const leave of [false, true]) {
      guardWith(Promise.resolve(leave))
      const fake = FakeHistory.indexed(FOUR, 2)
      const w = wire(fake)
      fake.traverse(-1)
      fake.traverse(-1)
      await settleHistory()
      await settleHistory()
      expect(fake.index).toBe(leave ? 1 : 2)
      expect(w.commits).toEqual(leave ? ['/m/b'] : [])
      expect(fake.urls()).toEqual(FOUR)
      cleanup?.()
      setHistoryForTests(null)
    }
  })
})
