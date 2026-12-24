// ─────────────────────────────────────────────────────────────
// PublicMenuPage — Public restaurant menu (NO QR scan needed)
//
// Two modes:
//   • View only — when pickup is disabled (just browse menu)
//   • Order for pickup — when pickup_settings.enabled = true
// ─────────────────────────────────────────────────────────────
import {
  useState,
  useEffect,
  useMemo,
  useCallback,
  useRef,
  useDeferredValue,
  lazy,
  Suspense,
} from 'react'
import type { ReactNode, CSSProperties } from 'react'
import { useInView, revealStyle, prefersReducedMotion } from '../lib/motion'
import {
  fetchMenuBySlug,
  fetchMenuForRestaurant,
  fetchRestaurantBySlug,
  fetchActiveHappyHour,
  happyHourPercentForProduct,
} from '../lib/qr'
import { computeIsOpen, todayHoursLabel } from '../lib/openHours'
import type { HappyHourRule } from '../lib/qr'
import type { Restaurant, Category, Product } from '../lib/qr'
import {
  trName,
  trMeta,
  availableMenuLangs,
  detectBrowserLang,
  menuBaseLang,
  normalizeMenuSearch,
  langFromSearch,
  consumeRequestedMenuLang,
  replaceUrlLang,
  browserIsCrawler,
} from '../lib/i18nMenu'
import type { CartItem } from '../lib/orders'
import { addOrMergeCartItem, lineTotal, MAX_LINE_QTY } from '../lib/orders'
import { fmtPrice, resolveMenuCurrency } from '../lib/currency'
import { formatTimeInZone, safeTimeZone } from '../lib/dates'
import { useMenuSeo } from '../hooks/useMenuSeo'
import { useBodyScrollLock } from '../hooks/useBodyScrollLock'
import {
  resolveTheme,
  resolveHideBranding,
  isDarkTheme,
  resolveEffectiveMenuLayout,
  resolveMenuElements,
  resolveFlipbookPages,
  readableTextOn,
  legibleOn,
} from '../lib/themes'
import { useDocumentLang } from '../hooks/useDocumentLang'
import { useMenuVersionRefetch } from '../hooks/useMenuVersionRefetch'
import { useMinuteClock } from '../hooks/useMinuteClock'
import {
  cartLinesClosedAt,
  guestVisibleCategories,
  settleTimeZoneFetch,
  withFreshTimeZone,
} from '../lib/categorySchedule'
import { buildPickupSlots } from '../lib/pickupSlots'
import { createLatestGate, freshActiveProduct, localizeProduct } from '../lib/menuRefresh'
import { cartIssueCounts, cartIssueNoticeKey, cartLineIssue, productIndex, repriceCart } from '../lib/cartReconcile'
import {
  clearSavedCart,
  loadSavedCart,
  restoredMenuLang,
  saveCart,
  type CartScope,
} from '../lib/cartPersist'
import { markUnorderableProducts } from '../lib/optionSelection'
import { cartBarLabel, listScrollTarget, prefetchOnIdle, stickyTabsBottom } from '../lib/menuUi'
import { FocusTrap } from '../components/ui/FocusTrap'
import MyListSheet from '../components/MyListSheet'

import { DIETARY_TAGS } from '../lib/constants'
import { T, type PublicMenuStringKey } from '../lib/publicMenuStrings'
import { dietaryLabel, Tf } from '../lib/guestI18n'
import { supabase } from '../lib/supabase'
import type { MenuTheme, MenuElements } from '../lib/themes'
import {
  IconBag,
  IconCalendar,
  IconMapPin,
  IconClock,
  IconWifi,
  IconLeaf,
  IconInstagram,
  IconTikTok,
  IconFacebook,
  IconGlobe,
  IconSearch,
} from '../components/icons/MenuIcons'
import { Icon } from '../components/ui/Icon'
// Componente comune de meniu (Lot A): stări premium + bară categorii unificată
import { MenuLoading, MenuError, MenuCatalogEmpty } from '../components/menu/MenuStates'
import { CategoryTabs } from '../components/menu/CategoryTabs'
import { MenuBrandBadge } from '../components/menu/MenuBrandBadge'
import { LangSwitcher } from '../components/menu/MenuHeader'
// Scala tipografică comună a meniului — aceleași token-uri ca în componentele
// de card/header, ca titlurile să nu mai drifteze cu valori hand-typed.
import { menuType } from '../lib/menuType'
import ProductCard from '../components/menu/ProductCard'
import ProductGridCard from '../components/menu/ProductGridCard'
import ProductMinimalRow from '../components/menu/ProductMinimalRow'
import ProductPhotoCard from '../components/menu/ProductPhotoCard'
import { AllergenFilterBar, AllergenMark, CartLineAllergens } from '../components/menu/AllergenFilter'
import { useAllergenFilter } from '../hooks/useAllergenFilter'
import { allergenConflicts, allergensUnconfirmed, applyAllergenFilter } from '../lib/allergenFilter'
import { changeCartLineQty, editableLineProduct, replaceCartLine } from '../lib/cartEdit'

// Lazy-load modalele grele — nu fac parte din bundle-ul inițial. Funcțiile de
// import sunt la nivel de modul ca prefetch-ul de după primul paint
// (prefetchOnIdle, perf-guest-5) să ceară EXACT chunk-ul pe care îl va folosi
// `lazy` — primul tap pe un produs nu mai așteaptă descărcarea.
const loadProductSheet = () => import('../components/ProductSheet')
const loadReservationSheet = () => import('../components/ReservationSheet')
const loadPickupCheckoutSheet = () => import('../components/PickupCheckoutSheet')
const ProductSheet = lazy(loadProductSheet)
const ReservationSheet = lazy(loadReservationSheet)
const PickupCheckoutSheet = lazy(loadPickupCheckoutSheet)
// FlipbookViewer doar pe layout-ul rar „flipbook” — paritate cu QrMenuPage (era
// import static aici: chunk-ul lui era cerut la încărcarea ORICĂRUI /m/:slug).
const FlipbookViewer = lazy(() => import('../components/menu/FlipbookViewer'))

interface Props {
  slug: string
  onBack: () => void
}

