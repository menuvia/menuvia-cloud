import { useState, useEffect, useMemo, useRef, useId, useCallback, lazy, Suspense } from 'react'
import { useProducts, useCategories } from '../hooks/useData'
import type { Product, Category } from '../hooks/useData'
import { usePlanLimits } from '../hooks/usePlanLimits'
import { useIsMobile } from '../hooks/useIsMobile'
import { supabase } from '../lib/supabase'
import { D, DIETARY_TAGS, ALLERGENS } from '../lib/constants'
import { activeTranslationLangs, nameDraftsDirty, type Translations } from '../lib/i18nMenu'
import { fetchVatRates } from '../lib/vat'
import type { VatRate } from '../lib/vat'
import type { PlanSurface } from '../lib/planSurface'
import {
  fetchIngredients,
  fetchRecipesForProduct,
  setRecipeItem,
  removeRecipeItem,
} from '../lib/stocks'
import type { Ingredient as StocksIngredient, Recipe as StocksRecipe } from '../lib/stocks'
import { QueryError } from './PageLoader'
import { btn, inp, useToast, Toast, Modal, Inp, Sel, Toggle } from './_dashboard/sharedUI'
import { ProductsToolbar } from './_dashboard/ProductsToolbar'
import { ProductOrderModal } from './_dashboard/ProductOrderModal'
import { ProductTranslations } from './_dashboard/ProductTranslations'
import { ExtraTranslations } from './_dashboard/ExtraTranslations'
import { ExtraForm } from './_dashboard/ExtraForm'
import { generateNutrition, generateProductImage } from '../lib/ai'
import { encodeForUpload, encodeSameFormat, mayHaveAlpha } from '../lib/imageEncode'
import { track } from '../lib/analytics'
import { EmptyState } from './ui/EmptyState'
import { Skeleton } from './ui/Skeleton'
import { Button } from './ui/Button'
import { Icon } from './ui/Icon'
import { InlineItemEditor, ReorderButtons, type ItemDraft } from './_dashboard/ItemEditControls'
import {
  EXTRA_NAME_MAX,
  EXTRA_PRICE_RULES,
  acceptRead,
  beginRead,
  createPendingEdits,
  dropPending,
  holdPendingFields,
  itemDraftDirty,
  moveInOrder,
  priceEditText,
  reconcilePending,
  restoreOrder,
  settlePending,
  validateItemEdit,
  type ItemEditError,
} from '../lib/optionEdit'
import { Spinner } from './ui/Spinner'
import { zeroRowsAsDenied } from '../lib/userMessages'
import { soldOutSourceKind, soldOutFormTarget } from '../lib/soldOut'
import { confirm as confirmDialog } from './ui/confirm'
import { fetchProductGroupIds, setProductModifierGroups } from '../lib/modifierLinks'
import { parseDecimalInput, priceInputText } from '../lib/decimal'
import { buildSearchIndex, filterSearchIndex } from '../lib/staffSearch'
import { describeProductError, ingredientUnitLabel } from '../lib/productMessages'
import { describeAiError } from '../lib/translationMessages'
import { useT } from '../i18n/useT'
import { fillNodes } from '../i18n/fillNodes'
import { productsNs } from '../i18n/ns/products'
import { commonNs } from '../i18n/ns/common'
import { translationsNs } from '../i18n/ns/translations'
import { ProductThumb } from './_dashboard/ProductThumb'
import { ProductBulkBar, ProductSelectBox, type BulkAction } from './_dashboard/ProductBulkBar'
import { visibleSelection, toggleAllVisible, type BulkResult } from '../lib/productBulk'
import type productsRo from '../i18n/ns/products/ro'

const ProductsCsvImport = lazy(() => import('./ProductsCsvImport'))
const AiMenuImport = lazy(() => import('./AiMenuImport'))
const AiBulkGenerate = lazy(() => import('./AiBulkGenerate'))

// ── Product Modal ─────────────────────────────────────────────
type ProductSaveOpts = { keepOpen?: boolean; onError?: (message: string) => void }

// Valoarea filtrului „Fără categorie" (nu poate coincide cu un uuid de categorie).
const UNCATEGORIZED = '__uncategorized__'
// Referință stabilă pentru „fără ciornă” (ExtraTranslations compară pe ea).
const NO_DRAFTS: Readonly<Record<string, string>> = Object.freeze({})

// Eroarea de validare a fișei se ține ca DATE (cheia), nu ca text: se
// traduce la randare, deci urmează limba chiar dacă alerta rămâne pe ecran.
type FormErrorKey = 'val_nameRequired' | 'val_priceNegative' | 'val_priceInvalid'
// Etichetele alergenilor / etichetelor dietetice / câmpurilor nutriționale
// vin din `products` (în română EXACT `label`/`desc` din lib/constants).
type AllergenId = (typeof ALLERGENS)[number]['id']
type DietId = (typeof DIETARY_TAGS)[number]['id']
const allergenKey = (id: AllergenId) => `allergen_${id}` as const
const allergenDescKey = (id: AllergenId) => `allergenDesc_${id}` as const
const dietKey = (id: DietId) => `diet_${id}` as const
type ProductsKey = keyof typeof productsRo
// Antetul tabelului (desktop): cheia e și cheia React (înainte, eticheta
// românească).
const COLUMN_KEYS = ['col_product', 'col_category', 'col_price', 'col_status', 'col_actions'] as const satisfies readonly ProductsKey[]
// Insigna „Epuizat · <sursa>” a unui produs epuizat: regula sursei e UNA,
// `soldOutSourceKind` (lib/soldOut); în română textul e EXACT „EPUIZAT · ” +
// `soldOutSourceLabel(true, sursa).toUpperCase()` (testul LV9).
function soldOutBadgeKey(source: Product['sold_out_source']): 'list_soldOutStock' | 'list_soldOutManual' {
  return soldOutSourceKind(true, source) === 'stock' ? 'list_soldOutStock' : 'list_soldOutManual'
}

// Un produs fără categorie e invizibil pentru clienți: meniul public (QR și
// /m/:slug) și comanda ospătarului îl grupează doar sub categorii.
function NotOnMenuBadge() {
  const { t } = useT(productsNs)
  return (
    <span
      title={t('badge_noCategoryTitle')}
      style={{
        color: D.amber,
        background: D.amberA,
        border: `1px solid ${D.amberBorder}`,
        borderRadius: 4,
        padding: '1px 6px',
        fontSize: '0.68rem',
        fontWeight: 600,
        whiteSpace: 'nowrap',
      }}
    >
      {t('badge_noCategory')}
    </span>
  )
}

