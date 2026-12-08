// useHappyHourNow — regulile Happy Hour de pe meniul QR nu mai sunt cele de la
// scanare (lotul C8b, a treia recenzie). Regulile se citeau o singură dată, la
// încărcarea paginii: la 19:15, după un Happy Hour încheiat la 19:00, coșul
// arăta sub total nota „se aplică automat la trimiterea comenzii”, iar
// serverul nu mai aplica nimic la COMMIT (mig 077).
//
//   HHR1 deschiderea coșului RE-citește regulile; până la răspuns nota din coș
//        nu are reguli (nici cele vechi), iar după răspunsul „fără Happy Hour”
//        nici bannerul. Mutațiile care pică: fără citire la deschidere (un
//        singur apel), sau `cartRules` = regulile de la scanare.
//   HHR2 control pozitiv: Happy Hour încă activ → nota primește regulile DUPĂ
//        răspuns; la REdeschidere nicio randare nu le arată înainte de noua
//        citire. Mutația care pică: poarta nereseatată la închiderea coșului
//        (regulile vechi apar un cadru la redeschidere).
//   HHR3 citire picată (`null`): afișarea păstrează ultimele reguli, nota din
//        coș rămâne fără ele. Mutațiile care pică: `null` tratat ca „fără
//        reguli” (bannerul dispare la un blip) sau ca citire reușită (nota
//        promite pe date vechi).
//   HHR4 revenirea în tab re-citește; cu coșul deschis nota așteaptă citirea
//        nouă; tab ascuns / demontat = nicio cerere. Mutațiile care pică: fără
//        ascultător de `visibilitychange`, fără re-poartă cu coșul deschis.
//   HHR5 un răspuns mai VECHI nu suprascrie unul mai nou. Mutația care pică:
//        scrierea necondiționată a ultimului răspuns sosit.
//   HHR6 cât sunt reguli active, re-verificare la fiecare minut (doar cu fila
//        vizibilă); fără reguli, nicio cerere. Mutațiile care pică: fără
//        re-verificare (bannerul rămâne după sfârșitul Happy Hour-ului) sau
//        poll necondiționat (cereri și fără Happy Hour).
//   HHR7 alt local: regulile celui vechi nu se văd nici măcar până la răspuns.
//        Mutația care pică: regulile nelegate de `restaurantId`.
//   HHR9 coșul DESCHIS peste granița Happy Hour-ului: re-verificarea
//        periodică re-poartă nota (recenzia CodeRabbit pe #414) — în zbor și
//        după o citire picată nota e fără reguli, afișarea le păstrează.
//        Mutația care pică: tick-ul fără `setCartGate` (nota promite pe
//        regulile vechi). Control pozitiv: tick-ul următor reușit le readuce.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { renderHook, act } from '@testing-library/react'
import type { HappyHourRule } from '../../lib/qr'

const m = vi.hoisted(() => ({ fetchHH: vi.fn() }))

vi.mock('../../lib/qr', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/qr')>()
  return { ...actual, fetchActiveHappyHour: m.fetchHH }
})

import { useHappyHourNow, HH_RECHECK_MS } from '../useHappyHourNow'

const RULE: HappyHourRule = {
  id: 'hh1',
  name: 'Seara',
  scope: 'all',
  category_id: null,
  product_id: null,
  discount_type: 'percent',
  discount_value: 20,
  max_discount: null,
}
const RULE_B: HappyHourRule = { ...RULE, id: 'hh2', name: 'Prânz' }

let visibility: DocumentVisibilityState = 'visible'

interface Deferred<T> {
  promise: Promise<T>
  resolve: (v: T) => void
}
function deferred<T>(): Deferred<T> {
  let resolve: (v: T) => void = () => undefined
  const promise = new Promise<T>((r) => {
    resolve = r
  })
  return { promise, resolve }
}

// Golește microtask-urile (răspunsul mock-ului + setState-ul lui).
async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function setVisibility(state: DocumentVisibilityState): Promise<void> {
  visibility = state
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'))
    await Promise.resolve()
  })
}

interface Props {
  rid: string | null
  open: boolean
}

function mount(initial: Props, seen?: HappyHourRule[][]) {
  return renderHook(
    ({ rid, open }: Props) => {
      const v = useHappyHourNow(rid, open)
      seen?.push(v.cartRules)
      return v
    },
    { initialProps: initial },
  )
}

