// src/components/ui/FocusTrap.tsx
// Capcană de focus pentru dialogurile aria-modal (audit a11y aug 2026):
// fără ea, Tab-ul dintr-un sheet/dialog pleca în pagina de sub backdrop —
// utilizatorii de tastatură/screen reader „cădeau" din modal.
//
// Comportament: Tab/Shift+Tab ciclează DOAR prin elementele focusabile ale
// dialogului; focusul inițial intră pe container (nu pe primul input — ar
// deschide tastatura pe mobil; autoFocus-ul existent, ex. ConfirmDialog, are
// prioritate); la închidere focusul se ÎNTOARCE la elementul care a deschis
// dialogul. Stivuire (sheet peste sheet): doar vârful stivei impune capcana.
//
// Folosire: `<FocusTrap />` ca prim copil al elementului cu role="dialog" —
// se auto-atașează prin closest(), fără ref-uri de cablat în fiecare dialog
// (precedentul PairingPopupScrollLock din QrMenuPage: componentă-copil montată
// doar cât timp dialogul există).
//
// `onEscape` (opțional): Escape închide DOAR dialogul din vârful stivei. Un
// ascultător pe `window` per dialog închidea ambele straturi la o singură
// apăsare (ex. confirmarea „Șterge produsul?" deschisă peste modalul de produs:
// Escape anula confirmarea ȘI arunca formularul de dedesubt). Ascultătorul e în
// faza de BUBBLE pe document, deci un control din dialog care își tratează
// singur Escape-ul (un meniu, o listă de sugestii) și face preventDefault /
// stopPropagation are prioritate.

import { useEffect, useRef, useState } from 'react'

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

// Stiva modalelor active — ca lockCount din useBodyScrollLock, dar cu
// identitate: la dialoguri suprapuse, doar ULTIMUL deschis capturează Tab-ul.
const trapStack: HTMLElement[] = []

function focusables(container: HTMLElement): HTMLElement[] {
  // `:disabled`, nu doar atributul propriu din selector: un control dintr-un
  // `<fieldset disabled>` nu are atributul, dar nu primește focus. Rămas ultimul
  // din listă, Tab-ul nu se mai întorcea la primul și ieșea din dialog.
  const all = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => !el.matches(':disabled'),
  )
  // getClientRects, nu offsetParent: sheet-urile sunt position:fixed, iar
  // offsetParent e null pe ele — ar goli lista degeaba.
  const visible = all.filter((el) => el.getClientRects().length > 0)
  // jsdom (vitest) nu are layout → getClientRects e gol pe ORICE element;
  // fallback-ul pe lista nefiltrată ține capcana funcțională și acolo.
  return visible.length > 0 ? visible : all
}

export function FocusTrap({ onEscape }: { onEscape?: () => void }) {
  const markerRef = useRef<HTMLSpanElement>(null)
  const [container, setContainer] = useState<HTMLElement | null>(null)
  // Ultima versiune a callback-ului, fără să re-armăm capcana la fiecare
  // randare a părintelui (efectul de mai jos depinde doar de container).
  const onEscapeRef = useRef(onEscape)
  useEffect(() => {
    onEscapeRef.current = onEscape
  })

  // Pas 1: markerul (span invizibil) își găsește dialogul-gazdă în DOM.
  useEffect(() => {
    const marker = markerRef.current
    if (!marker) return
    setContainer((marker.closest('[role="dialog"]') as HTMLElement | null) ?? marker.parentElement)
  }, [])

  // Pas 2: capcana propriu-zisă, legată de viața containerului.
  useEffect(() => {
    if (!container) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    trapStack.push(container)

    if (!container.contains(document.activeElement)) {
      if (!container.hasAttribute('tabindex')) container.setAttribute('tabindex', '-1')
      container.focus({ preventScroll: true })
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return
      if (trapStack[trapStack.length - 1] !== container) return
      const list = focusables(container)
      if (list.length === 0) {
        e.preventDefault()
        return
      }
      const first = list[0]
      const last = list[list.length - 1]
      const active = document.activeElement
      const inside = active instanceof Node && container.contains(active)
      if (e.shiftKey) {
        if (!inside || active === first) {
          e.preventDefault()
          last.focus()
        }
      } else if (!inside || active === last) {
        e.preventDefault()
        first.focus()
      }
    }

    const onEscapeKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      const handler = onEscapeRef.current
      if (!handler) return
      // Doar vârful stivei: un dialog de dedesubt nu se închide odată cu cel
      // de deasupra (stiva se actualizează abia la demontare, deci în aceeași
      // apăsare dialogul de jos încă vede confirmarea deasupra lui).
      if (trapStack[trapStack.length - 1] !== container) return
      e.preventDefault()
      handler()
    }

    // Capture pe document: prinde Tab-ul chiar dacă focusul a scăpat deja
    // în afara dialogului (ex. click pe backdrop care nu închide).
    document.addEventListener('keydown', onKeyDown, true)
    document.addEventListener('keydown', onEscapeKey)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.removeEventListener('keydown', onEscapeKey)
      const idx = trapStack.lastIndexOf(container)
      if (idx >= 0) trapStack.splice(idx, 1)
      // Focusul se întoarce la deschizător (dacă mai există în DOM) — pentru
      // dialoguri stivuite, „deschizătorul" e un element din dialogul de sub.
      if (previous && document.contains(previous)) previous.focus({ preventScroll: true })
    }
  }, [container])

  return <span ref={markerRef} hidden />
}

export default FocusTrap