function ProductModal({
  product,
  categories,
  onSave,
  onCreateCategory,
  onClose,
  restaurantId,
  userId,
  menuLanguages,
  baseLang = 'ro',
  canUseAi,
  canTranslateAi,
  canManageRecipes,
  showVat,
  showExtras,
  onOpenVatRates,
  onServerChange,
  defaultCategoryId = null,
}: {
  product: Product | null
  categories: Category[]
  // Categoria propusă pentru un produs NOU (lotul O1a): un produs fără
  // categorie NU apare în meniul clienților (get_menu_for_restaurant îl
  // grupează doar sub categorii), iar fișa pornea mereu pe „Fără categorie".
  defaultCategoryId?: string | null
  // Întoarce succesul salvării; cu keepOpen (doar la create) modalul rămâne
  // deschis pentru „Salvează și adaugă următorul" — parentul NU face setModal(null).
  // `onError`: unde ajunge mesajul unui eșec — modalul trimite toast-ul LOCAL,
  // din dialogul `aria-modal` (recenzia #336: viewport-ul global e în afara lui,
  // iar dialogul rămâne deschis pe eșec, deci mesajul nu era anunțat).
  onSave: (f: Partial<Product>, opts?: ProductSaveOpts) => boolean | Promise<boolean>
  // Creare categorie inline din select (întoarce id-ul nou sau null pe eșec) —
  // implementată de parent prin useCategories.create, fără apel supabase nou aici.
  onCreateCategory: (name: string, onError?: (message: string) => void) => Promise<string | null>
  onClose: () => void
  restaurantId: string
  userId: string
  /** Limbile de TRADUCERE (active, fără originalul). */
  menuLanguages: string[]
  baseLang?: string
  // Vezi ProductsTab: imaginea și nutriția AI doar cu `canUseAi` (agentul n-are
  // aceste funcții în ai-proxy), rețetele doar cu `canManageRecipes`.
  canUseAi: boolean
  // „✨ Tradu automat” (lotul O6c): traducerea e munca de MENIU din ai-proxy
  // (`canUseAiMenu`), pe care o are și partenerul cu acces acordat.
  canTranslateAi: boolean
  canManageRecipes: boolean
  // Ce vede planul (planSurface, lotul P): cota TVA doar pe planul cu bon,
  // Extras & Pereche doar pe planul cu comenzi. Fără ele câmpurile nu se arată
  // și datele lor nici nu se cer.
  showVat: boolean
  showExtras: boolean
  // Deschide Setări → Comenzi & plăți (cotele TVA) când cotele lipsesc sau
  // n-au putut fi citite; partenerul n-are Setările, deci n-o primește.
  onOpenVatRates?: () => void
  // O scriere făcută de server din fișă (imaginea AI, rețeta → „Epuizat”):
  // lista se reîmprospătează, altfel arăta starea veche (MENU-05).
  onServerChange?: () => void
}) {
  const { t, tp } = useT(productsNs)
  const tc = useT(commonNs)
  // Refuzurile AI (imagine, valori nutriționale) au aceleași texte ca în
  // secțiunea Traduceri a fișei; namespace-ul e cerut deja SUS în tab.
  const trTr = useT(translationsNs)
  const isMobile = useIsMobile()
  // Scroll-lock-ul e gestionat acum de <Modal> (sharedUI) — nu-l mai dublăm aici.
  const [uploading, setUploading] = useState(false)
  // Anti dublu-submit: al doilea click pe conexiune lentă crea produs duplicat.
  const [saving, setSaving] = useState(false)
  const [imgPreview, setImgPreview] = useState<string | null>(product?.image_url || null)
  // Toast local pentru erori din modal (extras/pereche/rețetă/imagine) — înainte
  // erau înghițite silențios (doar console.error), owner-ul nu afla că salvarea a picat.
  // `local`: mesajele rămân în arborele dialogului `aria-modal` (recenzia #336) —
  // viewport-ul global e în afara lui, iar VoiceOver ignoră ce e în afara modalului.
  const { toasts: pmToasts, toast: pmToast } = useToast({ local: true })
  // Eroarea de validare stă INLINE, lângă butoane, cu role="alert": persistă până
  // la următoarea încercare sau editare (un toast dispare în 3 s, înainte ca
  // omul să afle ce câmp e greșit).
  const [formError, setFormError] = useState<FormErrorKey | null>(null)
  // Câmpul vinovat: `aria-invalid` + `aria-describedby` (id stabil din useId,
  // pe alertă) stau DOAR pe el — fiecare stare invalidă e legată de propria eroare.
  const [formErrorField, setFormErrorField] = useState<'name' | 'price' | null>(null)
  const formErrorId = useId()
  const reportError = (message: string) => pmToast(message, 'error')
  // Focus pe Nume după „Salvează și adaugă următorul" — Inp nu forwardează ref,
  // deci țintim input-ul prin containerul câmpului (audit aug 2026: 30 de
  // produse = 30 de cicluri complete de modal; burst-ul de adăugare repară asta).
  const nameWrapRef = useRef<HTMLDivElement>(null)
  // „➕ Categorie nouă…" inline în select (audit aug 2026): fără ea, owner-ul
  // fără categorii ieșea din modal ca să creeze una și adesea nu se mai întorcea.
  const [newCatOpen, setNewCatOpen] = useState(false)
  const [newCatName, setNewCatName] = useState('')
  const [newCatBusy, setNewCatBusy] = useState(false)

  async function handleImageUpload(file: File) {
    if (!file || uploading) return
    // Validare client tip + dimensiune înainte de decode/resize pe canvas (eroare prietenoasă).
    if (!file.type.startsWith('image/')) {
      pmToast(t('img_notImage'), 'error')
      return
    }
    if (file.size > 10 * 1024 * 1024) {
      pmToast(t('img_tooLarge'), 'error')
      return
    }
    setUploading(true)
    try {
      // Client-side resize
      const canvas = document.createElement('canvas')
      const ctx2d = canvas.getContext('2d')!
      const img = new Image()
      const url = URL.createObjectURL(file)
      await new Promise<void>((res, rej) => {
        img.onload = () => res()
        img.onerror = () => rej()
        img.src = url
      })
      const maxW = 1200
      const scale = img.width > maxW ? maxW / img.width : 1
      canvas.width = img.width * scale
      canvas.height = img.height * scale
      ctx2d.drawImage(img, 0, 0, canvas.width, canvas.height)
      URL.revokeObjectURL(url)
      // WebP unde browserul îl codează, JPEG pe Safari (iPhone) — extensia și
      // Content-Type-ul vin din ce a codat EFECTIV browserul (lib/imageEncode).
      const original = await encodeForUpload(canvas, {
        quality: 0.85,
        alpha: mayHaveAlpha(file.type),
      })
      // OPT-6: al DOILEA blob de ~320px pentru thumbnail-uri — cardurile de
      // listă (88px) și coșul (52px) descărcau originalul de 1200px
      // (~150-400KB) pentru fiecare poză; thumb-ul e ~20KB. Convenție de nume
      // {uuid}_t.{ext} lângă original, în ACELAȘI format (thumbUrlFor din
      // lib/images derivă URL-ul; fallback onError la original acoperă toate
      // imaginile vechi — fără migrație DB, fără coloană nouă).
      const thumbW = 320
      const tScale = canvas.width > thumbW ? thumbW / canvas.width : 1
      const tCanvas = document.createElement('canvas')
      tCanvas.width = Math.round(canvas.width * tScale)
      tCanvas.height = Math.round(canvas.height * tScale)
      tCanvas.getContext('2d')!.drawImage(canvas, 0, 0, tCanvas.width, tCanvas.height)
      const thumb = await encodeSameFormat(tCanvas, original, 0.8)
      const baseName = crypto.randomUUID()
      const path = userId + '/' + restaurantId + '/' + baseName + '.' + original.ext
      const thumbPath = userId + '/' + restaurantId + '/' + baseName + '_t.' + original.ext
      const { error } = await supabase.storage
        .from('product-images')
        .upload(path, original.blob, { contentType: original.contentType })
      if (error) throw error
      // Thumb-ul e best-effort: dacă codarea sau upload-ul lui pică, cardurile
      // cad oricum pe original prin fallback-ul onError — nu blocăm produsul.
      if (thumb) {
        const { error: thumbErr } = await supabase.storage
          .from('product-images')
          .upload(thumbPath, thumb.blob, { contentType: thumb.contentType })
        if (thumbErr) console.warn('Thumb upload failed (fallback pe original):', thumbErr.message)
      }
      const {
        data: { publicUrl },
      } = supabase.storage.from('product-images').getPublicUrl(path)
      setImgPreview(publicUrl)
      // Upload manual = imagine reală a owner-ului → scoatem marcajul „AI".
      setForm((f) => ({
        ...f,
        image_url: publicUrl,
        ai_generated_fields: (f.ai_generated_fields ?? []).filter((x) => x !== 'image_url'),
      }))
    } catch (e) {
      console.error('Upload failed', e)
      pmToast(describeProductError(e, { t }, tc, t('img_uploadFailed')), 'error')
    }
    setUploading(false)
  }

  function removeImage() {
    setImgPreview(null)
    // La ștergere manuală, scoatem și marcajul „generat de AI" pentru imagine.
    setForm((f) => ({
      ...f,
      image_url: null,
      ai_generated_fields: (f.ai_generated_fields ?? []).filter((x) => x !== 'image_url'),
    }))
  }

  const [form, setForm] = useState<Partial<Product>>(
    product || {
      name: '',
      price: 0,
      category_id: defaultCategoryId,
      emoji: '🍽️',
      is_active: true,
      is_draft: false,
      is_daily_special: false,
      is_sold_out: false,
      allergens: [],
      dietary_tags: [],
      prep_time_minutes: null,
      portion_size: null,
      vat_group: 1,
      calories: null,
      protein_g: null,
      carbs_g: null,
      fat_g: null,
      ai_generated_fields: [],
    },
  )
  // Instantaneul fișei la deschidere: ieșirea spre cotele TVA închide fișa, deci
  // cu modificări cere confirmare (recenzia #335).
  // Se reface după „Salvează și adaugă următorul”: fișa nouă pornește curată
  // (recenzie CodeRabbit pe #335).
  const [initialFormJson, setInitialFormJson] = useState(() => JSON.stringify(form))
  // Textul câmpului de preț, separat de număr (MENU-07): „12.” și „12,5” rămân
  // pe ecran cât omul tastează; numărul intră în formular doar când e valid.
  const [priceText, setPriceText] = useState(() => priceInputText(form.price))
  // Închiderea prin fundal / Escape / ✕ cu modificări nesalvate întreabă întâi
  // (MENU-06: un tap pe margine pierdea toată fișa).
  async function confirmDiscard(): Promise<boolean> {
    // Și traducerile extra-urilor tastate dar nesalvate (lotul O6c): ele se
    // salvează separat, pe loc, deci „Salvează” al fișei nu le-ar duce nicăieri.
    // Și editarea pe loc a unui extra, nesalvată (lotul C4c, aceeași clasă).
    if (JSON.stringify(form) === initialFormJson && !extraTrDirty && !extraEditDirty) return true
    return confirmDialog({
      title: t('discard_title'),
      description: t('discard_desc'),
      confirmLabel: t('discard_confirm'),
      cancelLabel: t('discard_stay'),
      destructive: true,
    })
  }
  async function openVatRatesFromForm() {
    if (!onOpenVatRates) return
    if (JSON.stringify(form) !== initialFormJson || extraTrDirty || extraEditDirty) {
      const ok = await confirmDialog({
        title: t('vatExit_title'),
        description: t('discard_desc'),
        confirmLabel: t('vatExit_confirm'),
        cancelLabel: t('discard_stay'),
        destructive: true,
      })
      if (!ok) return
    }
    onOpenVatRates()
  }

  // ── AI: generare imagine + nutriție ──────────────────────────
  // Câmpurile generate de AI sunt marcate în form.ai_generated_fields și
  // afișează badge „verifică"; editarea manuală a unui câmp îl scoate din listă.
  const aiFields = form.ai_generated_fields ?? []
  const isAiField = (f: string) => aiFields.includes(f)
  const clearAiFlag = (f: string) =>
    setForm((prev) => ({
      ...prev,
      ai_generated_fields: (prev.ai_generated_fields ?? []).filter((x) => x !== f),
    }))
  const markAiFields = (fields: string[]) =>
    setForm((prev) => ({
      ...prev,
      ai_generated_fields: Array.from(new Set([...(prev.ai_generated_fields ?? []), ...fields])),
    }))
  const [aiNutriBusy, setAiNutriBusy] = useState(false)
  const [aiImgBusy, setAiImgBusy] = useState(false)
  // Alergenii sugerați de AI NU se aplică automat (răspundere legală EU 1169/2011)
  // — rămân sugestii pe care owner-ul le confirmă manual prin click.
  const [aiAllergenSuggestions, setAiAllergenSuggestions] = useState<string[]>([])

  async function handleGenerateNutrition() {
    if (!form.name?.trim()) {
      pmToast(t('ai_nameFirst'), 'error')
      return
    }
    setAiNutriBusy(true)
    try {
      const catName = categories.find((c) => c.id === form.category_id)?.name ?? null
      const n = await generateNutrition({
        restaurant_id: restaurantId,
        name: form.name.trim(),
        description: form.description ?? null,
        category: catName,
      })
      setForm((prev) => ({
        ...prev,
        calories: n.calories,
        protein_g: n.protein_g,
        carbs_g: n.carbs_g,
        fat_g: n.fat_g,
        // Tag-urile dietetice (vegan etc.) sunt comerciale, nu safety-critical → le sugerăm direct.
        dietary_tags: Array.from(new Set([...(prev.dietary_tags ?? []), ...n.dietary_tags])),
      }))
      const marked = ['calories', 'protein_g', 'carbs_g', 'fat_g']
      if (n.dietary_tags.length) marked.push('dietary_tags')
      markAiFields(marked)
      // Alergenii: DOAR sugestii de confirmat manual (nu se publică fără click explicit).
      setAiAllergenSuggestions(n.allergens)
      pmToast(t('ai_nutriDone'), 'success')
    } catch (e) {
      pmToast(describeAiError(e, trTr, tc, t('ai_nutriFailed')), 'error')
    } finally {
      setAiNutriBusy(false)
    }
  }

  async function handleGenerateImage() {
    if (!product?.id) {
      pmToast(t('ai_imgSaveFirst'), 'error')
      return
    }
    setAiImgBusy(true)
    try {
      const catName = categories.find((c) => c.id === form.category_id)?.name ?? null
      const { image_url } = await generateProductImage({
        restaurant_id: restaurantId,
        product_id: product.id,
        name: (form.name ?? product.name ?? '').trim(),
        description: form.description ?? null,
        category: catName,
      })
      setImgPreview(image_url)
      setForm((prev) => ({ ...prev, image_url }))
      markAiFields(['image_url'])
      // Serverul a salvat DEJA imaginea pe produs (ai-generate-image): lista se
      // reîmprospătează, iar mesajul spune că e publicată (MENU-05).
      onServerChange?.()
      pmToast(t('ai_imgDone'), 'success')
    } catch (e) {
      pmToast(describeAiError(e, trTr, tc, t('ai_imgFailed')), 'error')
    } finally {
      setAiImgBusy(false)
    }
  }
  const [showOptional, setShowOptional] = useState(false)
  const [vatRates, setVatRates] = useState<VatRate[]>([])
  // Starea citirii cotelor (lotul R2): înainte o eroare sau o listă GOALĂ lăsau
  // „Se încarcă cotele TVA..." pe ecran la nesfârșit, fără nicio ieșire.
  const [vatLoad, setVatLoad] = useState<'loading' | 'error' | 'ready'>('loading')
  const [vatReload, setVatReload] = useState(0)
  useEffect(() => {
    if (!showVat) return
    let cancelled = false
    setVatLoad('loading')
    void fetchVatRates(restaurantId)
      .then((rates) => {
        if (cancelled) return
        setVatRates(rates)
        setVatLoad('ready')
      })
      .catch((err) => {
        console.error('VAT rates load:', err)
        if (!cancelled) setVatLoad('error')
      })
    return () => {
      cancelled = true
    }
  }, [restaurantId, showVat, vatReload])
  const [showUpsell, setShowUpsell] = useState(false)
  const [extras, setExtras] = useState<
    Array<{
      id: string
      name: string
      price: number
      emoji: string | null
      display_order: number
      is_available: boolean
      // Lotul O6c (mig 321): traducerile numelui, editate pe loc în fișă.
      translations: Translations | null
    }>
  >([])
  // Ciornele traducerilor extra-urilor, pe extra și pe limbă. Stau AICI, nu în
  // ExtraTranslations: secțiunea „Extras & Pereche” se demontează când e
  // strânsă, iar o ciornă ținută în componentă se pierdea tăcut, odată cu
  // semnalul „nesalvat” (recenzia O6c).
  const [extraTrDrafts, setExtraTrDrafts] = useState<
    Readonly<Record<string, Readonly<Record<string, string>>>>
  >({})
  const updateExtraTrDrafts = useCallback(
    (
      id: string,
      update: (prev: Readonly<Record<string, string>>) => Readonly<Record<string, string>>,
    ) => {
      setExtraTrDrafts((all) => {
        const prev = all[id] ?? NO_DRAFTS
        const next = update(prev)
        if (next === prev) return all
        const out = { ...all }
        if (Object.keys(next).length === 0) delete out[id]
        else out[id] = next
        return out
      })
    },
    [],
  )
  // Doar ciornele extra-urilor încă în listă, și doar cele care diferă de ce e
  // salvat (un extra șters își ia ciorna cu el).
  const extraTrDirty = extras.some((e) => nameDraftsDirty(extraTrDrafts[e.id], e.translations))
  const [pairings, setPairings] = useState<
    Array<{ id: string; paired_product_id: string; display_order: number }>
  >([])
  const [allProducts, setAllProducts] = useState<
    Array<{ id: string; name: string; emoji: string; price: number }>
  >([])
  const [upsellLoading, setUpsellLoading] = useState(false)
  // Lista de produse a venit ÎNTREAGĂ (fără eroare, sub plafonul de 1000 al
  // PostgREST). Doar atunci o pereche fără produs în listă e chiar „scoasă din
  // meniu”: altfel o citire picată ar fi marcat toate perechile reale așa, iar
  // „Scoate” le-ar fi șters (recenzia O5a).
  const [allProductsComplete, setAllProductsComplete] = useState(false)

  // Load extras + pairings when editing existing product
  useEffect(() => {
    if (!product?.id || !showExtras) {
      return
    }
    setUpsellLoading(true)
    void (async () => {
      const [extrasRes, pairingsRes, prodsRes] = await Promise.all([
        // `*` (precedentul O6b): pe o bază fără mig 321 citirea merge și fără
        // coloana `translations`.
        supabase
          .from('product_extras')
          .select('*')
          .eq('product_id', product.id)
          .order('display_order'),
        supabase
          .from('product_pairings')
          .select('id,paired_product_id,display_order')
          .eq('product_id', product.id)
          .order('display_order'),
        supabase
          .from('products')
          .select('id,name,emoji,price')
          .eq('restaurant_id', restaurantId)
          .eq('is_active', true)
          .neq('id', product.id)
          .order('name'),
      ])
      if (!extrasRes.error && extrasRes.data)
        setExtras(
          extrasRes.data.map((e) => ({
            ...e,
            price: Number(e.price),
            translations: (e.translations as Translations | null | undefined) ?? null,
          })),
        )
      if (!pairingsRes.error && pairingsRes.data) setPairings(pairingsRes.data)
      if (!prodsRes.error && prodsRes.data) {
        setAllProducts(prodsRes.data.map((p) => ({ ...p, price: Number(p.price) })))
        setAllProductsComplete(prodsRes.data.length < 1000)
      } else {
        setAllProductsComplete(false)
      }
      setUpsellLoading(false)
    })()
  }, [product?.id, restaurantId, showExtras])

  async function addExtra(name: string, price: number, emoji: string) {
    if (!product?.id || name.length === 0) return
    const newOrder = extras.length === 0 ? 0 : Math.max(...extras.map((e) => e.display_order)) + 1
    const { data, error } = await supabase
      .from('product_extras')
      .insert({
        product_id: product.id,
        name: name.trim(),
        price,
        emoji: emoji.length > 0 ? emoji : null,
        display_order: newOrder,
        is_available: true,
      })
      .select()
      .single()
    if (!error && data)
      setExtras((prev) => [
        ...prev,
        {
          ...data,
          price: Number(data.price),
          translations: (data.translations as Translations | null | undefined) ?? null,
        },
      ])
    else if (error) pmToast(describeProductError(error, { t }, tc, t('err_extraAdd')), 'error')
  }

  async function removeExtra(id: string) {
    // 0 rânduri șterse (refuz RLS, fără eroare) = refuz de drepturi, nu succes.
    const error = zeroRowsAsDenied(
      await supabase.from('product_extras').delete().eq('id', id).select('id'),
    )
    if (!error) setExtras((prev) => prev.filter((e) => e.id !== id))
    else pmToast(describeProductError(error, { t }, tc, t('err_extraDelete')), 'error')
  }

  // ── Lotul C4c: editarea pe loc, disponibilitatea și ordinea extra-urilor ──
  // Înainte un extra se putea doar adăuga și șterge: un preț greșit cerea
  // ștergerea (cu traducerile lui) și re-crearea la coadă, un extra terminat
  // nu se putea ascunde (`is_available`, filtrat de meniul oaspetelui, nu avea
  // niciun comutator), iar ordinea din meniu era cea a creării.
  type ExtraRow = (typeof extras)[number]
  const [editingExtra, setEditingExtra] = useState<string | null>(null)
  // Ciorna editorului deschis stă AICI, nu în InlineItemEditor: secțiunea
  // „Extras & Pereche” se demontează când e strânsă, iar „Salvează”/✕ ale fișei
  // trebuie să știe de ea (recenzia C4c — aceeași clasă ca ciornele O6c).
  const [extraEditDraft, setExtraEditDraft] = useState<{ id: string; draft: ItemDraft } | null>(null)
  // Doar editorul DESCHIS, pe un extra încă în listă, cu valori diferite de rând.
  const extraEditDirty = (() => {
    if (extraEditDraft == null || editingExtra !== extraEditDraft.id) return false
    const row = extras.find((x) => x.id === extraEditDraft.id)
    return row != null && itemDraftDirty(extraEditDraft.draft, extraSavedDraft(row), EXTRA_PRICE_RULES.emptyIsZero)
  })()
  const [extraEditError, setExtraEditError] = useState<{ id: string; error: ItemEditError } | null>(null)
  const [extrasReordering, setExtrasReordering] = useState(false)
  const [extraPending, setExtraPending] = useState<ReadonlySet<string>>(new Set())
  // Gărzile reale contra dublului click (starea dezactivează butoanele abia la
  // randarea următoare): obiecte MUTABILE, stabile pe viața componentei.
  const [extraGuard] = useState(() => ({ reordering: false, pending: new Set<string>() }))
  // Câmpurile salvate optimist și încă în aer (preț, nume, disponibilitate): o
  // recitire le suprapune peste rândurile întoarse (recenzia CodeRabbit pe #421).
  const [extraPendingEdits] = useState(() => createPendingEdits<ExtraRow>())

  function extraSavedDraft(e: ExtraRow): ItemDraft {
    return { name: e.name, price: priceEditText(e.price, false), emoji: e.emoji ?? '' }
  }
  async function openExtraEditor(e: ExtraRow) {
    // Alt extra cu o ciornă nesalvată deschisă: întrebăm înainte s-o pierdem
    // (recenzia CodeRabbit pe #421). Fără modificări, comutarea e imediată.
    if (extraEditDirty && extraEditDraft?.id !== e.id) {
      const ok = await confirmDialog({
        title: t('extraEdit_title'),
        description: t('extraSwitch_desc'),
        confirmLabel: t('extraSwitch_confirm'),
        cancelLabel: t('extraSwitch_stay'),
      })
      if (!ok) return
    }
    setExtraEditError(null)
    setEditingExtra(e.id)
    setExtraEditDraft({ id: e.id, draft: extraSavedDraft(e) })
  }
  function closeExtraEditor() {
    setEditingExtra(null)
    setExtraEditError(null)
    setExtraEditDraft(null)
  }

  function patchExtra(id: string, patch: Partial<ExtraRow>) {
    setExtras((prev) => prev.map((x) => (x.id === id ? { ...x, ...patch } : x)))
  }
  function setExtraBusy(id: string, busy: boolean) {
    if (busy) extraGuard.pending.add(id)
    else extraGuard.pending.delete(id)
    setExtraPending(new Set(extraGuard.pending))
  }

  async function reloadExtras() {
    if (!product?.id) return
    // Bonul ÎNAINTEA cererii: o salvare reușită cât recitirea e în aer rămâne
    // suprapusă peste ea (recitirea a putut întoarce rândul vechi).
    const ticket = beginRead(extraPendingEdits)
    const res = await supabase.from('product_extras').select('*').eq('product_id', product.id).order('display_order')
    if (!res.error && res.data && acceptRead(extraPendingEdits, ticket))
      setExtras(
        reconcilePending(
          // `price` vine ca numeric din PostgREST: aceeași normalizare ca la încărcare.
          res.data.map((e: ExtraRow) => ({
            ...e,
            price: Number(e.price),
            translations: e.translations ?? null,
          })),
          extraPendingEdits,
        ),
      )
  }

  async function saveExtra(e: ExtraRow, draft: ItemDraft) {
    const v = validateItemEdit(draft, EXTRA_PRICE_RULES, EXTRA_NAME_MAX)
    if (!v.ok) {
      setExtraEditError({ id: e.id, error: v.error })
      return
    }
    closeExtraEditor()
    const emoji = draft.emoji.trim().length > 0 ? draft.emoji.trim() : null
    if (v.name === e.name && v.price === e.price && emoji === e.emoji) return
    if (extraGuard.pending.has(e.id)) return
    setExtraBusy(e.id, true)
    // Optimist: rândul arată imediat valorile noi; la refuz revin cele vechi.
    patchExtra(e.id, { name: v.name, price: v.price, emoji })
    const hold = holdPendingFields(extraPendingEdits, e.id, { name: v.name, price: v.price, emoji })
    const error = zeroRowsAsDenied(
      await supabase
        .from('product_extras')
        .update({ name: v.name, price: v.price, emoji })
        .eq('id', e.id)
        .select('id'),
    )
    // Reușita ține câmpurile suprapuse până la o recitire pornită DUPĂ ea.
    if (error) dropPending(extraPendingEdits, 'fields', [e.id], hold)
    else settlePending(extraPendingEdits, 'fields', [e.id], hold)
    setExtraBusy(e.id, false)
    if (error) {
      patchExtra(e.id, { name: e.name, price: e.price, emoji: e.emoji })
      pmToast(describeProductError(error, { t }, tc, t('err_extraSave')), 'error')
    }
  }

  async function toggleExtra(e: ExtraRow) {
    if (extraGuard.pending.has(e.id)) return
    setExtraBusy(e.id, true)
    patchExtra(e.id, { is_available: !e.is_available })
    const hold = holdPendingFields(extraPendingEdits, e.id, { is_available: !e.is_available })
    const error = zeroRowsAsDenied(
      await supabase
        .from('product_extras')
        .update({ is_available: !e.is_available })
        .eq('id', e.id)
        .select('id'),
    )
    // Reușita ține câmpurile suprapuse până la o recitire pornită DUPĂ ea.
    if (error) dropPending(extraPendingEdits, 'fields', [e.id], hold)
    else settlePending(extraPendingEdits, 'fields', [e.id], hold)
    setExtraBusy(e.id, false)
    if (error) {
      patchExtra(e.id, { is_available: e.is_available })
      pmToast(describeProductError(error, { t }, tc, t('err_extraSave')), 'error')
    }
  }

  async function moveExtra(id: string, dir: -1 | 1) {
    if (extraGuard.reordering) return
    const moved = moveInOrder(extras, id, dir)
    if (!moved) return
    const prev = extras
    extraGuard.reordering = true
    setExtrasReordering(true)
    setExtras(moved.items)
    let failure: { message: string; code: string } | null = null
    // Pe rând: la primul refuz ne oprim.
    for (const u of moved.updates) {
      failure = zeroRowsAsDenied(
        await supabase
          .from('product_extras')
          .update({ display_order: u.display_order })
          .eq('id', u.id)
          .select('id'),
      )
      if (failure) break
    }
    if (failure) {
      // Doar ORDINEA revine: un preț sau o disponibilitate schimbate în timpul
      // reordonării rămân (un `setExtras(prev)` brut le ștergea de pe ecran).
      setExtras((cur) => restoreOrder(cur, prev))
      pmToast(describeProductError(failure, { t }, tc, t('err_extraReorder')), 'error')
      // O parte din poziții poate fi deja scrisă: lista se aliniază cu serverul.
      await reloadExtras()
    }
    extraGuard.reordering = false
    setExtrasReordering(false)
  }

  // ── Grupurile de opțiuni ale produsului (lotul O1b, MENU-02) ─────────
  // Meniul oaspetelui și fișa ospătarului arată opțiunile DOAR din legăturile
  // produs ↔ grup; înainte nimic nu le scria, deci grupurile din Meniu →
  // Opțiuni n-ajungeau la niciun produs. Salvarea e imediată (ca extra-urile),
  // atomică (mig 319), iar ordinea din fișă e ordinea grupurilor din Opțiuni.
  const [optGroups, setOptGroups] = useState<{ id: string; name: string; is_required: boolean }[]>([])
  const [linkedGroupIds, setLinkedGroupIds] = useState<string[]>([])
  const [optLoad, setOptLoad] = useState<'loading' | 'ready' | 'error'>('loading')
  const [optSaving, setOptSaving] = useState(false)
  useEffect(() => {
    if (!product?.id || !showExtras) return
    let cancelled = false
    setOptLoad('loading')
    void (async () => {
      try {
        const [groupsRes, linked] = await Promise.all([
          supabase
            .from('modifier_groups')
            .select('id,name,is_required,display_order')
            .eq('restaurant_id', restaurantId)
            .order('display_order'),
          fetchProductGroupIds(product.id),
        ])
        if (cancelled) return
        if (groupsRes.error) {
          setOptLoad('error')
          return
        }
        setOptGroups((groupsRes.data ?? []) as { id: string; name: string; is_required: boolean }[])
        setLinkedGroupIds(linked)
        setOptLoad('ready')
      } catch {
        if (!cancelled) setOptLoad('error')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [product?.id, restaurantId, showExtras])

  async function toggleProductGroup(groupId: string) {
    if (!product?.id || optSaving) return
    const prev = linkedGroupIds
    const chosen = new Set(prev)
    if (chosen.has(groupId)) chosen.delete(groupId)
    else chosen.add(groupId)
    const next = optGroups.filter((g) => chosen.has(g.id)).map((g) => g.id)
    setLinkedGroupIds(next)
    setOptSaving(true)
    try {
      await setProductModifierGroups(product.id, next)
    } catch (e) {
      setLinkedGroupIds(prev)
      pmToast(describeProductError(e, { t }, tc, t('err_groupsSave')), 'error')
    } finally {
      setOptSaving(false)
    }
  }

  // ── Recipe state (gestiune ingredients) ─────────
  const [showRecipe, setShowRecipe] = useState(false)
  const [recipeRows, setRecipeRows] = useState<StocksRecipe[]>([])
  const [allIngredients, setAllIngredients] = useState<StocksIngredient[]>([])
  const [recipeLoading, setRecipeLoading] = useState(false)

  useEffect(() => {
    // Secțiunea Rețetă e colapsată implicit (showRecipe=false) și datele ei
    // (recipeRows/allIngredients) se folosesc DOAR în blocul expandat — nu și în
    // antet (fără contor). Nu descărcăm rețeta + TOATE ingredientele decât când
    // userul deschide secțiunea (fetchIngredients aducea tot inventarul degeaba
    // la fiecare deschidere de modal).
    if (!product?.id || !showRecipe) {
      return
    }
    setRecipeLoading(true)
    void (async () => {
      try {
        const [recipes, ingredients] = await Promise.all([
          fetchRecipesForProduct(product.id),
          fetchIngredients(restaurantId),
        ])
        setRecipeRows(recipes)
        setAllIngredients(ingredients)
      } catch (err) {
        console.error('Recipe load error:', err)
      }
      setRecipeLoading(false)
    })()
  }, [product?.id, restaurantId, showRecipe])

  async function setRecipeQty(ingredientId: string, quantity: number) {
    if (!product?.id) return
    if (quantity <= 0) return
    try {
      await setRecipeItem(product.id, ingredientId, quantity)
      const refreshed = await fetchRecipesForProduct(product.id)
      setRecipeRows(refreshed)
      // Rețeta schimbată poate epuiza/debloca produsul pe server (mig 313).
      onServerChange?.()
    } catch (err) {
      pmToast(describeProductError(err, { t }, tc, t('err_recipeSave')), 'error')
    }
  }

  async function deleteRecipeItem(ingredientId: string) {
    if (!product?.id) return
    try {
      await removeRecipeItem(product.id, ingredientId)
      setRecipeRows((prev) => prev.filter((r) => r.ingredient_id !== ingredientId))
      onServerChange?.()
    } catch (err) {
      pmToast(describeProductError(err, { t }, tc, t('err_ingredientDelete')), 'error')
    }
  }

  async function togglePairing(pairedId: string) {
    if (!product?.id) return
    const existing = pairings.find((p) => p.paired_product_id === pairedId)
    if (existing) {
      const error = zeroRowsAsDenied(
        await supabase.from('product_pairings').delete().eq('id', existing.id).select('id'),
      )
      if (!error) setPairings((prev) => prev.filter((p) => p.id !== existing.id))
      else pmToast(describeProductError(error, { t }, tc, t('err_pairingRemove')), 'error')
    } else {
      if (pairings.length >= 3) return // limit 3 pairings
      const newOrder =
        pairings.length === 0 ? 0 : Math.max(...pairings.map((p) => p.display_order)) + 1
      const { data, error } = await supabase
        .from('product_pairings')
        .insert({ product_id: product.id, paired_product_id: pairedId, display_order: newOrder })
        .select()
        .single()
      if (!error && data) setPairings((prev) => [...prev, data])
      else if (error) pmToast(describeProductError(error, { t }, tc, t('err_pairingAdd')), 'error')
    }
  }
  const upd = (k: keyof Product, v: unknown) => {
    // Eroarea se șterge doar când omul editează câmpul care a greșit (sau când
    // eroarea nu ține de un câmp): altfel, editând Prețul, alerta numelui gol
    // și marcajul lui `aria-invalid` ar dispărea deși numele e tot gol.
    if ((k === 'name' || k === 'price') && (formErrorField === null || formErrorField === k)) {
      setFormError(null)
      setFormErrorField(null)
    }
    setForm((f) => ({ ...f, [k]: v }))
  }

  // Creează categoria pe loc și o selectează pe produs. Lista din select se
  // împrospătează prin parent (useCategories.create → load()), nu local.
  async function handleCreateCategoryInline() {
    const name = newCatName.trim()
    if (name.length === 0 || newCatBusy) return
    setNewCatBusy(true)
    try {
      const id = await onCreateCategory(name, reportError)
      if (id) {
        upd('category_id', id)
        setNewCatOpen(false)
        setNewCatName('')
      }
    } finally {
      setNewCatBusy(false)
    }
  }

  // Salvare comună pentru „Salvează" și „Salvează și adaugă următorul".
  async function doSave(keepOpen: boolean) {
    if (saving || uploading) return
    // Guard client: numele e obligatoriu („Nume *"), prețul ne-negativ.
    // Fără el, un nume gol se crea tăcut, iar un preț negativ era respins
    // de CHECK-ul din DB cu o eroare Postgres brută, neinteligibilă.
    if (!(form.name ?? '').trim()) {
      setFormError('val_nameRequired')
      setFormErrorField('name')
      return
    }
    // Minusul întâi: câmpul e text (lotul O5a), iar „-5” nu are formă de preț,
    // deci altfel ar fi primit mesajul generic „nu e un număr valid”.
    if (priceText.trim().startsWith('-') || (form.price != null && form.price < 0)) {
      setFormError('val_priceNegative')
      setFormErrorField('price')
      return
    }
    if (Number.isNaN(parseDecimalInput(priceText))) {
      setFormError('val_priceInvalid')
      setFormErrorField('price')
      return
    }
    // Traducerile extra-urilor se salvează pe loc, cu butonul lor: „Salvează”
    // al fișei nu le duce nicăieri și închide fișa, deci o ciornă rămasă s-ar
    // fi pierdut tăcut (recenzia O6c). Omul alege, nu ghicim noi.
    if (!keepOpen && extraTrDirty) {
      const ok = await confirmDialog({
        title: t('extraTr_title'),
        description: t('extraTr_desc'),
        confirmLabel: t('extraTr_confirm'),
        cancelLabel: t('discard_stay'),
      })
      if (!ok) return
    }
    // La fel editarea pe loc a unui extra (lotul C4c): are „Salvează” al ei.
    if (!keepOpen && extraEditDirty) {
      const ok = await confirmDialog({
        title: t('extraEdit_title'),
        description: t('extraEdit_desc'),
        confirmLabel: t('extraEdit_confirm'),
        cancelLabel: t('discard_stay'),
      })
      if (!ok) return
    }
    setFormError(null)
    setFormErrorField(null)
    setSaving(true)
    try {
      const okSaved = await onSave(form, { keepOpen, onError: reportError })
      if (okSaved && keepOpen) {
        // Reset la valorile implicite din mount, DAR păstrăm categoria și cota
        // TVA alese — produsul „următor" e aproape mereu din aceeași secțiune.
        // Obiect nou complet (nu merge peste prev): description/translations
        // dispar odată cu cheile lor.
        const next: typeof form = {
          name: '',
          price: 0,
          emoji: '🍽️',
          is_active: true,
          is_draft: false,
          is_daily_special: false,
          is_sold_out: false,
          allergens: [],
          dietary_tags: [],
          prep_time_minutes: null,
          portion_size: null,
          vat_group: form.vat_group ?? 1,
          category_id: form.category_id,
          calories: null,
          protein_g: null,
          carbs_g: null,
          fat_g: null,
          ai_generated_fields: [],
        }
        setForm(next)
        setInitialFormJson(JSON.stringify(next))
        setPriceText('')
        setImgPreview(null)
        setAiAllergenSuggestions([])
        nameWrapRef.current?.querySelector('input')?.focus()
      }
    } finally {
      setSaving(false)
    }
  }

  // ── Traduceri (opționale) — secțiunea e în _dashboard/ProductTranslations ──
  // Scriu în form.translations; câmpurile goale sunt eliminate ca să nu
  // bloateze jsonb-ul (clientul face fallback la original).
  const setFormTranslations = (update: (prev: Translations | null | undefined) => Translations) =>
    setForm((f) => ({ ...f, translations: update(f.translations) }))

  // Allergen toggle helpers — orice editare manuală scoate flag-ul „AI".
  const toggleAllergen = (id: string) => {
    setForm((f) => ({
      ...f,
      allergens: (f.allergens || []).includes(id)
        ? (f.allergens || []).filter((a) => a !== id)
        : [...(f.allergens || []), id],
    }))
    clearAiFlag('allergens')
  }
  const toggleDiet = (id: string) => {
    setForm((f) => ({
      ...f,
      dietary_tags: (f.dietary_tags || []).includes(id)
        ? (f.dietary_tags || []).filter((d) => d !== id)
        : [...(f.dietary_tags || []), id],
    }))
    clearAiFlag('dietary_tags')
  }
  return (
    <Modal
      title={product ? t('sheet_titleEdit') : t('sheet_titleAdd')}
      onClose={onClose}
      confirmClose={confirmDiscard}
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 13 }}>
        <div ref={nameWrapRef}>
          <label style={{ display: 'block', fontSize: '0.78rem', color: D.t2, marginBottom: 5 }}>
            {t('field_nameReq')}
          </label>
          <Inp
            label={t('field_name')}
            value={form.name || ''}
            onChange={(v) => upd('name', v)}
            invalid={formErrorField === 'name'}
            describedBy={formErrorField === 'name' ? formErrorId : undefined}
            placeholder={t('field_namePh')}
          />
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 12 }}>
          <div>
            <label style={{ display: 'block', fontSize: '0.78rem', color: D.t2, marginBottom: 5 }}>
              {t('field_priceReq')}
            </label>
            <Inp
              label={t('field_price')}
              value={priceText}
              invalid={formErrorField === 'price'}
              describedBy={formErrorField === 'price' ? formErrorId : undefined}
              onChange={(v) => {
                setPriceText(v)
                const n = parseDecimalInput(v)
                upd('price', n == null || Number.isNaN(n) ? 0 : n)
              }}
              inputMode="decimal"
              placeholder={t('field_pricePh')}
            />
          </div>
          <div>
            <label style={{ display: 'block', fontSize: '0.78rem', color: D.t2, marginBottom: 5 }}>
              {t('field_category')}
            </label>
            <Sel
              label={t('field_category')}
              value={form.category_id || ''}
              onChange={(v) => {
                // Opțiunea specială NU e o categorie: deschide input-ul inline;
                // select-ul controlat rămâne pe valoarea curentă.
                if (v === '__new__') setNewCatOpen(true)
                // „Fără categorie" are valoarea '' în select; în DB e NULL (un ''
                // ajungea la Postgres ca uuid invalid și salvarea pica, MENU-04).
                else upd('category_id', v === '' ? null : v)
              }}
            >
              <option value="">{t('field_noCategory')}</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.emoji} {c.name}
                </option>
              ))}
              <option value="__new__">{t('field_newCategoryOption')}</option>
            </Sel>
            {!form.category_id && (
              <div
                role="note"
                style={{ fontSize: '0.72rem', color: D.amber, marginTop: 5, lineHeight: 1.4 }}
              >
                {categories.length === 0
                  ? t('field_noCategoriesYet')
                  : t('field_noCategoryNote')}
              </div>
            )}
            {newCatOpen && (
              <div style={{ display: 'flex', gap: 6, marginTop: 6, alignItems: 'center' }}>
                <div style={{ flex: 1 }}>
                  <Inp
                    label={t('field_newCategoryName')}
                    value={newCatName}
                    onChange={setNewCatName}
                    placeholder={t('field_newCategoryName')}
                  />
                </div>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => void handleCreateCategoryInline()}
                  disabled={newCatName.trim().length === 0}
                  loading={newCatBusy}
                >
                  {newCatBusy ? t('field_creating') : t('field_create')}
                </Button>
                <button
                  type="button"
                  onClick={() => {
                    setNewCatOpen(false)
                    setNewCatName('')
                  }}
                  style={btn({
                    background: D.s3,
                    color: D.t2,
                    border: `1px solid ${D.border}`,
                    height: 36,
                    fontSize: '0.74rem',
                  })}
                >
                  {tc.t('cancel')}
                </button>
              </div>
            )}
          </div>
        </div>

        {/* TVA selector — folosește cotele configurate de owner în Settings.
            Doar pe planul cu bon (planSurface.vat, lotul P). */}
        {showVat && (
        <div>
          <label style={{ display: 'block', fontSize: '0.78rem', color: D.t2, marginBottom: 5 }}>
            {t('vat_label')}
          </label>
          {vatLoad !== 'ready' || vatRates.length === 0 ? (
            <div
              role={vatLoad === 'loading' ? undefined : 'alert'}
              style={{
                fontSize: '0.74rem',
                color: D.t3,
                padding: '10px 12px',
                background: D.s3,
                borderRadius: 7,
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                flexWrap: 'wrap',
              }}
            >
              <span style={{ flex: '1 1 200px' }}>
                {vatLoad === 'loading'
                  ? t('vat_loading')
                  : vatLoad === 'error'
                    ? t('vat_loadError')
                    : t('vat_none')}
              </span>
              {vatLoad === 'error' && (
                <button
                  type="button"
                  onClick={() => setVatReload((n) => n + 1)}
                  style={btn({
                    height: 32,
                    padding: '0 10px',
                    fontSize: '0.74rem',
                    background: 'transparent',
                    color: D.gold,
                    border: `1px solid ${D.goldBorder}`,
                  })}
                >
                  {tc.t('retry')}
                </button>
              )}
              {vatLoad !== 'loading' && onOpenVatRates && (
                <button
                  type="button"
                  onClick={() => void openVatRatesFromForm()}
                  style={btn({
                    height: 32,
                    padding: '0 10px',
                    fontSize: '0.74rem',
                    background: 'transparent',
                    color: D.gold,
                    border: `1px solid ${D.goldBorder}`,
                  })}
                >
                  {t('vat_open')}
                </button>
              )}
            </div>
          ) : (
            <>
              <div style={{ display: 'grid', gridTemplateColumns: isMobile ? 'repeat(2,1fr)' : 'repeat(4,1fr)', gap: 6 }}>
                {vatRates.map((rate) => {
                  const isSel = (form.vat_group ?? 1) === rate.vat_group
                  return (
                    <button
                      key={rate.vat_group}
                      type="button"
                      onClick={() => upd('vat_group', rate.vat_group)}
                      style={btn({
                        background: isSel ? D.goldA : D.s3,
                        color: isSel ? D.gold : D.t2,
                        border: `1px solid ${isSel ? D.gold : D.border}`,
                        height: 56,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 2,
                        padding: '6px 4px',
                      })}
                    >
                      <span
                        style={{
                          fontSize: '0.95rem',
                          fontWeight: 700,
                          fontFamily: 'Fraunces,serif',
                        }}
                      >
                        {rate.rate_percent}%
                      </span>
                      <span
                        style={{
                          fontSize: '0.62rem',
                          opacity: 0.85,
                          fontWeight: 500,
                          lineHeight: 1.1,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                          maxWidth: '100%',
                        }}
                      >
                        {rate.label}
                      </span>
                    </button>
                  )
                })}
              </div>
              <div style={{ fontSize: '0.7rem', color: D.t3, marginTop: 5, lineHeight: 1.5 }}>
                {(() => {
                  const r = vatRates.find((r) => r.vat_group === (form.vat_group ?? 1))
                  return r?.description ?? t('vat_configurable')
                })()}
              </div>
            </>
          )}
        </div>
        )}
        <div>
          <label style={{ display: 'block', fontSize: '0.78rem', color: D.t2, marginBottom: 5 }}>
            {t('field_description')}
          </label>
          <textarea
            aria-label={t('field_description')}
            value={form.description || ''}
            onChange={(e) => upd('description', e.target.value)}
            placeholder={t('field_descriptionPh')}
            rows={3}
            style={{ ...inp, height: 'auto', resize: 'vertical' }}
          />
        </div>
        <div>
          <label style={{ display: 'block', fontSize: '0.78rem', color: D.t2, marginBottom: 5 }}>
            {t('field_status')}
          </label>
          <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr 1fr', gap: 10 }}>
            {(
              [
                ['is_active', t('status_active'), t('status_activeDesc')],
                ['is_daily_special', t('status_special'), t('status_specialDesc')],
                ['is_sold_out', t('status_soldOut'), t('status_soldOutDesc')],
              ] as [keyof Product, string, string][]
            ).map(([k, l, desc]) => (
              <div
                key={k}
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 6,
                  background: D.s3,
                  borderRadius: 9,
                  padding: '10px 12px',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                  }}
                >
                  <span style={{ fontSize: '0.82rem', color: D.t2, fontWeight: 500 }}>{l}</span>
                  <Toggle label={l} value={!!form[k]} onChange={(v) => upd(k, v)} />
                </div>
                <span style={{ fontSize: '0.66rem', color: D.t3, lineHeight: 1.3 }}>{desc}</span>
              </div>
            ))}
          </div>
        </div>
        {/* Image upload */}
        <div>
          <label style={{ display: 'block', fontSize: '0.78rem', color: D.t2, marginBottom: 5 }}>
            {t('img_label')}
          </label>
          {imgPreview ? (
            <div style={{ position: 'relative', display: 'inline-block' }}>
              <img
                src={imgPreview}
                alt={t('img_alt')}
                style={{
                  width: 120,
                  height: 120,
                  objectFit: 'cover',
                  borderRadius: 10,
                  border: `1px solid ${D.border}`,
                }}
              />
              <button
                onClick={removeImage}
                aria-label={t('img_remove')}
                title={t('img_remove')}
                style={{
                  position: 'absolute',
                  top: -8,
                  right: -8,
                  width: 24,
                  height: 24,
                  borderRadius: '50%',
                  background: D.dangerSolid,
                  color: D.onSolid,
                  border: 'none',
                  cursor: 'pointer',
                  fontSize: 12,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                x
              </button>
            </div>
          ) : (
            <label
              role="button"
              tabIndex={0}
              aria-label={t('img_upload')}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  e.currentTarget.querySelector('input')?.click()
                }
              }}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                width: 120,
                height: 120,
                borderRadius: 10,
                border: `2px dashed ${D.border}`,
                cursor: uploading ? 'wait' : 'pointer',
                color: D.t3,
                fontSize: '0.8rem',
                flexDirection: 'column',
                gap: 4,
              }}
            >
              <input
                type="file"
                accept="image/*"
                style={{ display: 'none' }}
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  if (f) void handleImageUpload(f)
                }}
                disabled={uploading}
              />
              {uploading ? t('loadingDots') : t('img_add')}
            </label>
          )}
          {/* Generare imagine cu AI (doar OpenAI/Gemini; necesită produs salvat) */}
          <div style={{ marginTop: 8 }}>
            {canUseAi && (
            <button
              type="button"
              onClick={() => void handleGenerateImage()}
              disabled={aiImgBusy || !product?.id}
              title={!product?.id ? t('img_aiSaveFirstTitle') : t('img_aiTitle')}
              style={btn({
                background: 'transparent',
                color: D.gold,
                border: `1px solid ${D.goldBorder}`,
                height: 34,
                fontSize: '0.78rem',
                padding: '0 12px',
                opacity: aiImgBusy || !product?.id ? 0.5 : 1,
              })}
            >
              {aiImgBusy ? t('generating') : t('img_aiGenerate')}
            </button>
            )}
            {isAiField('image_url') && (
              <span style={{ display: 'inline-block', marginLeft: 8, fontSize: '0.68rem', color: D.amber }}>
                {t('img_aiBadge')}
              </span>
            )}
          </div>
        </div>
        {/* Taguri dietetice */}
        <div>
          <label style={{ display: 'block', fontSize: '0.78rem', color: D.t2, marginBottom: 4 }}>
            {t('diet_label')}
            {isAiField('dietary_tags') && (
              <span style={{ marginLeft: 8, fontSize: '0.68rem', color: D.amber }}>{t('diet_aiBadge')}</span>
            )}
          </label>
          <div style={{ fontSize: '0.7rem', color: D.t3, marginBottom: 8, lineHeight: 1.5 }}>
            {t('diet_hint')}
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {DIETARY_TAGS.map((tag) => {
              const active = (form.dietary_tags || []).includes(tag.id)
              return (
                <button
                  key={tag.id}
                  type="button"
                  onClick={() => toggleDiet(tag.id)}
                  aria-pressed={active}
                  style={{
                    minHeight: isMobile ? 44 : undefined,
                    padding: '4px 10px',
                    borderRadius: 100,
                    fontSize: '0.75rem',
                    fontFamily: D.fontBody,
                    cursor: 'pointer',
                    outline: 'none',
                    background: active ? tag.color + '22' : 'transparent',
                    color: active ? tag.color : D.t3,
                    border: `1px solid ${active ? tag.color + '55' : D.border}`,
                    fontWeight: active ? 600 : 400,
                    transition: 'all .15s',
                  }}
                >
                  {tag.emoji} {t(dietKey(tag.id))}
                </button>
              )
            })}
          </div>
        </div>
        {/* Alergeni EU 1169/2011 */}
        <div>
          <label style={{ display: 'block', fontSize: '0.78rem', color: D.t2, marginBottom: 4 }}>
            {t('allergen_label')}
          </label>
          <div style={{ fontSize: '0.7rem', color: D.t3, marginBottom: 8, lineHeight: 1.5 }}>
            {t('allergen_hint')}
          </div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fill,minmax(130px,1fr))',
              gap: 5,
            }}
          >
            {ALLERGENS.map((a) => {
              const active = (form.allergens || []).includes(a.id)
              return (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => toggleAllergen(a.id)}
                  title={t(allergenDescKey(a.id))}
                  aria-pressed={active}
                  style={{
                    minHeight: isMobile ? 44 : undefined,
                    padding: '5px 8px',
                    borderRadius: 7,
                    fontSize: '0.75rem',
                    fontFamily: D.fontBody,
                    cursor: 'pointer',
                    outline: 'none',
                    textAlign: 'left',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 5,
                    background: active ? D.redA : 'transparent',
                    color: active ? D.red : D.t3,
                    border: `1px solid ${active ? D.redBorder : D.border}`,
                    fontWeight: active ? 600 : 400,
                    transition: 'all .15s',
                  }}
                >
                  <span>{a.emoji}</span>
                  <span>{t(allergenKey(a.id))}</span>
                </button>
              )
            })}
          </div>
          {/* Sugestii AI de alergeni — de confirmat manual (NU se publică automat). */}
          {aiAllergenSuggestions.filter((id) => !(form.allergens || []).includes(id)).length > 0 && (
            <div style={{ marginTop: 10, padding: '8px 10px', background: D.s3, border: `1px solid ${D.amberBorder}`, borderRadius: 8 }}>
              <div style={{ fontSize: '0.7rem', color: D.amber, marginBottom: 6, fontWeight: 600 }}>
                <Icon name="sparkle" size={12} color={D.amber} />{' '}
                {t('allergen_aiSuggested')}
              </div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {aiAllergenSuggestions
                  .filter((id) => !(form.allergens || []).includes(id))
                  .map((id) => {
                    const a = ALLERGENS.find((x) => x.id === id)
                    if (!a) return null
                    return (
                      <button
                        key={id}
                        type="button"
                        onClick={() => {
                          toggleAllergen(id) // confirmare explicită = adăugare în lista oficială
                          setAiAllergenSuggestions((prev) => prev.filter((x) => x !== id))
                        }}
                        style={{
                          padding: '4px 10px',
                          borderRadius: 100,
                          fontSize: '0.74rem',
                          fontFamily: D.fontBody,
                          cursor: 'pointer',
                          background: 'transparent',
                          color: D.amber,
                          border: `1px dashed ${D.amberBorder}`,
                        }}
                      >
                        + {a.emoji} {t(allergenKey(a.id))}
                      </button>
                    )
                  })}
              </div>
            </div>
          )}
          {(form.allergens || []).length > 0 && (
            <div
              style={{
                marginTop: 8,
                fontSize: '0.72rem',
                color: D.t3,
                padding: '6px 10px',
                background: D.s3,
                borderRadius: 7,
              }}
            >
              {t('allergen_contains')}{' '}
              {(form.allergens || [])
                .map((id) => {
                  const a = ALLERGENS.find((x) => x.id === id)
                  return a ? t(allergenKey(a.id)) : undefined
                })
                .filter(Boolean)
                .join(', ')}
            </div>
          )}
        </div>

        {/* ── Traduceri (opțional, colapsabil) — doar dacă restaurantul are limbi ── */}
        <ProductTranslations
          restaurantId={restaurantId}
          name={form.name ?? ''}
          description={form.description ?? ''}
          translations={form.translations}
          onChange={setFormTranslations}
          langs={menuLanguages}
          baseLang={baseLang}
          canTranslateAi={canTranslateAi}
          onToast={pmToast}
        />

        {/* ── Detalii suplimentare (opțional, colapsabil) ───────────── */}
        <div style={{ borderTop: `1px solid ${D.border}`, paddingTop: 14, marginTop: 8 }}>
          <button
            type="button"
            onClick={() => setShowOptional((s) => !s)}
            style={{
              background: 'transparent',
              border: 'none',
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              cursor: 'pointer',
              padding: '4px 0',
              color: D.t2,
              fontFamily: D.fontBody,
              fontSize: '0.85rem',
              fontWeight: 600,
            }}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span
                style={{
                  transform: showOptional ? 'rotate(90deg)' : 'none',
                  transition: 'transform 0.15s',
                  display: 'inline-block',
                }}
              >
                ▸
              </span>
              <span>{t('more_title')}</span>
              <span style={{ fontSize: '0.7rem', color: D.t3, fontWeight: 400 }}>{t('optional')}</span>
            </span>
            <span style={{ fontSize: '0.7rem', color: D.t3, fontWeight: 400 }}>
              {t('more_filled', {
                n: [
                  form.prep_time_minutes != null,
                  !!form.portion_size,
                  form.calories != null,
                  form.protein_g != null,
                  form.carbs_g != null,
                  form.fat_g != null,
                ].filter(Boolean).length,
              })}
            </span>
          </button>

          {showOptional && (
            <div
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 14,
                marginTop: 14,
                paddingLeft: 24,
              }}
            >
              {/* Timp pregătire + Porție */}
              <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr' : '1fr 1fr', gap: 12 }}>
                <div>
                  <label
                    style={{ display: 'block', fontSize: '0.78rem', color: D.t2, marginBottom: 5 }}
                  >
                    {t('more_prepTime')}
                  </label>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <Inp
                      label={t('more_prepTimeLabel')}
                      value={form.prep_time_minutes == null ? '' : String(form.prep_time_minutes)}
                      onChange={(v) =>
                        upd('prep_time_minutes', v.length > 0 ? parseInt(v) || null : null)
                      }
                      type="number"
                      placeholder="15"
                    />
                    <span style={{ fontSize: '0.78rem', color: D.t3 }}>{t('more_minutes')}</span>
                  </div>
                  <div style={{ fontSize: '0.7rem', color: D.t3, marginTop: 5 }}>
                    {t('more_prepTimeHint')}
                  </div>
                </div>

                <div>
                  <label
                    style={{ display: 'block', fontSize: '0.78rem', color: D.t2, marginBottom: 5 }}
                  >
                    {t('more_portion')}
                  </label>
                  <Inp
                    label={t('more_portion')}
                    value={form.portion_size || ''}
                    onChange={(v) => upd('portion_size', v.length > 0 ? v : null)}
                    placeholder={t('more_portionPh')}
                  />
                  <div style={{ fontSize: '0.7rem', color: D.t3, marginTop: 5 }}>
                    {t('more_portionHint')}
                  </div>
                </div>
              </div>

              {/* ── Valori nutriționale (estimabile cu AI) ──────── */}
              <div>
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6, flexWrap: 'wrap', gap: 8 }}>
                  <label style={{ fontSize: '0.78rem', color: D.t2 }}>
                    {t('more_nutrition')}
                    {(isAiField('calories') || isAiField('protein_g') || isAiField('carbs_g') || isAiField('fat_g')) && (
                      <span style={{ marginLeft: 8, fontSize: '0.68rem', color: D.amber }}>{t('more_nutritionAiBadge')}</span>
                    )}
                  </label>
                  {canUseAi && (
                  <button
                    type="button"
                    onClick={() => void handleGenerateNutrition()}
                    disabled={aiNutriBusy}
                    style={btn({
                      background: 'transparent',
                      color: D.gold,
                      border: `1px solid ${D.goldBorder}`,
                      height: 32,
                      fontSize: '0.76rem',
                      padding: '0 12px',
                      opacity: aiNutriBusy ? 0.5 : 1,
                    })}
                  >
                    {aiNutriBusy ? t('generating') : t('more_nutritionAi')}
                  </button>
                  )}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: isMobile ? '1fr 1fr' : 'repeat(4,1fr)', gap: 10 }}>
                  {([
                    { key: 'calories', labelKey: 'more_calories', int: true },
                    { key: 'protein_g', labelKey: 'more_protein', int: false },
                    { key: 'carbs_g', labelKey: 'more_carbs', int: false },
                    { key: 'fat_g', labelKey: 'more_fat', int: false },
                  ] as const).map((nf) => (
                    <div key={nf.key}>
                      <label style={{ display: 'block', fontSize: '0.7rem', color: D.t3, marginBottom: 4 }}>{t(nf.labelKey)}</label>
                      <Inp
                        label={t(nf.labelKey)}
                        type="number"
                        value={form[nf.key] == null ? '' : String(form[nf.key])}
                        onChange={(v) => {
                          const parsed = v.length > 0 ? (nf.int ? parseInt(v) : parseFloat(v)) : NaN
                          upd(nf.key, Number.isFinite(parsed) ? parsed : null)
                          clearAiFlag(nf.key) // editare manuală → nu mai e „AI"
                        }}
                        placeholder="—"
                      />
                    </div>
                  ))}
                </div>
                <div style={{ fontSize: '0.68rem', color: D.t3, marginTop: 6 }}>
                  {t('more_nutritionHint')}
                </div>
              </div>

              <div
                style={{
                  fontSize: '0.7rem',
                  color: D.t3,
                  padding: '10px 12px',
                  background: D.s3,
                  borderRadius: 7,
                  lineHeight: 1.55,
                }}
              >
                💡 <strong style={{ color: D.t2 }}>{t('more_tipStrong')}</strong>{' '}
                {t('more_tipRest')}
              </div>
            </div>
          )}
        </div>

        {/* ── Opțiuni: grupurile legate de produs (lotul O1b) ──────── */}
        {showExtras && (
          <section
            aria-labelledby="product-options-title"
            style={{ borderTop: `1px solid ${D.border}`, paddingTop: 14, marginTop: 8 }}
          >
            <div
              id="product-options-title"
              style={{ color: D.t2, fontSize: '0.85rem', fontWeight: 600, marginBottom: 4 }}
            >
              {t('groups_title')}
            </div>
            <div style={{ fontSize: '0.75rem', color: D.t3, marginBottom: 10, lineHeight: 1.5 }}>
              {t('groups_hint')}
            </div>
            {!product?.id ? (
              <div style={{ fontSize: '0.78rem', color: D.t2 }}>
                {t('groups_saveFirst')}
              </div>
            ) : optLoad === 'loading' ? (
              <div style={{ fontSize: '0.78rem', color: D.t3 }}>{t('groups_loading')}</div>
            ) : optLoad === 'error' ? (
              <div role="alert" style={{ fontSize: '0.78rem', color: D.red }}>
                {t('groups_loadError')}
              </div>
            ) : optGroups.length === 0 ? (
              <div style={{ fontSize: '0.78rem', color: D.t2 }}>
                {t('groups_none')}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {optGroups.map((g) => (
                  <label
                    key={g.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      minHeight: 40,
                      fontSize: '0.85rem',
                      color: D.t1,
                      cursor: optSaving ? 'wait' : 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={linkedGroupIds.includes(g.id)}
                      disabled={optSaving}
                      onChange={() => void toggleProductGroup(g.id)}
                      style={{ width: 18, height: 18, accentColor: D.gold }}
                    />
                    <span>{g.name}</span>
                    {g.is_required && (
                      <span style={{ fontSize: '0.7rem', color: D.gold }}>{t('groups_required')}</span>
                    )}
                  </label>
                ))}
              </div>
            )}
          </section>
        )}

        {/* ── Upsell: Extras + Pereche (opțional, colapsabil) ──────── */}
        {/* Extras și perechile apar în COȘ, deci doar pe planul cu comenzi
            (planSurface.extras, lotul P). */}
        {showExtras && (
        <div style={{ borderTop: `1px solid ${D.border}`, paddingTop: 14, marginTop: 8 }}>
          <button
            type="button"
            onClick={() => setShowUpsell((s) => !s)}
            style={{
              background: 'transparent',
              border: 'none',
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              cursor: 'pointer',
              padding: '4px 0',
              color: D.t2,
              fontFamily: D.fontBody,
              fontSize: '0.85rem',
              fontWeight: 600,
            }}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span
                style={{
                  transform: showUpsell ? 'rotate(90deg)' : 'none',
                  transition: 'transform 0.15s',
                  display: 'inline-block',
                }}
              >
                ▸
              </span>
              <span>{t('upsell_title')}</span>
              <span style={{ fontSize: '0.7rem', color: D.t3, fontWeight: 400 }}>{t('optional')}</span>
            </span>
            <span style={{ fontSize: '0.7rem', color: D.t3, fontWeight: 400 }}>
              {tp('upsell_extrasCount', extras.length)} · {tp('upsell_pairingsCount', pairings.length)}
            </span>
          </button>

          {showUpsell && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 18, marginTop: 14 }}>
              {!product?.id ? (
                <div
                  style={{
                    fontSize: '0.78rem',
                    color: D.t2,
                    padding: '14px 16px',
                    background: D.s3,
                    borderRadius: 9,
                    lineHeight: 1.55,
                    border: `1px dashed ${D.border}`,
                  }}
                >
                  ℹ️ <strong>{t('saveFirstStrong')}</strong>{' '}
                  {t('upsell_saveFirstRest')}
                </div>
              ) : upsellLoading ? (
                <div
                  style={{ fontSize: '0.78rem', color: D.t3, padding: '12px', textAlign: 'center' }}
                >
                  {t('loadingDots')}
                </div>
              ) : (
                <>
                  {/* ── Extras (add-ons plătite la produs) ───────────── */}
                  <div>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        marginBottom: 6,
                      }}
                    >
                      <label style={{ fontSize: '0.82rem', fontWeight: 600, color: D.t1 }}>
                        {t('upsell_extrasTitle')}
                      </label>
                      <span style={{ fontSize: '0.7rem', color: D.t3 }}>{extras.length} / 6</span>
                    </div>
                    <div
                      style={{ fontSize: '0.7rem', color: D.t3, marginBottom: 10, lineHeight: 1.5 }}
                    >
                      {t('upsell_extrasHint')}
                    </div>

                    {extras.length > 0 && (
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                          marginBottom: 10,
                        }}
                      >
                        {extras.map((e, ei) => (
                          <div
                            key={e.id}
                            style={{
                              display: 'flex',
                              flexDirection: 'column',
                              gap: 6,
                              padding: '8px 12px',
                              background: D.s3,
                              borderRadius: 8,
                              border: `1px solid ${D.border}`,
                            }}
                          >
                            {editingExtra === e.id ? (
                              <InlineItemEditor
                                withEmoji
                                initial={
                                  extraEditDraft?.id === e.id ? extraEditDraft.draft : extraSavedDraft(e)
                                }
                                onChange={(d) => setExtraEditDraft({ id: e.id, draft: d })}
                                labels={{
                                  // Etichete DISTINCTE de formularul „extra nou” de
                                  // dedesubt: două câmpuri cu același nume
                                  // accesibil s-ar confunda la cititorul de ecran.
                                  name: t('extra_editName'),
                                  price: t('extra_editPrice'),
                                  emoji: t('extra_editEmoji'),
                                  save: tc.t('save'),
                                  cancel: tc.t('cancel'),
                                }}
                                error={
                                  extraEditError?.id === e.id
                                    ? extraEditError.error === 'nameRequired'
                                      ? t('extra_nameRequired')
                                      : extraEditError.error === 'nameTooLong'
                                        ? t('extra_nameTooLong')
                                        : t('extra_priceInvalid')
                                    : null
                                }
                                onSubmit={(d) => saveExtra(e, d)}
                                onCancel={closeExtraEditor}
                              />
                            ) : (
                            <div
                              style={{
                                display: 'flex',
                                flexWrap: 'wrap',
                                alignItems: 'center',
                                gap: 10,
                                opacity: e.is_available ? 1 : 0.5,
                              }}
                            >
                              <span style={{ fontSize: '0.95rem' }}>{e.emoji || '💎'}</span>
                              <span style={{ flex: 1, fontSize: '0.85rem', color: D.t1 }}>
                                {e.name}
                                {e.is_available ? null : (
                                  <span style={{ marginLeft: 6, fontSize: '0.72rem', color: D.t3 }}>
                                    {t('extra_unavailable')}
                                  </span>
                                )}
                              </span>
                              <span style={{ fontSize: '0.85rem', fontWeight: 600, color: D.gold }}>
                                {t('upsell_extraPrice', { amount: tc.fmt.amount(e.price) })}
                              </span>
                              {/* Ordinea din meniul oaspetelui (lotul C4c). */}
                              <ReorderButtons
                                upLabel={t('order_up', { name: e.name })}
                                downLabel={t('order_down', { name: e.name })}
                                canUp={ei > 0}
                                canDown={ei < extras.length - 1}
                                busy={extrasReordering}
                                onMove={(dir) => void moveExtra(e.id, dir)}
                              />
                              <Button
                                variant="ghost"
                                size="sm"
                                aria-label={t('extra_edit', { name: e.name })}
                                title={tc.t('edit')}
                                disabled={extraPending.has(e.id)}
                                onClick={() => void openExtraEditor(e)}
                              >
                                <Icon name="edit" size={14} />
                              </Button>
                              <Button
                                variant="ghost"
                                size="sm"
                                aria-label={
                                  e.is_available
                                    ? t('extra_markOff', { name: e.name })
                                    : t('extra_markOn', { name: e.name })
                                }
                                disabled={extraPending.has(e.id)}
                                onClick={() => void toggleExtra(e)}
                              >
                                {e.is_available ? '●' : '○'}
                              </Button>
                              <button
                                type="button"
                                onClick={() => {
                                  void removeExtra(e.id)
                                }}
                                aria-label={t('upsell_extraDelete', { name: e.name })}
                                title={tc.t('delete')}
                                style={{
                                  width: 24,
                                  height: 24,
                                  borderRadius: 6,
                                  background: 'transparent',
                                  border: `1px solid ${D.border}`,
                                  color: D.red,
                                  cursor: 'pointer',
                                  fontSize: '0.85rem',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                }}
                              >
                                ✕
                              </button>
                            </div>
                            )}
                            {/* Traducerile numelui (lotul O6c): salvate pe loc, ca extra-ul. */}
                            <ExtraTranslations
                              extra={e}
                              langs={menuLanguages}
                              baseLang={baseLang}
                              onSaved={(id, translations) =>
                                setExtras((prev) =>
                                  prev.map((x) => (x.id === id ? { ...x, translations } : x)),
                                )
                              }
                              drafts={extraTrDrafts[e.id] ?? NO_DRAFTS}
                              onDraftsChange={updateExtraTrDrafts}
                              onToast={pmToast}
                            />
                          </div>
                        ))}
                      </div>
                    )}

                    {extras.length < 6 && <ExtraForm onAdd={addExtra} />}
                  </div>

                  {/* ── Pereche (sugestii după adăugarea în coș) ─────── */}
                  <div>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        marginBottom: 6,
                      }}
                    >
                      <label style={{ fontSize: '0.82rem', fontWeight: 600, color: D.t1 }}>
                        {t('upsell_pairingsTitle')}
                      </label>
                      <span style={{ fontSize: '0.7rem', color: D.t3 }}>{pairings.length} / 3</span>
                    </div>
                    <div
                      style={{ fontSize: '0.7rem', color: D.t3, marginBottom: 10, lineHeight: 1.5 }}
                    >
                      {t('upsell_pairingsHint')}
                    </div>

                    {/* Perechi cu produse scoase din meniu (MENU-12): ocupau unul
                        din cele 3 locuri fără să apară în listă, deci nici nu
                        se puteau scoate. */}
                    {pairings
                      .filter(
                        (pr) =>
                          allProductsComplete && !allProducts.some((p) => p.id === pr.paired_product_id),
                      )
                      .map((pr) => (
                        <div
                          key={pr.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 10,
                            fontSize: '0.75rem',
                            color: D.t3,
                            marginBottom: 6,
                          }}
                        >
                          <span style={{ flex: 1 }}>{t('upsell_pairingGone')}</span>
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => void togglePairing(pr.paired_product_id)}
                          >
                            {t('upsell_pairingRemove')}
                          </Button>
                        </div>
                      ))}
                    {allProducts.length === 0 ? (
                      <div
                        style={{
                          fontSize: '0.7rem',
                          color: D.t3,
                          padding: '10px',
                          background: D.s3,
                          borderRadius: 7,
                          textAlign: 'center',
                        }}
                      >
                        {t('upsell_noOtherProducts')}
                      </div>
                    ) : (
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 5,
                          maxHeight: 200,
                          overflowY: 'auto',
                          border: `1px solid ${D.border}`,
                          borderRadius: 8,
                          padding: 6,
                          background: D.s3,
                        }}
                      >
                        {allProducts.map((p) => {
                          const isPaired = pairings.some((pr) => pr.paired_product_id === p.id)
                          const canAdd = isPaired || pairings.length < 3
                          return (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => {
                                if (canAdd) void togglePairing(p.id)
                              }}
                              disabled={!canAdd && !isPaired}
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 10,
                                padding: '7px 10px',
                                background: isPaired ? D.goldA : 'transparent',
                                border: `1px solid ${isPaired ? D.gold : 'transparent'}`,
                                borderRadius: 6,
                                cursor: canAdd ? 'pointer' : 'not-allowed',
                                opacity: !canAdd && !isPaired ? 0.4 : 1,
                                color: isPaired ? D.gold : D.t2,
                                fontSize: '0.78rem',
                                textAlign: 'left',
                              }}
                            >
                              <span
                                style={{
                                  width: 14,
                                  height: 14,
                                  borderRadius: 3,
                                  border: `1.5px solid ${isPaired ? D.gold : D.border}`,
                                  background: isPaired ? D.gold : 'transparent',
                                  display: 'flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  flexShrink: 0,
                                }}
                              >
                                {isPaired && (
                                  <span
                                    style={{
                                      color: D.onGold,
                                      fontSize: '0.7rem',
                                      fontWeight: 700,
                                      lineHeight: 1,
                                    }}
                                  >
                                    ✓
                                  </span>
                                )}
                              </span>
                              <span style={{ fontSize: '0.85rem' }}>{p.emoji}</span>
                              <span
                                style={{
                                  flex: 1,
                                  minWidth: 0,
                                  overflow: 'hidden',
                                  textOverflow: 'ellipsis',
                                }}
                              >
                                {p.name}
                              </span>
                              <span style={{ color: D.t3, fontSize: '0.72rem' }}>
                                {tc.fmt.money(p.price)}
                              </span>
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </div>

                  <div
                    style={{
                      fontSize: '0.7rem',
                      color: D.t3,
                      padding: '10px 12px',
                      background: D.s3,
                      borderRadius: 7,
                      lineHeight: 1.55,
                    }}
                  >
                    💡 <strong style={{ color: D.t2 }}>{t('upsell_diffStrong')}</strong>{' '}
                    {t('upsell_diffRest')}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
        )}

        {/* ── Rețetă (gestiune stocuri) ──────────────────────────────── */}
        {/* Partenerul n-are acces la stocuri (mig 286): secțiunea i-ar arăta
            o listă goală de ingrediente și i-ar refuza fiecare salvare. */}
        {canManageRecipes && (
        <div style={{ borderTop: `1px solid ${D.border}`, paddingTop: 14, marginTop: 8 }}>
          <button
            type="button"
            onClick={() => setShowRecipe((s) => !s)}
            style={{
              background: 'transparent',
              border: 'none',
              width: '100%',
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              cursor: 'pointer',
              padding: '4px 0',
              color: D.t2,
              fontFamily: D.fontBody,
              fontSize: '0.85rem',
              fontWeight: 600,
            }}
          >
            <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <span
                style={{
                  transform: showRecipe ? 'rotate(90deg)' : 'none',
                  transition: 'transform 0.15s',
                  display: 'inline-block',
                }}
              >
                ▸
              </span>
              <span>{t('recipe_title')}</span>
              <span style={{ fontSize: '0.7rem', color: D.t3, fontWeight: 400 }}>{t('optional')}</span>
            </span>
            <span style={{ fontSize: '0.7rem', color: D.t3, fontWeight: 400 }}>
              {/* Contorul doar după ce rețeta s-a încărcat (MENU-14): înainte
                  „0 ingrediente” pe o rețetă plină îl făcea pe om s-o refacă. */}
              {showRecipe && !recipeLoading
                ? tp('recipe_count', recipeRows.length)
                : null}
            </span>
          </button>

          {showRecipe && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14, marginTop: 14 }}>
              {!product?.id ? (
                <div
                  style={{
                    fontSize: '0.78rem',
                    color: D.t2,
                    padding: '14px 16px',
                    background: D.s3,
                    borderRadius: 9,
                    lineHeight: 1.55,
                    border: `1px dashed ${D.border}`,
                  }}
                >
                  ℹ️ <strong>{t('saveFirstStrong')}</strong>{' '}
                  {t('recipe_saveFirstRest')}
                </div>
              ) : recipeLoading ? (
                <div
                  style={{ fontSize: '0.78rem', color: D.t3, padding: '12px', textAlign: 'center' }}
                >
                  {t('loadingDots')}
                </div>
              ) : allIngredients.length === 0 ? (
                <div
                  style={{
                    fontSize: '0.78rem',
                    color: D.t2,
                    padding: '14px 16px',
                    background: D.s3,
                    borderRadius: 9,
                    lineHeight: 1.55,
                    border: `1px dashed ${D.border}`,
                  }}
                >
                  ℹ️ <strong>{t('recipe_noIngredientsStrong')}</strong>{' '}
                  {t('recipe_noIngredientsRest')}
                </div>
              ) : (
                <>
                  <div style={{ fontSize: '0.72rem', color: D.t3, lineHeight: 1.5 }}>
                    {t('recipe_hint')}
                  </div>

                  {recipeRows.length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                      {recipeRows.map((r) => {
                        const ing = allIngredients.find((i) => i.id === r.ingredient_id)
                        if (!ing) return null
                        return (
                          <div
                            key={r.id}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 10,
                              padding: '8px 12px',
                              background: D.s3,
                              borderRadius: 8,
                              border: `1px solid ${D.border}`,
                            }}
                          >
                            <span style={{ fontSize: '1rem' }}>{ing.emoji ?? '🥬'}</span>
                            <span
                              style={{
                                flex: 1,
                                fontSize: '0.85rem',
                                color: D.t1,
                                minWidth: 0,
                                overflow: 'hidden',
                                textOverflow: 'ellipsis',
                              }}
                            >
                              {ing.name}
                            </span>
                            <span
                              style={{
                                fontSize: '0.78rem',
                                color: D.gold,
                                fontFamily: 'Fraunces,serif',
                                fontWeight: 600,
                              }}
                            >
                              {r.quantity} {ingredientUnitLabel(ing.unit, { t })}
                            </span>
                            <span style={{ fontSize: '0.7rem', color: D.t3 }}>
                              {t('recipe_lineCost', { amount: tc.fmt.amount(r.quantity * ing.cost_per_unit) })}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                void deleteRecipeItem(r.ingredient_id)
                              }}
                              aria-label={t('recipe_ingredientDelete', { name: ing.name })}
                              title={tc.t('delete')}
                              style={{
                                width: 24,
                                height: 24,
                                borderRadius: 6,
                                background: 'transparent',
                                border: `1px solid ${D.border}`,
                                color: D.red,
                                cursor: 'pointer',
                                fontSize: '0.85rem',
                                display: 'flex',
                                alignItems: 'center',
                                justifyContent: 'center',
                              }}
                            >
                              ✕
                            </button>
                          </div>
                        )
                      })}
                    </div>
                  )}

                  <RecipeAddForm
                    ingredients={allIngredients.filter(
                      (i) => !recipeRows.some((r) => r.ingredient_id === i.id),
                    )}
                    onAdd={setRecipeQty}
                  />

                  {recipeRows.length > 0 && (
                    <div
                      style={{
                        padding: '10px 12px',
                        background: D.goldA,
                        border: `1px solid ${D.goldBorder}`,
                        borderRadius: 7,
                        fontSize: '0.75rem',
                        color: D.t1,
                        lineHeight: 1.55,
                      }}
                    >
                      💰 <strong>{t('recipe_totalCost')}</strong>{' '}
                      {tc.fmt.money(
                        recipeRows.reduce((sum, r) => {
                          const ing = allIngredients.find((i) => i.id === r.ingredient_id)
                          return sum + (ing ? r.quantity * ing.cost_per_unit : 0)
                        }, 0),
                      )}
                      {form.price &&
                        form.price > 0 &&
                        (() => {
                          const cost = recipeRows.reduce((sum, r) => {
                            const ing = allIngredients.find((i) => i.id === r.ingredient_id)
                            return sum + (ing ? r.quantity * ing.cost_per_unit : 0)
                          }, 0)
                          const margin = ((form.price - cost) / form.price) * 100
                          return (
                            <span
                              style={{
                                marginLeft: 8,
                                color: margin > 60 ? D.green : margin > 30 ? D.gold : D.red,
                                fontWeight: 700,
                              }}
                            >
                              {t('recipe_margin', { pct: margin.toFixed(0) })}
                            </span>
                          )
                        })()}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
        )}

        {formError && (
          <div
            id={formErrorId}
            role="alert"
            style={{
              background: D.redA,
              border: `1px solid ${D.redBorder}`,
              color: D.redText,
              borderRadius: 9,
              padding: '10px 14px',
              fontSize: '0.84rem',
            }}
          >
            {t(formError)}
          </div>
        )}
        <div
          style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', marginTop: 6, flexWrap: 'wrap' }}
        >
          {/* „Anulează” trece prin aceeași întrebare ca fundalul / Escape / ✕
              (recenzia CodeRabbit pe #352: altfel modificările se pierdeau). */}
          <Button
            variant="secondary"
            onClick={() =>
              void confirmDiscard().then((ok) => {
                if (ok) onClose()
              })
            }
          >
            {tc.t('cancel')}
          </Button>
          {/* „Salvează și adaugă următorul" — doar la create (audit aug 2026:
              30 de produse = 30 de cicluri de modal). După succes modalul rămâne
              deschis, formularul se resetează (păstrând categoria + cota TVA —
              burst-ul e aproape mereu în aceeași secțiune) și focusul revine pe Nume. */}
          {!product && (
            <Button
              variant="secondary"
              onClick={() => void doSave(true)}
              disabled={uploading}
              loading={saving}
            >
              {saving ? t('saving') : t('saveAndNext')}
            </Button>
          )}
          <Button
            variant="primary"
            onClick={() => void doSave(false)}
            disabled={uploading}
            loading={saving}
          >
            {saving ? t('saving') : tc.t('save')}
          </Button>
        </div>
      </div>
      <Toast local toasts={pmToasts} />
    </Modal>
  )
}

