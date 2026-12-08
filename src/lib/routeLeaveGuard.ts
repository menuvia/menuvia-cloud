// src/lib/routeLeaveGuard.ts
// Garda de ieșire pe Back/Forward (lotul C5a, recenzia CodeRabbit pe #416).
//
// Două lucruri trăiesc aici, fiindcă AMBII ascultători de `popstate` (AppRouter
// și DashboardPage) au nevoie de aceeași clasificare a fiecărei traversări:
//
// 1. INDEXUL POZIȚIONAL din `history.state.__idx`. Orice intrare creată de SPA
//    (`pushHistoryUrl`) poartă poziția ei în istoric (precedentă + 1; NU un
//    contor global — după Back + push, noua intrare ia locul celei aruncate,
//    deci doar poziția dă numărul de pași), iar intrarea de pornire e
//    însămânțată la boot (`initHistoryNav`). La `popstate`, delta =
//    idx nou − idx curent = câți pași a sărit browserul.
// 2. GARDA. Cu ceva nesalvat, traversarea se ANULEAZĂ EXACT: `history.go(-delta)`
//    ne duce înapoi pe intrarea de pe care am plecat, fără să rescriem URL-ul
//    vreunei intrări; la „Rămân" nu mai e nimic de făcut, la „Pleacă" se
//    re-aplică `history.go(delta)` și ajungem pe intrarea CERUTĂ, cu URL-ul ei
//    original. Traversările produse de noi (refacere / re-aplicare) și cele
//    ale omului cât dialogul e deschis se clasifică pe INDEX, nu pe URL: un al
//    doilea Back cu dialogul deschis e întors acasă, nu rescrie o intrare
//    străină (constatarea de verificare pe #416).
//
// Fallback: o intrare FĂRĂ index (ex. fragment `#x` adăugat de browser, stare
// scrisă de cod vechi) nu dă delta — atunci URL-ul vederii curente se pune la
// loc cu `replaceState` pe aceeași intrare (comportamentul de dinainte), iar la
// „Pleacă" se rescrie înapoi pe URL-ul EXACT cerut (nu reconstruit), doar dacă
// istoricul nu s-a mișcat între timp (numărat pe evenimente, nu comparat pe URL).
// O a doua traversare cât dialogul e deschis, care NU se poate întoarce acasă
// pe index, aterizează pe o intrare străină: URL-ul vederii se pune la loc și
// pe ea (altfel la „Rămân" bara arăta alt URL decât panoul montat), iar la
// „Pleacă" intrarea primește înapoi URL-ul ei original și se rutează pe el.
//
// Răspunsul dat cât refacerea noastră e încă în drum (Back dublu + răspuns
// imediat) NU eliberează garda pe loc: dialogul rămâne „ținut" până ajungem
// acasă, altfel `go`-urile noastre încă în zbor aterizau pe intrări străine
// clasificate drept traversări ale omului.
//
// Modul FĂRĂ importuri (ca `routeEvents.ts`): App îl citește din chunk-ul de
// entry, deci nu are voie să tragă nimic după el.

/** Ce întoarce garda când are ceva de pierdut. */
export interface RouteLeaveAsk {
  /** URL-ul vederii curente — fallback-ul îl pune la loc cât omul decide. */
  restoreUrl: string
  /** `true` = omul acceptă pierderea și traversarea continuă. */
  decision: Promise<boolean>
}

/** `null` = nimic nesalvat, traversarea trece direct. */
export type RouteLeaveGuard = () => RouteLeaveAsk | null

let active: RouteLeaveGuard | null = null

/** Înregistrează garda; întoarce funcția de dezînregistrare. */
export function setRouteLeaveGuard(guard: RouteLeaveGuard): () => void {
  active = guard
  return () => {
    // O montare nouă poate fi înregistrat-o pe a ei între timp: nu o ștergem.
    if (active === guard) active = null
  }
}

/** Consultă garda activă (dacă există). */
export function askRouteLeave(): RouteLeaveAsk | null {
  return active ? active() : null
}

// ─── Indexul pozițional din istoric ─────────────────────────────────────────

/** Partea din `History` de care depinde modulul (injectabilă în teste). */
export interface HistoryLike {
  readonly state: unknown
  pushState(data: unknown, unused: string, url?: string | null): void
  replaceState(data: unknown, unused: string, url?: string | null): void
  go(delta: number): void
}

const IDX_KEY = '__idx'

let historyOverride: HistoryLike | null = null
const hist = (): HistoryLike => historyOverride ?? window.history

/** Clasificarea unui `popstate`. */
export type PopKind =
  /** Traversare a omului — se rutează (și, la nevoie, se păzește). */
  | 'user'
  /** Refacerea noastră (`go(-delta)`) — se ignoră. */
  | 'restore'
  /** Re-aplicarea noastră după „Pleacă" — se rutează FĂRĂ gardă. */
  | 'replay'
  /** Traversare a omului cât dialogul e deschis — întoarsă acasă, se ignoră. */
  | 'absorbed'