export default function PublicMenuPage({ slug, onBack }: Props) {
  const [restaurant, setRestaurant] = useState<Restaurant | null>(null)
  const [allCategories, setCategories] = useState<Category[]>([])
  // Lotul C4b (mig 335): oaspetele vede doar categoriile care se pot comanda, în
  // fusul localului, reevaluat la fiecare minut și la fiecare reîncărcare a
  // meniului. Cu ridicarea pornită, serverul judecă la ora de RIDICARE aleasă,
  // deci contează sloturile oferite, nu „acum”: la 10:45 cu 20 de minute
  // pregătire „Mic dejun” 07–11 nu mai are niciun slot, iar la 06:30 se poate
  // comanda pentru 07:30. Fără sloturi (ridicare închisă / oprită) → „acum”.
  const minuteClock = useMinuteClock()
  const restaurantTz = restaurant?.timezone
  const pickupSettings = restaurant?.pickup_settings
  const categories = useMemo(() => {
    const now = new Date(Math.max(minuteClock, Date.now()))
    const slots = pickupSettings?.enabled ? buildPickupSlots(pickupSettings, now, restaurantTz) : []
    return guestVisibleCategories(
      allCategories,
      restaurantTz,
      slots.length > 0 ? slots.map((iso) => new Date(iso)) : now,
    )
  }, [allCategories, restaurantTz, pickupSettings, minuteClock])
  // Categoria fiecărui produs (meniul ÎNTREG): foaia de ridicare păstrează doar
  // sloturile la care se servește tot coșul (lotul C4b).
  const productCategory = useMemo(() => {
    const m = new Map<string, Category>()
    for (const c of allCategories) for (const p of c.products) m.set(p.id, c)
    return m
  }, [allCategories])
  const [happyHour, setHappyHour] = useState<HappyHourRule[]>([])
  const [loading, setLoading] = useState(true)
  // CHEIA erorii, nu textul: `loadMenu` rulează înainte ca limba aleasă/a
  // localului să fie cunoscută (lang e încă 'ro'), deci traducem la randare.
  const [error, setError] = useState<PublicMenuStringKey | null>(null)
  const [activeCat, setActiveCat] = useState<string>('all')
  // O categorie aleasă care tocmai s-a închis (lotul C4b) → înapoi la „Toate”.
  useEffect(() => {
    if (activeCat !== 'all' && !categories.some((c) => c.id === activeCat)) setActiveCat('all')
  }, [activeCat, categories])
  const [activeProduct, setActiveProduct] = useState<Product | null>(null)
  // Linia din coșul de ridicare redeschisă în fișă (lotul C8d); null = linie nouă.
  const [editingLine, setEditingLine] = useState<CartItem | null>(null)
  const [cart, setCart] = useState<CartItem[]>([])
  const [showCart, setShowCart] = useState(false)
  const [showPickup, setShowPickup] = useState(false)
  const [showReservation, setShowReservation] = useState(false)
  const [reservationsModuleEnabled, setReservationsModuleEnabled] = useState<boolean | null>(null)
  const [search, setSearch] = useState('')
  // Limba activă a meniului: cea aleasă de vizitator sau, implicit, limba de
  // BAZĂ a localului (`restaurants.language`, lotul O6a).
  const baseLang = menuBaseLang(restaurant?.language)
  const [pickedLang, setPickedLang] = useState<string | null>(null)
  const menuLang = pickedLang ?? baseLang
  // true după ce vizitatorul alege manual o limbă → auto-detectul nu mai
  // suprascrie. Declarat aici (nu jos) ca efectul de reset pe restaurant să-l
  // poată curăța la navigarea între restaurante.
  const userPickedLangRef = useRef(false)
  // `?lang=xx` (previzualizarea din Meniu → Traduceri, lotul O6c): se aplică O
  // DATĂ, după ce meniul s-a încărcat, și doar dacă limba e oferită.
  const urlLangRef = useRef<string | null>(langFromSearch(window.location.search))
  const [activeFilters, setActiveFilters] = useState<Set<string>>(() => new Set())
  const [tick, setTick] = useState(0)
  const [confirmation, setConfirmation] = useState<{
    short_id: string
    pickup_time: string | null
    total: number
  } | null>(null)

  const theme = useMemo(() => resolveTheme(restaurant?.theme_settings), [restaurant])
  // Moneda meniului (mig 205) — get_restaurant_by_slug o expune de la mig 148.
  const menuCurrency = resolveMenuCurrency(restaurant?.currency)

  const isDark = useMemo(() => isDarkTheme(theme), [theme])
  // Paginile de flipbook validate (doar https, max 30) — [] dacă lipsesc.
  const flipbookPages = useMemo(
    () => resolveFlipbookPages(restaurant?.theme_settings),
    [restaurant],
  )
  // Layout-ul EFECTIV (listă / galerie / minimal / foto / flipbook, implicit
  // 'list'): flipbook fără pagini încărcate → fallback VIZIBIL pe 'list' (nu
  // ecran gol). Regula stă într-un singur loc (lib/themes), citit și de textele
  // de staff despre comenzi — panoul nu promite comenzi pe un stil fără coș.
  const effectiveLayout = useMemo(
    () => resolveEffectiveMenuLayout(restaurant?.theme_settings),
    [restaurant],
  )
  // Pe flipbook DOAR catalogul de produse e înlocuit de viewer: fără tab-uri de
  // categorii, search/filtre, carduri sau bara de coș/„Lista mea" (comanda din
  // meniu nu e disponibilă pe acest stil) — hero-ul și CTA-urile rămân.
  const isFlipbook = effectiveLayout === 'flipbook'
  // Elementele opționale de hero pe care restaurantul le afișează — implicit toate ON.
  const elements = useMemo(() => resolveMenuElements(restaurant?.theme_settings), [restaurant])
  // Memoizat: obiect nou la fiecare render înainte → prop instabil pentru
  // carduri. Recalculat doar când se schimbă tema.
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
  const accent = restaurant?.primary_color ?? theme.colors.accent
  const accentGradient = theme.colors.accentGradient
  // Scala tipografică pe fonturile temei — memoizată ca PUB (prop stabil).
  const t = useMemo(() => menuType(theme.fonts), [theme])

  const pickupEnabled = restaurant?.pickup_settings?.enabled ?? false
  // Limba chrome-ului (tab-uri, „Caută…", bara „Lista mea") = limba afișată a
  // meniului: cea aleasă, altfel baza localului (care era deja regula aici).
  const lang = menuLang
  // `<html lang>` = limba afișată (WCAG 3.1.1, a11y-guest-html-lang).
  useDocumentLang(lang)

  // „Lista mea" — meniu digital (fără comenzi/pickup): coșul devine o listă LOCALĂ
  // pe care NU o trimiți nicăieri, doar confort ca să ții minte ce vrei să iei.
  // Persistată în localStorage per restaurant, ca să supraviețuiască refresh-ului.
  const listMode = restaurant != null && !pickupEnabled
  const listKey = restaurant ? `menuvia.lista.${restaurant.slug}` : null
  // Sărim PRIMA salvare după hidratare ca să nu suprascriem lista salvată cu [] gol
  // în același commit (load programează setCart, dar closure-ul de save are cart vechi).
  const skipNextSaveRef = useRef(false)
  // Coșul de RIDICARE supraviețuiește reîncărcării (lotul C8a, lib/cartPersist):
  // sessionStorage per restaurant, cu limba aleasă în aceeași intrare. Înainte
  // trăia doar în memorie — iOS scotea tab-ul și coșul dispărea.
  const pickupCartId = restaurant != null && pickupEnabled ? restaurant.id : null
  const pickupCartScope = useMemo<CartScope | null>(
    () => (pickupCartId != null ? { kind: 'pickup', restaurantId: pickupCartId } : null),
    [pickupCartId],
  )
  const skipNextPickupSaveRef = useRef(false)
  // Limba salvată, aplicată după încărcarea meniului (efectul de limbă), și
  // coșul rehidratat, până trece o dată pe prețurile meniului încărcat.
  const restoredLangRef = useRef<string | null>(null)
  const hydratedCartRef = useRef<CartItem[] | null>(null)

  useEffect(() => {
    // Componenta NU se remontează la schimbarea slug-ului (vezi App.tsx —
    // <PublicMenuPage> nu are key={slug}), deci coșul din React state
    // supraviețuiește navigării între restaurante. Resetăm explicit aici,
    // altfel produsele restaurantului anterior rămân vizibile pentru cel
    // nou dacă acesta nu are nicio listă salvată în localStorage.
    setCart([])
    skipNextSaveRef.current = false
    // Resetează și limba: altfel o limbă auto/aleasă pe restaurantul anterior
    // se scurge la următorul (switcher cu pastilă activă inexistentă +
    // auto-detect suprimat). Simetric cu resetul coșului.
    setPickedLang(null)
    userPickedLangRef.current = false
    restoredLangRef.current = null
    hydratedCartRef.current = null
    if (pickupCartScope) {
      // Commit-ul ăsta rulează salvarea cu coșul de DINAINTE (gol / alt
      // restaurant): ar suprascrie coșul salvat, deci se sare o dată.
      skipNextPickupSaveRef.current = true
      const saved = loadSavedCart(pickupCartScope)
      if (saved) {
        restoredLangRef.current = saved.lang
        if (saved.cart.length > 0) {
          hydratedCartRef.current = saved.cart
          setCart(saved.cart)
        }
      }
      return
    }
    if (!listMode || !listKey) return
    try {
      const raw = localStorage.getItem(listKey)
      if (raw) {
        const saved = JSON.parse(raw) as CartItem[]
        if (Array.isArray(saved) && saved.length > 0) {
          skipNextSaveRef.current = true
          setCart(saved)
        }
      }
    } catch {
      /* localStorage indisponibil / JSON corupt → ignorăm */
    }
    // la (re)montare ȘI la fiecare schimbare de restaurant — listKey conține
    // deja restaurant.slug (unic per restaurant), deci surprinde tranziția.
  }, [listMode, listKey, pickupCartScope])

  useEffect(() => {
    if (!listMode || !listKey) return
    if (skipNextSaveRef.current) {
      skipNextSaveRef.current = false
      return
    }
    try {
      localStorage.setItem(listKey, JSON.stringify(cart))
    } catch {
      /* quota / indisponibil → ignorăm */
    }
  }, [cart, listMode, listKey])

  // Coșul de ridicare și limba aleasă EXPLICIT se salvează la fiecare
  // schimbare; o limbă restaurată încă neaplicată se păstrează.
  useEffect(() => {
    if (!pickupCartScope) return
    if (skipNextPickupSaveRef.current) {
      skipNextPickupSaveRef.current = false
      return
    }
    saveCart(pickupCartScope, {
      cart,
      lang: restoredLangRef.current ?? (userPickedLangRef.current ? menuLang : null),
    })
  }, [cart, pickupCartScope, menuLang])

  // Live update is_open la fiecare 60s (când treci ora închiderii fără refresh)
  useEffect(() => {
    const id = setInterval(() => setTick((t) => t + 1), 60_000)
    return () => clearInterval(id)
  }, [])

  const isOpen = useMemo(
    () => computeIsOpen(restaurant?.hours_structured, restaurant?.timezone),
    // tick e intenționat în deps ca să re-evalueze la fiecare minut
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [restaurant?.hours_structured, restaurant?.timezone, tick],
  )

  const todayHours = useMemo(
    () => todayHoursLabel(restaurant?.hours_structured, restaurant?.timezone),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [restaurant?.hours_structured, restaurant?.timezone, tick],
  )

  const loadMenu = async () => {
    setLoading(true)
    setError(null)
    try {
      // OPT-4 (mig 245): restaurant + meniu într-UN singur RTT; fallback-ul
      // în doi pași e în fetchMenuBySlug (qr.ts).
      const combined = await fetchMenuBySlug(slug)
      if (!combined) {
        setError('rest_not_found_title')
        setLoading(false)
        return
      }
      const r = combined.restaurant
      setRestaurant(r as unknown as Restaurant)
      // OPT-2 (LCP): coverul e elementul LCP dar hero-ul se montează abia
      // DUPĂ al doilea RTT (meniul). URL-ul e deja cunoscut AICI — pornim
      // descărcarea în paralel cu fetch-ul meniului, sub același gate ca
      // hero-ul (resolveMenuElements). Preload cu fetchpriority=high, cu
      // guard de duplicat (StrictMode double-mount / schimbare de slug).
      const coverUrl = (r as { cover_url?: string | null }).cover_url
      if (
        coverUrl &&
        resolveMenuElements((r as { theme_settings?: Parameters<typeof resolveMenuElements>[0] }).theme_settings).cover &&
        !document.querySelector(`link[rel="preload"][href="${CSS.escape(coverUrl)}"]`)
      ) {
        const l = document.createElement('link')
        l.rel = 'preload'
        l.as = 'image'
        l.setAttribute('fetchpriority', 'high')
        l.href = coverUrl
        document.head.appendChild(l)
      }
      const rid = (r as { id: string }).id
      // Meniul e deja în răspunsul compus; doar pe fallback (menu null) îl
      // aducem separat.
      const cats = combined.menu ?? (await fetchMenuForRestaurant(rid))
      setCategories(cats)
      setLoading(false)
      // Happy Hour — non-blocking; o citire picată (`null`) = fără afișare.
      void fetchActiveHappyHour(rid)
        .then((rules) => setHappyHour(rules ?? []))
        .catch(() => {})
    } catch (err) {
      console.error('[PublicMenuPage] load error:', err)
      setError('err_menu_conn')
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadMenu()
  }, [slug]) // eslint-disable-line react-hooks/exhaustive-deps

  // Gate D: încarcă starea modulului 'reservations' separat (non-blocking).
  // RLS permite SELECT public pe restaurant_modules.
  useEffect(() => {
    if (!restaurant?.id) return
    let cancelled = false
    // Tri-state: null = necunoscut/lipsă rând/eroare (→ fallback la amenity
    // legacy), true/false = toggle explicit din restaurant_modules.
    setReservationsModuleEnabled(null)
    void supabase
      .from('restaurant_modules')
      .select('enabled')
      .eq('restaurant_id', restaurant.id)
      .eq('module_key', 'reservations')
      .maybeSingle()
      .then(({ data, error }) => {
        if (cancelled) return
        if (error) {
          setReservationsModuleEnabled(null)
          return
        }
        setReservationsModuleEnabled(data ? data.enabled : null)
      })
    return () => {
      cancelled = true
    }
  }, [restaurant?.id])

  // Categorii localizate pentru AFIȘARE (tab-uri, secțiuni, liste, search).
  // Pe 'ro' întoarcem aceeași referință → memo stabil. Doar name/description
  // sunt traduse; product_id rămâne identic (coșul/comanda nu se ating).
  // Întâi meniul ÎNTREG (lotul C4b): datele structurate pentru Google nu depind
  // de ora la care trece crawler-ul; ecranul ia din el doar categoriile
  // deschise acum.
  const allLocalized = useMemo<Category[]>(() => {
    // Lotul O4b: produsul pe care opțiunile îl fac necomandabil apare „Epuizat”
    // DOAR la ridicare, unde comanda ajunge la server. În „Lista mea” nu se
    // trimite nimic, iar fișa cu descrierea și alergenii trebuie să se deschidă.
    const shown = pickupEnabled ? markUnorderableProducts(allCategories) : allCategories
    if (menuLang === baseLang) return shown
    return shown.map((c) => ({
      ...c,
      name: trName(c, menuLang, baseLang),
      meta_text: trMeta(c, menuLang, baseLang),
      // Lotul O6b: aceeași localizare ca pe QR (și opțiunile, grupurile, extra-urile).
      products: c.products.map((p) => localizeProduct(p, menuLang, baseLang)),
    }))
  }, [allCategories, menuLang, baseLang, pickupEnabled])
  const localizedCategories = useMemo<Category[]>(() => {
    const visible = new Set(categories.map((c) => c.id))
    return allLocalized.filter((c) => visible.has(c.id))
  }, [allLocalized, categories])

  // Limbile extra oferite = cele în care meniul chiar e tradus (derivate din
  // conținut, nu dintr-un flag expus prin RPC). Switcher-ul apare doar dacă
  // există măcar o traducere reală. Din meniul ÎNTREG (recenzia #423): o
  // categorie închisă acum nu are voie să scoată limba aleasă de oaspete.
  const availableLangs = useMemo(
    () => availableMenuLangs(allCategories, restaurant?.menu_languages, baseLang),
    [allCategories, restaurant?.menu_languages, baseLang],
  )

  // SEO dinamic în limba AFIȘATĂ (lotul C8e): titlu/meta/Open Graph, canonical +
  // hreflang pe adresele `?lang=`, JSON-LD schema.org Restaurant/Menu din
  // categoriile TRADUSE — ca Google să indexeze fiecare limbă la adresa ei.
  // Pe meniul ÎNTREG (lotul C4b): „Mic dejun” rămâne în datele structurate și
  // când crawler-ul trece seara.
  useMenuSeo(restaurant, allLocalized, menuCurrency, menuLang, availableLangs)

  // Adresa urmează limba afișată (lotul C8e): alegerea manuală, cererea `?lang=`
  // și auto-detectul își scriu limba în `?lang=` (replaceState), deci un link
  // copiat deschide meniul în aceeași limbă, iar canonicul (useMenuSeo) descrie
  // exact conținutul de la adresa curentă.
  // Auto-selectează limba browserului DOAR dacă meniul e tradus în ea și
  // vizitatorul n-a ales manual încă (ex. turist german → meniul în germană).
  const handleMenuLangChange = useCallback(
    (code: string) => {
      userPickedLangRef.current = true
      setPickedLang(code === baseLang ? null : code)
      // Și baza se scrie explicit: un link cu `?lang=<bază>` NU mai pornește
      // auto-detectul la destinatar (alegerea a fost a omului, nu a browserului).
      replaceUrlLang(code)
    },
    [baseLang],
  )
  useEffect(() => {
    // Limba cerută prin URL (lotul O6c): o limbă neoferită lasă baza și oprește
    // auto-detectul, ca previzualizarea să nu arate altă limbă decât cea cerută;
    // o alegere manuală ulterioară câștigă. Efectul de reset pe restaurant e
    // declarat MAI SUS, deci în commit-ul în care `loading` devine false rulează
    // înaintea acestuia și nu-i șterge alegerea.
    if (urlLangRef.current !== null) {
      const pick = consumeRequestedMenuLang(
        urlLangRef.current,
        { loading, failed: error !== null },
        availableLangs,
        baseLang,
      )
      if (pick === undefined) return
      urlLangRef.current = null
      // Previzualizarea cerută prin URL câștigă peste limba salvată cu coșul.
      restoredLangRef.current = null
      userPickedLangRef.current = true
      setPickedLang(pick)
      // O limbă neoferită arată baza, deci adresa spune baza (fixată: tot fără
      // auto-detect, ca la reîncărcare); o cerere `?lang=EN` se normalizează.
      replaceUrlLang(pick ?? baseLang)
      return
    }
    // Limba salvată odată cu coșul de ridicare (lotul C8a): o singură dată,
    // după încărcarea REUȘITĂ a meniului, și doar dacă meniul încă o oferă;
    // altfel cade pe regulile de mai jos.
    if (restoredLangRef.current !== null) {
      if (loading || error !== null) return
      const pick = restoredMenuLang(restoredLangRef.current, availableLangs, baseLang)
      restoredLangRef.current = null
      if (pick !== undefined) {
        userPickedLangRef.current = true
        setPickedLang(pick)
        // Adresa poartă limba afișată și aici (lotul C8e): altfel canonicul ar
        // fi `?lang=de` pe o adresă fără limbă, iar un link copiat ar deschide
        // meniul în altă limbă. Baza se scrie explicit, ca la alegerea manuală.
        replaceUrlLang(pick ?? baseLang)
        return
      }
    }
    // Reset defensiv: dacă limba curentă nu mai e disponibilă (ex. nav SPA către
    // un restaurant care n-o oferă, sau limbă deselectată din setări), revenim la
    // `ro` și redeschidem auto-detectul — altfel switcher-ul ar avea o pastilă
    // activă inexistentă și localizarea ar cădea tăcut pe original.
    if (menuLang !== baseLang && !availableLangs.includes(menuLang)) {
      setPickedLang(null)
      userPickedLangRef.current = false
      replaceUrlLang(null)
      return
    }
    if (userPickedLangRef.current || menuLang !== baseLang) return
    // Roboții de indexare rămân pe bază: Googlebot randează în en-US, iar cu
    // auto-detect adresa de bază i-ar arăta engleza — limba de bază n-ar mai fi
    // indexată nicăieri. Celelalte limbi le găsește prin hreflang.
    if (browserIsCrawler()) return
    const detected = detectBrowserLang(availableLangs, baseLang)
    if (detected) {
      setPickedLang(detected)
      replaceUrlLang(detected)
    }
  }, [availableLangs, menuLang, baseLang, loading, error])

  const allProducts = useMemo(
    () => localizedCategories.flatMap((c) => c.products),
    [localizedCategories],
  )

  // OPT-2: items memoizate ca memo-ul de pe CategoryTabs să aibă efect —
  // inline, array-ul era identitate nouă la fiecare render al paginii.
  const categoryTabItems = useMemo(
    () => [
      { id: 'all', name: T(lang, 'all_categories'), count: allProducts.length },
      ...localizedCategories.map((c) => ({ id: c.id, name: c.name, count: c.products.length })),
    ],
    [localizedCategories, allProducts.length, lang],
  )

  // Index de căutare precalculat: haystack-ul normalizat pentru fiecare produs
  // se calculează O SINGURĂ dată când se schimbă meniul, nu la fiecare tastă.
  // Înainte: normalize('NFD')+regex rulau O(produse) la fiecare recalcul de
  // `filtered` (fiecare tastă). Acum doar `q` se normalizează la runtime.
  const searchIndex = useMemo(
    () =>
      allProducts.map((p) => ({
        product: p,
        hay: normalizeMenuSearch(p.name + ' ' + (p.description ?? '')),
      })),
    [allProducts],
  )

  const deferredSearch = useDeferredValue(search)

  const matched = useMemo(() => {
    const q = normalizeMenuSearch(deferredSearch.trim())
    const result: Product[] = []
    for (const { product: p, hay } of searchIndex) {
      if (activeCat !== 'all' && p.category_id !== activeCat) continue
      if (q.length > 0 && !hay.includes(q)) continue
      if (activeFilters.size > 0) {
        const tags = p.dietary_tags ?? []
        let ok = true
        for (const f of activeFilters) {
          if (!tags.includes(f)) {
            ok = false
            break
          }
        }
        if (!ok) continue
      }
      result.push(p)
    }
    return result
  }, [searchIndex, activeCat, deferredSearch, activeFilters])
  // Filtrul de alergeni al oaspetelui (lotul C8d), DUPĂ căutare/categorie/
  // etichete: pe „ascunde” scoate produsele cu conflict; altfel ele rămân,
  // estompate și marcate (AllergenMark).
  const allergenFilter = useAllergenFilter()
  const filtered = useMemo(
    () => applyAllergenFilter(matched, allergenFilter.filter),
    [matched, allergenFilter.filter],
  )
  const allergenHiddenCount = matched.length - filtered.length

  // Grupare după categorie pentru SectionHeader (când "Toate" e activ)
  const filteredByCat = useMemo(() => {
    if (activeCat !== 'all') {
      return [
        { cat: localizedCategories.find((c) => c.id === activeCat) ?? null, products: filtered },
      ]
    }
    const map = new Map<string, Product[]>()
    for (const p of filtered) {
      const arr = map.get(p.category_id) ?? []
      arr.push(p)
      map.set(p.category_id, arr)
    }
    return localizedCategories
      .map((c) => ({ cat: c, products: map.get(c.id) ?? [] }))
      .filter((g) => g.products.length > 0)
  }, [filtered, localizedCategories, activeCat])

  function toggleFilter(id: string) {
    setActiveFilters((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const cartTotal = cart.reduce((s, i) => s + lineTotal(i), 0)
  const cartCount = cart.reduce((s, i) => s + i.quantity, 0)

  // ── Meniul rămâne proaspăt (lotul O4a, OPT-14) ────────────────────────
  // Ca pe QR: la revenirea în tab meniul se reface DOAR dacă versiunea lui
  // s-a schimbat (mig 313/318), iar un refuz de „meniu vechi” la ridicare îl
  // reface imediat. Liniile valide din coș trec pe prețurile de acum; cele
  // care nu mai corespund meniului sunt marcate și blochează „Continuă”.
  const menuGateRef = useRef(createLatestGate())
  const menuLangRef = useRef(menuLang)
  const baseLangRef = useRef(baseLang)
  useEffect(() => {
    menuLangRef.current = menuLang
    baseLangRef.current = baseLang
  }, [menuLang, baseLang])
  const cartRef = useRef<CartItem[]>(cart)
  useEffect(() => {
    cartRef.current = cart
  }, [cart])
  // Liniile repreluate la prețul de azi: anunțul stă cât timp una dintre ele e
  // încă în coș (o stare booleană rămânea și după ce linia era scoasă).
  const [repricedKeys, setRepricedKeys] = useState<ReadonlySet<string>>(() => new Set())
  const menuRestaurantId = restaurant?.id ?? null
  const refreshMenu = useCallback(async (): Promise<boolean> => {
    if (!menuRestaurantId) return false
    const isLatest = menuGateRef.current.begin()
    try {
      // Fusul localului vine odată cu meniul (lotul C4b, recenzia #423):
      // versiunea meniului îl include, iar programul categoriilor și sloturile
      // de ridicare se judecă în el. O cerere de fus picată nu strică meniul,
      // dar nici nu raportează succes (vezi `settleTimeZoneFetch`).
      const [cats, tz] = await Promise.all([
        fetchMenuForRestaurant(menuRestaurantId),
        settleTimeZoneFetch(fetchRestaurantBySlug(slug)),
      ])
      if (!isLatest()) return false
      setCategories(cats)
      setRestaurant((prev) => (prev ? withFreshTimeZone(prev, tz.value?.timezone) : prev))
      // Foaia deschisă primește rândul proaspăt, în limba aleasă acum (ca
      // produsele din listă, `localizedCategories`).
      setActiveProduct((prev) =>
        freshActiveProduct(prev, cats, menuLangRef.current, baseLangRef.current),
      )
      const menu = productIndex(cats)
      const before = cartRef.current
      const r = repriceCart(before, menu)
      if (r.changed) {
        setRepricedKeys(new Set(r.cart.filter((c, i) => c !== before[i]).map((c) => c._key)))
        setCart((prev) => repriceCart(prev, menu).cart)
      }
      // Fus necitit → baza versiunii rămâne pe loc, următoarea revenire reîncearcă.
      return !tz.failed
    } catch {
      return false
    }
  }, [menuRestaurantId, slug])
  useMenuVersionRefetch(menuRestaurantId, refreshMenu)
  const menuIndex = useMemo(() => productIndex(categories), [categories])
  // Meniul încărcat CU SUCCES, chiar dacă e gol: un meniu gol după încărcare
  // e meniul de acum (localul a scos tot), nu unul încă necunoscut — liniile
  // restaurate se marchează `unavailable` și blochează „Continuă” (recenzia
  // pe #396; înainte o gardă pe `categories.length` le lăsa nemarcate).
  const menuLoaded = !loading && error === null
  // Coșul de ridicare rehidratat (lotul C8a) trece O DATĂ pe prețurile
  // meniului încărcat, cu același anunț ca reîmprospătarea. Liniile care nu
  // mai corespund meniului rămân marcate și blochează „Continuă”. Actualizarea
  // e funcțională: în commit-ul hidratării `setCart(saved)` e doar programat.
  useEffect(() => {
    const before = hydratedCartRef.current
    if (before == null || !menuLoaded) return
    hydratedCartRef.current = null
    const menu = productIndex(categories)
    const r = repriceCart(before, menu)
    if (r.changed) {
      setRepricedKeys(new Set(r.cart.filter((c, i) => c !== before[i]).map((c) => c._key)))
      setCart((prev) => repriceCart(prev, menu).cart)
    }
  }, [menuLoaded, categories])
  const cartIssues = cartIssueCounts(cart, menuIndex, menuLoaded)
  const cartBlocked = cartIssues.sold_out + cartIssues.unavailable + cartIssues.options_changed > 0
  const cartNoticeKey = cartIssueNoticeKey(cartIssues)
  const pricesUpdated = cart.some((c) => repricedKeys.has(c._key))
  // Roșul erorii, lizibil pe fundalul foii de coș în orice temă.
  const errorInk = legibleOn(theme.colors.error, PUB.bg)

  // Ultima adăugare, anunțată de regiunea role="status" (ux-guest-12): fără
  // ea, adăugarea în coș / „Lista mea" nu era confirmată deloc pentru
  // cititorul de ecran. `n` crește la fiecare adăugare, ca același produs
  // adăugat de două ori să fie anunțat de două ori (nod nou în regiune).
  const [lastAdded, setLastAdded] = useState<{ n: number; name: string } | null>(null)

  const addToCart = useCallback((item: CartItem): void => {
    // O linie identică își crește cantitatea (lotul O4b, OPT-8).
    setCart((prev) => addOrMergeCartItem(prev, item))
    setLastAdded((prev) => ({ n: (prev?.n ?? 0) + 1, name: item.product_name_snapshot }))
  }, [])

  function removeFromCart(key: string): void {
    setCart((prev) => prev.filter((i) => i._key !== key))
  }

  // Lotul C8d: pe /m coșul de ridicare n-avea nici măcar cantitate — doar „✕”.
  // Cantitatea se schimbă pe loc, iar linia se redeschide în fișă și se
  // ÎNLOCUIEȘTE (aceeași `_key`); cheia de idempotență a ridicării nu se atinge.
  function updateQty(key: string, delta: number): void {
    setCart((prev) => changeCartLineQty(prev, key, delta))
  }
  const localizedProductIndex = useMemo(() => productIndex(localizedCategories), [localizedCategories])
  function editCartLine(item: CartItem): void {
    const product = editableLineProduct(item, localizedProductIndex, menuLoaded)
    if (!product) return
    setShowCart(false)
    setEditingLine(item)
    setActiveProduct(product)
  }

  // Handlere de produs partajate între layout-urile de meniu (listă / galerie),
  // ca să nu duplicăm logica de deschidere/quick-add în fiecare ramură.
  const openProduct = useCallback((p: Product): void => {
    if (!p.is_sold_out) setActiveProduct(p)
  }, [])
  const quickAddProduct = useCallback(
    (p: Product): void => {
      // „+" rapid: adaugă direct în coșul/lista locală (pickup sau „Lista mea").
      addToCart({
        _key: crypto.randomUUID(),
        product_id: p.id,
        product_name_snapshot: p.name,
        unit_price_snapshot: p.price,
        quantity: 1,
        selected_modifiers: [],
        notes: null,
      })
    },
    [addToCart],
  )

  // Blochează scroll-ul paginii din spate cât timp sheet-ul de coș (ridicare)
  // sau confirmarea comenzii sunt deschise — celelalte overlay-uri (Product/
  // Pickup/Reservation Sheet și MyListSheet) o fac deja intern; acestea două
  // sunt inline în pagină, deci lock-ul trebuie apelat aici, necondiționat
  // (hooks rule).
  const pickupCartOpen = showCart && !listMode
  const confirmationOpen = confirmation != null
  useBodyScrollLock(pickupCartOpen)
  useBodyScrollLock(confirmationOpen)

  // Escape închide dialogurile inline (a11y-focus-trap-gaps) — ascultătorul
  // trăiește DOAR cât e deschis dialogul lui.
  useEffect(() => {
    if (!pickupCartOpen) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setShowCart(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [pickupCartOpen])
  useEffect(() => {
    if (!confirmationOpen) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setConfirmation(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [confirmationOpen])

  const closeCart = useCallback(() => setShowCart(false), [])
  const clearList = useCallback(() => setCart([]), [])

  // Schimbarea categoriei urcă lista la începutul ei, imediat sub bara de
  // categorii (ux-guest-6) — altfel oaspetele derulat jos rămânea la mijlocul
  // produselor noi. Combinarea căutare + categorie rămâne neatinsă pe /m.
  const listRef = useRef<HTMLDivElement>(null)
  const selectCategory = useCallback((id: string): void => {
    setActiveCat(id)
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

  // Prefetch-ul foilor după primul paint al meniului (perf-guest-5): fișa
  // produsului mereu, checkout-ul de ridicare doar unde există, rezervarea
  // doar când modulul e CONFIRMAT activ (null = necunoscut → nu cerem).
  const menuReady = !loading && restaurant != null
  useEffect(() => {
    if (!menuReady) return
    return prefetchOnIdle(
      pickupEnabled ? [loadProductSheet, loadPickupCheckoutSheet] : [loadProductSheet],
    )
  }, [menuReady, pickupEnabled])
  useEffect(() => {
    if (reservationsModuleEnabled !== true) return
    return prefetchOnIdle([loadReservationSheet])
  }, [reservationsModuleEnabled])

  // Stare de încărcare: schelet de listă premium (theme-aware) în loc de un
  // simplu „Se încarcă..." — percepție de viteză + zero salt de layout.
  if (loading) return <MenuLoading PUB={PUB} lang={lang} />

  // Eroare / restaurant negăsit: ecran premium cu icon + mesaj + reîncercare.
  if (error || !restaurant)
    return (
      <MenuError
        PUB={PUB}
        accent={accent}
        fonts={theme.fonts}
        onRetry={() => void loadMenu()}
        lang={lang}
        title={error ? T(lang, 'menu_load_error_title') : T(lang, 'rest_not_found_title')}
        message={T(lang, error ?? 'rest_not_found_msg')}
      />
    )

  return (
    <div
      style={{
        background: PUB.bg,
        minHeight: '100vh',
        maxWidth: 480,
        margin: '0 auto',
        display: 'flex',
        flexDirection: 'column',
        fontFamily: theme.fonts.body,
        position: 'relative',
      }}
    >
      {/* Back button — discret deasupra hero */}
      <button
        onClick={onBack}
        data-testid="back-button"
        style={{
          position: 'absolute',
          top: 'calc(env(safe-area-inset-top, 0px) + 12px)',
          left: 14,
          zIndex: 30,
          background: 'rgba(0,0,0,0.35)',
          backdropFilter: 'blur(10px)',
          WebkitBackdropFilter: 'blur(10px)',
          border: '1px solid rgba(255,255,255,0.18)',
          color: '#fff',
          cursor: 'pointer',
          fontSize: 13,
          fontWeight: 500,
          padding: '8px 14px',
          borderRadius: 100,
          fontFamily: theme.fonts.body,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          // Zonă de atingere ≥44px (a11y) fără să umflăm vizual pastila.
          minHeight: 44,
          minWidth: 44,
          gap: 6,
        }}
      >
        <Icon name="arrowLeft" size={15} color="#fff" /> {T(lang, 'back')}
      </button>

      {/* HERO editorial — full-bleed cover/gradient + glass pills */}
      <HeroSection
        restaurant={restaurant}
        theme={theme}
        isDark={isDark}
        accentGradient={accentGradient}
        isOpen={isOpen}
        todayHours={todayHours}
        lang={lang}
        elements={elements}
      />

      {/* Switcher de limbă — vizibil doar dacă meniul chiar e tradus în limbi
          în plus (derivat din conținut). Reutilizează LangSwitcher (același
          stil ca pe meniul QR). */}
      {availableLangs.length > 0 && (
        <div style={{ padding: '14px 20px 0' }}>
          <LangSwitcher
            languages={availableLangs}
            baseLang={baseLang}
            activeLang={menuLang}
            onLangChange={handleMenuLangChange}
            accent={accent}
            PUB={PUB}
            labelStyle={t.label}
            uiLang={lang}
          />
        </div>
      )}

      {/* Pe flipbook nu există carduri de produs → comanda din meniu nu e
          disponibilă; ascundem badge-ul pickup ca să nu promitem un flux mort. */}
      {pickupEnabled && !isFlipbook && (
        <div style={{ padding: '14px 20px 0' }}>
          <div
            style={{
              padding: '6px 12px',
              background: accent + '15',
              border: `1px solid ${accent}33`,
              borderRadius: 100,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              fontSize: 12,
              color: accent,
              fontWeight: 600,
            }}
          >
            <IconBag size={14} color={accent} /> {T(lang, 'pickup_badge')}
          </div>
        </div>
      )}

      {/* Gate D: CTA vizibil DOAR când modulul Rezervări e activat server-side.
          Fallback-ul legacy pe amenity era un flux MORT: fără rând în
          restaurant_modules, create_reservation_public + get_tables_availability
          resping oricum (is_module_enabled → false) — clientul completa formularul
          degeaba. Amenity-ul rămâne doar badge informativ în hero. */}
      {reservationsModuleEnabled === true && (
        <div style={{ padding: '14px 20px 0' }}>
          <button
            data-testid="reserve-cta"
            onClick={() => setShowReservation(true)}
            style={{
              width: '100%',
              padding: '14px 16px',
              background: accent + '12',
              border: `1.5px solid ${accent}44`,
              borderRadius: 14,
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              cursor: 'pointer',
              fontFamily: theme.fonts.body,
              textAlign: 'left',
              color: PUB.text,
            }}
          >
            <IconCalendar size={22} color={accent} />
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: 15, fontWeight: 600, color: PUB.text }}>
                {T(lang, 'reserve_cta')}
              </div>
              <div style={{ fontSize: 12, color: PUB.text2 }}>{T(lang, 'reserve_trust')}</div>
            </div>
            <Icon name="chevronRight" size={18} color={accent} />
          </button>
        </div>
      )}

      {/* BARĂ CATEGORII — componentă comună: sticky, auto-center pe tabul activ,
          underline animat, badge-uri count per categorie, role=tablist (a11y).
          Pe flipbook nu există catalog de produse → fără tab-uri/căutare/filtre. */}
      {!isFlipbook && (
        <CategoryTabs
          items={categoryTabItems}
          activeId={activeCat}
          onSelect={selectCategory}
          accent={accent}
          PUB={PUB}
          theme={theme}
          lang={lang}
        />
      )}

      {/* SEARCH + FILTERS */}
      {!isFlipbook && (
        <div style={{ padding: '14px 20px 6px', display: 'flex', flexDirection: 'column', gap: 10 }}>
          <SearchInput
            value={search}
            onChange={setSearch}
            placeholder={T(lang, 'search_placeholder')}
            theme={theme}
            accent={accent}
            lang={lang}
            PUB={PUB}
          />
          <FilterChipsRow
            activeFilters={activeFilters}
            onToggle={toggleFilter}
            theme={theme}
            PUB={PUB}
            lang={lang}
          />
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
      )}

      {/* SECTIONS + CARDS EDITORIAL */}
      <div
        ref={listRef}
        style={{
          flex: 1,
          padding: '4px 20px 140px',
          display: 'flex',
          flexDirection: 'column',
          gap: 22,
        }}
      >
        {happyHour.length > 0 && (
          <div
            style={{
              padding: '10px 14px',
              background: 'linear-gradient(90deg, #2e7d32, #43a047)',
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
                {r.discount_type === 'percent'
                  ? `-${r.discount_value}%`
                  : `-${fmtPrice(Number(r.discount_value), menuCurrency, lang)}`}
              </span>
            ))}
          </div>
        )}
        {/* Flipbook: DOAR catalogul e înlocuit de viewer — restul paginii
            (hero, CTA rezervări, footer) rămâne identic. */}
        {isFlipbook && (
          <Suspense fallback={null}>
            <FlipbookViewer pages={flipbookPages} theme={theme} PUB={PUB} lang={lang} />
          </Suspense>
        )}
        {!isFlipbook && matched.length > 0 && filtered.length === 0 && (
          // Lotul C8d: filtrul „ascunde” a golit lista — spunem DE CE; golirea
          // căutării/etichetelor (EmptyState) n-ar readuce nimic.
          <div role="status" style={{ textAlign: 'center', padding: '40px 16px', color: PUB.text2, fontSize: 14 }}>
            {T(lang, 'allergen_all_hidden')}
          </div>
        )}
        {!isFlipbook &&
          matched.length === 0 &&
          (allProducts.length === 0 ? (
            // Catalog gol: restaurantul n-a publicat încă niciun produs — mesaj
            // dedicat „revino curând", FĂRĂ buton de golire (nu există filtre
            // care să fi golit lista).
            <MenuCatalogEmpty PUB={PUB} fonts={theme.fonts} lang={lang} />
          ) : (
            // Doar căutarea/filtrele au golit lista → starea „no_results" cu
            // acțiunea de golire a filtrelor.
            <EmptyState
              lang={lang}
              theme={theme}
              PUB={PUB}
              accent={accent}
              onClear={() => {
                setSearch('')
                setActiveFilters(new Set())
                setActiveCat('all')
              }}
            />
          ))}
        {!isFlipbook &&
          filteredByCat.map(({ cat, products }, sectionIdx) => (
          <RevealItem
            key={cat?.id ?? 'flat'}
            // Stagger mic și plafonat — primele secțiuni primesc un delay
            // ușor, restul intră fără întârziere ca să nu animăm un meniu lung.
            delay={Math.min(sectionIdx, 3) * 50}
          >
            <div style={{ display: 'flex', flexDirection: 'column' }}>
              {cat && activeCat === 'all' && (
                <SectionHeader title={cat.name} metaText={cat.meta_text} theme={theme} PUB={PUB} />
              )}
              {effectiveLayout === 'grid' ? (
                // Layout „Galerie foto": grid de 2 coloane cu carduri foto-forward.
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                    gap: 12,
                    padding: '6px 0 4px',
                  }}
                >
                  {products.map((product) => (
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
                        theme={theme}
                        PUB={PUB}
                        canAdd={pickupEnabled || listMode}
                        happyHourPct={happyHourPercentForProduct(product, happyHour)}
                        onOpen={openProduct}
                        onQuickAdd={quickAddProduct}
                        currency={menuCurrency}
                        lang={lang}
                      />
                    </AllergenMark>
                  ))}
                </div>
              ) : effectiveLayout === 'photo' ? (
                // Layout „Foto-first": poze mari full-width cu nume/preț PE poză;
                // produsele fără poză cad pe rând compact (în ProductPhotoCard).
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 14,
                    padding: '6px 0 4px',
                  }}
                >
                  {products.map((product) => (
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
                        theme={theme}
                        PUB={PUB}
                        canAdd={pickupEnabled || listMode}
                        happyHourPct={happyHourPercentForProduct(product, happyHour)}
                        onOpen={openProduct}
                        onQuickAdd={quickAddProduct}
                        currency={menuCurrency}
                        lang={lang}
                      />
                    </AllergenMark>
                  ))}
                </div>
              ) : effectiveLayout === 'minimal' ? (
                // Layout „Minimal": rânduri text fără poză, aer editorial.
                <div style={{ display: 'flex', flexDirection: 'column' }}>
                  {products.map((product) => (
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
                        theme={theme}
                        PUB={PUB}
                        canAdd={pickupEnabled || listMode}
                        happyHourPct={happyHourPercentForProduct(product, happyHour)}
                        onOpen={openProduct}
                        onQuickAdd={quickAddProduct}
                        currency={menuCurrency}
                        lang={lang}
                      />
                    </AllergenMark>
                  ))}
                </div>
              ) : (
                // Layout „Listă" (implicit): poză mică stânga + text.
                <div style={{ display: 'flex', flexDirection: 'column' }}>
                  {products.map((product) => (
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
                        theme={theme}
                        PUB={PUB}
                        // Butonul rapid „+" apare și pentru pickup, și pentru „Lista mea".
                        canAdd={pickupEnabled || listMode}
                        happyHourPct={happyHourPercentForProduct(product, happyHour)}
                        onOpen={openProduct}
                        onQuickAdd={quickAddProduct}
                        currency={menuCurrency}
                        lang={lang}
                      />
                    </AllergenMark>
                  ))}
                </div>
              )}
            </div>
          </RevealItem>
        ))}

        {/* FOOTER brand */}
        <FooterBrand restaurant={restaurant} theme={theme} accent={accent} PUB={PUB} lang={lang} />

        {/* Badge discret „Creat cu Menuvia" (E1) — buclă virală: fiecare meniu
            public e o vitrină. Opt-out prin theme_settings.hide_branding
            (beneficiu Plan 2+, gating-ul de scriere în Setări). Pe domeniile
            de agenție (white-label v1, mig 236) afișează brandingul agenției. */}
        {!resolveHideBranding(restaurant.theme_settings) && (
          <MenuBrandBadge
            utmSource="menu"
            color={PUB.text3}
            fontFamily={theme.fonts.body}
            padding="0 0 28px"
            lang={lang}
          />
        )}
      </div>

      {/* Bară sticky — coș (pickup) sau „Lista mea" (meniu digital). Pentru „Lista
          mea" e PERSISTENTĂ (chiar goală), ca să fie descoperită din prima. Pentru
          pickup apare doar când ai produse. Pe flipbook nu există produse de
          adăugat → bara ar fi un CTA mort, o ascundem. */}
      {!isFlipbook && (listMode || cart.length > 0) && !showCart && (
        <button
          onClick={() => setShowCart(true)}
          // Numele accesibil poartă numărul și totalul (ux-guest-12) — un
          // aria-label fix („Lista mea") înlocuia tot conținutul vizibil.
          aria-label={cartBarLabel(
            lang,
            listMode ? 'my_list' : 'view_cart',
            cartCount,
            fmtPrice(cartTotal, menuCurrency, lang),
          )}
          style={{
            position: 'fixed',
            bottom: 0,
            left: '50%',
            transform: 'translateX(-50%)',
            maxWidth: 480,
            width: '100%',
            padding: '14px 20px',
            // Peste bara de home a iPhone-ului (ux-guest-11).
            paddingBottom: 'calc(14px + env(safe-area-inset-bottom, 0px))',
            background: cart.length > 0 ? accent : PUB.surface,
            color: cart.length > 0 ? readableTextOn(accent, PUB.text) : PUB.text,
            border: cart.length > 0 ? 'none' : `1px solid ${PUB.borderStrong}`,
            cursor: 'pointer',
            fontFamily: theme.fonts.body,
            fontSize: 15,
            fontWeight: 700,
            display: 'flex',
            alignItems: 'center',
            justifyContent: cart.length > 0 ? 'space-between' : 'center',
            gap: 10,
            boxShadow: cart.length > 0 ? `0 -4px 20px ${accent}55` : 'none',
          }}
        >
          {cart.length > 0 ? (
            <>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                <IconBag size={16} color={readableTextOn(accent, PUB.text)} /> {cartCount}{' '}
                {cartCount === 1 ? T(lang, 'item_one') : T(lang, 'item_many')}{' '}
                {listMode ? T(lang, 'in_my_list') : T(lang, 'in_cart')}
              </span>
              <span style={{ fontFamily: theme.fonts.heading }}>{fmtPrice(cartTotal, menuCurrency, lang)} →</span>
            </>
          ) : (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, color: PUB.text2 }}>
              <IconBag size={16} color={PUB.text2} /> {T(lang, 'list_hint')}
            </span>
          )}
        </button>
      )}

      {/* Anunțul adăugării în coș / listă, pentru cititorul de ecran (ux-guest-12). */}
      <div role="status" aria-live="polite" className="visually-hidden">
        {lastAdded && (
          <span key={lastAdded.n}>{Tf(lang, 'pairing_added', { name: lastAdded.name })}</span>
        )}
      </div>

      {/* Product sheet — pe „Lista mea" fișa adaugă în listă, nu în coș. */}
      {activeProduct != null && (
        <Suspense fallback={null}>
          <ProductSheet
            key={editingLine?._key ?? activeProduct.id}
            product={activeProduct}
            accent={accent}
            theme={theme}
            onAdd={
              editingLine
                ? (item) => setCart((prev) => replaceCartLine(prev, editingLine._key, item))
                : addToCart
            }
            currency={menuCurrency}
            happyHourPct={happyHourPercentForProduct(activeProduct, happyHour)}
            lang={lang}
            mode={listMode ? 'list' : 'order'}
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

      {/* „Lista mea" — foaie proprie: „Închide" doar închide, golirea cere
          confirmare, dialog modal real (ux-guest-3). */}
      {showCart && listMode && (
        <MyListSheet
          items={cart}
          total={cartTotal}
          currency={menuCurrency}
          lang={lang}
          accent={accent}
          PUB={PUB}
          fonts={theme.fonts}
          titleStyle={t.sectionTitle}
          errorColor={theme.colors.error}
          onRemove={removeFromCart}
          onClear={clearList}
          lineNote={(item) => (
            <CartLineAllergens
              allergens={menuIndex.get(item.product_id)?.allergens}
              avoid={allergenFilter.filter.avoid}
              lang={lang}
              PUB={PUB}
            />
          )}
          onClose={closeCart}
        />
      )}

      {/* Cart sheet (ridicare) */}
      {pickupCartOpen && (
        <div
          onClick={() => setShowCart(false)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(26,18,8,0.55)',
            display: 'flex',
            alignItems: 'flex-end',
            justifyContent: 'center',
            zIndex: 100,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-label={T(lang, 'order_yours')}
            style={{
              background: PUB.bg,
              borderRadius: '20px 20px 0 0',
              width: '100%',
              maxWidth: 480,
              maxHeight: '85vh',
              display: 'flex',
              flexDirection: 'column',
              outline: 'none',
              position: 'relative',
            }}
          >
            <FocusTrap />
            <div
              style={{
                width: 40,
                height: 4,
                borderRadius: 2,
                background: PUB.borderStrong,
                margin: '10px auto 0',
              }}
            />
            {/* Ieșire VIZIBILĂ care doar închide: cu aria-modal, cititorul de
                ecran nu mai ajunge la fundalul pe care se închidea foaia, iar
                Escape nu există pe telefon — fără X, singura cale de ieșire
                era „Continuă la ridicare" (paritate cu MyListSheet). */}
            <button
              type="button"
              onClick={() => setShowCart(false)}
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
            <div style={{ padding: '20px 22px 14px', flex: 1, overflowY: 'auto' }}>
              <div
                style={{
                  // Titlul sheet-ului = sectionTitle din scală (era hand-typed
                  // și driftuise: -0.01em aici vs -0.015em la titlul de secțiune).
                  ...t.sectionTitle,
                  color: PUB.text,
                  marginBottom: 14,
                  paddingRight: 44,
                }}
              >
                {T(lang, 'order_yours')}
              </div>
              {cart.length === 0 && (
                <div style={{ fontSize: 14, color: PUB.text3, padding: '18px 0', textAlign: 'center', lineHeight: 1.5 }}>
                  {T(lang, 'cart_empty')}
                </div>
              )}
              {cart.map((item) => {
                // „+” blocat la plafonul pe linie și pe linia cu probleme (epuizat /
                // scos / opțiuni schimbate) — n-are sens să crești ce nu se trimite.
                const incBlocked =
                  item.quantity >= MAX_LINE_QTY || cartLineIssue(item, menuIndex, menuLoaded) !== null
                return (
                <div
                  key={item._key}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'flex-start',
                    gap: 12,
                    padding: '12px 0',
                    borderBottom: `1px solid ${PUB.border}`,
                  }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 14, fontWeight: 600, color: PUB.text }}>
                      {item.quantity}× {item.product_name_snapshot}
                    </div>
                    {(() => {
                      const issue = cartLineIssue(item, menuIndex, menuLoaded)
                      if (!issue) return null
                      return (
                        <div style={{ fontSize: 12, fontWeight: 700, color: errorInk, marginTop: 3 }}>
                          {T(
                            lang,
                            issue === 'sold_out'
                              ? 'sold_out'
                              : issue === 'unavailable'
                                ? 'cart_line_unavailable'
                                : 'cart_line_options_changed',
                          )}
                        </div>
                      )
                    })()}
                    {item.selected_modifiers.length > 0 && (
                      <div style={{ fontSize: 11, color: PUB.text3, marginTop: 3 }}>
                        {item.selected_modifiers.map((m) => m.option_name).join(', ')}
                      </div>
                    )}
                    {(item.selected_extras ?? []).length > 0 && (
                      <div style={{ fontSize: 11, color: PUB.text3, marginTop: 3 }}>
                        + {(item.selected_extras ?? []).map((e) => e.name).join(', ')}
                      </div>
                    )}
                    {item.notes && (
                      <div style={{ fontSize: 11, color: PUB.text3, marginTop: 3, fontStyle: 'italic' }}>
                        „{item.notes}"
                      </div>
                    )}
                    <CartLineAllergens
                      allergens={menuIndex.get(item.product_id)?.allergens}
                      avoid={allergenFilter.filter.avoid}
                      lang={lang}
                      PUB={PUB}
                    />
                    {editableLineProduct(item, localizedProductIndex, menuLoaded) && (
                      <button
                        type="button"
                        onClick={() => editCartLine(item)}
                        aria-label={Tf(lang, 'cart_edit_named', { name: item.product_name_snapshot })}
                        style={{
                          background: 'none',
                          border: 'none',
                          padding: '6px 0',
                          minHeight: 32,
                          color: legibleOn(accent, PUB.bg),
                          fontFamily: theme.fonts.body,
                          fontSize: 13,
                          fontWeight: 700,
                          textDecoration: 'underline',
                          textUnderlineOffset: 3,
                          cursor: 'pointer',
                        }}
                      >
                        {T(lang, 'cart_edit_line')}
                      </button>
                    )}
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginTop: 4 }}>
                      <button
                        type="button"
                        onClick={() => updateQty(item._key, -1)}
                        disabled={item.quantity <= 1}
                        aria-label={T(lang, 'qty_dec')}
                        style={{
                          width: 44,
                          height: 44,
                          borderRadius: '50%',
                          border: `1px solid ${PUB.border}`,
                          background: PUB.surface,
                          color: PUB.text,
                          fontSize: 18,
                          cursor: item.quantity <= 1 ? 'not-allowed' : 'pointer',
                          opacity: item.quantity <= 1 ? 0.4 : 1,
                        }}
                      >
                        −
                      </button>
                      <span style={{ minWidth: 24, textAlign: 'center', fontWeight: 700, color: PUB.text }}>
                        {item.quantity}
                      </span>
                      <button
                        type="button"
                        onClick={() => updateQty(item._key, 1)}
                        disabled={incBlocked}
                        aria-label={T(lang, 'qty_inc')}
                        style={{
                          width: 44,
                          height: 44,
                          borderRadius: '50%',
                          border: `1px solid ${PUB.border}`,
                          background: PUB.surface,
                          color: PUB.text,
                          fontSize: 18,
                          cursor: incBlocked ? 'not-allowed' : 'pointer',
                          opacity: incBlocked ? 0.4 : 1,
                        }}
                      >
                        +
                      </button>
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <span
                      style={{
                        fontFamily: theme.fonts.heading,
                        fontSize: 14,
                        fontWeight: 700,
                        color: accent,
                      }}
                    >
                      {fmtPrice(lineTotal(item), menuCurrency, lang)}
                    </span>
                    <button
                      onClick={() => removeFromCart(item._key)}
                      aria-label={T(lang, 'remove')}
                      style={{
                        background: 'transparent',
                        border: 'none',
                        color: PUB.text3,
                        cursor: 'pointer',
                        display: 'inline-flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        minWidth: 44,
                        minHeight: 44,
                      }}
                    >
                      <Icon name="close" size={16} color={PUB.text3} />
                    </button>
                  </div>
                </div>
                )
              })}
            </div>
            <div
              style={{
                // Peste bara de home a iPhone-ului (ux-guest-11).
                padding: '14px 22px calc(22px + env(safe-area-inset-bottom, 0px))',
                borderTop: `1px solid ${PUB.border}`,
                background: PUB.bg,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'baseline',
                  marginBottom: 12,
                }}
              >
                <span style={{ fontSize: 14, color: PUB.text2 }}>{T(lang, 'total')}</span>
                <span
                  style={{
                    fontFamily: theme.fonts.heading,
                    fontSize: 22,
                    fontWeight: 700,
                    color: PUB.text,
                  }}
                >
                  {fmtPrice(cartTotal, menuCurrency, lang)}
                </span>
              </div>
              {cartNoticeKey && (
                <div
                  role="status"
                  style={{ color: errorInk, fontSize: 13, lineHeight: 1.5, textAlign: 'center', marginBottom: 10 }}
                >
                  {T(lang, cartNoticeKey)}
                </div>
              )}
              {!cartBlocked && pricesUpdated && (
                <div
                  role="status"
                  style={{ color: PUB.text2, fontSize: 13, lineHeight: 1.5, textAlign: 'center', marginBottom: 10 }}
                >
                  {T(lang, 'cart_prices_updated')}
                </div>
              )}
              <button
                onClick={() => {
                  setShowCart(false)
                  setShowPickup(true)
                }}
                disabled={cart.length === 0 || cartBlocked}
                style={{
                  width: '100%',
                  padding: '15px',
                  background: accent,
                  // Text pe accent ales pe contrast (a11y-guest-cta-white-on-accent).
                  color: readableTextOn(accent, PUB.text),
                  border: 'none',
                  borderRadius: 12,
                  fontFamily: theme.fonts.body,
                  fontSize: 15,
                  fontWeight: 700,
                  cursor: cart.length === 0 || cartBlocked ? 'not-allowed' : 'pointer',
                  opacity: cart.length === 0 || cartBlocked ? 0.5 : 1,
                  boxShadow: cart.length === 0 || cartBlocked ? 'none' : `0 4px 14px ${accent}55`,
                }}
              >
                {T(lang, 'continue_to_pickup')} →
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Pickup checkout sheet */}
      {showPickup && restaurant.pickup_settings != null && (
        <Suspense fallback={null}>
          <PickupCheckoutSheet
            restaurant={restaurant}
            cart={cart}
            cartTotal={cartTotal}
            theme={theme}
            accent={accent}
            PUB={PUB}
            currency={menuCurrency}
            lang={lang}
            onClose={() => setShowPickup(false)}
            onStaleMenu={() => void refreshMenu()}
            // Coșul nu mai corespunde meniului (marcat după refuz): „Trimite”
            // se blochează până oaspetele îl repară în coș (recenzia O4a).
            blocked={cartBlocked}
            closedCartLinesAt={(at) =>
              cartLinesClosedAt(cart, productCategory, restaurantTz, at).map((l) => l.product_name_snapshot)
            }
            onSuccess={(short_id, pickup_time, total) => {
              setShowPickup(false)
              // Comanda a plecat: coșul salvat nu mai are voie să reînvie la o
              // reîncărcare (cheia de idempotență tocmai s-a rotit — lotul C8a).
              if (pickupCartScope) clearSavedCart(pickupCartScope)
              setCart([])
              // Paritate cu /q: nicio sesiune de editare nu supraviețuiește
              // trimiterii (ar re-adăuga linia deja trimisă la salvare).
              setEditingLine(null)
              setActiveProduct(null)
              setConfirmation({ short_id, pickup_time, total })
            }}
          />
        </Suspense>
      )}

      {/* Reservation sheet */}
      {showReservation && (
        <Suspense fallback={null}>
          <ReservationSheet
            restaurant={restaurant}
            theme={theme}
            accent={accent}
            PUB={PUB}
            lang={lang}
            onClose={() => setShowReservation(false)}
          />
        </Suspense>
      )}

      {/* Confirmation sheet */}
      {confirmation != null && (
        <div
          onClick={() => setConfirmation(null)}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(26,18,8,0.55)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 200,
            padding: 20,
          }}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            aria-labelledby="pickup-confirmation-title"
            style={{
              background: PUB.bg,
              borderRadius: 20,
              padding: '32px 24px',
              maxWidth: 420,
              width: '100%',
              textAlign: 'center',
              outline: 'none',
            }}
          >
            <FocusTrap />
            <div
              style={{
                width: 64,
                height: 64,
                borderRadius: '50%',
                background: accent + '18',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                margin: '0 auto 12px',
              }}
            >
              <Icon name="check" size={32} color={accent} />
            </div>
            <div
              id="pickup-confirmation-title"
              style={{
                fontFamily: theme.fonts.heading,
                fontSize: 24,
                fontWeight: 600,
                color: PUB.text,
                marginBottom: 8,
                letterSpacing: '-0.01em',
              }}
            >
              {T(lang, 'order_placed')}
            </div>
            <div style={{ fontSize: 14, color: PUB.text2, marginBottom: 16, lineHeight: 1.6 }}>
              {T(lang, 'order_sent_pre')} <strong>#{confirmation.short_id}</strong>{' '}
              {T(lang, 'order_sent_post')}
              {confirmation.pickup_time && (
                <>
                  {' '}
                  {T(lang, 'pickup_come_at_pre')}{' '}
                  <strong>
                    {/* Ora în fusul LOCALULUI, nu al telefonului clientului. */}
                    {formatTimeInZone(confirmation.pickup_time, safeTimeZone(restaurant?.timezone))}
                  </strong>{' '}
                  {T(lang, 'pickup_come_at_post')}
                </>
              )}
            </div>
            <div style={{ fontSize: 13, color: PUB.text3, marginBottom: 24 }}>
              {T(lang, 'total_due_pickup')}{' '}
              <strong style={{ color: accent }}>{fmtPrice(confirmation.total, menuCurrency, lang)}</strong>
            </div>
            <button
              onClick={() => setConfirmation(null)}
              style={{
                background: accent,
                color: readableTextOn(accent, PUB.text),
                border: 'none',
                borderRadius: 12,
                padding: '13px 28px',
                fontFamily: theme.fonts.body,
                fontSize: 14,
                fontWeight: 700,
                cursor: 'pointer',
                width: '100%',
              }}
            >
              {T(lang, 'thanks')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════
// REVEAL ITEM — wrapper care apelează useInView intern (hooks NU pot
// rula în .map()) și aplică revealStyle. Sub reduced-motion/headless
// useInView întoarce true din start → conținutul rămâne vizibil.
// ═══════════════════════════════════════════════════════════════
function RevealItem({
  children,
  delay = 0,
  y = 12,
}: {
  children: ReactNode
  delay?: number
  y?: number
}) {
  const [ref, inView] = useInView<HTMLDivElement>()
  return (
    <div ref={ref} style={revealStyle(inView, { delay, y })}>
      {children}
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════
// HERO SECTION — full-bleed cover/gradient + glass pills overlay
//
// Lăsat INTENȚIONAT separat de components/menu/MenuHeader (variant "full"),
// deși pare un candidat de unificare: hero-ul editorial de aici e substanțial
// diferit (nume serif italic clamp(34px,9vw,52px) vs. menuType.hero drept,
// tagline gate-uit prin resolveMenuElements, pastilă de status LOCALIZATĂ
// prin T(lang,…) cu verde propriu #7BE093 vs. „Deschis acum" hardcodat RO +
// #4CAF6E în MenuHeader, pills glass sensibile la isDark). O extragere a
// „sub-bucăților comune" ar fi cerut parametrizarea culorii/textului/limbii
// până la o componentă fără conținut propriu — risc de degradare vizuală și
// de pierdere a i18n-ului, fără câștig real de deduplicare.
// ═══════════════════════════════════════════════════════════════
interface HeroProps {
  restaurant: Restaurant
  theme: MenuTheme
  isDark: boolean
  accentGradient: string
  isOpen: boolean | null
  todayHours: string | null
  lang: string
  elements: MenuElements
}

function HeroSection({
  restaurant,
  theme,
  isDark,
  accentGradient,
  isOpen,
  todayHours,
  lang,
  elements,
}: HeroProps) {
  const hasWifi = restaurant.amenities?.includes('wifi') ?? false
  const hasVegan = restaurant.amenities?.includes('vegan_options') ?? false
  const instagram = restaurant.socials?.instagram
  const tiktok = restaurant.socials?.tiktok
  const facebook = restaurant.socials?.facebook
  const website = restaurant.socials?.website
  // Coperta se afișează doar dacă e activată din setări ȘI există o poză —
  // altfel hero-ul cade pe gradientul de accent (ca fallback-ul fără cover).
  const showCover = elements.cover && restaurant.cover_url != null

  return (
    <div
      data-testid="hero"
      style={{
        position: 'relative',
        height: 'min(56vh, 380px)',
        minHeight: 320,
        marginLeft: 0,
        marginRight: 0,
        borderRadius: '0 0 24px 24px',
        overflow: 'hidden',
        // Coverul e randat ca <img> real dedesubt (LCP) — nu background-image.
        // Fallback fără cover: gradientul de accent.
        background: showCover ? '#0a0a0a' : accentGradient,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'flex-end',
        padding: '0 20px calc(env(safe-area-inset-bottom, 0px) + 24px)',
        paddingTop: 'calc(env(safe-area-inset-top, 0px) + 56px)',
      }}
    >
      {/* Cover ca <img> real (nu background-image): elementul LCP pe /m/:slug.
          `eager` + `fetchpriority=high` (setat pe ref — @types/react 18.2 nu
          are încă prop-ul) → browserul îl prioritizează față de fonturi pe 4G.
          Înălțimea hero-ului e fixă (min(56vh,380px)) → zero CLS. */}
      {showCover && restaurant.cover_url && (
        <img
          ref={(el) => el?.setAttribute('fetchpriority', 'high')}
          src={restaurant.cover_url}
          alt=""
          aria-hidden="true"
          loading="eager"
          decoding="async"
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            objectFit: 'cover',
            objectPosition: 'center',
          }}
        />
      )}

      {/* Scrim întărit — garantează lizibilitatea textului alb peste ORICE
          cover (inclusiv poze deschise care altfel ar spăla albul). Două
          straturi: un wash vertical + o concentrare suplimentară jos. */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          background:
            'linear-gradient(180deg, rgba(0,0,0,0.22) 0%, rgba(0,0,0,0.30) 38%, rgba(0,0,0,0.62) 78%, rgba(0,0,0,0.82) 100%)',
          pointerEvents: 'none',
        }}
      />
      <div
        style={{
          position: 'absolute',
          left: 0,
          right: 0,
          bottom: 0,
          height: '45%',
          background: 'linear-gradient(180deg, rgba(0,0,0,0) 0%, rgba(0,0,0,0.45) 100%)',
          pointerEvents: 'none',
        }}
      />
      <div style={{ position: 'relative', zIndex: 2 }}>
        {elements.status && isOpen !== null && (
          <div
            data-testid="status-pill"
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 7,
              padding: '5px 12px',
              borderRadius: 100,
              background: isOpen ? 'rgba(76,175,110,0.22)' : 'rgba(0,0,0,0.4)',
              backdropFilter: 'blur(10px)',
              WebkitBackdropFilter: 'blur(10px)',
              border: `1px solid ${isOpen ? 'rgba(120,210,150,0.5)' : 'rgba(255,255,255,0.2)'}`,
              color: '#fff',
              fontSize: 10.5,
              fontWeight: 700,
              letterSpacing: '0.08em',
              marginBottom: 14,
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: '50%',
                background: isOpen ? '#7BE093' : '#E58B7E',
                boxShadow: isOpen ? '0 0 8px #7BE093' : 'none',
              }}
            />
            {isOpen ? T(lang, 'open_now') : T(lang, 'closed')}
          </div>
        )}
        <div
          data-testid="hero-name"
          style={{
            fontFamily: theme.fonts.heading,
            fontStyle: 'italic',
            fontSize: 'clamp(34px, 9vw, 52px)',
            fontWeight: 500,
            color: '#fff',
            lineHeight: 1.02,
            letterSpacing: '-0.02em',
            textShadow: '0 1px 2px rgba(0,0,0,0.5), 0 2px 18px rgba(0,0,0,0.45)',
          }}
        >
          {restaurant.name}
        </div>
        {elements.tagline && restaurant.tagline && (
          <div
            style={{
              fontFamily: theme.fonts.heading,
              fontStyle: 'italic',
              fontSize: 14,
              color: 'rgba(255,255,255,0.88)',
              marginTop: 6,
              fontWeight: 400,
              textShadow: '0 1px 8px rgba(0,0,0,0.5)',
            }}
          >
            {restaurant.tagline}
          </div>
        )}
        <div
          style={{
            display: 'flex',
            gap: 7,
            marginTop: 16,
            overflowX: 'auto',
            scrollbarWidth: 'none',
            paddingBottom: 2,
          }}
        >
          {restaurant.address && (
            <InfoPill isDark={isDark}>
              <IconMapPin /> {restaurant.address}
            </InfoPill>
          )}
          {todayHours && (
            <InfoPill isDark={isDark}>
              <IconClock /> {todayHours}
            </InfoPill>
          )}
          {elements.amenities && hasWifi && (
            <InfoPill isDark={isDark}>
              <IconWifi /> WiFi
            </InfoPill>
          )}
          {elements.amenities && hasVegan && (
            <InfoPill isDark={isDark}>
              <IconLeaf /> {T(lang, 'diet_vegan')}
            </InfoPill>
          )}
          {elements.social && instagram && (
            <SocialPill isDark={isDark} href={socialUrl('instagram', instagram)}>
              <IconInstagram /> {'@' + socialHandle(instagram)}
            </SocialPill>
          )}
          {elements.social && tiktok && (
            <SocialPill isDark={isDark} href={socialUrl('tiktok', tiktok)}>
              <IconTikTok /> {'@' + socialHandle(tiktok)}
            </SocialPill>
          )}
          {elements.social && facebook && (
            <SocialPill isDark={isDark} href={socialUrl('facebook', facebook)}>
              <IconFacebook /> Facebook
            </SocialPill>
          )}
          {elements.social && website && (
            <SocialPill isDark={isDark} href={socialUrl('website', website)}>
              <IconGlobe /> {T(lang, 'website')}
            </SocialPill>
          )}
        </div>
      </div>
    </div>
  )
}