// ── RecipeAddForm: inline form for adding ingredient to recipe ───
function RecipeAddForm({
  ingredients,
  onAdd,
}: {
  ingredients: StocksIngredient[]
  onAdd: (ingredientId: string, quantity: number) => void | Promise<void>
}) {
  const { t } = useT(productsNs)
  const [selectedId, setSelectedId] = useState('')
  const [quantity, setQuantity] = useState('')

  function submit() {
    if (selectedId.length === 0 || quantity.length === 0) return
    const q = parseFloat(quantity)
    if (isNaN(q) || q <= 0) return
    void onAdd(selectedId, q)
    setSelectedId('')
    setQuantity('')
  }

  if (ingredients.length === 0) {
    return (
      <div
        style={{
          fontSize: '0.74rem',
          color: D.t3,
          padding: '10px',
          background: D.s3,
          borderRadius: 7,
          textAlign: 'center',
        }}
      >
        {t('recipe_allAdded')}
      </div>
    )
  }

  const sel = ingredients.find((i) => i.id === selectedId)

  return (
    <div
      style={{
        display: 'grid',
        gridTemplateColumns: '1fr 100px 70px',
        gap: 6,
        alignItems: 'center',
      }}
    >
      <select
        aria-label={t('recipe_ingredient')}
        value={selectedId}
        onChange={(e) => setSelectedId(e.target.value)}
        style={{
          padding: '8px 10px',
          background: D.s3,
          border: `1px solid ${D.border}`,
          borderRadius: 7,
          color: D.t1,
          fontSize: '0.82rem',
          fontFamily: D.fontBody,
          height: 36,
        }}
      >
        <option value="">{t('recipe_chooseIngredient')}</option>
        {ingredients.map((i) => (
          <option key={i.id} value={i.id}>
            {i.emoji ?? '🥬'} {i.name}
          </option>
        ))}
      </select>
      <div style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
        <Inp
          label={sel ? t('recipe_quantityOf', { name: sel.name, unit: ingredientUnitLabel(sel.unit, { t }) }) : t('recipe_quantity')}
          value={quantity}
          onChange={setQuantity}
          type="number"
          placeholder="0"
        />
        <span style={{ fontSize: '0.7rem', color: D.t3, whiteSpace: 'nowrap' }}>
          {sel ? ingredientUnitLabel(sel.unit, { t }) : ''}
        </span>
      </div>
      <Button
        variant="primary"
        size="sm"
        onClick={submit}
        disabled={selectedId.length === 0 || quantity.length === 0}
      >
        {t('add')}
      </Button>
    </div>
  )
}