interface PopInfo {
  kind: PopKind
  /** Pași săriți (`null` = intrare fără index). */
  delta: number | null
  /** Indexul intrării pe care a aterizat traversarea. */
  to: number | null
}

let initialized = false
let curIdx: number | null = null
/** Traversarea pe care am cerut-o noi și o așteptăm. */
let expected: { idx: number; kind: 'restore' | 'replay' } | null = null
/** Re-aplicarea amânată până sosește refacerea (acord dat foarte repede). */
let afterRestore: (() => void) | null = null
/** Un dialog e deschis. */
interface Holding {
  /** Intrarea de pe care s-a plecat (`null` = fallback fără index). */
  home: number | null
  /** Istoricul s-a mișcat cât dialogul e deschis, fără întoarcere pe index. */
  moved: boolean
  /** URL-ul ORIGINAL al ultimei intrări străine pe care am rescris-o. */
  landed: string | null
  restoreUrl: string
  replaceUrl: (url: string) => void
  currentUrl: () => string
}
let holding: Holding | null = null
const seen = new WeakMap<Event, PopInfo>()

/** Indexul dintr-o stare de istoric (`null` = lipsă / invalid). */
export function readHistoryIdx(state: unknown): number | null {
  if (state && typeof state === 'object' && !Array.isArray(state)) {
    const v = (state as Record<string, unknown>)[IDX_KEY]
    if (typeof v === 'number' && Number.isInteger(v)) return v
  }
  return null
}

/** Copie a stării cu indexul dat; PĂSTREAZĂ celelalte chei. */
function withIdx(state: unknown, idx: number | null): Record<string, unknown> {
  const base: Record<string, unknown> =
    state && typeof state === 'object' && !Array.isArray(state)
      ? { ...(state as Record<string, unknown>) }
      : {}
  if (idx == null) delete base[IDX_KEY]
  else base[IDX_KEY] = idx
  return base
}

/** Însămânțează intrarea curentă (idempotent). Chemat la montarea routerului. */
export function initHistoryNav(): void {
  if (initialized) return
  initialized = true
  const h = hist()
  const idx = readHistoryIdx(h.state)
  if (idx != null) {
    curIdx = idx
    return
  }
  curIdx = 0
  h.replaceState(withIdx(h.state, 0), '')
}

/** `pushState` cu index (poziția curentă + 1). */
export function pushHistoryUrl(url: string): void {
  initHistoryNav()
  const next = curIdx == null ? null : curIdx + 1
  hist().pushState(withIdx(null, next), '', url)
  curIdx = next
}

/** `replaceState` pe aceeași intrare: păstrează indexul și restul stării. */
export function replaceHistoryUrl(url: string): void {
  initHistoryNav()
  const h = hist()
  h.replaceState(withIdx(h.state, readHistoryIdx(h.state) ?? curIdx), '', url)
}

/**
 * Clasifică un `popstate` (o singură dată per eveniment: ambii ascultători
 * primesc același rezultat, indiferent de ordinea în care rulează).
 */
export function classifyPop(e: Event): PopKind {
  return infoOf(e).kind
}

function infoOf(e: Event): PopInfo {
  const known = seen.get(e)
  if (known) return known
  initialized = true
  const prev = curIdx
  const to = readHistoryIdx(hist().state)
  curIdx = to
  const delta = to != null && prev != null ? to - prev : null
  let kind: PopKind
  if (expected && to === expected.idx) {
    kind = expected.kind
    expected = null
    if (kind === 'restore' && afterRestore) {
      const run = afterRestore
      afterRestore = null
      run()
    }
  } else if (holding) {
    // Omul a mai traversat cât dialogul e deschis: îl întoarcem acasă pe
    // INDEX. Fără index nu putem — ținem minte că istoricul s-a mișcat, ca
    // fallback-ul să nu scrie la acord URL-ul cerut de PRIMA traversare pe o
    // intrare străină.
    kind = 'absorbed'
    const home = holding.home
    if (home != null && to != null) {
      if (to !== home) {
        expected = { idx: home, kind: 'restore' }
        hist().go(home - to)
      }
    } else {
      // Bara arată acum URL-ul intrării străine, panoul e tot montat: punem
      // la loc URL-ul vederii și ținem minte originalul, pentru „Pleacă".
      // Se ține minte DOAR ULTIMA aterizare: o intrare străină PĂRĂSITĂ între
      // timp (3+ traversări cu dialogul deschis, fără index) rămâne cu URL-ul
      // vederii — a-i pune originalul la loc ar cere o nouă traversare până
      // la ea. Rezidual consemnat (CLAUDE.md, lotul C5a).
      holding.moved = true
      const here = holding.currentUrl()
      if (here === holding.restoreUrl) {
        // Intrare deja rescrisă de noi: originalul ei nu mai e cunoscut.
        holding.landed = null
      } else {
        holding.landed = here
        holding.replaceUrl(holding.restoreUrl)
      }
    }
  } else {
    kind = 'user'
  }
  const info: PopInfo = { kind, delta, to }
  seen.set(e, info)
  return info
}

