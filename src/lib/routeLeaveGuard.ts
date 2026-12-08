// src/lib/routeLeaveGuard.ts
// Garda de ieșire din panou pe Back/Forward ÎNTRE rute (lotul C5a, recenzia
// CodeRabbit pe #416). Ascultătorul de `popstate` din DashboardPage păzește
// doar traversările ÎN /dashboard (`?tab=…`); o traversare care PĂRĂSEȘTE
// /dashboard (ex. Forward spre /m/:slug după „Vezi meniul" + Back) era rutată
// de AppRouter, care demonta panoul — iar ciorna hărții sălii / a Setărilor se
// pierdea tăcut. Panoul înregistrează aici o gardă; AppRouter o consultă
// ÎNAINTE de a ruta un `popstate` care iese din panou.
//
// Modul FĂRĂ importuri (ca `routeEvents.ts`): App îl citește din chunk-ul de
// entry, deci nu are voie să tragă nimic după el.

/** Ce întoarce garda când are ceva de pierdut. */
export interface RouteLeaveAsk {
  /** URL-ul vederii curente — se pune la loc cât omul decide. */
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

export interface GuardedPopOptions {
  /** Traversarea iese din vederea păzită (pentru App: din /dashboard). */
  leaving: boolean
  /** URL-ul (cale + query) pe care l-a pus browserul pentru traversare. */
  targetUrl: string
  /** URL-ul curent din bară (citit la decizie). */
  currentUrl: () => string
  /** Rescrie intrarea curentă din istoric (fără intrare nouă). */
  replaceUrl: (url: string) => void
  /** Rutează pe URL-ul curent (în App: `setState(parsePath())`). */
  commit: () => void
}

/**
 * Decide un `popstate` al routerului. Fără gardă sau fără ceva nesalvat,
 * rutează imediat (`'committed'`). Altfel pune la loc URL-ul vederii curente
 * (aceeași intrare — `replaceState`, nu `pushState`, ca istoricul să rămână
 * al omului), lasă vederea montată și întreabă (`'held'`): la „Pleacă"
 * rescrie intrarea înapoi pe URL-ul cerut și rutează; la „Rămân" nu face
 * nimic. Rezidual (ca în DashboardPage): la „Rămân" intrarea vizitată poartă
 * URL-ul vederii curente — `popstate` nu dă câți pași a sărit browserul.
 */
export function guardedPop(opts: GuardedPopOptions): 'committed' | 'held' {
  const ask = opts.leaving ? askRouteLeave() : null
  if (!ask) {
    opts.commit()
    return 'committed'
  }
  opts.replaceUrl(ask.restoreUrl)
  void ask.decision.then(
    (ok) => {
      if (!ok) return
      // Dacă istoricul s-a mișcat între timp (alt Back/Forward cât dialogul
      // era deschis), nu rescriem o intrare străină: rutăm pe ce e în bară.
      if (opts.currentUrl() === ask.restoreUrl) opts.replaceUrl(opts.targetUrl)
      opts.commit()
    },
    () => {
      /* dialogul a eșuat: rămânem pe vederea curentă (fail-closed) */
    },
  )
  return 'held'
}