// ── Products Tab ──────────────────────────────────────────────
export default function ProductsTab({
  restaurantId,
  plan,
  onUpgrade,
  userId,
  menuLanguages = [],
  baseLang = 'ro',
  canUseAi,
  canUseAiMenu,
  canManageRecipes,
  surface,
  onOpenVatRates,
  onOpenTranslations,
}: {
  restaurantId: string
  plan: string
  onUpgrade: () => void
  userId: string
  menuLanguages?: string[]
  /** Limba în care e scris meniul (restaurants.language, lotul O6a). */
  baseLang?: string
  // Obligatorii (fără implicit): fiecare apelant decide, după ce PERMITE
  // ai-proxy (netlify/functions/ai-proxy.js):
  //   - `canUseAi` = TOATE funcțiile AI (nutriție, imagine, import, traducere)
  //     — owner/manager; fondatorul în vizită NU (ai-proxy cere membership real
  //     sau acces de agent, iar fondatorul nu le are pe niciunul);
  //   - `canUseAiMenu` = doar munca de meniu: importul din poză și traducerea
  //     (`AGENT_FEATURES`). Îl are și agentul cu acces acordat (has_partner_access,
  //     PR #307); nutriția și imaginea îi dau 403, deci acelea rămân pe `canUseAi`.
  // Rețetele țin de stocuri, pe care partenerul nu le vede (mig 286).
  canUseAi: boolean
  canUseAiMenu: boolean
  canManageRecipes: boolean
  // Ce vede planul (lib/planSurface.ts, lotul P): cota TVA (câmp, badge, CSV)
  // doar pe planul cu bon, Extras & Pereche doar cu comenzi, Rețeta doar cu
  // stocuri. `null` = planul necunoscut → niciuna.
  surface: PlanSurface | null
  // Deschide Setările (unde stau cotele TVA) din nota „toate pe aceeași grupă".
  onOpenVatRates?: () => void
  // „Verifică traducerile” după lotul AI: duce în Meniu → Traduceri (lotul O6c).
  onOpenTranslations?: () => void
}) {
  // Traducătorii SUS, înaintea oricărui return timpuriu: fișa, ordinea,
  // antetul și insigna folosesc aceleași namespace-uri, deci nu suspendă la
  // deschidere (precondiția L4b/L4c). `translations` = traducerile din fișă
  // (ProductTranslations, ExtraTranslations — lotul L5a, partea 2); aici doar
  // ca să fie încărcat înainte ca fișa să se deschidă (clichetul LV10).
  const tr = useT(productsNs)
  const { t, tp } = tr
  const tc = useT(commonNs)
  useT(translationsNs)
  const showVat = surface?.vat === true
  const showExtras = surface?.extras === true
  const showRecipes = canManageRecipes && surface?.stocks === true
  // Lotul AI are sens fără `canUseAi` doar pentru traduceri: fără limbi extra
  // configurate, agentul n-ar avea nimic de generat acolo.
  // Limbile de TRADUCERE: cele active, fără originalul (baza localului, nu
  // româna fixă — recenzia O6a).
  const trLangs = activeTranslationLangs(menuLanguages, baseLang)
  const hasExtraLangs = trLangs.length > 0
  const canBulkAi = canUseAi || (canUseAiMenu && hasExtraLangs)
  const [vatRates, setVatRates] = useState<VatRate[]>([])
  useEffect(() => {
    if (!showVat) return
    void fetchVatRates(restaurantId)
      .then(setVatRates)
      .catch(() => {})
  }, [restaurantId, showVat])
  const vatLabel = (g: number): string => {
    const r = vatRates.find((r) => r.vat_group === (g || 1))
    return r ? `${r.rate_percent}%` : `${g || 1}`
  }
  const { canAddProduct, limits } = usePlanLimits(plan)
  const {
    products,
    loading,
    error,
    create,
    update,
    remove,
    toggleActive,
    toggleSoldOut,
    toggleDailySpecial,
    reorder: reorderProducts,
    refetch: refetchProducts,
    bulkSetActive,
    bulkMove,
    bulkRemove,
  } = useProducts(restaurantId)
  // Fereastra „Ordonează produsele” (lotul O5b, MENU-10).
  const [orderOpen, setOrderOpen] = useState(false)
  const {
    categories,
    error: catError,
    refetch: refetchCats,
    create: createCategory,
  } = useCategories(restaurantId)
  const { toasts, toast } = useToast()
  const [modal, setModal] = useState<Product | 'add' | null>(null)
  const [delId, setDelId] = useState<string | null>(null)
  // id-ul produsului al cărui toggle activ/inactiv e în zbor — dezactivează
  // butonul respectiv cât timp requestul e pending, ca userul să nu dea click
  // de mai multe ori sau să rămână nesigur dacă a mers.
  const [togglingId, setTogglingId] = useState<string | null>(null)
  // Bifele acțiunilor în lot (lotul C4e) și acțiunea în zbor.
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set())
  const [bulkBusy, setBulkBusy] = useState<BulkAction | null>(null)
  const [csvImportOpen, setCsvImportOpen] = useState(false)
  const [aiImportOpen, setAiImportOpen] = useState(false)
  const [aiBulkOpen, setAiBulkOpen] = useState(false)
  const [activeCatRaw, setActiveCat] = useState('all')
  const [search, setSearch] = useState('')
  const canAdd = canAddProduct(products.length)
  const mob = useIsMobile()

  // Numele categoriilor le indexăm O(1) — altfel fiecare rând din listă făcea
  // `categories.find(...)` (O(rânduri × categorii) la fiecare re-randare, ex. tastare).
  // Hooks ÎNAINTE de early-return-ul de eroare (rules-of-hooks): un render cu
  // eroare urmat de unul fără ar schimba ordinea hook-urilor și ar crăpa React.
  const catNameById = useMemo(
    () => new Map(categories.map((c): [string, string] => [c.id, c.name])),
    [categories],
  )
  // Lista filtrată se recalculează DOAR când se schimbă produsele / categoria /
  // căutarea — nu la fiecare re-randare (togglingId, modal, delId etc.).
  // Produsele fără categorie NU apar în meniul clienților (lotul O1a): le
  // numărăm ca să le arătăm un filtru și un avertisment, nu să dispară tăcut.
  const uncategorizedCount = useMemo(
    () => products.filter((p) => !p.category_id).length,
    [products],
  )
  // Filtrul „Fără categorie” revine pe „Toate” când nu mai e niciun produs
  // acolo (ultimul a primit o categorie sau a fost șters): chip-ul dispare, iar
  // lista goală ar spune „Niciun produs încă” pe un meniu plin (recenzia #346).
  const activeCat =
    activeCatRaw === UNCATEGORIZED && uncategorizedCount === 0 ? 'all' : activeCatRaw
  // Și filtrul memorat trece pe „Toate” (recenzia CodeRabbit pe #346): altfel,
  // la următorul produs fără categorie, lista sărea singură înapoi pe filtru.
  useEffect(() => {
    if (activeCatRaw === UNCATEGORIZED && uncategorizedCount === 0) setActiveCat('all')
  }, [activeCatRaw, uncategorizedCount])
  // Căutarea (lotul C4a): pe nume ȘI descriere, fără diacritice („ciorba” găsește
  // „Ciorbă”) și fără spațiile de la capete — aceeași regulă ca meniul
  // oaspetelui. Textul produselor se normalizează o dată pe listă, nu la fiecare tastă.
  const searchIndex = useMemo(() => buildSearchIndex(products, (p) => [p.name, p.description]), [products])
  const searching = search.trim().length > 0
  const filtered = useMemo(
    () =>
      filterSearchIndex(
        searchIndex.filter(({ item: p }) =>
          activeCat === 'all'
            ? true
            : activeCat === UNCATEGORIZED
              ? !p.category_id
              : p.category_id === activeCat,
        ),
        search,
      ),
    [searchIndex, activeCat, search],
  )
  // Un produs nou pornește în categoria filtrată acum, altfel în prima.
  const defaultCategoryId =
    activeCat !== 'all' && activeCat !== UNCATEGORIZED
      ? activeCat
      : (categories[0]?.id ?? null)
  // Categoria a cărei ordine se poate edita: doar una reală, aleasă în filtru.
  const orderCategory = categories.find((c) => c.id === activeCat) ?? null
  const orderCategoryProducts = useMemo(
    () =>
      orderCategory
        ? products
            .filter((p) => p.category_id === orderCategory.id)
            .map((p) => ({ id: p.id, name: p.name }))
        : [],
    [products, orderCategory],
  )

  // Cu fișa deschisă, o reîmprospătare picată (după o poză AI / o rețetă
  // salvată) NU are voie să demonteze fișa și modificările nesalvate din ea
  // (recenzia CodeRabbit pe #352): eroarea apare după ce fișa se închide.
  if ((error || catError) && !modal)
    return (
      <QueryError
        message={error || catError || t('unknownError')}
        onRetry={() => {
          refetchProducts()
          refetchCats()
        }}
      />
    )

  // Întoarce succesul ca modalul să decidă (opts.keepOpen = „Salvează și adaugă
  // următorul": modalul rămâne deschis și își resetează singur formularul).
  // Eșecul pleacă prin reporterul modalului (toast-ul din dialog); fără el,
  // fallback pe toast-ul global, ca un alt apelant să nu piardă mesajul.
  const handleSave = async (form: Partial<Product>, opts?: ProductSaveOpts): Promise<boolean> => {
    const fail = (message: string) => {
      if (opts?.onError) opts.onError(message)
      else toast(message, 'error')
    }
    if (modal === 'add') {
      const { error: e } = await create(form)
      if (e) {
        fail(describeProductError(e, tr, tc))
        return false
      }
      // Telemetria funelului (audit aug 2026): pasul „introdu meniul" nu era
      // măsurat deloc. track e no-op fără consimțământ analytics; zero PII.
      track('product_created', { ui_source: 'products_tab' })
      toast(t('toast_added'))
      if (!opts?.keepOpen) setModal(null)
      return true
    } else if (modal) {
      const opened = modal as Product
      // Traducerile NESCHIMBATE nu pleacă (lotul O6c): o editare de preț nu mai
      // rescrie `translations` cu valoarea de la deschiderea fișei — peste o
      // traducere salvată între timp din Meniu → Traduceri sau din alt tab.
      const payload: Partial<Product> = { ...form }
      if (JSON.stringify(form.translations ?? null) === JSON.stringify(opened.translations ?? null)) {
        delete payload.translations
      }
      const { error: e } = await update(opened.id, payload)
      if (e) {
        fail(describeProductError(e, tr, tc))
        return false
      }
      // „Epuizat” NU pleacă în PATCH-ul formularului (mig 313): doar dacă omul
      // a mutat comutatorul în formular, starea aleasă trece prin RPC.
      const soldOutTarget = soldOutFormTarget(opened, form)
      if (soldOutTarget !== null) {
        const r = await toggleSoldOut(opened.id, !soldOutTarget)
        if (r.error) {
          fail(describeProductError(r.error, tr, tc))
          return false
        }
      }
      toast(t('toast_updated'))
      setModal(null)
      return true
    }
    return false
  }
  // Creare categorie inline din modalul de produs — refolosește helper-ul
  // existent useCategories.create (care reîncarcă și lista), fără apel supabase nou.
  const handleCreateCategoryInline = async (
    name: string,
    onError?: (message: string) => void,
  ): Promise<string | null> => {
    const r = await createCategory({ name })
    if (r.error || !r.data) {
      const message = describeProductError(r.error, tr, tc, t('err_categoryCreate'))
      if (onError) onError(message)
      else toast(message, 'error')
      return null
    }
    return (r.data as { id: string }).id
  }
  const handleDelete = async () => {
    if (!delId) return
    const { error: e } = await remove(delId)
    if (e) toast(describeProductError(e, tr, tc), 'error')
    else toast(t('toast_deleted'))
    setDelId(null)
  }
  const handleToggleActive = async (p: Product) => {
    setTogglingId(p.id)
    try {
      const { error } = await toggleActive(p.id, p.is_active)
      if (!error) toast(p.is_active ? t('toast_deactivated') : t('toast_activated'))
      else toast(describeProductError(error, tr, tc), 'error')
    } finally {
      setTogglingId(null)
    }
  }

  // ── Acțiuni în lot (lotul C4e) ────────────────────────────
  // Ținta = bifele ∩ ce e AFIȘAT (lib/productBulk): un produs bifat și ascuns
  // apoi de filtru/căutare nu se șterge/mută fără să-l vezi.
  const bulkTargets = visibleSelection(selected, filtered)
  const bulkAllSelected = filtered.length > 0 && bulkTargets.length === filtered.length
  const toggleSelected = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  // Un singur drum pentru toate acțiunile: blochează bara, raportează succesul
  // sau eroarea (cu „doar X din Y” pe un lot aplicat parțial — lista e deja
  // reîncărcată din server, deci arată exact ce s-a aplicat) și scoate din
  // selecție doar produsele țintite.
  const runBulkAction = async (
    kind: BulkAction,
    run: (ids: string[]) => Promise<BulkResult>,
    success: (n: number) => string,
  ) => {
    const ids = bulkTargets
    if (ids.length === 0 || bulkBusy) return
    setBulkBusy(kind)
    try {
      const r = await run(ids)
      if (r.error) {
        const why = describeProductError(r.error, tr, tc, t('bulk_err'))
        toast(r.done > 0 ? `${t('bulk_partial', { done: r.done, total: r.requested })} ${why}` : why, 'error')
      } else {
        toast(success(r.done))
      }
      setSelected((prev) => {
        const next = new Set(prev)
        for (const id of ids) next.delete(id)
        return next
      })
    } finally {
      setBulkBusy(null)
    }
  }
  const handleBulkDelete = async () => {
    const n = bulkTargets.length
    if (n === 0 || bulkBusy) return
    const ok = await confirmDialog({
      title: tp('bulk_deleteTitle', n),
      description: t('bulk_deleteDesc'),
      confirmLabel: tc.t('delete'),
      cancelLabel: tc.t('cancel'),
      destructive: true,
    })
    if (!ok) return
    await runBulkAction('delete', bulkRemove, (k) => tp('bulk_doneDeleted', k))
  }
  const handleBulkMove = (categoryId: string) => {
    const cat = catNameById.get(categoryId) ?? ''
    void runBulkAction(
      'move',
      (ids) => bulkMove(ids, categoryId),
      (k) => tp('bulk_doneMoved', k, { cat }),
    )
  }

  // ── Mobile: card layout. Desktop: table grid ──────────────
  const gridCols = mob ? '1fr auto' : '2fr 1fr 80px 80px 150px'

  // Recenzia pe #334: sub Planul 3 cota TVA nu se clasifică nicăieri (produsele
  // noi primesc grupa 1, CSV-ul ignoră coloana), deci la trecerea pe Fiscalizare
  // tot meniul ar fi pe grupa 1 — bonuri pe grupă greșită, TVA subdeclarat la
  // alcool, fără niciun semnal. Pe planul cu bon, ≥ 3 produse active TOATE pe
  // aceeași grupă = o notă de o linie deasupra listei. Mixt → tăcere.
  const activeProducts = products.filter((p) => p.is_active)
  const firstGroup = activeProducts.length > 0 ? (activeProducts[0].vat_group ?? 1) : null
  const singleVatGroup =
    showVat &&
    firstGroup != null &&
    activeProducts.length >= 3 &&
    activeProducts.every((p) => (p.vat_group ?? 1) === firstGroup)
      ? firstGroup
      : null
  const singleVatRate =
    singleVatGroup != null ? vatRates.find((r) => r.vat_group === singleVatGroup) : undefined
  const singleVatLabel = singleVatRate
    ? `${singleVatRate.label} ${singleVatRate.rate_percent}%`
    : t('list_vatGroup', { n: singleVatGroup ?? 1 })

  return (
    <div>
      <Toast toasts={toasts} />
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'flex-start',
          marginBottom: 20,
          flexWrap: 'wrap',
          gap: 12,
        }}
      >
        <div>
          <p style={{ color: D.t3, fontSize: '0.78rem', marginTop: 3 }}>
            {t('list_summary', { total: products.length, active: products.filter((p) => p.is_active).length })}
          </p>
        </div>
        {/* Pe un catalog GOL antetul nu are butoane: starea goală de mai jos are
            exact aceleași acțiuni (poză, manual, CSV), iar „Generează AI" n-ar
            avea pe ce lucra. Înainte: 4 butoane aici + 2 jos = 6 căi spre
            același lucru (audit UX oct 2026). */}
        {!loading && products.length > 0 && (
          <ProductsToolbar
            mobile={mob}
            canAdd={canAdd}
            onAdd={() => setModal('add')}
            onUpgrade={onUpgrade}
            onImportPhoto={canUseAiMenu ? () => setAiImportOpen(true) : undefined}
            onImportCsv={() => setCsvImportOpen(true)}
            onBulkAi={canBulkAi ? () => setAiBulkOpen(true) : undefined}
          />
        )}
      </div>
      <div
        style={{
          display: 'flex',
          gap: 8,
          marginBottom: 14,
          flexWrap: 'wrap',
          alignItems: 'center',
        }}
      >
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t('list_search')}
          aria-label={t('list_searchAria')}
          style={{
            ...inp,
            flex: '1 1 160px',
            maxWidth: mob ? '100%' : 260,
            height: 40,
            fontSize: '0.85rem',
          }}
        />
        {/* Chip-urile de categorie: strip cu scroll orizontal (nu se mai înghesuie
            pe ecrane înguste) + ținte de atingere ≥44px pentru mobil. */}
        <div
          style={{
            display: 'flex',
            gap: 8,
            overflowX: 'auto',
            flex: '1 1 240px',
            minWidth: 0,
            paddingBottom: 2,
          }}
        >
          {/* O singură formă de chip pentru „Toate", „Fără categorie" și
              categoriile reale; „Fără categorie" e chihlimbar fiindcă e un
              avertisment (produsele de acolo nu apar în meniu), nu o categorie. */}
          {[
            { id: 'all', label: t('list_all'), warn: false },
            ...(uncategorizedCount === 0
              ? []
              : [{ id: UNCATEGORIZED, label: t('list_uncategorized', { n: uncategorizedCount }), warn: true }]),
            ...categories.map((c) => ({
              id: c.id,
              label: [c.emoji, c.name].filter(Boolean).join(' '),
              warn: false,
            })),
          ].map((chip) => {
            const on = activeCat === chip.id
            return (
              <button
                key={chip.id}
                onClick={() => setActiveCat(chip.id)}
                aria-pressed={on}
                style={btn({
                  height: 44,
                  padding: '0 14px',
                  fontSize: '0.78rem',
                  background: on ? (chip.warn ? D.amberA : D.goldA) : D.s2,
                  color: chip.warn ? D.amber : on ? D.goldL : D.t2,
                  border: `1px solid ${
                    chip.warn ? (on ? D.amber : D.amberBorder) : on ? D.goldBorder : D.border
                  }`,
                })}
              >
                {chip.label}
              </button>
            )
          })}
        </div>
      </div>
      {/* Ordinea produselor din categoria aleasă (MENU-10): niciun ecran nu o
          putea schimba. Doar pe o categorie reală, fără căutare. */}
      {orderCategory && !searching && orderCategoryProducts.length >= 2 && (
        <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: 10 }}>
          <Button variant="secondary" size="sm" onClick={() => setOrderOpen(true)}>
            {t('list_reorder')}
          </Button>
        </div>
      )}
      {orderOpen && orderCategory && (
        <ProductOrderModal
          categoryName={orderCategory.name}
          products={orderCategoryProducts}
          onClose={() => setOrderOpen(false)}
          onSave={async (ids) => {
            const { error: e } = await reorderProducts(ids)
            if (e) {
              toast(describeProductError(e, tr, tc, t('err_orderSave')), 'error')
              return false
            }
            toast(t('toast_orderSaved'))
            return true
          }}
        />
      )}
      {singleVatGroup != null && (
        <div
          role="note"
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            flexWrap: 'wrap',
            fontSize: '0.78rem',
            color: D.t2,
            background: D.s2,
            border: `1px solid ${D.amberBorder}`,
            borderRadius: 10,
            padding: '8px 12px',
            marginBottom: 12,
          }}
        >
          <Icon name="info" size={14} color={D.amber} />
          <span style={{ flex: '1 1 240px' }}>
            {t('list_vatNote', { label: singleVatLabel })}
          </span>
          {onOpenVatRates && (
            <button
              type="button"
              onClick={onOpenVatRates}
              style={btn({
                height: 32,
                padding: '0 10px',
                fontSize: '0.74rem',
                background: 'transparent',
                color: D.gold,
                border: `1px solid ${D.goldBorder}`,
              })}
            >
              {t('list_vatSee')}
            </button>
          )}
        </div>
      )}
      {!loading && (
        <ProductBulkBar
          visibleCount={filtered.length}
          selectedCount={bulkTargets.length}
          allSelected={bulkAllSelected}
          categories={categories}
          busy={bulkBusy}
          onToggleAll={() => setSelected((prev) => toggleAllVisible(prev, filtered))}
          onClear={() => setSelected(new Set())}
          onActivate={() =>
            void runBulkAction('activate', (ids) => bulkSetActive(ids, true), (k) => tp('bulk_doneActivated', k))
          }
          onDeactivate={() =>
            void runBulkAction('deactivate', (ids) => bulkSetActive(ids, false), (k) => tp('bulk_doneDeactivated', k))
          }
          onMove={handleBulkMove}
          onDelete={() => void handleBulkDelete()}
        />
      )}
      <div
        style={{
          background: D.s2,
          border: `1px solid ${D.border}`,
          borderRadius: 14,
          overflow: 'hidden',
        }}
      >
        {/* Table header — hidden on mobile */}
        {!mob && (
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: gridCols,
              padding: '10px 20px',
              background: D.s3,
              borderBottom: `1px solid ${D.border}`,
            }}
          >
            {COLUMN_KEYS.map((h) => (
              <div
                key={h}
                style={{
                  fontSize: '0.7rem',
                  color: D.t3,
                  fontWeight: 500,
                  textTransform: 'uppercase',
                  letterSpacing: '0.06em',
                }}
              >
                {t(h)}
              </div>
            ))}
          </div>
        )}
        {loading ? (
          <div style={{ padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 10 }}>
            <Skeleton variant="table-row" count={5} />
          </div>
        ) : filtered.length === 0 ? (
          // Pe un catalog gol starea goală e SINGURUL loc cu acțiuni (antetul
          // nu le mai are) — deci le arată și când în căutare s-a tastat ceva.
          <EmptyState
            icon={searching && products.length > 0 ? 'search' : 'menu'}
            title={searching && products.length !== 0 ? t('empty_noMatch') : t('empty_none')}
            description={searching && products.length !== 0 ? t('empty_noMatchDesc') : t('empty_noneDesc')}
            action={
              !searching || products.length === 0 ? (
                // Importul din poză = acțiunea PRIMARĂ pe meniu gol (audit aug
                // 2026): cine are meniul în mână îl fotografiază, nu tastează
                // 30 de produse; adăugarea manuală rămâne alături, secundară.
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'center' }}>
                  {canUseAiMenu && (
                    <Button
                      variant="primary"
                      size="sm"
                      icon={<Icon name="camera" size={16} />}
                      onClick={() => setAiImportOpen(true)}
                    >
                      {t('empty_importPhoto')}
                    </Button>
                  )}
                  {/* Fără AI, adăugarea manuală devine acțiunea principală. */}
                  <Button
                    variant={canUseAiMenu ? 'secondary' : 'primary'}
                    size="sm"
                    icon={<Icon name="plus" size={16} />}
                    onClick={() => {
                      if (!canAdd) {
                        onUpgrade()
                        return
                      }
                      setModal('add')
                    }}
                  >
                    {t('empty_addManual')}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    icon={<Icon name="download" size={16} />}
                    onClick={() => setCsvImportOpen(true)}
                  >
                    {t('empty_importCsv')}
                  </Button>
                </div>
              ) : undefined
            }
          />
        ) : (
          filtered.map((p, i) =>
            mob ? (
              /* ── Mobile: compact card ── */
              <div
                key={p.id}
                style={{
                  padding: '12px 14px',
                  borderBottom: i < filtered.length - 1 ? `1px solid ${D.border}` : 'none',
                  opacity: p.is_sold_out ? 0.5 : 1,
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                  <ProductSelectBox
                    name={p.name}
                    checked={selected.has(p.id)}
                    disabled={bulkBusy !== null}
                    onChange={() => toggleSelected(p.id)}
                  />
                  <ProductThumb imageUrl={p.image_url} emoji={p.emoji} />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div
                      style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}
                    >
                      <span style={{ fontSize: '0.875rem', color: D.t1, fontWeight: 500 }}>
                        {p.name}
                      </span>
                      {p.is_daily_special && (
                        <span
                          style={{
                            fontSize: '0.6rem',
                            background: D.goldA,
                            color: D.gold,
                            padding: '1px 6px',
                            borderRadius: 4,
                            fontWeight: 600,
                          }}
                        >
                          ⭐
                        </span>
                      )}
                      {p.is_sold_out && (
                        <span
                          title={
                            p.sold_out_source === 'stock'
                              ? t('list_soldOutStockTitle')
                              : t('list_soldOutManualTitle')
                          }
                          style={{
                            fontSize: '0.6rem',
                            background: D.redA,
                            color: D.red,
                            padding: '1px 6px',
                            borderRadius: 4,
                            fontWeight: 600,
                          }}
                        >
                          {t(soldOutBadgeKey(p.sold_out_source))}
                        </span>
                      )}
                      {!p.is_sold_out && p.sold_out_source === 'manual' && (
                        <span
                          title={t('list_unblockedTitle')}
                          style={{
                            fontSize: '0.6rem',
                            background: D.amberA,
                            color: D.amber,
                            padding: '1px 6px',
                            borderRadius: 4,
                            fontWeight: 600,
                          }}
                        >
                          {t('list_unblocked')}
                        </span>
                      )}
                    </div>
                    <div style={{ fontSize: '0.75rem', color: D.t3 }}>
                      {p.category_id ? (
                        catNameById.get(p.category_id) || '—'
                      ) : (
                        <NotOnMenuBadge />
                      )}
                    </div>
                  </div>
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      alignItems: 'flex-end',
                      flexShrink: 0,
                      gap: 2,
                    }}
                  >
                    <div style={{ fontSize: '0.9rem', color: D.gold, fontWeight: 600 }}>
                      {tc.fmt.money(p.price)}
                    </div>
                    {showVat && (
                      <div style={{ fontSize: '0.62rem', color: D.t3, fontWeight: 500 }}>
                        {t('list_vat', { rate: vatLabel(p.vat_group ?? 1) })}
                      </div>
                    )}
                  </div>
                </div>
                <div style={{ display: 'flex', gap: 6, justifyContent: 'flex-end' }}>
                  <button
                    onClick={() => void handleToggleActive(p)}
                    disabled={togglingId === p.id}
                    aria-label={p.is_active ? t('list_deactivate') : t('list_activate')}
                    style={{
                      minHeight: 44,
                      borderRadius: 7,
                      background: 'transparent',
                      border: `1px solid ${D.border}`,
                      color: p.is_active ? D.green : D.t3,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: togglingId === p.id ? 'wait' : 'pointer',
                      fontSize: '0.7rem',
                      padding: '0 12px',
                      gap: 4,
                      opacity: togglingId === p.id ? 0.6 : 1,
                    }}
                  >
                    {togglingId === p.id ? (
                      <Spinner size="sm" label={t('list_toggling')} />
                    ) : (
                      <span
                        style={{
                          width: 6,
                          height: 6,
                          borderRadius: '50%',
                          background: p.is_active ? D.green : D.t3,
                        }}
                      />
                    )}
                    {p.is_active ? t('list_active') : t('list_inactive')}
                  </button>
                  <button
                    onClick={() => setModal(p)}
                    aria-label={t('list_editAria')}
                    title={tc.t('edit')}
                    style={{
                      width: 44,
                      height: 44,
                      borderRadius: 7,
                      background: D.s4,
                      border: `1px solid ${D.border}`,
                      color: D.t2,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    <Icon name="edit" size={18} />
                  </button>
                  <button
                    onClick={() => setDelId(p.id)}
                    aria-label={t('list_deleteAria')}
                    title={tc.t('delete')}
                    style={{
                      width: 44,
                      height: 44,
                      borderRadius: 7,
                      background: D.s4,
                      border: `1px solid ${D.border}`,
                      color: D.t2,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    <Icon name="trash" size={18} />
                  </button>
                </div>
              </div>
            ) : (
              /* ── Desktop: table row ── */
              <div
                key={p.id}
                style={{
                  display: 'grid',
                  gridTemplateColumns: gridCols,
                  padding: '12px 20px',
                  borderBottom: i < filtered.length - 1 ? `1px solid ${D.border}` : 'none',
                  alignItems: 'center',
                  opacity: p.is_sold_out ? 0.5 : 1,
                }}
                onMouseEnter={(e) => (e.currentTarget.style.background = D.s3)}
                onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <ProductSelectBox
                    name={p.name}
                    checked={selected.has(p.id)}
                    disabled={bulkBusy !== null}
                    onChange={() => toggleSelected(p.id)}
                  />
                  <ProductThumb imageUrl={p.image_url} emoji={p.emoji} />
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span style={{ fontSize: '0.875rem', color: D.t1, fontWeight: 500 }}>
                        {p.name}
                      </span>
                      {p.is_daily_special && (
                        <span
                          style={{
                            fontSize: '0.6rem',
                            background: D.goldA,
                            color: D.gold,
                            padding: '1px 6px',
                            borderRadius: 4,
                            fontWeight: 600,
                          }}
                        >
                          {t('list_special')}
                        </span>
                      )}
                      {p.is_sold_out && (
                        <span
                          title={
                            p.sold_out_source === 'stock'
                              ? t('list_soldOutStockTitle')
                              : t('list_soldOutManualTitle')
                          }
                          style={{
                            fontSize: '0.6rem',
                            background: D.redA,
                            color: D.red,
                            padding: '1px 6px',
                            borderRadius: 4,
                            fontWeight: 600,
                          }}
                        >
                          {t(soldOutBadgeKey(p.sold_out_source))}
                        </span>
                      )}
                      {!p.is_sold_out && p.sold_out_source === 'manual' && (
                        <span
                          title={t('list_unblockedTitle')}
                          style={{
                            fontSize: '0.6rem',
                            background: D.amberA,
                            color: D.amber,
                            padding: '1px 6px',
                            borderRadius: 4,
                            fontWeight: 600,
                          }}
                        >
                          {t('list_unblocked')}
                        </span>
                      )}
                    </div>
                    {p.description && (
                      <div
                        style={{
                          fontSize: '0.72rem',
                          color: D.t3,
                          maxWidth: 200,
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                          whiteSpace: 'nowrap',
                        }}
                      >
                        {p.description}
                      </div>
                    )}
                  </div>
                </div>
                <div style={{ fontSize: '0.8rem', color: D.t2 }}>
                  {p.category_id ? catNameById.get(p.category_id) || '—' : <NotOnMenuBadge />}
                </div>
                <div>
                  <div style={{ fontSize: '0.875rem', color: D.t1, fontWeight: 500 }}>
                    {tc.fmt.money(p.price)}
                  </div>
                  {showVat && (
                    <div style={{ fontSize: '0.65rem', color: D.t3, fontWeight: 500, marginTop: 2 }}>
                      {t('list_vat', { rate: vatLabel(p.vat_group ?? 1) })}
                    </div>
                  )}
                </div>
                <button
                  onClick={() => void handleToggleActive(p)}
                  disabled={togglingId === p.id}
                  style={{
                    background: 'transparent',
                    border: 'none',
                    cursor: togglingId === p.id ? 'wait' : 'pointer',
                    textAlign: 'left',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: 6,
                    opacity: togglingId === p.id ? 0.6 : 1,
                  }}
                >
                  {togglingId === p.id && <Spinner size="sm" label={t('list_toggling')} />}
                  <span
                    style={{
                      padding: '3px 10px',
                      borderRadius: 100,
                      fontSize: '0.72rem',
                      fontWeight: 500,
                      background: p.is_active ? D.greenA : D.s3,
                      color: p.is_active ? D.green : D.t3,
                      border: `1px solid ${p.is_active ? D.greenBorder : D.border}`,
                    }}
                  >
                    {p.is_active ? t('list_active') : t('list_inactive')}
                  </span>
                </button>
                <div style={{ display: 'flex', gap: 4 }}>
                  <button
                    onClick={async () => {
                      const r = await toggleSoldOut(p.id, p.is_sold_out)
                      if (r.error) toast(describeProductError(r.error, tr, tc, t('err_update')), 'error')
                      else toast(p.is_sold_out ? t('toast_available') : t('toast_soldOut'))
                    }}
                    aria-label={p.is_sold_out ? t('list_markAvailable') : t('list_markSoldOut')}
                    title={p.is_sold_out ? t('list_markAvailable') : t('list_markSoldOut')}
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 7,
                      background: p.is_sold_out ? D.redA : D.s4,
                      border: `1px solid ${p.is_sold_out ? D.redBorder : D.border}`,
                      color: p.is_sold_out ? D.red : D.t3,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    <Icon name="alert" size={15} />
                  </button>
                  <button
                    onClick={async () => {
                      const r = await toggleDailySpecial(p.id, p.is_daily_special)
                      if (r.error) toast(describeProductError(r.error, tr, tc, t('err_update')), 'error')
                      else toast(p.is_daily_special ? t('toast_normal') : t('toast_special'))
                    }}
                    aria-label={p.is_daily_special ? t('list_unmarkSpecial') : t('list_markSpecial')}
                    title={p.is_daily_special ? t('list_unmarkSpecial') : t('list_markSpecial')}
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 7,
                      background: p.is_daily_special ? D.goldA : D.s4,
                      border: `1px solid ${p.is_daily_special ? D.goldBorder : D.border}`,
                      color: p.is_daily_special ? D.gold : D.t3,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    <Icon name="star" size={15} />
                  </button>
                  <button
                    onClick={() => setModal(p)}
                    aria-label={t('list_editAria')}
                    title={tc.t('edit')}
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 7,
                      background: D.s4,
                      border: `1px solid ${D.border}`,
                      color: D.t2,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    <Icon name="edit" size={15} />
                  </button>
                  <button
                    onClick={() => setDelId(p.id)}
                    aria-label={t('list_deleteAria')}
                    title={tc.t('delete')}
                    style={{
                      width: 30,
                      height: 30,
                      borderRadius: 7,
                      background: D.s4,
                      border: `1px solid ${D.border}`,
                      color: D.t2,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      cursor: 'pointer',
                    }}
                  >
                    <Icon name="trash" size={15} />
                  </button>
                </div>
              </div>
            ),
          )
        )}
      </div>
      {modal && (
        <ProductModal
          product={modal === 'add' ? null : (modal as Product)}
          categories={categories}
          onSave={handleSave}
          onCreateCategory={handleCreateCategoryInline}
          onClose={() => setModal(null)}
          restaurantId={restaurantId}
          userId={userId}
          menuLanguages={trLangs}
          baseLang={baseLang}
          defaultCategoryId={defaultCategoryId}
          canUseAi={canUseAi}
          canTranslateAi={canUseAiMenu}
          canManageRecipes={showRecipes}
          showVat={showVat}
          showExtras={showExtras}
          onServerChange={() => void refetchProducts()}
          // Ieșirea spre cote: închide fișa (nesalvată) și deschide Setările.
          onOpenVatRates={
            onOpenVatRates
              ? () => {
                  setModal(null)
                  onOpenVatRates()
                }
              : undefined
          }
        />
      )}
      {csvImportOpen && (
        <Suspense fallback={null}>
          <ProductsCsvImport
            restaurantId={restaurantId}
            remainingSlots={Math.max(0, limits.max_products - products.length)}
            showVat={showVat}
            existingCategories={categories.map((c) => ({ id: c.id, name: c.name, emoji: c.emoji }))}
            onClose={() => setCsvImportOpen(false)}
            onDone={(n) => {
              setCsvImportOpen(false)
              toast(tp('toast_imported', n))
              refetchProducts()
              refetchCats()
            }}
          />
        </Suspense>
      )}
      {aiImportOpen && canUseAiMenu && (
        <Suspense fallback={null}>
          <AiMenuImport
            restaurantId={restaurantId}
            // Plafonul planului se verifică ÎNAINTE de salvare (UN singur mesaj).
            remainingSlots={Math.max(0, limits.max_products - products.length)}
            onImported={(count) =>
              track('product_imported_ai', { count, ui_source: 'products_tab' })
            }
            // Eroarea AI nu mai e fundătură: ieșiri directe spre CSV / manual.
            onFallbackCsv={() => {
              setAiImportOpen(false)
              setCsvImportOpen(true)
            }}
            onFallbackManual={() => {
              setAiImportOpen(false)
              if (!canAdd) {
                onUpgrade()
                return
              }
              setModal('add')
            }}
            onClose={() => {
              setAiImportOpen(false)
              refetchProducts()
              // Importul poate crea și categorii — împrospătăm și lista lor,
              // altfel select-ul din modalul de produs rămâne stale.
              refetchCats()
            }}
          />
        </Suspense>
      )}
      {aiBulkOpen && canBulkAi && (
        <Suspense fallback={null}>
          <AiBulkGenerate
            restaurantId={restaurantId}
            products={products}
            categories={categories}
            menuLanguages={menuLanguages}
            baseLang={baseLang}
            onClose={() => setAiBulkOpen(false)}
            onDone={() => refetchProducts()}
            translateOnly={!canUseAi}
            onOpenTranslations={onOpenTranslations}
          />
        </Suspense>
      )}
      {delId && (
        <Modal title={t('del_title')} onClose={() => setDelId(null)} width={380}>
          <p style={{ color: D.t2, marginBottom: 22 }}>
            {fillNodes(t('del_question'), {
              name: <strong style={{ color: D.t1 }}>{products.find((p) => p.id === delId)?.name}</strong>,
            })}
          </p>
          <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
            <Button variant="secondary" onClick={() => setDelId(null)}>
              {tc.t('cancel')}
            </Button>
            <Button variant="danger" onClick={handleDelete}>
              {tc.t('delete')}
            </Button>
          </div>
        </Modal>
      )}
    </div>
  )
}