beforeEach(() => {
  m.fetchHH.mockReset()
  visibility = 'visible'
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => visibility,
  })
})

describe('useHappyHourNow — coșul nu promite pe regulile de la scanare', () => {
  it('HHR1 Happy Hour încheiat între scanare și coș → nota fără reguli, bannerul se stinge', async () => {
    m.fetchHH.mockResolvedValueOnce([RULE])
    const { result, rerender } = mount({ rid: 'r1', open: false })
    await settle()
    expect(result.current.rules).toEqual([RULE])
    // Coș închis: nota nu are ce citi.
    expect(result.current.cartRules).toEqual([])

    // 19:15 — serverul nu mai are nicio regulă activă.
    const late = deferred<HappyHourRule[] | null>()
    m.fetchHH.mockReturnValueOnce(late.promise)
    rerender({ rid: 'r1', open: true })
    expect(m.fetchHH).toHaveBeenCalledTimes(2)
    expect(m.fetchHH).toHaveBeenLastCalledWith('r1')
    // În zbor: nota NU primește regulile de la 18:30.
    expect(result.current.cartRules).toEqual([])

    late.resolve([])
    await settle()
    expect(result.current.cartRules).toEqual([])
    expect(result.current.rules).toEqual([])
  })

  it('HHR2 control pozitiv: Happy Hour încă activ → nota după răspuns; redeschiderea nu arată regulile vechi', async () => {
    m.fetchHH.mockResolvedValue([RULE])
    const seen: HappyHourRule[][] = []
    const { result, rerender } = mount({ rid: 'r1', open: false }, seen)
    await settle()

    rerender({ rid: 'r1', open: true })
    await settle()
    expect(result.current.cartRules).toEqual([RULE])

    rerender({ rid: 'r1', open: false })
    expect(result.current.cartRules).toEqual([])

    // Redeschidere cu citirea în zbor: NICIO randare nu are voie să arate
    // regulile confirmate la deschiderea anterioară.
    const again = deferred<HappyHourRule[] | null>()
    m.fetchHH.mockReturnValueOnce(again.promise)
    const from = seen.length
    rerender({ rid: 'r1', open: true })
    expect(seen.length).toBeGreaterThan(from)
    expect(seen.slice(from).every((r) => r.length === 0)).toBe(true)

    again.resolve([RULE])
    await settle()
    expect(result.current.cartRules).toEqual([RULE])
  })

  it('HHR3 citire picată → bannerul păstrează regulile, nota din coș nu', async () => {
    m.fetchHH.mockResolvedValueOnce([RULE])
    const { result, rerender } = mount({ rid: 'r1', open: false })
    await settle()

    m.fetchHH.mockResolvedValueOnce(null)
    rerender({ rid: 'r1', open: true })
    await settle()
    expect(result.current.rules).toEqual([RULE])
    expect(result.current.cartRules).toEqual([])
  })

  it('HHR4 revenirea în tab re-citește; cu coșul deschis nota așteaptă; ascuns / demontat = nimic', async () => {
    m.fetchHH.mockResolvedValue([RULE])
    const { result, rerender, unmount } = mount({ rid: 'r1', open: false })
    await settle()
    rerender({ rid: 'r1', open: true })
    await settle()
    expect(result.current.cartRules).toEqual([RULE])
    const before = m.fetchHH.mock.calls.length

    await setVisibility('hidden')
    expect(m.fetchHH).toHaveBeenCalledTimes(before)

    // Telefonul a stat în buzunar cât s-a încheiat Happy Hour-ul.
    const back = deferred<HappyHourRule[] | null>()
    m.fetchHH.mockReturnValueOnce(back.promise)
    await setVisibility('visible')
    expect(m.fetchHH).toHaveBeenCalledTimes(before + 1)
    expect(result.current.cartRules).toEqual([])
    // Afișarea nu clipește: bannerul rămâne până la răspuns.
    expect(result.current.rules).toEqual([RULE])

    back.resolve([])
    await settle()
    expect(result.current.rules).toEqual([])
    expect(result.current.cartRules).toEqual([])

    unmount()
    const calls = m.fetchHH.mock.calls.length
    await setVisibility('hidden')
    await setVisibility('visible')
    expect(m.fetchHH).toHaveBeenCalledTimes(calls)
  })

  it('HHR5 răspunsul mai vechi nu suprascrie unul mai nou', async () => {
    const first = deferred<HappyHourRule[] | null>()
    const second = deferred<HappyHourRule[] | null>()
    m.fetchHH.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise)
    const { result, rerender } = mount({ rid: 'r1', open: false })
    rerender({ rid: 'r1', open: true })
    expect(m.fetchHH).toHaveBeenCalledTimes(2)

    // Citirea de la deschiderea coșului (mai nouă) sosește prima, cu regula
    // de acum (control pozitiv: chiar ajunge în afișare și în coș).
    second.resolve([RULE_B])
    await settle()
    expect(result.current.rules).toEqual([RULE_B])
    expect(result.current.cartRules).toEqual([RULE_B])

    // Citirea de la scanare (mai veche) sosește târziu, cu regula de atunci.
    first.resolve([RULE])
    await settle()
    expect(result.current.rules).toEqual([RULE_B])
    expect(result.current.cartRules).toEqual([RULE_B])
  })

  it('HHR7 alt local → regulile celui vechi dispar imediat', async () => {
    m.fetchHH.mockResolvedValueOnce([RULE])
    const { result, rerender } = mount({ rid: 'r1', open: false })
    await settle()
    expect(result.current.rules).toEqual([RULE])

    const other = deferred<HappyHourRule[] | null>()
    m.fetchHH.mockReturnValueOnce(other.promise)
    rerender({ rid: 'r2', open: false })
    expect(m.fetchHH).toHaveBeenLastCalledWith('r2')
    expect(result.current.rules).toEqual([])

    other.resolve([RULE_B])
    await settle()
    expect(result.current.rules).toEqual([RULE_B])
  })
})

