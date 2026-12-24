// =============================================================
// Menuvia — src/pages/QrMenuPage.tsx
// Customer QR ordering page. Anon. Light theme. No `any`.
// Mobile-first, max-width 480px.
// =============================================================

import { useState, useEffect, useMemo, useCallback, useRef, useDeferredValue, lazy, Suspense } from 'react'
import { useMenuVersionRefetch } from '../hooks/useMenuVersionRefetch'
import { useHappyHourNow } from '../hooks/useHappyHourNow'
import { useMinuteClock } from '../hooks/useMinuteClock'
import {
  guestVisibleCategories,
  settleTimeZoneFetch,
  visibleActiveCategoryId,
  withFreshTimeZone,
} from '../lib/categorySchedule'
import {
  resolveQrMenu,
  resolveQrToken,
  fetchMenuForRestaurant,
  recordQrScan,
  happyHourPercentForProduct,
  openTableSession,
  hasMandatoryModifierGroups,
} from '../lib/qr'
import {
  createOrder,
  lineTotal,
  getQrIdempotencyKey,
  rotateQrIdempotencyKey,
} from '../lib/orders'
import { fetchOnlinePaymentEnabled } from '../lib/payments'
import { fmtPrice, resolveMenuCurrency } from '../lib/currency'
import { T } from '../lib/publicMenuStrings'
import { Tf } from '../lib/guestI18n'
import { describeGuestError, isNetworkGuestError, isStaleMenuGuestError } from '../lib/guestErrors'
import { productIndex, repriceCart } from '../lib/cartReconcile'
import { markUnorderableProducts } from '../lib/optionSelection'
import { createLatestGate, freshActiveProduct, localizeProduct } from '../lib/menuRefresh'
import { trName, trMeta, availableMenuLangs, detectBrowserLang, menuBaseLang, normalizeMenuSearch } from '../lib/i18nMenu'
import type { ResolvedQrToken, Category, Product } from '../lib/qr'
import type { CartItem, OrderConfirmationPayload, OrderStatus } from '../lib/orders'
import {
  clearSavedCart,
  loadSavedCart,
  restoredMenuLang,
  saveCart,
  type CartScope,
} from '../lib/cartPersist'
import {
  loadQrSessionSnapshot,
  saveQrSessionSnapshot,
  clearQrSessionSnapshot,
  reconcileQrSessionSnapshot,
  snapshotTablePaid,
  withServerOrderTotal,
  withServerOrderStatus,
  payableTableTotal,
} from '../lib/qrSession'
import {
  makeServerPaidHandler,
  parseTablePaymentReturn,
  tablePaymentReturnCleanUrl,
  type TablePaymentReturn,
} from '../lib/tablePaymentConfirm'
import { addOrMergeCartItem, callWaiter } from '../lib/orders'
import {
  fetchLoyaltyState,
  attachOrderToLoyalty,
  type LoyaltyState,
} from '../lib/loyalty'

import {
  resolveTheme,
  resolveHideBranding,
  resolveEffectiveMenuLayout,
  resolveFlipbookPages,
  legibleOn,
  readableTextOn,
} from '../lib/themes'
import { useBodyScrollLock } from '../hooks/useBodyScrollLock'
import { useDocumentLang } from '../hooks/useDocumentLang'
import { cartBarLabel, listScrollTarget, prefetchOnIdle, stickyTabsBottom } from '../lib/menuUi'
import { prefersReducedMotion } from '../lib/motion'
import { FocusTrap } from '../components/ui/FocusTrap'
import { OrderTracker, ActiveOrdersBanner } from '../components/OrderTracker'
import { useToast } from '../components/ui/useToast'
import { qrPayTableLabel } from '../lib/qrPayLabel'
import { Icon } from '../components/ui/Icon'
import { thumbUrlFor } from '../lib/images'
import { monogramOf } from '../lib/monogram'
// Componente comune de meniu (Lot A) — același limbaj vizual ca meniul digital.
import { CategoryTabs } from '../components/menu/CategoryTabs'
import { MenuBrandBadge } from '../components/menu/MenuBrandBadge'
import ProductCard from '../components/menu/ProductCard'
import ProductGridCard from '../components/menu/ProductGridCard'
import ProductMinimalRow from '../components/menu/ProductMinimalRow'
import ProductPhotoCard from '../components/menu/ProductPhotoCard'
import LoyaltyIdentityForm, { type LoyaltyIdentity } from '../components/LoyaltyIdentityForm'
import MenuHeader from '../components/menu/MenuHeader'
import { AllergenFilterBar, AllergenMark } from '../components/menu/AllergenFilter'
import { AllergenNames } from '../components/menu/AllergenNames'
import { useAllergenFilter } from '../hooks/useAllergenFilter'
import {
  allergenConflicts,
  allergenOffers,
  allergensUnconfirmed,
  applyAllergenFilter,
} from '../lib/allergenFilter'
import { changeCartLineQty, editableLineProduct, replaceCartLine } from '../lib/cartEdit'
import { MenuLoading, MenuError, MenuCatalogEmpty } from '../components/menu/MenuStates'

// Lazy: ies din bundle-ul inițial al meniului QR (calea fierbinte = time-to-menu
// pe telefoane slabe). ProductSheet (~1000 linii) se cere doar la tap pe produs;
// FlipbookViewer doar pe layout-ul rar „flipbook". Precedent: PublicMenuPage.
// Funcțiile de import stau la nivel de modul ca prefetch-ul de după primul
// paint (prefetchOnIdle, perf-guest-5) să ceară EXACT chunk-urile pe care le
// folosește `lazy` — primul tap pe un produs / pe coș nu mai așteaptă rețeaua.
const loadProductSheet = () => import('../components/ProductSheet')
const loadQrCartSheet = () => import('../components/QrCartSheet')
const ProductSheet = lazy(loadProductSheet)
const FlipbookViewer = lazy(() => import('../components/menu/FlipbookViewer'))
const QrCartSheet = lazy(loadQrCartSheet)
const PayTableSheet = lazy(() => import('../components/PayTableSheet'))
const SplitBillSheet = lazy(() => import('../components/SplitBillSheet'))

// Cheile de idempotență (sessionStorage per token) trăiesc în lib/orders —
// getQrIdempotencyKey / rotateQrIdempotencyKey — ca să fie unit-testate.

interface Props {
  token: string
}

// Scroll-lock pentru popup-ul de pairing: hook-urile nu pot fi apelate
// condiționat direct în QrMenuPage, deci montăm acest copil DOAR cât timp
// popup-ul e deschis — aceeași disciplină ca ProductSheet/QrCartSheet
// (altfel un swipe pe backdrop derulează meniul din spate).
function PairingPopupScrollLock(): null {
  useBodyScrollLock(true)
  return null
}

// ── QrMenuPage ────────────────────────────────────────────────