// Construiește URL absolut pentru un canal social din handle sau URL brut.
// Dacă valoarea e deja un URL complet, o folosește ca atare.
function socialUrl(
  platform: 'instagram' | 'tiktok' | 'facebook' | 'website',
  value: string,
): string {
  const v = value.trim()
  if (/^https?:\/\//i.test(v)) return v
  const handle = v.replace(/^@/, '')
  switch (platform) {
    case 'instagram':
      return `https://instagram.com/${handle}`
    case 'tiktok':
      return `https://tiktok.com/@${handle}`
    case 'facebook':
      return `https://facebook.com/${handle}`
    case 'website':
      return `https://${handle}`
  }
}

// Extrage handle-ul curat (fără URL, fără @) pentru afișare în text.
function socialHandle(value: string): string {
  const v = value.trim()
  if (/^https?:\/\//i.test(v)) {
    try {
      // URL.pathname elimină query (?...) și hash (#...) automat.
      const pathname = new URL(v).pathname.replace(/\/+$/, '')
      const parts = pathname.split('/').filter(Boolean)
      return (parts[parts.length - 1] ?? '').replace(/^@/, '')
    } catch {
      return v.replace(/^@/, '').replace(/\/+$/, '')
    }
  }
  return v.replace(/^@/, '').replace(/\/+$/, '')
}

// Versiunea clickable a InfoPill: render <a> cu același styling.
function SocialPill({
  children,
  isDark,
  href,
}: {
  children: ReactNode
  isDark: boolean
  href: string
}) {
  return (
    <a
      data-testid="social-pill"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        padding: '6px 12px',
        borderRadius: 100,
        background: isDark ? 'rgba(0,0,0,0.5)' : 'rgba(255,255,255,0.18)',
        backdropFilter: 'blur(12px) saturate(120%)',
        WebkitBackdropFilter: 'blur(12px) saturate(120%)',
        border: `1px solid ${isDark ? 'rgba(255,255,255,0.18)' : 'rgba(255,255,255,0.28)'}`,
        color: '#fff',
        fontSize: 12,
        fontWeight: 500,
        textDecoration: 'none',
      }}
    >
      {children}
    </a>
  )
}