describe('useHappyHourNow — re-verificarea cât e Happy Hour', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  async function advance(ms: number): Promise<void> {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(ms)
    })
  }

  it('HHR6 la fiecare minut cât sunt reguli (fila vizibilă); fără reguli, nicio cerere', async () => {
    m.fetchHH.mockResolvedValue([RULE])
    const { result } = mount({ rid: 'r1', open: false })
    await advance(0)
    expect(m.fetchHH).toHaveBeenCalledTimes(1)

    await advance(HH_RECHECK_MS)
    expect(m.fetchHH).toHaveBeenCalledTimes(2)
    expect(result.current.rules).toEqual([RULE])

    // Fila ascunsă: ritmul nu trimite nimic.
    visibility = 'hidden'
    await advance(HH_RECHECK_MS * 2)
    expect(m.fetchHH).toHaveBeenCalledTimes(2)
    visibility = 'visible'

    // 19:00 — Happy Hour s-a încheiat: următoarea re-verificare stinge bannerul.
    m.fetchHH.mockResolvedValue([])
    await advance(HH_RECHECK_MS)
    expect(m.fetchHH).toHaveBeenCalledTimes(3)
    expect(result.current.rules).toEqual([])

    // Fără reguli active: niciun poll.
    await advance(HH_RECHECK_MS * 5)
    expect(m.fetchHH).toHaveBeenCalledTimes(3)
  })

  it('HHR9 cu coșul deschis, re-verificarea re-poartă nota; picată → fără notă, afișarea rămâne', async () => {
    m.fetchHH.mockResolvedValue([RULE])
    const { result } = mount({ rid: 'r1', open: true })
    await advance(0)
    expect(result.current.cartRules).toEqual([RULE])
    const before = m.fetchHH.mock.calls.length

    // 19:00 — citirea periodică e în zbor: nota nu mai promite pe regulile vechi.
    const pending = deferred<HappyHourRule[] | null>()
    m.fetchHH.mockReturnValueOnce(pending.promise)
    await advance(HH_RECHECK_MS)
    expect(m.fetchHH).toHaveBeenCalledTimes(before + 1)
    expect(result.current.cartRules).toEqual([])
    expect(result.current.rules).toEqual([RULE])

    // Citirea pică (`null`): nota rămâne ascunsă, bannerul nu clipește.
    pending.resolve(null)
    await advance(0)
    expect(result.current.cartRules).toEqual([])
    expect(result.current.rules).toEqual([RULE])

    // Control pozitiv: tick-ul următor reușit readuce nota.
    await advance(HH_RECHECK_MS)
    expect(m.fetchHH).toHaveBeenCalledTimes(before + 2)
    expect(result.current.cartRules).toEqual([RULE])
  })
})