export default function QrMenuPage({ token }: Props) {
  const [ctx, setCtx] = useState<ResolvedQrToken | null>(null)
  const toast = useToast()
  const [allCategories, setCategories] = useState<Category[]>([])
  // Lotul C4b (mig 335): oaspetele vede doar categoriile deschise ACUM, în fusul
  // localului — reevaluat la fiecare minut și la fiecare reîncărcare a meniului
  // (`Date.now()`: după un refuz `category_unavailable` meniul se reface și
  // linia din coș se marchează imediat, nu peste un minut).
  const minuteClock = useMinuteClock()
  const restaurantTz = ctx?.restaurant.timezone
  const categories = useMemo(
    () => guestVisibleCategories(allCategories, restaurantTz, new Date(Math.max(minuteClock, Date.now()))),
    [allCategories, restaurantTz, minuteClock],
  )
  // Coșul și limba aleasă supraviețuiesc reîncărcării (lotul C8a,
  // lib/cartPersist): citite O SINGURĂ dată, în inițializator — pagina se
  // remontează per token (`key` în App.tsx). Fail-open pe storage ostil.
  const cartScope = useMemo<CartScope>(() => ({ kind: 'qr', token }), [token])
  const [savedCart] = useState(() => loadSavedCart(cartScope))
  // Limba salvată se aplică abia după încărcarea meniului (efectul de limbă):
  // până atunci nu se știe ce limbi oferă localul.
  const restoredLangRef = useRef<string | null>(savedCart?.lang ?? null)
  // Limba activă a meniului: cea aleasă de oaspete sau, implicit, limba de
  // BAZĂ a localului (`restaurants.language`, lotul O6a — originalul din
  // name/description nu mai e presupus românesc).
  const baseLang = menuBaseLang(ctx?.restaurant.language)
  const [pickedLang, setPickedLang] = useState<string | null>(null)
  const lang = pickedLang ?? baseLang
  const baseLangRef = useRef(baseLang)
  useEffect(() => {
    baseLangRef.current = baseLang
  }, [baseLang])
  // Limba curentă pentru callback-urile asincrone (refetch-ul meniului).
  const langRef = useRef(lang)
  useEffect(() => {
    langRef.current = lang
  }, [lang])
  // Doar cel mai nou refetch al meniului scrie starea (mig 313, lib/menuRefresh).
  const menuGateRef = useRef(createLatestGate())
  const [activeCatId, setActiveCatId] = useState<string | null>(null)
  const [resolving, setResolving] = useState(true)
  const [invalid, setInvalid] = useState(false)
  const [networkError, setNetworkError] = useState(false)
  const [activeProduct, setActiveProduct] = useState<Product | null>(null)
  // Linia din coș redeschisă în fișă (lotul C8d); null = fișa adaugă o linie nouă.
  const [editingLine, setEditingLine] = useState<CartItem | null>(null)
  const [cart, setCart] = useState<CartItem[]>(() => savedCart?.cart ?? [])
  // Coșul rehidratat, până trece o dată pe prețurile meniului încărcat.
  const hydratedCartRef = useRef<CartItem[] | null>(
    savedCart != null && savedCart.cart.length > 0 ? savedCart.cart : null,
  )
  // Coșul curent pentru reîmprospătarea meniului (refreshMenu e un callback
  // stabil, nu trebuie re-creat la fiecare linie adăugată).
  const cartRef = useRef<CartItem[]>(cart)
  useEffect(() => {
    cartRef.current = cart
  }, [cart])
  const [showCart, setShowCart] = useState(false)
  const [notes, setNotes] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [confirmation, setConfirmation] = useState<OrderConfirmationPayload | null>(null)
  const [callingWaiter, setCallingWaiter] = useState(false)
  const [waiterCalled, setWaiterCalled] = useState(false)
  const [requestingBill, setRequestingBill] = useState(false)
  const [billRequested, setBillRequested] = useState(false)
  const [search, setSearch] = useState('')
  // Focus vizibil pentru input-ul de căutare (fără :focus în inline styles).
  const [searchFocused, setSearchFocused] = useState(false)
  // Comenzile trimise în această sesiune de masă — REHIDRATATE din
  // sessionStorage (audit v3 FC-02): după evicția tab-ului pe iOS / back /
  // refresh, bannerul de urmărire și „Plătește online"/split rămân disponibile
  // (nota există server-side; înainte dispăreau cu state-ul React).
  const [previousOrders, setPreviousOrders] = useState<OrderConfirmationPayload[]>(
    () => loadQrSessionSnapshot(token)?.previousOrders ?? [],
  )
  const [pairingPopup, setPairingPopup] = useState<{
    sourceProduct: Product
    pairings: Product[]
  } | null>(null)

  // Stable idempotency key — survives retries of the SAME order; rotated on reset.
  // Prevents duplicate orders when network flakes between request and response.
  const [idempotencyKey, setIdempotencyKey] = useState<string>(() => getQrIdempotencyKey(token))

  // Gate B: session_id deschisă la scanare QR (open_table_session RPC).
  // Opțional — null dacă restaurantul nu e pe Gate B sau RPC eșuează (graceful).
  // Fallback-ul din snapshot acoperă cazul în care open_table_session pică la
  // reîncărcare; la succes RPC-ul (idempotent) îl suprascrie cu sesiunea deschisă.
  const [sessionId, setSessionId] = useState<string | null>(
    () => loadQrSessionSnapshot(token)?.sessionId ?? null,
  )

  // Plata online la masă (Etapa 1): doar AFIȘAREA e condiționată de modul —
  // gate-urile reale (plan + modul + cont Stripe) stau server-side în
  // begin_table_payment. Eroare la citire → butonul rămâne „cere nota".
  const [onlinePayEnabled, setOnlinePayEnabled] = useState(false)
  const [showPaySheet, setShowPaySheet] = useState(false)
  // „Plătit” se derivă din comenzile marcate plătite, iar acestea se marchează
  // DOAR după confirmarea SERVERULUI (lotul E, mig 312) — deci și după un
  // reload masa rămâne „plătită” doar dacă serverul a spus-o.
  const [tablePaid, setTablePaid] = useState<boolean>(() =>
    snapshotTablePaid(loadQrSessionSnapshot(token)),
  )
  // Revenirea din redirect-ul Stripe (3DS & co., `return_url`): citită O
  // SINGURĂ dată la montare; sheet-ul reia confirmarea de la server, iar URL-ul
  // se curăță imediat (un refresh nu re-pornește reluarea, un link copiat nu
  // poartă plata) — curățarea NU depinde de reușita citirii (vezi efectul).
  const [resumePayment, setResumePayment] = useState<TablePaymentReturn | null>(() =>
    typeof window === 'undefined' ? null : parseTablePaymentReturn(window.location.href),
  )
  const [showSplitSheet, setShowSplitSheet] = useState(false)
  // Comenzile deja plătite online (client-side, aproximare a settle-ului):
  // totalul butonului „Plătește masa" nu le mai numără, iar o rundă nouă
  // după plată re-activează butonul (serverul recalculează oricum exact).
  const [paidOrderIds, setPaidOrderIds] = useState<ReadonlySet<string>>(
    () => new Set<string>(loadQrSessionSnapshot(token)?.paidOrderIds ?? []),
  )

  // Persistăm snapshot-ul sesiunii la fiecare schimbare. Confirmarea curentă
  // (ecranul „Comanda a fost trimisă") intră și ea în listă: după un reload ea
  // devine o comandă anterioară (banner de urmărire), nu se pierde.
  useEffect(() => {
    saveQrSessionSnapshot(token, {
      previousOrders: confirmation ? [...previousOrders, confirmation] : previousOrders,
      sessionId,
      paidOrderIds: Array.from(paidOrderIds),
    })
  }, [token, previousOrders, confirmation, sessionId, paidOrderIds])

  // Curățăm parametrii revenirii ORI DE CÂTE ORI există vreunul, chiar dacă
  // revenirea nu s-a putut citi (sesiune lipsă, referință stricată): altfel
  // `payment_intent_client_secret` ar rămâne în bara de adrese, în istoric și
  // în orice link copiat. O singură dată, la montare (ca citirea).
  useEffect(() => {
    const clean = tablePaymentReturnCleanUrl(window.location.href)
    if (clean == null) return
    try {
      window.history.replaceState(window.history.state, '', clean)
    } catch {
      /* history indisponibil — reluarea merge oricum, URL-ul rămâne */
    }
  }, [])

  // Serverul a confirmat plata TOATEI note: marcăm comenzile cunoscute local
  // ca totalul butonului să nu le renumere la runda următoare.
  function markTablePaidLocally(): void {
    setTablePaid(true)
    setPaidOrderIds((prev) => {
      const next = new Set(prev)
      previousOrders.forEach((o) => next.add(o.id))
      return next
    })
  }
  // `onPaid` al AMBELOR PayTableSheet: masa devine „plătită” DOAR dacă serverul
  // spune că plata confirmată e `table` (toată nota) — un `split` e parțial,
  // iar felul vine din `table_payments.kind`, nu din URL (mig 312).
  const onServerPaid = makeServerPaidHandler(markTablePaidLocally)

  // Totalul unei comenzi trimise, CONFIRMAT de server (lotul C8b): create_order
  // întoarce suma DINAINTEA reducerii, iar Happy Hour se aplică la COMMIT (mig
  // 077); la fel o editare de ospătar sau o reducere manuală. Numărul serverului
  // înlocuiește totalul din listă — de acolo citesc butonul „Plătește masa”,
  // „La bucătărie”, baza bacșișului și snapshot-ul. Nimic nu se recalculează
  // aici: OrderTracker/ActiveOrdersBanner raportează ce a spus serverul.
  function applyServerTotal(orderId: string, total: number): void {
    setPreviousOrders((prev) => withServerOrderTotal(prev, orderId, total))
    setConfirmation((prev) =>
      prev == null ? prev : (withServerOrderTotal([prev], orderId, total)[0] ?? prev),
    )
  }

  // Statusul unei runde trimise, CONFIRMAT de server (a doua recenzie a lotului
  // C8b). Doar ActiveOrdersBanner îl raportează, iar bannerul poll-uiește numai
  // `previousOrders` (pe ecranul de urmărire nu e montat). Din listă,
  // payableTableTotal scoate rundele anulate / încasate la casă; o rundă
  // `closed` (Planurile 1–2) rămâne — închisă nu înseamnă plătită.
  function applyServerStatus(orderId: string, status: OrderStatus): void {
    setPreviousOrders((prev) => withServerOrderStatus(prev, orderId, status))
  }

  // RESID-14: o scanare = un rând. `loadQr` se re-execută la schimbarea
  // token-ului, iar sub StrictMode efectul rulează de DOUĂ ori la montare —
  // fără guard, fiecare scanare ar fi numărată dublu, adică exact metrica de
  // activare pe care o conectăm ar fi de 2×. Set, nu boolean: un client care
  // schimbă masa în aceeași pagină trebuie să raporteze ambele scanări.
  const scanReportedRef = useRef<Set<string>>(new Set())

  function loadQr() {
    // Alt token = alt meniu: un refetch al meniului vechi, încă în zbor, nu mai
    // are voie să scrie peste cel nou.
    menuGateRef.current.invalidate()
    setResolving(true)
    setInvalid(false)
    setNetworkError(false)
    let cancelled = false
    // OPT-4 (mig 245): resolve + meniu într-UN singur RTT — RPC-ul compus
    // resolve_qr_menu; fallback-ul în doi pași e în resolveQrMenu (qr.ts).
    resolveQrMenu(token)
      .then((combined) => {
        if (cancelled) return
        if (combined == null) {
          setInvalid(true)
          setResolving(false)
          return
        }
        const result = combined.resolved
        setCtx(result)
        // Gate B: deschide sesiunea la scanare (non-blocking, graceful fallback).
        // Dacă RPC-ul lipsește sau eșuează → session_id rămâne null, create_order
        // funcționează fără guard (backward compat).
        openTableSession(token)
          .then((sess) => {
            if (cancelled) return
            // Reconciliere snapshot ↔ sesiunea confirmată de server (RES-27):
            // sesiune NOUĂ sau id diferit → comenzile rehidratate aparțin
            // altei note (închisă/plătită) și se aruncă; altfel serverul ar
            // fi confirmat o notă pe care clientul o vede ca „a lui".
            const snap = loadQrSessionSnapshot(token)
            const r = reconcileQrSessionSnapshot(snap, sess)
            if (!r.keep && snap != null && snap.previousOrders.length > 0) {
              setPreviousOrders([])
              setPaidOrderIds(new Set())
              setTablePaid(false)
              clearQrSessionSnapshot(token)
            }
            setSessionId(r.sessionId)
          })
          .catch((err) => {
            // Loghează — submit-ul mai are un retry înainte de createOrder.
            console.warn('[QrMenuPage] openTableSession failed:', err)
          })
        // Scanare QR — non-blocking, o singură dată per token (RESID-14).
        if (!scanReportedRef.current.has(token)) {
          scanReportedRef.current.add(token)
          void recordQrScan(result.restaurant.id, result.token.id)
        }
        // Plăți online — non-blocking; doar pentru eticheta butonului de plată.
        void fetchOnlinePaymentEnabled(result.restaurant.id)
          .then((enabled) => {
            if (!cancelled) setOnlinePayEnabled(enabled)
          })
          .catch(() => {})
        // Happy Hour: useHappyHourNow (pe localul din `ctx`, mai jos).
        // Meniul e deja în răspunsul compus; doar pe forma neașteptată
        // (menu null de la un RPC vechi) cădem pe fetch-ul separat.
        const menuPromise =
          combined.menu != null
            ? Promise.resolve(combined.menu)
            : fetchMenuForRestaurant(result.restaurant.id)
        return menuPromise.then((cats) => {
          if (cancelled) return
          setCategories(cats)
          setActiveCatId(cats[0]?.id ?? null)
          setResolving(false)
        })
      })
      .catch(() => {
        if (!cancelled) {
          setNetworkError(true)
          setResolving(false)
        }
      })
    return () => {
      cancelled = true
    }
  }

  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => loadQr(), [token])

  // mig 313: la revenirea în tab meniul se reface DOAR dacă versiunea lui s-a
  // schimbat (un produs epuizat cât telefonul stătea în buzunar apare
  // „Epuizat”, coșul îl semnalează). O foaie de produs deschisă primește
  // rândul proaspăt, ca butonul „Adaugă” să știe de epuizare.
  const menuRestaurantId = ctx?.restaurant.id ?? null
  //
  // Întoarce SUCCESUL (useMenuVersionRefetch mută versiunea de bază doar pe
  // `true` — un refetch picat se reîncearcă la următoarea revenire). Cererile
  // suprapuse (revenire în tab + `product_sold_out`) trec prin `menuGateRef`:
  // doar cea mai nouă scrie starea. Foaia deschisă primește rândul LOCALIZAT
  // în limba curentă (`langRef` — limba se poate schimba cât e cererea în zbor).
  const refreshMenu = useCallback(async (): Promise<boolean> => {
    if (!menuRestaurantId) return false
    const isLatest = menuGateRef.current.begin()
    try {
      // Fusul localului vine odată cu meniul (lotul C4b, recenzia #423):
      // versiunea meniului îl include, iar programul categoriilor se judecă în
      // el. O cerere de fus picată nu strică reîncărcarea meniului, dar nici
      // nu raportează succes (vezi `settleTimeZoneFetch`).
      const [cats, tz] = await Promise.all([
        fetchMenuForRestaurant(menuRestaurantId),
        settleTimeZoneFetch(resolveQrToken(token)),
      ])
      // Depășită de o cerere mai nouă: nu scrie, nu raportează succes — baza
      // rămâne pe loc, iar cea nouă decide.
      if (!isLatest()) return false
      setCategories(cats)
      setCtx((prev) => {
        if (!prev) return prev
        const restaurant = withFreshTimeZone(prev.restaurant, tz.value?.restaurant.timezone)
        return restaurant === prev.restaurant ? prev : { ...prev, restaurant }
      })
      setActiveProduct((prev) => freshActiveProduct(prev, cats, langRef.current, baseLangRef.current))
      // Lotul O4a: liniile valide din coș trec pe prețurile de acum — serverul
      // le taxează oricum la prețul din baza de date, deci un total vechi în
      // coș ar minți. Liniile care nu mai corespund meniului rămân marcate.
      const menu = productIndex(cats)
      if (repriceCart(cartRef.current, menu).changed) {
        setCart((prev) => repriceCart(prev, menu).cart)
        toast.info(T(langRef.current, 'cart_prices_updated'))
      }
      // Fus necitit → baza versiunii rămâne pe loc, următoarea revenire reîncearcă.
      return !tz.failed
    } catch {
      /* meniul vechi rămâne; serverul respinge oricum produsele epuizate */
      return false
    }
  }, [menuRestaurantId, token, toast])
  useMenuVersionRefetch(menuRestaurantId, refreshMenu)

  // Happy Hour activ ACUM (lotul C8b, a treia recenzie): re-citit la
  // deschiderea coșului, la revenirea în tab și, cât sunt reguli active, la
  // fiecare minut — nu doar la scanare. `happyHour` = bannerul, cardurile și
  // nota din ProductSheet; `cartHappyHour` = DOAR regulile re-confirmate după
  // deschiderea coșului (în zbor / picat → fără notă lângă „Trimite comanda”).
  const { rules: happyHour, cartRules: cartHappyHour } = useHappyHourNow(menuRestaurantId, showCart)

  // Ultima adăugare, anunțată de regiunea role="status" (ux-guest-12): fără
  // ea, adăugarea în coș nu era confirmată deloc pentru cititorul de ecran.
  // `n` crește la fiecare adăugare → același produs e anunțat de fiecare dată.
  const [lastAdded, setLastAdded] = useState<{ n: number; name: string } | null>(null)
  const announceAdded = useCallback((name: string): void => {
    setLastAdded((prev) => ({ n: (prev?.n ?? 0) + 1, name }))
  }, [])

  function addToCart(item: CartItem): void {
    // O linie identică își crește cantitatea (lotul O4b, OPT-8).
    setCart((p) => addOrMergeCartItem(p, item))
    announceAdded(item.product_name_snapshot)
    // Trigger pairing popup if product has pairings and they're not already in cart.
    // Din meniul LOCALIZAT (OPT-9): fereastra și fișa deschisă din ea erau în
    // română pe un meniu în altă limbă.
    const allProducts = localizedCategories.flatMap((c) => c.products)
    const sourceProduct = allProducts.find((p) => p.id === item.product_id)
    if (sourceProduct && sourceProduct.pairings && sourceProduct.pairings.length > 0) {
      const cartProductIds = new Set(cart.map((c) => c.product_id).concat([item.product_id]))
      const candidates = sourceProduct.pairings
        .map((pr) => allProducts.find((p) => p.id === pr.paired_product_id))
        .filter((p): p is Product => p != null && !p.is_sold_out && !cartProductIds.has(p.id))
      // Lotul C8d: fereastra de asocieri urmează filtrul de alergeni ca lista —
      // pe „ascunde” produsele cu conflict nu se oferă (următoarele le iau
      // locul; fără niciunul rămas, fereastra nu se deschide), altfel apar
      // estompate cu „Conține: …” (AllergenMark la randare).
      const pairedProducts = allergenOffers(candidates, allergenFilter.filter)
        .map((o) => o.product)
        .slice(0, 3)
      if (pairedProducts.length > 0) {
        setPairingPopup({ sourceProduct, pairings: pairedProducts })
      }
    }
  }

  function updateQty(key: string, delta: number): void {
    // Între 1 și plafonul serverului pe linie (OPT-13) — `lib/cartEdit`.
    setCart((p) => changeCartLineQty(p, key, delta))
  }

  // Lotul C8d: linia editată se ÎNLOCUIEȘTE pe loc (aceeași `_key`, aceeași
  // sursă de upsell; unită cu o linie devenită identică). Cheia de idempotență
  // NU se atinge — o retrimitere după un răspuns pierdut rămâne deduplicată.
  function updateCartLine(key: string, item: CartItem): void {
    setCart((p) => replaceCartLine(p, key, item))
  }

  // Cât `createOrder` e în zbor coșul e deja capturat de cerere: o editare
  // s-ar pierde la `setCart([])`, iar o sesiune de editare rămasă deschisă
  // după confirmare ar re-adăuga, la reset, linia DEJA trimisă (fallback-ul
  // „cheie lipsă” din `replaceCartLine`). De aceea „Modifică” nu se oferă cât
  // timp `submitting`, iar sesiunea de editare se închide la succes/reset.
  function editCartLine(item: CartItem): void {
    if (submitting) return
    const product = editableLineProduct(item, localizedProductIndex, menuLoaded)
    if (!product) return
    setEditingLine(item)
    setActiveProduct(product)
  }

  function removeFromCart(key: string): void {
    setCart((p) => p.filter((i) => i._key !== key))
  }

  const cartTotal = cart.reduce((s, i) => s + lineTotal(i), 0)
  // Numărul REAL de produse din coș (sumă pe cantități, ca `cartCount` din
  // PublicMenuPage) — un singur rând cu qty 3 trebuie să arate „3 produse",
  // altfel badge-ul contrazice totalul (lineTotal înmulțește cu quantity).
  const cartItemCount = cart.reduce((s, i) => s + i.quantity, 0)

  async function handleSubmit(notesValue: string): Promise<void> {
    if (ctx == null) return
    setSubmitting(true)
    setSubmitError(null)

    // Retry up to 2 times on network failures (common on 4G in restaurants).
    // (Re)deschiderea sesiunii de masă e ÎN buclă: dacă a eșuat la scanare, un
    // blip tranzitoriu la openTableSession beneficiază de aceleași backoff-uri
    // ca create_order (altfel Gate B ar respinge cu eroare criptică, o dată).
    let activeSessionId = sessionId
    let lastError: unknown = null
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        if (activeSessionId == null) {
          const sess = await openTableSession(ctx.token.token)
          activeSessionId = sess.session_id
          setSessionId(sess.session_id)
        }
        const result = await createOrder({
          restaurant_id: ctx.restaurant.id,
          source: 'qr',
          table_id: ctx.table.id,
          qr_token_id: ctx.token.id,
          notes: notesValue.length > 0 ? notesValue : null,
          cart,
          idempotency_key: idempotencyKey,
          session_id: activeSessionId,
        })
        // Rotim cheia de idempotență IMEDIAT după succes: dacă tab-ul se
        // reîncarcă (eviction pe mobil / back / refresh), sessionStorage
        // supraviețuiește iar un coș NOU cu aceeași cheie ar fi deduplicat
        // tăcut de server → confirmare veche, comandă pierdută. Retry-urile
        // acestei comenzi au folosit deja cheia veche în interiorul buclei.
        setIdempotencyKey(rotateQrIdempotencyKey(token))
        // Coșul trimis nu mai are voie să reînvie la o reîncărcare a
        // confirmării (lotul C8a): cu cheia deja rotită, retrimiterea lui ar
        // fi o comandă NOUĂ, adică dublă.
        clearSavedCart(cartScope)
        setCart([])
        setEditingLine(null)
        setActiveProduct(null)
        setConfirmation(result)
        // Loyalty (mig 226): legăm comanda de cardul de puncte — best-effort,
        // eșecul nu are voie să atingă confirmarea. Punctele se acordă
        // server-side abia la închiderea/plata comenzii.
        // Identitatea confirmată în forma de card pleacă EXPLICIT (RESID-15:
        // un storage care aruncă dădea p_phone/p_short_code null → fără puncte).
        const lid = loyaltyIdentityRef.current
        void attachOrderToLoyalty(result.id, ctx.token.id, ctx.restaurant.id, lid?.phone, lid?.code).then((r) => {
          if (r.ok && ctx.token.id) {
            void fetchLoyaltyState(ctx.token.id, ctx.restaurant.id, lid?.code, lid?.phone).then(setLoyalty)
          }
        })
        return
      } catch (e: unknown) {
        lastError = e
        // Reîncercăm DOAR pe căderi de rețea, nu pe refuzuri de validare.
        // Detecția e cea comună (lib/guestErrors): lista inline de aici nu
        // cunoștea „Load failed" — mesajul Safari pe iPhone —, deci pe iOS
        // reîncercarea automată nu rula niciodată (ux-guest-9). Cheia de
        // idempotență e aceeași la fiecare încercare: serverul deduplică.
        if (!isNetworkGuestError(e) || attempt === 2) break
        // Wait 1s, then 2s before retrying
        await new Promise((r) => setTimeout(r, (attempt + 1) * 1000))
      }
    }

    // Meniul din telefon e vechi (mig 313 + lotul O4a): un produs epuizat sau
    // scos, opțiuni/extra-uri care nu mai sunt valabile. Meniul se reface, ca
    // linia din coș să fie marcată — mesajul singur nu spune CARE produs, iar
    // fără reîmprospătare oaspetele relua aceeași foaie veche și același refuz.
    if (isStaleMenuGuestError(lastError)) void refreshMenu()
    // Hint-ul/mesajul serverului → text în limba oaspetelui; niciodată brut
    // (mesajele create_order sunt amestecate RO/EN — mig 191).
    setSubmitError(describeGuestError(lang, lastError, { fallback: 'err_order_not_sent' }))
    setSubmitting(false)
  }

  async function handleCallWaiter(): Promise<void> {
    if (!ctx || callingWaiter || waiterCalled) return
    setCallingWaiter(true)
    try {
      await callWaiter(ctx.token.id)
      setWaiterCalled(true)
      setTimeout(() => setWaiterCalled(false), 60000)
    } catch (err) {
      console.error('[QrMenuPage] callWaiter failed:', err)
      // Vizibil: altfel clientul credea că a chemat pe cineva (eroarea era înghițită).
      toast.error(T(lang, 'waiter_call_failed'))
    }
    setCallingWaiter(false)
  }

  // „Cere nota" — același anti-spam ca la chemarea ospătarului (60s UI +
  // rate limit server-side per masă per tip, mig 091).
  // Sheet-ul de bacșiș la „Cere nota" (EXPANSION E1, mig 223): clientul își
  // exprimă INTENȚIA de bacșiș — ospătarul o vede pe apel și o introduce la
  // încasare (tips_amount, mig 043). Nu e plată; banii se dau ca până acum.
  const [showTipSheet, setShowTipSheet] = useState(false)
  const [customTip, setCustomTip] = useState('')
  // Sumă custom neparsabilă (ex. „abc") — semnalată vizual, nu trimisă tăcut ca 0.
  const [customTipInvalid, setCustomTipInvalid] = useState(false)

  // ── Loyalty v1 (mig 226): cardul de puncte al clientului ──────────────
  // null = necunoscut/RPC nedeployat (secțiunea nu se afișează);
  // {enabled:false} = program inactiv/plan sub growth.
  const [loyalty, setLoyalty] = useState<LoyaltyState | null>(null)
  // Telefon + cod confirmate în LoyaltyIdentityForm, ținute în MEMORIE (nu doar
  // în localStorage, care poate arunca — RESID-15) pentru legarea comenzii.
  const loyaltyIdentityRef = useRef<LoyaltyIdentity | null>(null)

  const loyaltyTokenId = ctx?.token.id
  const loyaltyRestaurantId = ctx?.restaurant.id
  useEffect(() => {
    // Codul cardului e per local: la schimbarea mesei/localului identitatea din
    // memorie nu se mai aplică (fallback-ul pe storage rămâne).
    loyaltyIdentityRef.current = null
    if (!loyaltyTokenId || !loyaltyRestaurantId) return
    let cancelled = false
    void fetchLoyaltyState(loyaltyTokenId, loyaltyRestaurantId).then((s) => {
      if (!cancelled) setLoyalty(s)
    })
    return () => {
      cancelled = true
    }
  }, [loyaltyTokenId, loyaltyRestaurantId])

  async function handleRequestBill(tipAmount?: number | null): Promise<void> {
    if (!ctx || requestingBill || billRequested) return
    setRequestingBill(true)
    try {
      await callWaiter(ctx.token.id, 'bill', tipAmount ?? null)
      setBillRequested(true)
      setShowTipSheet(false)
      setCustomTip('')
      setTimeout(() => setBillRequested(false), 60000)
    } catch (err) {
      console.error('[QrMenuPage] requestBill failed:', err)
      toast.error(T(lang, 'bill_request_failed'))
    }
    setRequestingBill(false)
  }

  function handleReset(addMore = false): void {
    // If addMore: push current order to previousOrders, stay in session
    // If full reset: clear everything including session history
    if (addMore && confirmation) {
      setPreviousOrders((prev) => [...prev, confirmation])
      // Rundă nouă pe aceeași masă: nota veche poate fi plătită online, dar
      // runda nouă e neplătită — butonul „Plătește masa" redevine activ.
      setTablePaid(false)
    } else {
      setPreviousOrders([])
      // Full reset = grup nou la masă; re-deschidem sesiunea la next scan
      setSessionId(null)
      clearQrSessionSnapshot(token)
      // Grup nou = notă nouă — starea de „plătit online" nu se moștenește.
      setTablePaid(false)
      setPaidOrderIds(new Set<string>())
    }
    setShowPaySheet(false)
    clearSavedCart(cartScope)
    setCart([])
    setEditingLine(null)
    setActiveProduct(null)
    setNotes('')
    setConfirmation(null)
    setShowCart(false)
    setSubmitError(null)
    setSubmitting(false)
    // Rotește cheia ȘI în sessionStorage (nu doar în state) — vezi comentariul
    // de la rotateQrIdempotencyKey (lib/orders).
    setIdempotencyKey(rotateQrIdempotencyKey(token))
  }

  // `<html lang>` = limba afișată (WCAG 3.1.1, a11y-guest-html-lang).
  useDocumentLang(lang)

  // ── Resolve theme from restaurant settings ──────────────────
  const theme = useMemo(() => resolveTheme(ctx?.restaurant.theme_settings), [ctx])
  // Moneda meniului (mig 205/206) — fail-safe RON pe RPC vechi/absență.
  const menuCurrency = resolveMenuCurrency(ctx?.restaurant.currency)
  // Memoizat: obiect nou la fiecare render înainte → prop instabil pentru
  // carduri/stări. Recalculat doar când se schimbă tema.
  const PUB = useMemo(
    () => ({
      bg: theme.colors.bg,
      surface: theme.colors.surface,
      text: theme.colors.text,
      text2: theme.colors.text2,
      text3: theme.colors.text3,
      border: theme.colors.border,
      borderStrong: theme.colors.borderStrong,
      // Tokenul de eroare al temei (hex) — avertismentul de alergeni îl
      // trece prin `legibleOn`; fără culori locale în componente.
      error: theme.colors.error,
    }),
    [theme],
  )
  // Backward-compat: primary_color from old DB column → override accent if set
  const accent = ctx?.restaurant.primary_color ?? theme.colors.accent
  const accentGradient = theme.colors.accentGradient
  // `searchQuery` (imediat) rămâne pentru textul stărilor goale; filtrarea
  // rulează pe valoarea AMÂNATĂ ca să nu blocheze input-ul la fiecare tastă.
  const searchQuery = search.trim().toLowerCase()
  const deferredSearch = useDeferredValue(search)
  // Categorii localizate pentru AFIȘARE (tab-uri, liste, search). Pe 'ro'
  // întoarcem aceeași referință → memo stabil, zero re-render inutil. Doar
  // name/description sunt traduse; product_id rămâne identic (coșul nu se atinge).
  const orderingAllowed = ctx?.orderingAllowed ?? false
  const localizedCategories = useMemo<Category[]>(() => {
    // Lotul O4b: produsul pe care opțiunile îl fac necomandabil apare „Epuizat”
    // DOAR unde se poate comanda. Pe meniul doar de citit (Plan 1 / comenzi
    // oprite) fișa cu descrierea și alergenii trebuie să rămână deschisă.
    const shown = orderingAllowed ? markUnorderableProducts(categories) : categories
    if (lang === baseLang) return shown
    return shown.map((c) => ({
      ...c,
      name: trName(c, lang, baseLang),
      meta_text: trMeta(c, lang, baseLang),
      products: c.products.map((p) => localizeProduct(p, lang, baseLang)),
    }))
  }, [categories, lang, baseLang, orderingAllowed])
  // Tab-ul ales poate fi al unei categorii care tocmai s-a închis (sau prima
  // categorie din meniu e în afara programului) → primul tab vizibil.
  const shownCatId = visibleActiveCategoryId(activeCatId, localizedCategories)
  // Limbile extra oferite = cele în care meniul chiar e tradus (derivate din
  // conținut, nu dintr-un flag expus prin RPC). Switcher-ul apare doar dacă
  // există măcar o traducere reală. Din meniul ÎNTREG (recenzia #423): o
  // categorie închisă acum nu are voie să scoată limba aleasă de oaspete.
  const availableLangs = useMemo(
    () => availableMenuLangs(allCategories, ctx?.restaurant.menu_languages, baseLang),
    [allCategories, ctx?.restaurant.menu_languages, baseLang],
  )
  // Auto-selectează limba browserului turistului DOAR dacă meniul e tradus în
  // ea și clientul n-a ales manual încă. Un client german vede meniul direct în
  // germană la scanare.
  const userPickedLangRef = useRef(false)
  const handleLangChange = useCallback(
    (code: string) => {
      userPickedLangRef.current = true
      setPickedLang(code === baseLang ? null : code)
    },
    [baseLang],
  )
  // Meniul încărcat CU SUCCES, chiar dacă e gol (recenzia pe #396): un meniu
  // gol după încărcare e meniul de acum, nu unul încă necunoscut — coșul
  // restaurat se marchează `unavailable` în foaie și nu se trimite.
  const menuLoaded = !resolving && !invalid && !networkError
  useEffect(() => {
    // Limba salvată odată cu coșul (lotul C8a): se aplică o singură dată, după
    // încărcarea meniului, și doar dacă meniul încă o oferă; altfel cade pe
    // regulile de mai jos. Cât timp meniul se încarcă, așteaptă.
    if (restoredLangRef.current !== null) {
      if (!menuLoaded) return
      const pick = restoredMenuLang(restoredLangRef.current, availableLangs, baseLang)
      restoredLangRef.current = null
      if (pick !== undefined) {
        userPickedLangRef.current = true
        setPickedLang(pick)
        return
      }
    }
    // Reset defensiv: limbă devenită indisponibilă (deselectată din setări) →
    // revenim la limba de bază + redeschidem auto-detectul.
    if (lang !== baseLang && !availableLangs.includes(lang)) {
      setPickedLang(null)
      userPickedLangRef.current = false
      return
    }
    if (userPickedLangRef.current || lang !== baseLang) return
    const detected = detectBrowserLang(availableLangs, baseLang)
    if (detected) setPickedLang(detected)
  }, [availableLangs, lang, baseLang, menuLoaded])

  // Coșul și limba aleasă EXPLICIT se salvează la fiecare schimbare (lotul
  // C8a). O limbă restaurată încă neaplicată (meniul se încarcă) se păstrează,
  // ca o a doua reîncărcare în timpul încărcării să n-o piardă.
  useEffect(() => {
    saveCart(cartScope, {
      cart,
      lang: restoredLangRef.current ?? (userPickedLangRef.current ? lang : null),
    })
  }, [cartScope, cart, lang])

  // Coșul rehidratat trece O DATĂ pe prețurile meniului încărcat, ca la
  // reîmprospătare (lotul O4a): serverul taxează oricum prețul de acum, deci un
  // total de ieri în coș ar minți. Liniile care nu mai corespund meniului rămân
  // și sunt marcate în coș (`cartLineIssue`), nu trimise tăcut.
  const [hydratedRepriced, setHydratedRepriced] = useState(false)
  useEffect(() => {
    const before = hydratedCartRef.current
    if (before == null || !menuLoaded) return
    hydratedCartRef.current = null
    const menu = productIndex(categories)
    if (repriceCart(before, menu).changed) {
      setCart((prev) => repriceCart(prev, menu).cart)
      setHydratedRepriced(true)
    }
  }, [menuLoaded, categories])
  // Anunțul vine la randarea următoare, în limba restaurată între timp.
  useEffect(() => {
    if (!hydratedRepriced) return
    setHydratedRepriced(false)
    if (orderingAllowed) toast.info(T(lang, 'cart_prices_updated'))
  }, [hydratedRepriced, orderingAllowed, lang, toast])
  // Index de căutare precalculat pe limba activă: haystack normalizat (fără
  // diacritice) per produs, recalculat doar la schimbarea meniului/limbii — nu
  // la fiecare tastă. Diacritic-insensitive ca pe meniul public (un client
  // care tastează „ciorba" găsește „Ciorbă").
  const searchIndex = useMemo(
    () =>
      localizedCategories
        .flatMap((c) => c.products ?? [])
        .map((p) => ({ product: p, hay: normalizeMenuSearch(p.name + ' ' + (p.description ?? '')) })),
    [localizedCategories],
  )
  // Search activ → căutăm în TOT meniul (toate categoriile), nu doar în cea
  // selectată — altfel clientul nu găsește produsul dacă e pe alt tab.
  const activeProducts = useMemo(() => {
    const q = normalizeMenuSearch(deferredSearch.trim())
    if (q.length > 0) return searchIndex.filter((e) => e.hay.includes(q)).map((e) => e.product)
    return localizedCategories.find((c) => c.id === shownCatId)?.products ?? []
  }, [searchIndex, localizedCategories, shownCatId, deferredSearch])
  // Filtrul de alergeni al oaspetelui (lotul C8d): pe „ascunde” scoate
  // produsele cu conflict; altfel ele rămân, estompate și marcate (AllergenMark).
  const allergenFilter = useAllergenFilter()
  // Index pe meniul LOCALIZAT: fișa redeschisă pentru editare e în limba aleasă.
  const localizedProductIndex = useMemo(() => productIndex(localizedCategories), [localizedCategories])
  const visibleProducts = useMemo(
    () => applyAllergenFilter(activeProducts, allergenFilter.filter),
    [activeProducts, allergenFilter.filter],
  )
  const allergenHiddenCount = activeProducts.length - visibleProducts.length
  // Prop-ul pentru CategoryTabs: memoizat ca să nu se recreeze la fiecare
  // tastă în căutare (altfel tab-urile se re-randează pe orice keystroke).
  const categoryTabItems = useMemo(
    () =>
      localizedCategories.map((cat) => ({
        id: cat.id,
        name: cat.name,
        count: cat.products?.length ?? 0,
      })),
    [localizedCategories],
  )
  // Total produse publicate (toate categoriile) — distinge „catalog gol"
  // (restaurantul n-a publicat nimic) de „categoria/căutarea nu are rezultate".
  const totalProducts = useMemo(
    () => categories.reduce((s, c) => s + (c.products?.length ?? 0), 0),
    [categories],
  )
  const themeSettings = ctx?.restaurant.theme_settings
  // Memoizate pe theme_settings (ca în PublicMenuPage) — nu recalculăm la fiecare
  // re-render (tastă în search, add-to-cart, tick realtime).
  // Paginile de flipbook validate (doar https, max 30) — [] dacă lipsesc.
  const flipbookPages = useMemo(() => resolveFlipbookPages(themeSettings), [themeSettings])
  // Layout-ul EFECTIV (listă / galerie / minimal / foto / flipbook, implicit
  // 'list'): flipbook fără pagini → fallback VIZIBIL pe 'list' (nu ecran gol).
  // Sursa unică a regulii e lib/themes, comună cu PublicMenuPage și cu panoul.
  const effectiveLayout = useMemo(() => resolveEffectiveMenuLayout(themeSettings), [themeSettings])
  // Pe flipbook DOAR catalogul e înlocuit: fără tab-uri/căutare/carduri și fără
  // bara „Comanda mea" (comanda din meniu nu e disponibilă pe acest stil).
  // Header-ul + „Cheamă ospătarul"/„Cere nota" rămân funcționale.
  const isFlipbook = effectiveLayout === 'flipbook'

  // Handlere de produs partajate între layout-uri (listă / galerie), ca să nu
  // duplicăm deschiderea + quick-add-ul în fiecare ramură.
  // Fișa se deschide pe ORICE plan (ux-guest-2): fără comenzi (Planul 1 sau
  // comenzile oprite) devine fișă de citire — descrierea completă și
  // ALERGENII, care altfel nu se vedeau nicăieri. Sold-out e tratat de card.
  const openProductQr = useCallback((p: Product): void => {
    setActiveProduct(p)
  }, [])
  const quickAddProductQr = useCallback(
    (p: Product): void => {
      // Quick-add: direct în coș (fără pairing popup — la fel ca butonul „+" vechi).
      setCart((prev) =>
        addOrMergeCartItem(prev, {
          _key: crypto.randomUUID(),
          product_id: p.id,
          product_name_snapshot: p.name,
          unit_price_snapshot: p.price,
          quantity: 1,
          selected_modifiers: [],
          notes: null,
        }),
      )
      announceAdded(p.name)
    },
    [announceAdded],
  )

  // Atingerea unei categorii în timpul căutării nu schimba nimic: lista
  // rămânea pe rezultatele căutării (ux-guest-6). Acum categoria aleasă
  // câștigă (căutarea se golește), iar lista urcă la începutul ei, sub bara
  // de categorii. Callback stabil → memo-ul de pe CategoryTabs (OPT-2) rămâne.
  const listRef = useRef<HTMLDivElement>(null)
  const selectCategory = useCallback((id: string): void => {
    setSearch('')
    setActiveCatId(id)
    const el = listRef.current
    if (!el) return
    const target = listScrollTarget(
      el.getBoundingClientRect().top,
      window.scrollY,
      stickyTabsBottom(),
    )
    if (target != null) {
      window.scrollTo({ top: target, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
    }
  }, [])

  // Prefetch-ul foilor după ce meniul s-a randat (perf-guest-5): fișa
  // produsului pe orice plan, coșul doar unde se poate comanda.
  const menuReady = !resolving && ctx != null
  useEffect(() => {
    if (!menuReady) return
    return prefetchOnIdle(
      orderingAllowed ? [loadProductSheet, loadQrCartSheet] : [loadProductSheet],
    )
  }, [menuReady, orderingAllowed])

  // Foaia de bacșiș e dialog modal cu capcană de focus, iar TOATE butoanele ei
  // trimit cererea de notă (inclusiv „Fără bacșiș"). Fără o ieșire care doar
  // închide, cine a deschis-o din greșeală de la tastatură sau cu cititorul de
  // ecran (aria-modal ascunde restul paginii) putea ieși DOAR cerând nota
  // (WCAG 2.1.2). Ieșirile: Escape aici + butonul X din foaie.
  useEffect(() => {
    if (!showTipSheet) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setShowTipSheet(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [showTipSheet])

  // Încărcare: schelet de listă premium (componentă comună), nu text gol.
  if (resolving) return <MenuLoading PUB={PUB} lang={lang} />

  // QR invalid: ecran de eroare premium fără reîncercare (QR-ul nu se „repară").
  if (invalid)
    return (
      <MenuError
        PUB={PUB}
        accent={accent}
        fonts={theme.fonts}
        lang={lang}
        title={T(lang, 'qr_invalid_title')}
        message={T(lang, 'qr_invalid_msg')}
      />
    )

  // Eroare de rețea: același ecran premium, dar cu „Reîncearcă".
  if (networkError)
    return (
      <MenuError
        PUB={PUB}
        accent={accent}
        fonts={theme.fonts}
        onRetry={loadQr}
        lang={lang}
        title={T(lang, 'net_weak_title')}
        message={T(lang, 'net_menu_msg')}
      />
    )

  if (confirmation != null) {
    return (
      <OrderTracker
        confirmation={confirmation}
        accent={accent}
        onReset={handleReset}
        previousOrders={previousOrders}
        sessionId={sessionId}
        currency={menuCurrency}
        lang={lang}
        hideBranding={resolveHideBranding(ctx?.restaurant.theme_settings)}
        onServerTotal={applyServerTotal}
      />
    )
  }

  return (
    <div
      style={{
        background: PUB.bg,
        minHeight: '100vh',
        maxWidth: 480,
        margin: '0 auto',
        display: 'flex',
        flexDirection: 'column',
      }}
    >
      {/* Header — componenta comună MenuHeader (compact + chrome 'plain' =
          look-ul istoric QR: logo/nume + badge masă, fără bandă pe surface).
          isOpen omis intenționat: pagina QR nu afișa pastila de status. */}
      <MenuHeader
        variant="compact"
        chrome="plain"
        restaurantName={ctx?.restaurant.name ?? ''}
        logoUrl={ctx?.restaurant.logo_url}
        badge={ctx?.table.name ?? T(lang, 'table_word')}
        accent={accent}
        PUB={PUB}
        theme={theme}
        languages={availableLangs}
        baseLang={baseLang}
        activeLang={lang}
        onLangChange={handleLangChange}
      />

      {/* Active orders banner — shown when session has previous orders */}
      {previousOrders.length > 0 && orderingAllowed && !confirmation && (
        <div style={{ padding: '12px 16px 0' }}>
          <ActiveOrdersBanner
            orders={previousOrders}
            accent={accent}
            sessionId={sessionId}
            currency={menuCurrency}
            lang={lang}
            onServerTotal={applyServerTotal}
            // Rundă anulată / încasată la casă → iese din „Plătește masa” și
            // din baza bacșișului (payableTableTotal); una închisă rămâne.
            onServerStatus={applyServerStatus}
            // Coșul poartă „Plătește masa”: la deschidere, totalurile se
            // reîmprospătează imediat (și cele `served`, unde cade reducerea).
            billOpen={showCart}
            onAddMore={() => {
              /* user is already in menu */
            }}
          />
        </div>
      )}

      {/* Happy Hour banner */}
      {happyHour.length > 0 && (
        <div
          style={{
            margin: '12px 16px 0',
            padding: '10px 14px',
            // Gradientul de accent al temei (același pattern ca hero-ul), nu un
            // verde hardcodat — textul alb e purtat de accentGradient peste tot.
            background: accentGradient,
            borderRadius: 12,
            color: '#fff',
            fontFamily: theme.fonts.body,
            fontSize: 13,
            fontWeight: 600,
            display: 'flex',
            flexWrap: 'wrap',
            gap: 6,
            alignItems: 'center',
          }}
        >
          <Icon name="sparkle" size={16} color="#fff" />
          <span>{T(lang, 'happy_hour_active')}</span>
          {happyHour.map((r) => (
            <span
              key={r.id}
              style={{
                background: 'rgba(255,255,255,0.2)',
                borderRadius: 6,
                padding: '2px 8px',
                fontWeight: 700,
              }}
            >
              {r.name} ·{' '}
              {r.discount_type === 'percent' ? `-${r.discount_value}%` : `-${fmtPrice(Number(r.discount_value), menuCurrency, lang)}`}
            </span>
          ))}
        </div>
      )}

      {/* Category tabs — componentă comună (parity cu meniul digital):
          sticky, auto-center pe activ, underline animat, counts, tablist a11y.
          Pe flipbook nu există catalog de produse → fără tab-uri și căutare. */}
      {!isFlipbook && (
        <CategoryTabs
          items={categoryTabItems}
          activeId={shownCatId}
          onSelect={selectCategory}
          accent={accent}
          PUB={PUB}
          theme={theme}
          lang={lang}
        />
      )}

      {/* Search — sub tab-uri, peste tot meniul */}
      {!isFlipbook && (
        <div style={{ padding: '12px 16px 0' }}>
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            placeholder={T(lang, 'search_placeholder')}
            aria-label={T(lang, 'search_placeholder')}
            enterKeyHint="search"
            style={{
              width: '100%',
              background: PUB.surface,
              // Focus vizibil: bordură accent + halo subțire.
              border: `1px solid ${searchFocused ? accent : PUB.border}`,
              borderRadius: 12,
              padding: '11px 14px',
              // 16px minim: sub 16 iOS Safari face auto-zoom pe focus (input-ul
              // sare în față și strică layout-ul meniului la masă).
              fontSize: 16,
              color: PUB.text,
              fontFamily: theme.fonts.body,
              outline: 'none',
              boxShadow: searchFocused ? `0 0 0 3px ${accent}33` : 'none',
              boxSizing: 'border-box',
            }}
          />
          <div style={{ marginTop: 10 }}>
            <AllergenFilterBar
              filter={allergenFilter.filter}
              onToggle={allergenFilter.toggle}
              onSetHide={allergenFilter.setHide}
              onClear={allergenFilter.clear}
              hiddenCount={allergenHiddenCount}
              lang={lang}
              accent={accent}
              PUB={PUB}
              fontFamily={theme.fonts.body}
            />
          </div>
        </div>
      )}

      {/* Product list — layout ales de restaurant (listă / galerie foto).
          Pe flipbook, DOAR catalogul e înlocuit de viewer — header-ul și
          butoanele de sesiune („Cheamă ospătarul"/„Cere nota") rămân. */}
      <div ref={listRef} style={{ flex: 1, padding: '14px 16px 120px' }}>
        {isFlipbook && (
          <Suspense fallback={null}>
            <FlipbookViewer pages={flipbookPages} theme={theme} PUB={PUB} lang={lang} />
          </Suspense>
        )}
        {/* Empty states: catalog gol (nimic publicat) vs. căutare/categorie fără rezultate */}
        {!isFlipbook &&
          activeProducts.length > 0 &&
          visibleProducts.length === 0 && (
            // Lotul C8d: filtrul „ascunde” a golit lista — spunem DE CE, nu
            // „meniul nu e disponibil”.
            <div role="status" style={{ textAlign: 'center', padding: '40px 16px', color: PUB.text2, fontSize: 14 }}>
              {T(lang, 'allergen_all_hidden')}
            </div>
          )}
        {!isFlipbook &&
          activeProducts.length === 0 &&
          (totalProducts === 0 ? (
            // Restaurantul n-a publicat încă produse — stare dedicată, comună
            // cu meniul digital (fără buton de golire: nu există filtre).
            <MenuCatalogEmpty PUB={PUB} fonts={theme.fonts} lang={lang} />
          ) : (
            <div style={{ textAlign: 'center', padding: '48px 16px', color: PUB.text2 }}>
              <div style={{ marginBottom: 10, display: 'flex', justifyContent: 'center' }}>
                <Icon name={searchQuery ? 'search' : 'utensils'} size={36} color={PUB.text3} />
              </div>
              <div style={{ fontSize: 15, fontWeight: 600, color: PUB.text, marginBottom: 6 }}>
                {searchQuery
                  ? `${T(lang, 'no_results')} · „${search.trim()}”`
                  : T(lang, 'menu_unavailable')}
              </div>
              <div style={{ fontSize: 13 }}>
                {searchQuery ? T(lang, 'try_other_word') : T(lang, 'ask_staff')}
              </div>
            </div>
          ))}
        {isFlipbook ? null : effectiveLayout === 'grid' ? (
          // Galerie foto: grid 2 coloane cu carduri foto-forward.
          <div
            style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}
          >
            {visibleProducts.map((product) => (
              <AllergenMark
                key={product.id}
                conflicts={allergenConflicts(product.allergens, allergenFilter.filter.avoid)}
                unconfirmed={allergensUnconfirmed(product.allergens, allergenFilter.filter.avoid)}
                lang={lang}
                PUB={PUB}
                radius={Math.min(theme.radius, 16)}
              >
                <ProductGridCard
                  product={product}
                  accent={accent}
                  PUB={PUB}
                  theme={theme}
                  canAdd={orderingAllowed}
                  happyHourPct={happyHourPercentForProduct(product, happyHour)}
                  onOpen={openProductQr}
                  onQuickAdd={quickAddProductQr}
                  currency={menuCurrency}
                  lang={lang}
                />
              </AllergenMark>
            ))}
          </div>
        ) : effectiveLayout === 'photo' ? (
          // Foto-first: poze mari full-width cu nume/preț PE poză; produsele
          // fără poză cad pe rând compact (în ProductPhotoCard).
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {visibleProducts.map((product) => (
              <AllergenMark
                key={product.id}
                conflicts={allergenConflicts(product.allergens, allergenFilter.filter.avoid)}
                unconfirmed={allergensUnconfirmed(product.allergens, allergenFilter.filter.avoid)}
                lang={lang}
                PUB={PUB}
                radius={product.image_url ? Math.min(theme.radius, 18) : undefined}
              >
                <ProductPhotoCard
                  product={product}
                  accent={accent}
                  PUB={PUB}
                  theme={theme}
                  canAdd={orderingAllowed}
                  happyHourPct={happyHourPercentForProduct(product, happyHour)}
                  onOpen={openProductQr}
                  onQuickAdd={quickAddProductQr}
                  currency={menuCurrency}
                  lang={lang}
                />
              </AllergenMark>
            ))}
          </div>
        ) : effectiveLayout === 'minimal' ? (
          // Minimal: rânduri text fără poză, aer editorial.
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            {visibleProducts.map((product) => (
              <AllergenMark
                key={product.id}
                conflicts={allergenConflicts(product.allergens, allergenFilter.filter.avoid)}
                unconfirmed={allergensUnconfirmed(product.allergens, allergenFilter.filter.avoid)}
                lang={lang}
                PUB={PUB}
              >
                <ProductMinimalRow
                  product={product}
                  accent={accent}
                  PUB={PUB}
                  theme={theme}
                  canAdd={orderingAllowed}
                  happyHourPct={happyHourPercentForProduct(product, happyHour)}
                  onOpen={openProductQr}
                  onQuickAdd={quickAddProductQr}
                  currency={menuCurrency}
                  lang={lang}
                />
              </AllergenMark>
            ))}
          </div>
        ) : (
          // Listă (implicit): card unificat cu poză mică + text.
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {visibleProducts.map((product) => (
              <AllergenMark
                key={product.id}
                conflicts={allergenConflicts(product.allergens, allergenFilter.filter.avoid)}
                unconfirmed={allergensUnconfirmed(product.allergens, allergenFilter.filter.avoid)}
                lang={lang}
                PUB={PUB}
              >
                <ProductCard
                  product={product}
                  accent={accent}
                  PUB={PUB}
                  theme={theme}
                  canAdd={orderingAllowed}
                  happyHourPct={happyHourPercentForProduct(product, happyHour)}
                  onOpen={openProductQr}
                  onQuickAdd={quickAddProductQr}
                  currency={menuCurrency}
                  lang={lang}
                />
              </AllergenMark>
            ))}
          </div>
        )}

        {/* Loyalty v1 (mig 226): cardul de puncte — progres spre recompensă,
            cod de arătat staff-ului, telefon opțional (anti-pierdere puncte). */}
        {ctx && loyalty?.enabled && !loyalty.rate_limited && (
          <div
            style={{
              margin: '16px 0 4px',
              padding: '16px 16px 14px',
              borderRadius: 16,
              border: `1.5px solid ${loyalty.reward_available ? accent : PUB.border}`,
              background: PUB.surface,
              fontFamily: theme.fonts.body,
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'baseline',
                gap: 10,
                marginBottom: 8,
              }}
            >
              <span style={{ fontWeight: 700, fontSize: 15, color: PUB.text }}>
                {T(lang, 'loyalty_points')}
              </span>
              <span style={{ fontSize: 13, color: PUB.text2 }}>
                {loyalty.points ?? 0} / {loyalty.reward_threshold}
              </span>
            </div>
            <div
              style={{
                height: 8,
                borderRadius: 4,
                background: PUB.border,
                overflow: 'hidden',
                marginBottom: 10,
              }}
              role="progressbar"
              aria-valuenow={Math.min(loyalty.points ?? 0, loyalty.reward_threshold ?? 0)}
              aria-valuemin={0}
              aria-valuemax={loyalty.reward_threshold ?? 0}
              aria-label={T(lang, 'loyalty_progress_aria')}
            >
              <div
                style={{
                  height: '100%',
                  width: `${Math.min(100, Math.round(((loyalty.points ?? 0) / Math.max(1, loyalty.reward_threshold ?? 1)) * 100))}%`,
                  background: accent,
                  borderRadius: 4,
                  transition: 'width 300ms ease',
                }}
              />
            </div>
            {loyalty.reward_available && loyalty.short_code ? (
              <div
                style={{
                  background: PUB.bg,
                  border: `1px dashed ${accent}`,
                  borderRadius: 12,
                  padding: '10px 12px',
                  fontSize: 13,
                  color: PUB.text,
                  lineHeight: 1.5,
                }}
              >
                {T(lang, 'loyalty_reward_have')}{' '}
                <strong>{loyalty.reward_description}</strong>. {T(lang, 'loyalty_show_code')}{' '}
                <strong style={{ letterSpacing: '0.12em' }}>{loyalty.short_code}</strong>{' '}
                {T(lang, 'loyalty_to_waiter')}
              </div>
            ) : (
              <div style={{ fontSize: 12, color: PUB.text2, lineHeight: 1.5 }}>
                {T(lang, 'loyalty_earn_hint_pre')} {loyalty.reward_threshold}{' '}
                {T(lang, 'loyalty_points_word')} {loyalty.reward_description}.
              </div>
            )}
            {/* C8c (mig 337): telefon în E.164 cu confirmare + codul cardului. */}
            <LoyaltyIdentityForm
              lang={lang}
              qrTokenId={ctx.token.id}
              restaurantId={ctx.restaurant.id}
              colors={PUB}
              fontFamily={theme.fonts.body}
              shortCode={loyalty.short_code ?? null}
              showCode={!loyalty.reward_available}
              onState={(s) => {
                if (s) setLoyalty(s)
              }}
              onIdentity={(id) => {
                loyaltyIdentityRef.current = id
              }}
            />
          </div>
        )}

        {/* Badge discret „Creat cu Menuvia" (E1) — aceeași buclă virală ca pe
            /m/:slug; opt-out prin theme_settings.hide_branding (Plan 2+). Pe
            domeniile de agenție (white-label v1, mig 236) — brandingul lor. */}
        {!resolveHideBranding(ctx?.restaurant.theme_settings) && (
          <MenuBrandBadge
            utmSource="qr"
            color={PUB.text3}
            fontFamily={theme.fonts.body}
            padding="4px 0 96px"
            lang={lang}
          />
        )}
      </div>

      {/* Call waiter button */}
      {ctx && orderingAllowed && !confirmation && (
        <button
          onClick={() => {
            void handleCallWaiter()
          }}
          disabled={callingWaiter || waiterCalled}
          style={{
            position: 'fixed',
            // Bara „Comanda mea" e PERSISTENTĂ când comanda e permisă (chiar cu coș gol)
            // — offset-ul urmează condiția EI de randare, nu coșul (altfel butoanele
            // rămâneau acoperite de bară la coș gol).
            bottom: orderingAllowed && !isFlipbook ? 90 : 20,
            left: 16,
            // Fundal derivat din temă (PUB.text = suprafață neutră de contrast),
            // nu maro hardcodat; verdele rămâne DOAR ca semnal de succes.
            background: waiterCalled ? '#4CAF6E' : PUB.text,
            color: waiterCalled ? '#fff' : readableTextOn(PUB.text, PUB.bg),
            border: 'none',
            borderRadius: 30,
            padding: '10px 18px',
            // Țintă de atingere ≥44px (a11y) — restul paginii e deja la standard.
            minHeight: 44,
            fontSize: 13,
            fontWeight: 600,
            cursor: callingWaiter || waiterCalled ? 'default' : 'pointer',
            fontFamily: theme.fonts.body,
            zIndex: 49,
            boxShadow: '0 2px 12px rgba(0,0,0,0.3)',
            opacity: callingWaiter ? 0.7 : 1,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 7,
          }}
        >
          <Icon
            name={waiterCalled ? 'check' : 'bell'}
            size={16}
            color={waiterCalled ? '#fff' : readableTextOn(PUB.text, PUB.bg)}
          />
          {waiterCalled
            ? T(lang, 'waiter_called')
            : callingWaiter
              ? T(lang, 'waiter_calling')
              : T(lang, 'call_waiter')}
        </button>
      )}
      {ctx && orderingAllowed && !confirmation && (
        <button
          onClick={() => setShowTipSheet(true)}
          disabled={requestingBill || billRequested}
          style={{
            position: 'fixed',
            // Bara „Comanda mea" e PERSISTENTĂ când comanda e permisă (chiar cu coș gol)
            // — offset-ul urmează condiția EI de randare, nu coșul (altfel butoanele
            // rămâneau acoperite de bară la coș gol).
            bottom: orderingAllowed && !isFlipbook ? 90 : 20,
            right: 16,
            // Fundal derivat din temă (vezi butonul „Cheamă ospătarul").
            background: billRequested ? '#4CAF6E' : PUB.text,
            color: billRequested ? '#fff' : readableTextOn(PUB.text, PUB.bg),
            border: 'none',
            borderRadius: 30,
            padding: '10px 18px',
            // Țintă de atingere ≥44px (a11y) — restul paginii e deja la standard.
            minHeight: 44,
            fontSize: 13,
            fontWeight: 600,
            cursor: requestingBill || billRequested ? 'default' : 'pointer',
            fontFamily: theme.fonts.body,
            zIndex: 49,
            boxShadow: '0 2px 12px rgba(0,0,0,0.3)',
            opacity: requestingBill ? 0.7 : 1,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 7,
          }}
        >
          <Icon
            name={billRequested ? 'check' : 'receipt'}
            size={16}
            color={billRequested ? '#fff' : readableTextOn(PUB.text, PUB.bg)}
          />
          {billRequested
            ? T(lang, 'bill_on_way')
            : requestingBill
              ? T(lang, 'sending')
              : T(lang, 'request_bill')}
        </button>
      )}

      {/* Sheet bacșiș la „Cere nota" (E1, mig 223): intenția clientului — nu plată.
          Procente pe suma rundelor încă de plată (payableTableTotal, aceeași ca
          pe „Plătește masa”); fără sumă cunoscută → sume fixe. */}
      {showTipSheet && ctx && (
        <div
          onClick={() => setShowTipSheet(false)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.55)',
            zIndex: 60,
            display: 'flex',
            alignItems: 'flex-end',
            justifyContent: 'center',
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label={T(lang, 'tip_sheet_aria')}
            style={{
              background: PUB.bg,
              color: PUB.text,
              borderRadius: '18px 18px 0 0',
              padding: '20px 18px calc(20px + env(safe-area-inset-bottom))',
              width: '100%',
              maxWidth: 480,
              fontFamily: theme.fonts.body,
              boxShadow: '0 -6px 30px rgba(0,0,0,0.35)',
              position: 'relative',
            }}
          >
            {/* Capcană de focus: Tab-ul nu mai pleacă în meniul de sub foaie. */}
            <FocusTrap />
            {/* Singura ieșire care NU trimite cererea de notă (vezi efectul cu
                Escape de mai sus) — fără ea, capcana de focus ar fi o capcană. */}
            <button
              type="button"
              onClick={() => setShowTipSheet(false)}
              aria-label={T(lang, 'close')}
              style={{
                position: 'absolute',
                top: 10,
                right: 10,
                width: 44,
                height: 44,
                borderRadius: '50%',
                border: `1px solid ${PUB.border}`,
                background: PUB.bg,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <Icon name="close" size={18} color={PUB.text} />
            </button>
            <div
              style={{
                fontFamily: theme.fonts.heading,
                fontSize: 19,
                fontWeight: 700,
                marginBottom: 4,
                paddingRight: 48,
              }}
            >
              {T(lang, 'tip_title')}
            </div>
            <div style={{ fontSize: 13, color: PUB.text2, marginBottom: 14, lineHeight: 1.5 }}>
              {T(lang, 'tip_subtitle')}
            </div>
            {(() => {
              // Aceeași bază ca „Plătește masa” / „Cere nota”: rundele încă
              // datorate (payableTableTotal — fără cele anulate, încasate la casă
              // sau plătite online), nu tot ce s-a comandat. O rundă închisă pe
              // Planurile 1–2 se plătește tot la casă, deci rămâne în bază.
              const base = payableTableTotal(previousOrders, paidOrderIds)
              // Plafonul serverului (mig 223) e 2000 — peste el, RPC-ul aruncă
              // TĂCUT bacșișul (v_tip=null) și confirmă ok. Clamp-uim aici ca
              // pe note mari (sau monede slabe) preset-ul de 15% să rămână valid.
              const TIP_CAP = 2000
              const options: { label: string; value: number | null }[] =
                base > 0
                  ? [
                      { label: T(lang, 'tip_none'), value: 0 },
                      ...[5, 10, 15].map((pct) => {
                        const amt = Math.min(TIP_CAP, Math.round(base * pct) / 100)
                        return {
                          label: `${pct}% · ${fmtPrice(amt, menuCurrency, lang)}`,
                          value: amt,
                        }
                      }),
                    ]
                  : [
                      { label: T(lang, 'tip_none'), value: 0 },
                      ...[5, 10, 15].map((v) => ({
                        label: fmtPrice(v, menuCurrency, lang),
                        value: v,
                      })),
                    ]
              return (
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
                  {options.map((opt) => (
                    <button
                      key={opt.label}
                      onClick={() => {
                        void handleRequestBill(opt.value)
                      }}
                      disabled={requestingBill}
                      className="pressable"
                      style={{
                        flex: '1 1 auto',
                        minHeight: 44,
                        padding: '10px 12px',
                        borderRadius: 12,
                        border: `1.5px solid ${PUB.border}`,
                        background: PUB.surface,
                        color: PUB.text,
                        fontSize: 14,
                        fontWeight: 600,
                        cursor: 'pointer',
                        fontFamily: theme.fonts.body,
                        opacity: requestingBill ? 0.6 : 1,
                      }}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              )
            })()}
            <div style={{ display: 'flex', gap: 8, alignItems: 'stretch' }}>
              {/* type="text": un „12,5" într-un input number e sanitizat de
                  browser la gol → parseFloat dădea NaN și trimiteam TĂCUT
                  „fără bacșiș" cu confirmare de succes. Cu text, virgula
                  ajunge la noi și o convertim explicit. */}
              <input
                type="text"
                inputMode="decimal"
                value={customTip}
                onChange={(e) => {
                  setCustomTip(e.target.value)
                  if (customTipInvalid) setCustomTipInvalid(false)
                }}
                placeholder={T(lang, 'tip_other_amount')}
                aria-label={T(lang, 'tip_other_aria')}
                style={{
                  flex: 1,
                  minHeight: 44,
                  padding: '10px 12px',
                  borderRadius: 12,
                  border: `1.5px solid ${customTipInvalid ? '#E05555' : PUB.border}`,
                  background: PUB.surface,
                  color: PUB.text,
                  // 16px minim: sub 16 iOS face zoom la focus (ux-guest-5).
                  fontSize: 16,
                  fontFamily: theme.fonts.body,
                  boxSizing: 'border-box',
                }}
              />
              <button
                onClick={() => {
                  const raw = customTip.trim()
                  const v = parseFloat(raw.replace(',', '.'))
                  // Sumă neparsabilă/negativă NU se trimite ca „fără bacșiș"
                  // cu confirmare falsă — semnalăm și lăsăm userul să corecteze.
                  if (raw !== '' && (!Number.isFinite(v) || v < 0)) {
                    setCustomTipInvalid(true)
                    return
                  }
                  void handleRequestBill(
                    raw === '' || v <= 0 ? 0 : Math.min(2000, Math.round(v * 100) / 100),
                  )
                }}
                disabled={requestingBill}
                className="pressable"
                style={{
                  minHeight: 44,
                  padding: '10px 18px',
                  borderRadius: 12,
                  border: 'none',
                  background: accent,
                  color: readableTextOn(accent, PUB.bg),
                  fontSize: 14,
                  fontWeight: 700,
                  cursor: 'pointer',
                  fontFamily: theme.fonts.body,
                  opacity: requestingBill ? 0.6 : 1,
                }}
              >
                {requestingBill ? T(lang, 'sending') : T(lang, 'send')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Bară „Comanda mea" — PERSISTENTĂ când comanda e permisă (chiar cu coș gol),
          ca să fie clar din prima că se poate comanda; cu produse devine bara cu total.
          Pe flipbook nu există carduri de adăugat → comanda din meniu nu e disponibilă
          pe acest stil (chemarea ospătarului rămâne prin butoanele de mai sus). */}
      {orderingAllowed && !isFlipbook && (
        <div
          style={{
            position: 'fixed',
            bottom: 0,
            left: '50%',
            transform: 'translateX(-50%)',
            width: '100%',
            maxWidth: 480,
            // Safe-area jos pe iPhone cu home indicator (index.html are deja
            // viewport-fit=cover, deci env() e activ).
            padding: '12px 16px',
            paddingBottom: 'calc(24px + env(safe-area-inset-bottom, 0px))',
            background: PUB.bg,
            borderTop: `1px solid ${PUB.borderStrong}`,
            zIndex: 50,
          }}
        >
          <button
            onClick={() => setShowCart(true)}
            // Numele accesibil poartă numărul și totalul (ux-guest-12): un
            // aria-label fix („Comanda mea") înlocuia tot conținutul vizibil.
            aria-label={cartBarLabel(
              lang,
              'my_order',
              cartItemCount,
              fmtPrice(cartTotal, menuCurrency, lang),
            )}
            style={{
              background: cart.length > 0 ? accent : PUB.surface,
              // Text pe accent ales pe contrast (a11y-guest-cta-white-on-accent).
              color: cart.length > 0 ? readableTextOn(accent, PUB.text) : PUB.text,
              border: cart.length > 0 ? 'none' : `1px solid ${PUB.borderStrong}`,
              borderRadius: 12,
              padding: '14px 20px',
              width: '100%',
              fontFamily: theme.fonts.body,
              fontSize: 15,
              fontWeight: 700,
              cursor: 'pointer',
              display: 'flex',
              alignItems: 'center',
              justifyContent: cart.length > 0 ? 'space-between' : 'center',
              gap: 10,
            }}
          >
            {cart.length > 0 ? (
              <>
                <span
                  style={{
                    background: 'rgba(255,255,255,0.25)',
                    borderRadius: 20,
                    padding: '2px 10px',
                    fontSize: 13,
                  }}
                >
                  {cartItemCount} {cartItemCount === 1 ? T(lang, 'item_one') : T(lang, 'item_many')}
                </span>
                <span>{T(lang, 'view_cart')}</span>
                <span>{fmtPrice(cartTotal, menuCurrency, lang)}</span>
              </>
            ) : (
              <span style={{ color: PUB.text2, fontWeight: 600 }}>
                {T(lang, 'my_order_hint')}
              </span>
            )}
          </button>
        </div>
      )}

      {/* Anunțul adăugării în coș, pentru cititorul de ecran (ux-guest-12). */}
      <div role="status" aria-live="polite" className="visually-hidden">
        {lastAdded && (
          <span key={lastAdded.n}>{Tf(lang, 'pairing_added', { name: lastAdded.name })}</span>
        )}
      </div>

      {/* Product sheet — pe orice plan; fără comenzi e doar de citire (ux-guest-2). */}
      {activeProduct != null && (
        <Suspense fallback={null}>
          <ProductSheet
            key={editingLine?._key ?? activeProduct.id}
            product={activeProduct}
            accent={accent}
            theme={theme}
            onAdd={editingLine ? (item) => updateCartLine(editingLine._key, item) : addToCart}
            currency={menuCurrency}
            happyHourPct={happyHourPercentForProduct(activeProduct, happyHour)}
            lang={lang}
            mode={orderingAllowed ? 'order' : 'view'}
            {...(editingLine ? { editLine: editingLine } : {})}
            onClose={() => {
              setActiveProduct(null)
              // Editarea pornește din coș: la închidere oaspetele revine acolo.
              if (editingLine) {
                setEditingLine(null)
                setShowCart(true)
              }
            }}
          />
        </Suspense>
      )}

      {/* Pairing popup — appears after addToCart if product has pairings */}
      {pairingPopup != null && (
        <div
          onClick={() => setPairingPopup(null)}
          className="animate-backdrop"
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(26,18,8,0.55)',
            display: 'flex',
            alignItems: 'flex-end',
            justifyContent: 'center',
            zIndex: 250,
          }}
        >
          <PairingPopupScrollLock />
          <div
            onClick={(e) => e.stopPropagation()}
            className="animate-sheet"
            style={{
              background: PUB.bg,
              borderRadius: '20px 20px 0 0',
              width: '100%',
              maxWidth: 480,
              // Cu toți alergenii scriși, ofertele pot depăși un telefon mic.
              maxHeight: '88vh',
              overflowY: 'auto',
              padding: '20px 22px 26px',
              display: 'flex',
              flexDirection: 'column',
              gap: 16,
              boxShadow: '0 -10px 40px rgba(26,18,8,0.18)',
            }}
          >
            <div
              style={{
                width: 40,
                height: 4,
                borderRadius: 2,
                background: PUB.borderStrong,
                margin: '-8px auto 4px',
                flexShrink: 0,
              }}
            />

            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <Icon name="check" size={18} color="#4CAF6E" />
              <span
                style={{
                  fontSize: 14,
                  fontWeight: 600,
                  color: '#4CAF6E',
                  fontFamily: theme.fonts.body,
                }}
              >
                {Tf(lang, 'pairing_added', { name: pairingPopup.sourceProduct.name })}
              </span>
            </div>

            <div
              style={{
                fontFamily: theme.fonts.heading,
                fontSize: 19,
                fontWeight: 600,
                color: PUB.text,
                letterSpacing: '-0.01em',
                lineHeight: 1.3,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
              }}
            >
              <Icon name="sparkle" size={18} color={accent} />
              {T(lang, 'pairing_title')}
            </div>

            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fill, minmax(120px, 1fr))',
                gap: 10,
              }}
            >
              {pairingPopup.pairings.map((p) => (
                <AllergenMark
                  key={p.id}
                  conflicts={allergenConflicts(p.allergens, allergenFilter.filter.avoid)}
                  unconfirmed={allergensUnconfirmed(p.allergens, allergenFilter.filter.avoid)}
                  lang={lang}
                  PUB={PUB}
                  radius={12}
                >
                <div
                  data-testid="pairing-offer"
                  data-product-id={p.id}
                  style={{
                    background: PUB.surface,
                    border: `1px solid ${PUB.border}`,
                    borderRadius: 12,
                    padding: 10,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 8,
                    alignItems: 'stretch',
                  }}
                >
                  {p.image_url ? (
                    <img
                      // OPT-6: tile de ~120-170px → thumb-ul de ~320px (~20KB), nu
                      // originalul de 1200px (150-400KB per poză), ca sugestiile din
                      // coș (QrCartSheet, card de 150px). Imagine veche fără thumb →
                      // o singură trecere pe original.
                      src={thumbUrlFor(p.image_url) ?? p.image_url}
                      onError={(e) => {
                        if (p.image_url && e.currentTarget.src !== p.image_url) {
                          e.currentTarget.src = p.image_url
                        }
                      }}
                      alt={p.name}
                      loading="lazy"
                      decoding="async"
                      style={{
                        width: '100%',
                        aspectRatio: '1/1',
                        objectFit: 'cover',
                        borderRadius: 8,
                        background: PUB.surface,
                      }}
                    />
                  ) : (
                    // Fără poză → monogramă (inițiala) pe gradientul temei (ca în ProductGridCard).
                    <div
                      aria-hidden
                      style={{
                        width: '100%',
                        aspectRatio: '1/1',
                        borderRadius: 8,
                        background: accentGradient,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <span
                        style={{
                          fontFamily: theme.fonts.heading,
                          fontSize: 40,
                          fontWeight: 600,
                          color: PUB.text,
                          opacity: 0.4,
                          lineHeight: 1,
                        }}
                      >
                        {monogramOf(p.name)}
                      </span>
                    </div>
                  )}
                  <div
                    style={{
                      fontFamily: theme.fonts.heading,
                      fontSize: 13,
                      fontWeight: 600,
                      color: PUB.text,
                      lineHeight: 1.25,
                      letterSpacing: '-0.01em',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      display: '-webkit-box',
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: 'vertical',
                    }}
                  >
                    {p.name}
                  </div>
                  {/* „+” adaugă fără foaia produsului: alergenii stau aici. */}
                  <AllergenNames
                    allergens={p.allergens}
                    lang={lang}
                    color={legibleOn(PUB.text2, PUB.surface)}
                    fontFamily={theme.fonts.body}
                  />
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 6,
                    }}
                  >
                    <span
                      style={{
                        fontFamily: theme.fonts.heading,
                        fontSize: 14,
                        fontWeight: 700,
                        color: accent,
                      }}
                    >
                      {fmtPrice(p.price, menuCurrency, lang)}
                    </span>
                    <button
                      onClick={() => {
                        // Minim efectiv > 0 (is_required SAU min_select > 0) →
                        // quick-add interzis; serverul respinge sub minim (mig 191).
                        const hasRequired = hasMandatoryModifierGroups(p.modifier_groups)
                        if (hasRequired) {
                          // Are modificatori obligatorii → deschidem ProductSheet
                          setPairingPopup(null)
                          setActiveProduct(p)
                        } else {
                          // Quick-add the paired product
                          const newItem: CartItem = {
                            _key: crypto.randomUUID(),
                            product_id: p.id,
                            product_name_snapshot: p.name,
                            unit_price_snapshot: p.price,
                            quantity: 1,
                            selected_modifiers: [],
                            notes: null,
                            upsell_source: 'pairing',
                          }
                          setCart((prev) => addOrMergeCartItem(prev, newItem))
                          announceAdded(p.name)
                        }
                      }}
                      aria-label={Tf(lang, 'add_named', { name: p.name })}
                      style={{
                        // 44x44 = țintă de atingere minimă (a11y).
                        width: 44,
                        height: 44,
                        borderRadius: '50%',
                        background: accent,
                        color: readableTextOn(accent, PUB.text),
                        border: 'none',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        fontSize: 18,
                        lineHeight: 1,
                        paddingBottom: 2,
                        flexShrink: 0,
                      }}
                    >
                      +
                    </button>
                  </div>
                </div>
                </AllergenMark>
              ))}
            </div>

            <button
              onClick={() => setPairingPopup(null)}
              style={{
                background: 'transparent',
                border: `1px solid ${PUB.border}`,
                borderRadius: 12,
                padding: '12px 20px',
                fontFamily: theme.fonts.body,
                fontSize: 14,
                fontWeight: 600,
                color: PUB.text2,
                cursor: 'pointer',
                width: '100%',
                marginTop: 4,
              }}
            >
              {T(lang, 'continue_menu')}
            </button>
          </div>
        </div>
      )}

      {/* Cart sheet — lazy loaded */}
      {showCart && (
        <Suspense fallback={null}>
          <QrCartSheet
            cart={cart}
            cartTotal={cartTotal}
            notes={notes}
            submitting={submitting}
            submitError={submitError}
            categories={localizedCategories}
            checkoutSuggestionSettings={ctx?.restaurant.checkout_suggestion_settings ?? null}
            PUB={PUB}
            accent={accent}
            accentGradient={accentGradient}
            onClose={() => setShowCart(false)}
            onNotesChange={setNotes}
            onUpdateQty={updateQty}
            onRemove={removeFromCart}
            onLineTotal={lineTotal}
            currency={menuCurrency}
            lang={lang}
            baseLang={baseLang}
            // Fusul localului, BRUT (mig 326): foaia îl validează în chunk-ul ei
            // leneș — pagina nu importă lib/dates (ZT8).
            timeZone={ctx?.restaurant.timezone ?? undefined}
            menuLoaded={menuLoaded}
            onSubmit={(v) => {
              // Sursa de adevăr rămâne părintele (nota supraviețuiește
              // re-deschiderii sheet-ului); submit-ul primește valoarea ca
              // argument — NU din state (stale closure).
              setNotes(v)
              void handleSubmit(v)
            }}
            onOpenProduct={(product) => {
              setActiveProduct(product)
            }}
            onAddToCart={(item) => {
              setCart((prev) => addOrMergeCartItem(prev, item))
              announceAdded(item.product_name_snapshot)
            }}
            onEditLine={orderingAllowed && !submitting ? editCartLine : undefined}
            allergenFilter={allergenFilter.filter}
            sentOrders={previousOrders}
            // Doar nota „se aplică la trimitere” — fără nicio sumă în client —
            // și doar pe regulile RE-citite la deschiderea coșului: cele de la
            // scanare pot fi ale unui Happy Hour deja încheiat.
            happyHour={cartHappyHour}
            // „Plătește masa": cu modulul de plăți online activ + sesiune → plata
            // din telefon (PayTableSheet, suma se recalculează pe server); altfel
            // fallback-ul istoric = cere nota (request-bill nu trimite coșul).
            // Totalurile din listă sunt cele CONFIRMATE de server după trimitere
            // (applyServerTotal, lotul C8b — Happy Hour, editări, reduceri), ca
            // suma de pe buton să corespundă cu ce se încasează (regula de aur).
            // ActiveOrdersBanner le urmărește până la paid/cancelled/closed —
            // și pe `served`, unde cade de obicei reducerea de la notă — plus o
            // reîmprospătare la deschiderea coșului (billOpen). Rundele care nu
            // se mai datorează — anulate, încasate la casă (statusul raportat de
            // banner) sau plătite online — nu intră în sumă (payableTableTotal).
            // O rundă închisă (Planurile 1–2) rămâne: se plătește la casă, iar
            // pe Planul 3, singurul cu plată online, `closed` nu există (mig
            // 263/264). NU se văd din client rundele cu plăți PARȚIALE
            // (order_payments): acolo butonul poate arăta mai mult;
            // PayTableSheet arată suma serverului.
            tableTotal={payableTableTotal(previousOrders, paidOrderIds)}
            onPayTable={
              previousOrders.length > 0
                ? onlinePayEnabled && sessionId != null
                  ? () => setShowPaySheet(true)
                  : () => void handleRequestBill()
                : undefined
            }
            payDisabled={tablePaid || requestingBill || billRequested}
            // Split pe itemi (mig 229): doar cu plata online activă + sesiune.
            onPaySplit={
              onlinePayEnabled && sessionId != null && previousOrders.length > 0 && !tablePaid
                ? () => setShowSplitSheet(true)
                : undefined
            }
            // Fără plată online butonul DOAR cere nota → „Cere nota", nu
            // „Plătește masa" (lib/qrPayLabel).
            payLabel={qrPayTableLabel({
              tablePaid,
              onlinePay: onlinePayEnabled && sessionId != null,
              billRequested,
              lang,
            })}
          />
        </Suspense>
      )}

      {/* Plata online a mesei — lazy, doar la cerere */}
      {showPaySheet && sessionId != null && (
        <Suspense fallback={null}>
          <PayTableSheet
            token={token}
            sessionId={sessionId}
            PUB={PUB}
            accent={accent}
            lang={lang}
            onClose={() => setShowPaySheet(false)}
            // Chemat DOAR după `succeeded` de la server, cu felul plății; pe
            // `table` serverul a plătit TOATE comenzile neplătite ale sesiunii.
            // (`confirmation` e mereu null aici — early-return-ul de mai sus
            // randează OrderTracker.)
            onPaid={onServerPaid}
            onPayOtherwise={() => {
              setShowPaySheet(false)
              // Ospătarul află imediat că masa vrea să plătească altfel.
              void handleRequestBill()
            }}
          />
        </Suspense>
      )}

      {/* Reluarea confirmării după redirect-ul Stripe (lotul E). Sesiunea vine
          din URL, nu din state: după un settle reușit pe toată nota sesiunea
          se închide (084), iar open_table_session a deschis deja una nouă. */}
      {resumePayment && !showPaySheet && (
        <Suspense fallback={null}>
          <PayTableSheet
            token={token}
            sessionId={resumePayment.sessionId}
            PUB={PUB}
            accent={accent}
            lang={lang}
            resume={{
              paymentRef: resumePayment.paymentRef,
              redirectFailed: resumePayment.redirectFailed,
              browserStatus: resumePayment.browserStatus,
            }}
            onClose={() => setResumePayment(null)}
            // Felul (masă / split) îl spune SERVERUL: un split NU face masa „plătită”.
            onPaid={onServerPaid}
            onPayOtherwise={() => {
              setResumePayment(null)
              void handleRequestBill()
            }}
          />
        </Suspense>
      )}

      {/* Split pe itemi (mig 229) — plătește doar partea ta */}
      {showSplitSheet && sessionId != null && (
        <Suspense fallback={null}>
          <SplitBillSheet
            token={token}
            sessionId={sessionId}
            PUB={PUB}
            accent={accent}
            lang={lang}
            onClose={() => setShowSplitSheet(false)}
            onPaid={() => {
              // Plată PARȚIALĂ a mesei: NU setăm tablePaid/paidOrderIds —
              // serverul marchează 'paid' doar comenzile acoperite integral;
              // restul mesei se plătește în continuare (split sau ospătar).
            }}
          />
        </Suspense>
      )}
    </div>
  )
}