// Pill glass-morphism. `isDark` (theme-side) controlează valoarea de
// fundal: pe teme dark, pill-urile devin mai opace negre ca să rămână
// citibile peste overlay-ul deja întunecat al hero-ului.
function InfoPill({ children, isDark }: { children: ReactNode; isDark: boolean }) {
  return (
    <div
      data-testid="info-pill"
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        padding: '6px 12px',
        borderRadius: 100,
        background: isDark ? 'rgba(0,0,0,0.5)' : 'rgba(255,255,255,0.18)',
        backdropFilter: 'blur(12px) saturate(120%)',
        WebkitBackdropFilter: 'blur(12px) saturate(120%)',
        border: `1px solid ${isDark ? 'rgba(255,255,255,0.18)' : 'rgba(255,255,255,0.28)'}`,
        color: '#fff',
        fontSize: 12,
        fontWeight: 500,
        whiteSpace: 'nowrap',
        flexShrink: 0,
      }}
    >
      {children}
    </div>
  )
}

// Bara de categorii a fost mutată în componenta comună `CategoryTabs`
// (src/components/menu/CategoryTabs.tsx) — sticky, underline animat,
// auto-center, badge-uri count și role=tablist. Vechiul `TabButton` local
// a fost eliminat ca să nu existe două stiluri divergente de tab.

