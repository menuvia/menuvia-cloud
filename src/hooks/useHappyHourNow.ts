// ─────────────────────────────────────────────────────────────
// useHappyHourNow — regulile Happy Hour active ACUM pe meniul QR (lotul C8b,
// a treia recenzie).
//
// Regulile se citeau O SINGURĂ DATĂ, la încărcarea paginii: oaspetele care
// scana la 18:30 vedea la 19:15 — după ce Happy Hour se încheiase la 19:00 —
// bannerul „Happy Hour activ”, prețurile reduse pe carduri și, chiar sub
// totalul coșului, nota „se aplică automat la trimiterea comenzii”, deși la
// COMMIT `public_happy_hour_now` nu mai întorcea nicio regulă (mig 077) și
// comanda pleca la preț întreg. Acum:
//   • citire la montare / schimbarea localului, la REVENIREA în tab și la
//     fiecare DESCHIDERE a coșului (tranziția închis → deschis);
//   • cât există reguli active în client, re-verificare la HH_RECHECK_MS (doar
//     cu fila vizibilă), ca promisiunea să nu supraviețuiască sfârșitului
//     Happy Hour-ului. Fără reguli active nu se poll-uiește: o reducere
//     neanunțată nu minte (serverul o aplică oricum, iar ecranul de urmărire
//     arată rândul „Reducere aplicată”);
//   • `rules` = ultima citire REUȘITĂ (bannerul, cardurile, nota din
//     ProductSheet); o citire picată (`null`) nu golește afișarea;
//   • `cartRules` = regulile citite DUPĂ ultima deschidere a coșului (sau după
//     ultima revenire în tab / re-verificare periodică cu coșul deschis). Cât timp citirea e în zbor sau
//     a picat → `[]`: nota de lângă butonul de trimitere nu promite o reducere
//     pe date vechi. Serverul decide oricum la COMMIT.
// Cererile sunt numerotate: un răspuns mai vechi nu suprascrie unul mai nou.
// ─────────────────────────────────────────────────────────────
import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchActiveHappyHour, type HappyHourRule } from '../lib/qr'

/** Ritmul re-verificării cât sunt reguli active (sfârșitul are precizie de minut). */
export const HH_RECHECK_MS = 60_000

export interface HappyHourNow {
  /** Ultima citire reușită pentru localul curent — afișare (banner, carduri, ProductSheet). */
  rules: HappyHourRule[]
  /** Regulile re-citite după ultima deschidere a coșului; `[]` cât timp nu sunt confirmate. */
  cartRules: HappyHourRule[]
}

interface Loaded {
  restaurantId: string
  rules: HappyHourRule[]
  /** Numărul cererii care a adus regulile (crește la fiecare cerere). */
  seq: number
}

const NONE: HappyHourRule[] = []

// Aceleași reguli → aceeași listă (fără re-randări la fiecare re-verificare).
function sameRules(a: HappyHourRule[], b: HappyHourRule[]): boolean {
  return a.length === b.length && JSON.stringify(a) === JSON.stringify(b)
}

export function useHappyHourNow(restaurantId: string | null, cartOpen: boolean): HappyHourNow {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  // Cererea după care nota din coș are voie să citească regulile: pornită la
  // ultima deschidere a coșului (sau la ultima revenire în tab cu coșul
  // deschis). null = coșul e închis.
  const [cartGate, setCartGate] = useState<number | null>(null)
  const seqRef = useRef(0)
  const cartOpenRef = useRef(cartOpen)
  useEffect(() => {
    cartOpenRef.current = cartOpen
  }, [cartOpen])

  // Pornește o citire și întoarce numărul ei. Un răspuns `null` (picat) nu
  // scrie nimic; unul mai vechi decât ce e deja în stare e ignorat.
  const load = useCallback((rid: string): number => {
    seqRef.current += 1
    const seq = seqRef.current
    void fetchActiveHappyHour(rid).then((rules) => {
      if (rules == null) return
      setLoaded((prev) => {
        if (prev != null && prev.seq > seq) return prev
        const keep = prev != null && prev.restaurantId === rid && sameRules(prev.rules, rules)
        return { restaurantId: rid, rules: keep ? prev.rules : rules, seq }
      })
    })
    return seq
  }, [])

  // Montare / alt local + revenirea în tab.
  useEffect(() => {
    if (!restaurantId) return
    load(restaurantId)
    if (typeof document === 'undefined') return
    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden') return
      const seq = load(restaurantId)
      // Cu coșul deschis, nota așteaptă citirea de acum: oaspetele poate
      // reveni după ce Happy Hour s-a încheiat.
      if (cartOpenRef.current) setCartGate(seq)
    }
    document.addEventListener('visibilitychange', onVisibility)
    return () => document.removeEventListener('visibilitychange', onVisibility)
  }, [restaurantId, load])

  // Deschiderea coșului = o citire nouă, de care depinde nota; închiderea
  // resetează poarta, ca la redeschidere nota să nu apară nici măcar un cadru
  // pe regulile vechi.
  useEffect(() => {
    if (!cartOpen) {
      setCartGate(null)
      return
    }
    if (!restaurantId) return
    setCartGate(load(restaurantId))
  }, [cartOpen, restaurantId, load])

  const rules = loaded != null && loaded.restaurantId === restaurantId ? loaded.rules : NONE
  const hasRules = rules.length > 0

  // Re-verificarea periodică, DOAR cât sunt reguli active (ca sfârșitul lor să
  // ajungă pe ecran) și doar cu fila vizibilă.
  useEffect(() => {
    if (!restaurantId || !hasRules) return
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      const seq = load(restaurantId)
      // Cu coșul deschis peste granița Happy Hour-ului, nota așteaptă și
      // citirea asta (paritate cu revenirea în tab — recenzia CodeRabbit pe
      // #414): în zbor sau picată (`null`) → fără notă; `rules` (afișarea)
      // rămâne pe ultima citire reușită.
      if (cartOpenRef.current) setCartGate(seq)
    }, HH_RECHECK_MS)
    return () => clearInterval(timer)
  }, [restaurantId, hasRules, load])

  const cartRules =
    cartOpen &&
    cartGate != null &&
    loaded != null &&
    loaded.restaurantId === restaurantId &&
    loaded.seq >= cartGate
      ? loaded.rules
      : NONE

  return { rules, cartRules }
}