export interface HoldPopOptions {
  /** Răspunsul omului: `true` = pleacă. */
  decision: Promise<boolean>
  /** Fallback (fără index): URL-ul vederii curente, pus la loc cât se decide. */
  restoreUrl: string
  /** Fallback (fără index): URL-ul EXACT cerut de traversare. */
  targetUrl: string
  /** Rescrie intrarea curentă (fallback). */
  replaceUrl: (url: string) => void
  /** Rutează pe URL-ul din bară (fallback / poziție necunoscută). */
  commit: () => void
  /** URL-ul din bară (implicit `window.location`). */
  currentUrl?: () => string
}

const locationUrl = (): string =>
  window.location.pathname + window.location.search + window.location.hash

/**
 * Ține un `popstate` de tip `'user'` cât omul decide. Cu index: anulare EXACTĂ
 * prin `history.go(-delta)`, iar la „Pleacă" re-aplicare cu `history.go`,
 * fără să se rescrie URL-ul vreunei intrări. Fără index: fallback-ul pe
 * `replaceUrl` (vezi antetul).
 */
export function holdPop(e: Event, opts: HoldPopOptions): void {
  const { delta, to } = infoOf(e)
  const settle = (fn: (ok: boolean) => void) =>
    void opts.decision.then(fn, () => fn(false))
  const hold = (home: number | null): Holding => {
    const h: Holding = {
      home,
      moved: false,
      landed: null,
      restoreUrl: opts.restoreUrl,
      replaceUrl: opts.replaceUrl,
      currentUrl: opts.currentUrl ?? locationUrl,
    }
    holding = h
    return h
  }
  const release = (h: Holding) => {
    if (holding === h) holding = null
  }

  if (delta != null && delta !== 0 && to != null) {
    const home = to - delta
    const h = hold(home)
    expected = { idx: home, kind: 'restore' }
    hist().go(-delta)
    settle((ok) => {
      const finish = () => {
        release(h)
        if (!ok) return
        const target = home + delta
        // Poziția s-a pierdut (intrare fără index) sau suntem deja acolo:
        // rutăm pe ce e în bară, fără să mai mișcăm istoricul. Intrarea
        // străină rescrisă cât dialogul era deschis primește URL-ul ei înapoi.
        if (curIdx == null || curIdx === target) {
          if (curIdx == null && h.landed != null) opts.replaceUrl(h.landed)
          opts.commit()
          return
        }
        expected = { idx: target, kind: 'replay' }
        hist().go(target - curIdx)
      }
      // Refacerea (sau o întoarcere acasă) e încă în drum: dialogul rămâne
      // ținut — traversările care aterizează între timp sunt tot întoarse
      // acasă — și decizia se aplică abia după ce ajungem acolo.
      if (expected?.kind === 'restore') afterRestore = finish
      else finish()
    })
    return
  }

  const h = hold(null)
  opts.replaceUrl(opts.restoreUrl)
  settle((ok) => {
    release(h)
    if (!ok) return
    // Dacă istoricul s-a mișcat între timp, intrarea curentă NU e cea cerută
    // de prima traversare: nu-i scriem `targetUrl`; îi dăm înapoi URL-ul ei
    // original (dacă l-am rescris noi) și rutăm pe el.
    if (!h.moved) opts.replaceUrl(opts.targetUrl)
    else if (h.landed != null) opts.replaceUrl(h.landed)
    opts.commit()
  })
}

export interface GuardedPopOptions {
  /** Traversarea iese din vederea păzită (pentru App: din /dashboard). */
  leaving: boolean
  /** URL-ul (cale + query + hash) pe care l-a pus browserul pentru traversare. */
  targetUrl: string
  /** Rescrie intrarea curentă din istoric (fără intrare nouă) — fallback. */
  replaceUrl: (url: string) => void
  /** Rutează pe URL-ul curent (în App: `setState(parsePath())`). */
  commit: () => void
  /** URL-ul din bară (implicit `window.location`). */
  currentUrl?: () => string
}

/**
 * Decide un `popstate` al routerului. Refacerile noastre și traversările
 * absorbite se ignoră (`'ignored'`); re-aplicarea după „Pleacă" se rutează
 * direct. O traversare a omului care iese din vederea păzită, cu ceva
 * nesalvat, e ținută (`'held'`) până răspunde omul.
 */
export function guardedPop(e: Event, opts: GuardedPopOptions): 'committed' | 'held' | 'ignored' {
  const kind = classifyPop(e)
  if (kind === 'restore' || kind === 'absorbed') return 'ignored'
  const ask = kind === 'user' && opts.leaving ? askRouteLeave() : null
  if (!ask) {
    opts.commit()
    return 'committed'
  }
  holdPop(e, {
    decision: ask.decision,
    restoreUrl: ask.restoreUrl,
    targetUrl: opts.targetUrl,
    replaceUrl: opts.replaceUrl,
    commit: opts.commit,
    currentUrl: opts.currentUrl,
  })
  return 'held'
}

/** Doar pentru teste: istoric fals (`null` = `window.history`) + stare curată. */
export function setHistoryForTests(h: HistoryLike | null): void {
  historyOverride = h
  initialized = false
  curIdx = null
  expected = null
  afterRestore = null
  holding = null
}