// ═══════════════════════════════════════════════════════════════
// SEARCH INPUT
// ═══════════════════════════════════════════════════════════════
interface SearchInputProps {
  value: string
  onChange: (v: string) => void
  placeholder: string
  theme: MenuTheme
  accent: string
  lang: string
  PUB: {
    bg: string
    surface: string
    text: string
    text2: string
    text3: string
    border: string
    borderStrong: string
  }
}

function SearchInput({ value, onChange, placeholder, theme, PUB, accent, lang }: SearchInputProps) {
  // Focus vizibil controlat pe state (fără :focus în inline styles).
  const [focused, setFocused] = useState(false)
  return (
    <div style={{ position: 'relative' }}>
      <div
        style={{
          position: 'absolute',
          left: 14,
          top: '50%',
          transform: 'translateY(-50%)',
          color: PUB.text3,
          pointerEvents: 'none',
          display: 'flex',
        }}
      >
        <IconSearch size={16} color={PUB.text3} />
      </div>
      <input
        // type='search' + enterKeyHint='search' → tastatură mobilă cu buton
        // „căutare" și clear nativ pe unele browsere.
        type="search"
        enterKeyHint="search"
        value={value}
        data-testid="search-input"
        onChange={(e) => onChange(e.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        placeholder={placeholder}
        style={{
          width: '100%',
          // Padding vertical mărit → înălțime clickabilă > 44px. Dreapta lasă
          // loc pentru butonul „✕" când există text.
          padding: value.length > 0 ? '13px 44px 13px 40px' : '13px 14px 13px 40px',
          background: PUB.surface,
          // Focus vizibil: bordură accent + halo subțire.
          border: `1px solid ${focused ? accent : PUB.border}`,
          borderRadius: 100,
          // 16px previne zoom-ul automat iOS la focus pe input.
          fontSize: 16,
          color: PUB.text,
          fontFamily: theme.fonts.body,
          outline: 'none',
          boxShadow: focused ? `0 0 0 3px ${accent}33` : 'none',
          boxSizing: 'border-box',
        }}
      />
      {value.length > 0 && (
        <button
          type="button"
          onClick={() => onChange('')}
          aria-label={T(lang, 'close')}
          style={{
            position: 'absolute',
            right: 8,
            top: '50%',
            transform: 'translateY(-50%)',
            width: 32,
            height: 32,
            borderRadius: '50%',
            border: 'none',
            background: 'transparent',
            color: PUB.text3,
            cursor: 'pointer',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Icon name="close" size={16} color={PUB.text3} />
        </button>
      )}
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════
// FILTER CHIPS — multi-select dietary tags
// ═══════════════════════════════════════════════════════════════
interface FilterChipsProps {
  activeFilters: Set<string>
  onToggle: (id: string) => void
  theme: MenuTheme
  PUB: {
    bg: string
    surface: string
    text: string
    text2: string
    text3: string
    border: string
    borderStrong: string
  }
  lang: string
}

function FilterChipsRow({ activeFilters, onToggle, theme, PUB, lang }: FilterChipsProps) {
  return (
    <div
      style={{
        display: 'flex',
        gap: 7,
        overflowX: 'auto',
        scrollbarWidth: 'none',
        paddingBottom: 2,
      }}
    >
      {DIETARY_TAGS.map((tag) => {
        const active = activeFilters.has(tag.id)
        return (
          <button
            key={tag.id}
            type="button"
            className="pressable"
            onClick={() => onToggle(tag.id)}
            data-testid={`filter-${tag.id}`}
            style={{
              background: active ? tag.color + '14' : 'transparent',
              border: `1px solid ${active ? tag.color : PUB.border}`,
              color: active ? tag.color : PUB.text2,
              // Padding vertical mărit + minHeight → țintă de atingere confortabilă.
              padding: '9px 12px',
              minHeight: 40,
              borderRadius: 100,
              fontSize: 11.5,
              fontWeight: active ? 600 : 500,
              cursor: 'pointer',
              fontFamily: theme.fonts.body,
              whiteSpace: 'nowrap',
              flexShrink: 0,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 5,
              transition: 'background 160ms ease, border-color 160ms ease, color 160ms ease',
            }}
          >
            <span style={{ fontSize: 12 }}>{tag.emoji}</span>
            {dietaryLabel(lang, tag.id, tag.label)}
          </button>
        )
      })}
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════
// SECTION HEADER — serif left + dotted divider + meta italic right
// ═══════════════════════════════════════════════════════════════
interface SectionHeaderProps {
  title: string
  metaText: string | null
  theme: MenuTheme
  PUB: { text: string; text3: string; border: string }
}

function SectionHeader({ title, metaText, theme, PUB }: SectionHeaderProps) {
  // Titlul de secțiune vine din scala comună (menuType.sectionTitle), nu din
  // valori hand-typed — aceeași ierarhie ca pe header/carduri.
  const t = menuType(theme.fonts)
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'baseline',
        gap: 14,
        margin: '14px 0 6px',
      }}
    >
      <h2
        style={{
          ...t.sectionTitle,
          color: PUB.text,
          margin: 0,
          flexShrink: 0,
        }}
      >
        {title}
      </h2>
      <div
        style={{
          flex: 1,
          height: 1,
          borderBottom: `1px dotted ${PUB.border}`,
          marginBottom: 4,
        }}
      />
      {metaText && (
        <div
          style={{
            fontFamily: theme.fonts.heading,
            fontStyle: 'italic',
            fontSize: 11.5,
            color: PUB.text3,
            fontWeight: 400,
            flexShrink: 0,
          }}
        >
          {metaText}
        </div>
      )}
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════
// EMPTY STATE — afișat când filtered.length === 0
// ═══════════════════════════════════════════════════════════════
interface EmptyProps {
  lang: string
  theme: MenuTheme
  PUB: { text: string; text2: string; border: string }
  accent: string
  onClear: () => void
}

function EmptyState({ lang, theme, PUB, accent, onClear }: EmptyProps) {
  return (
    <div
      style={{
        padding: '40px 20px',
        textAlign: 'center',
        border: `1px dashed ${PUB.border}`,
        borderRadius: 12,
        marginTop: 20,
      }}
    >
      <div
        style={{
          fontFamily: theme.fonts.heading,
          fontStyle: 'italic',
          fontSize: 18,
          color: PUB.text,
          marginBottom: 8,
        }}
      >
        {T(lang, 'no_results')}
      </div>
      <button
        onClick={onClear}
        type="button"
        style={{
          background: 'none',
          border: 'none',
          color: accent,
          fontSize: 13,
          fontWeight: 600,
          cursor: 'pointer',
          fontFamily: theme.fonts.body,
          textDecoration: 'underline',
          marginTop: 4,
        }}
      >
        {T(lang, 'clear_filters')}
      </button>
    </div>
  )
}

// ═══════════════════════════════════════════════════════════════
// FOOTER BRAND — name italic + 3 row info + MENIU BY MENUVIA
// ═══════════════════════════════════════════════════════════════
interface FooterProps {
  restaurant: Restaurant
  theme: MenuTheme
  accent: string
  PUB: { text: string; text2: string; text3: string; border: string }
  lang: string
}

function FooterBrand({ restaurant, theme, accent, PUB, lang }: FooterProps) {
  const instagram = restaurant.socials?.instagram
  const tiktok = restaurant.socials?.tiktok
  const facebook = restaurant.socials?.facebook
  const website = restaurant.socials?.website
  const socialLinkStyle: CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 6,
    justifyContent: 'center',
    color: 'inherit',
    textDecoration: 'none',
  }
  return (
    <div
      data-testid="footer-brand"
      style={{
        marginTop: 60,
        paddingTop: 40,
        paddingBottom: 'calc(env(safe-area-inset-bottom, 0px) + 100px)',
        borderTop: `1px solid ${PUB.border}`,
        textAlign: 'center',
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        gap: 12,
      }}
    >
      <div
        style={{
          fontFamily: theme.fonts.heading,
          fontStyle: 'italic',
          fontSize: 32,
          fontWeight: 500,
          color: PUB.text,
          letterSpacing: '-0.02em',
          lineHeight: 1,
        }}
      >
        {restaurant.name}
      </div>
      {restaurant.tagline && (
        <div
          style={{
            fontFamily: theme.fonts.heading,
            fontStyle: 'italic',
            fontSize: 13,
            color: PUB.text2,
            fontWeight: 400,
          }}
        >
          {restaurant.tagline}
        </div>
      )}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 8,
          marginTop: 8,
          fontSize: 12.5,
          color: PUB.text2,
        }}
      >
        {restaurant.address && (
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              justifyContent: 'center',
            }}
          >
            <IconMapPin size={13} color={accent} /> {restaurant.address}
          </div>
        )}
        {restaurant.hours && (
          <div
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              justifyContent: 'center',
            }}
          >
            <IconClock size={13} color={accent} /> {restaurant.hours}
          </div>
        )}
        {instagram && (
          <a
            href={socialUrl('instagram', instagram)}
            target="_blank"
            rel="noopener noreferrer"
            style={socialLinkStyle}
          >
            <IconInstagram size={13} color={accent} /> {'@' + socialHandle(instagram)}
          </a>
        )}
        {tiktok && (
          <a
            href={socialUrl('tiktok', tiktok)}
            target="_blank"
            rel="noopener noreferrer"
            style={socialLinkStyle}
          >
            <IconTikTok size={13} color={accent} /> {'@' + socialHandle(tiktok)}
          </a>
        )}
        {facebook && (
          <a
            href={socialUrl('facebook', facebook)}
            target="_blank"
            rel="noopener noreferrer"
            style={socialLinkStyle}
          >
            <IconFacebook size={13} color={accent} /> Facebook
          </a>
        )}
        {website && (
          <a
            href={socialUrl('website', website)}
            target="_blank"
            rel="noopener noreferrer"
            style={socialLinkStyle}
          >
            <IconGlobe size={13} color={accent} /> {website.replace(/^https?:\/\//i, '')}
          </a>
        )}
      </div>
      <div
        style={{
          marginTop: 24,
          fontSize: 9.5,
          color: PUB.text3,
          letterSpacing: '0.18em',
          fontWeight: 600,
        }}
      >
        {T(lang, 'menu_by')}
      </div>
    </div>
  )
}
