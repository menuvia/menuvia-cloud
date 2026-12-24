// AiMenuImport — import meniu din poze (Faza D; upgrade audit aug 2026)
// Userul încarcă până la 4 poze cu meniul (paginile) → AI (vision, prin
// ai-proxy) extrage produsele CU categoriile lor → ecran de REVIZUIRE editabil
// → creare categorii lipsă + inserare în bulk prin useProducts (respectă RLS).
//
// Cele 3 reparații din audit (fluxul-vedetă de onboarding era sabotat exact
// la primul contact):
//  1. MULTI-POZĂ: meniurile reale au 4–8 pagini; toate pozele intră într-UN
//     singur apel AI (o singură lovitură de cotă), nu N rulări manuale.
//  2. COMPRESIE client-side (canvas, max 1800px, JPEG): pozele de telefon de
//     4–8MB picau pe limita de 5MB; acum intră lejer și N pagini în payload.
//  3. CATEGORII: AI-ul întoarce și secțiunea din meniu; potrivim automat cu
//     categoriile existente (case-insensitive) și oferim „➕ (nouă)" pentru
//     rest — zero dropdown-uri manuale pe 100 de produse.
//
// Pachetul 10 (agentul lucrează de la distanță — importul e munca lui de zi cu zi):
//  4. NU PIERDE MUNCA: draftul extras se păstrează în sessionStorage (fail-open,
//     lib/aiImportDraft.ts) și se poate relua; un tap pe fundal nu mai închide
//     ecranul de revizuire.
//  5. PLAFONUL PLANULUI: se verifică înainte de salvare (`remainingSlots`) și
//     produce UN singur mesaj; o respingere de la server nu mai cade pe N inserări
//     care eșuează fiecare cu mesajul ei.
//  6. Promptul urmează moneda și limba de BAZĂ ale restaurantului (nu „prețuri în lei”).
//  7. PESTE PLAFON, o singură apăsare: „Păstrează primele N” debifează ce nu
//     încape (în ordinea meniului), iar produsele debifate așa NU se pierd —
//     rămân în draft, bifate, pentru după trecerea la un plan superior. Pe
//     planul gratuit un meniu real (25 de produse, plafon 15) cerea altfel 10
//     debifări de mână, iar onboarding-ul nici nu trimitea plafonul.
//
// Lotul L5a2: textele vin din namespace-ul `imports` (+ „Închide”/„Înapoi” din
// `common`). Componenta e LENEȘĂ și montată sub propriul `<Suspense>` (fila
// Produse, onboarding-ul sub FunnelLangProvider), deci `useT` o suspendă pe ea
// până sosește dicționarul, nu ecranul de dedesubt. Erorile și problemele se
// țin ca DATE (`MenuImportError`, `ImportIssue`) și se traduc la randare.
import { useState, useEffect } from 'react'
import { useBodyScrollLock } from '../hooks/useBodyScrollLock'
import { D } from '../lib/constants'
import { useIsMobile } from '../hooks/useIsMobile'
import { useProducts, useCategories } from '../hooks/useData'
import { aiMenuImport, type AiPart } from '../lib/ai'
import { supabase } from '../lib/supabase'
import { confirm as confirmDialog } from './ui/confirm'
import {
  buildMenuImportPrompt,
  clearImportDraft,
  isProductLimitError,
  isSelectedDraft,
  loadImportDraft,
  overLimitIndices,
  productLimitState,
  reconcileDraftCategories,
  remainingAfterImport,
  saveImportDraft,
  uploadLocked,
  type ImportDraftProduct as DraftProduct,
  type StoredImportDraft,
} from '../lib/aiImportDraft'
import {
  fileReadError,
  importIssueText,
  menuImportErrorText,
  productLimitText,
  type ImportIssue,
  type MenuImportError,
} from '../lib/importMessages'
import { useT } from '../i18n/useT'
import { commonNs } from '../i18n/ns/common'
import { importsNs } from '../i18n/ns/imports'
import { alpha } from '../lib/color'

interface RestaurantMeta {
  currency: string | null
  language: string | null
}

// Moneda și limba de BAZĂ ale restaurantului, pentru promptul AI. Nu aruncă
// niciodată: pe orice eroare cădem pe RON/ro (comportamentul de dinainte).
async function fetchRestaurantMeta(restaurantId: string): Promise<RestaurantMeta> {
  try {
    const { data, error } = await supabase
      .from('restaurants')
      .select('currency, language')
      .eq('id', restaurantId)
      .maybeSingle()
    if (error || !data) return { currency: null, language: null }
    const row = data as { currency?: string | null; language?: string | null }
    return { currency: row.currency ?? null, language: row.language ?? null }
  } catch {
    return { currency: null, language: null }
  }
}

const MAX_PHOTOS = 4
// Baza64 combinată ≤ ~4,2MB: sub limita de body a funcției Netlify (~6MB)
// cu marjă pentru restul payload-ului.
const MAX_TOTAL_BASE64 = 4_200_000

function fileToBase64(file: File): Promise<{ media_type: string; data: string }> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const result = String(reader.result || '')
      const comma = result.indexOf(',')
      resolve({ media_type: file.type || 'image/jpeg', data: comma >= 0 ? result.slice(comma + 1) : result })
    }
    reader.onerror = () => reject(fileReadError())
    reader.readAsDataURL(file)
  })
}

// Redimensionează + recomprimă poza pe canvas (max 1800px latura mare, JPEG).
// Pozele direct din cameră au 4–8MB — fără compresie picau pe limita de 5MB
// și făceau multi-poza imposibilă. Dacă browserul nu poate decoda formatul
// (ex. HEIC pe unele desktop-uri), cădem pe fișierul original nemodificat.
async function prepareImage(file: File): Promise<{ media_type: string; data: string }> {
  try {
    const bitmap = await createImageBitmap(file)
    const maxSide = 1800
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
    const w = Math.max(1, Math.round(bitmap.width * scale))
    const h = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = document.createElement('canvas')
    canvas.width = w
    canvas.height = h
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('canvas indisponibil')
    ctx.drawImage(bitmap, 0, 0, w, h)
    bitmap.close()
    const dataUrl = canvas.toDataURL('image/jpeg', 0.82)
    const comma = dataUrl.indexOf(',')
    return { media_type: 'image/jpeg', data: dataUrl.slice(comma + 1) }
  } catch {
    return fileToBase64(file)
  }
}

// Validează output-ul AI (array de produse) → drafturi tipate.
function parseDrafts(text: string): DraftProduct[] {
  const clean = text.replace(/```json|```/g, '').trim()
  let parsed: unknown
  try {
    parsed = JSON.parse(clean)
  } catch {
    // încearcă să extragă primul array din text
    const m = clean.match(/\[[\s\S]*\]/)
    if (!m) return []
    try { parsed = JSON.parse(m[0]) } catch { return [] }
  }
  if (!Array.isArray(parsed)) return []
  return parsed
    .filter((p): p is Record<string, unknown> => !!p && typeof p === 'object' && typeof (p as Record<string, unknown>).name === 'string')
    .slice(0, 200)
    .map((p) => ({
      name: String(p.name).slice(0, 200),
      description: p.description == null ? '' : String(p.description).slice(0, 1000),
      price: Number.isFinite(Number(p.price)) && Number(p.price) >= 0 ? Number(p.price) : 0,
      emoji: typeof p.emoji === 'string' ? p.emoji.slice(0, 8) : '',
      category_id: '',
      category_name: typeof p.category === 'string' ? p.category.trim().slice(0, 80) : '',
      include: true,
    }))
}

export default function AiMenuImport({
  restaurantId,
  onClose,
  onImported,
  onFallbackCsv,
  onFallbackManual,
  remainingSlots,
}: {
  restaurantId: string
  onClose: () => void
  // Notificare la import reușit (nr. produse salvate) — onboarding-ul o
  // folosește ca să marcheze pasul de meniu drept finalizat și să avanseze,
  // ProductsTab doar pentru telemetrie. Opțional: fluxurile vechi merg neatinse.
  onImported?: (count: number) => void
  // Alternative concrete sub bannerul de eroare (audit aug 2026): fără ele,
  // „Asistentul AI nu e configurat" era fundătură — userul cu meniul în mână
  // nu avea nicio ieșire spre CSV sau adăugarea manuală. Butoanele apar DOAR
  // când callerul le oferă (onboarding-ul n-are CSV, de exemplu).
  onFallbackCsv?: () => void
  onFallbackManual?: () => void
  // Câte produse mai încap în planul curent (max_products − existente). Necunoscut
  // (undefined) → fără plafon aici, decide serverul (triggerul de limită din DB).
  remainingSlots?: number
}) {
  const tr = useT(importsNs)
  const { t, tp } = tr
  const tc = useT(commonNs)
  useBodyScrollLock(true)
  const isMobile = useIsMobile()
  const products = useProducts(restaurantId)
  const categories = useCategories(restaurantId)
  const [step, setStep] = useState<'upload' | 'review' | 'done'>('upload')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<MenuImportError | null>(null)
  const [drafts, setDrafts] = useState<DraftProduct[]>([])
  const [imported, setImported] = useState(0)
  const [importErrors, setImportErrors] = useState<ImportIssue[]>([])
  // Câte produse au rămas în draft după un import parțial (afișat pe ecranul „done”).
  const [leftInDraft, setLeftInDraft] = useState(0)
  // Rândurile debifate de „Păstrează primele N” (indici în `drafts`): nu sunt o
  // alegere a omului, ci plafonul planului — la salvare rămân în draft.
  const [planDeferred, setPlanDeferred] = useState<ReadonlySet<number>>(() => new Set())
  // Câte dintre produsele rămase în draft n-au încăput în plan (ecranul „done”).
  const [deferredByPlan, setDeferredByPlan] = useState(0)
  // Draftul rămas dintr-o sesiune anterioară (sessionStorage, fail-open).
  const [stored, setStored] = useState<StoredImportDraft | null>(() => loadImportDraft(restaurantId))
  // Moneda/limba restaurantului: cerută o singură dată la deschidere, citită la extracție.
  const [metaPromise] = useState<Promise<RestaurantMeta>>(() => fetchRestaurantMeta(restaurantId))

  // Fiecare modificare a ecranului de revizuire se salvează: un tap greșit, o
  // închidere de pagină sau un refresh nu mai pierd rândurile deja extrase.
  useEffect(() => {
    if (step === 'review') saveImportDraft(restaurantId, drafts)
  }, [step, drafts, restaurantId])

  // Potrivește numele de categorie extras de AI cu categoriile existente
  // (trim + case-insensitive). Nepotrivit → marker 'new:<nume>' (creat la
  // salvare). Fără nume → fără categorie.
  function seedCategoryIds(parsed: DraftProduct[]): DraftProduct[] {
    const byName = new Map(categories.categories.map((c) => [c.name.trim().toLowerCase(), c.id]))
    return parsed.map((d) => {
      if (!d.category_name) return d
      const existing = byName.get(d.category_name.toLowerCase())
      return { ...d, category_id: existing ?? `new:${d.category_name}` }
    })
  }

  async function handleFiles(fileList: FileList) {
    const files = Array.from(fileList)
    if (files.length === 0) return
    // FĂRĂ slice tăcut (audit aug 2026): la 6 pagini selectate, paginile 5-6
    // dispăreau din import fără niciun mesaj — meniu publicat incomplet,
    // nedetectabil de patron. Respingem explicit, cu instrucțiune.
    if (MAX_PHOTOS < files.length) {
      setError({ kind: 'tooMany' })
      return
    }
    setError(null)
    setImportErrors([])
    setBusy(true)
    try {
      const images: { media_type: string; data: string }[] = []
      for (const f of files) {
        images.push(await prepareImage(f))
      }
      // Formate pe care API-ul de vision nu le acceptă (ex. HEIC de pe iPhone,
      // când canvas-ul nu l-a putut decoda și am căzut pe fișierul original):
      // mesaj clar AICI, nu eroare criptică de API după ce s-a consumat timpul.
      const SUPPORTED = ['image/jpeg', 'image/png', 'image/webp', 'image/gif']
      if (images.some((im) => !SUPPORTED.includes(im.media_type))) {
        setError({ kind: 'unsupported' })
        setBusy(false)
        return
      }
      const total = images.reduce((s, im) => s + im.data.length, 0)
      if (MAX_TOTAL_BASE64 < total) {
        setError({ kind: 'tooLarge' })
        setBusy(false)
        return
      }
      const meta = await metaPromise
      const content: AiPart[] = [
        ...images.map((im): AiPart => ({ type: 'image', media_type: im.media_type, data: im.data })),
        { type: 'text', text: buildMenuImportPrompt(meta) },
      ]
      // 8000, nu 4000 (audit aug 2026): 4 pagini × ~40 produse × ~50 tokens
      // per obiect JSON depășeau 4000 → output TRUNCAT mid-array → parseDrafts
      // întorcea [] → mesajul FALS „nu am găsit produse", cu cota consumată.
      const res = await aiMenuImport({ restaurant_id: restaurantId, messages: [{ role: 'user', content }], max_tokens: 8000 })
      const parsed = seedCategoryIds(parseDrafts(res.text))
      if (parsed.length === 0) {
        setError({ kind: 'noneFound' })
        setBusy(false)
        return
      }
      setDrafts(parsed)
      setPlanDeferred(new Set())
      setStored(null) // salvarea o face efectul de pe ecranul de revizuire
      setStep('review')
    } catch (e) {
      setError({ kind: 'process', err: e })
    } finally {
      setBusy(false)
    }
  }

  async function confirmImport() {
    setBusy(true)
    setError(null)
    let ok = 0
    const failed: ImportIssue[] = []
    // Produsele selectate care NU au ajuns în bază (rămân în draft).
    const unsaved: DraftProduct[] = []
    const selected = drafts.filter(isSelectedDraft)
    // Debifate de plafon (și încă debifate): rămân în draft, nu se aruncă.
    const deferred = drafts.filter((d, i) => planDeferred.has(i) && !d.include)

    // 1. Creează categoriile noi ('new:<nume>') o singură dată per nume.
    //    RE-POTRIVIRE întâi contra listei PROASPETE de categorii: seedCategoryIds
    //    a rulat la procesarea pozelor, când `categories` putea fi încă în curs
    //    de încărcare — fără re-check aici, „Băuturi" existent ar fi fost
    //    re-creat ca duplicat (tabela NU are unique pe nume, verificat).
    //    Eșecul unei creări nu blochează importul: produsele ei cad pe „fără
    //    categorie" (recuperabil din tab-ul Produse), raportat vizibil.
    const freshByName = new Map(categories.categories.map((c) => [c.name.trim().toLowerCase(), c.id]))
    const newNames = [...new Set(
      selected
        .filter((d) => d.category_id.startsWith('new:'))
        .map((d) => d.category_id.slice(4)),
    )]
    const createdByName = new Map<string, string>()
    for (const name of newNames) {
      const existing = freshByName.get(name.trim().toLowerCase())
      if (existing) {
        createdByName.set(name, existing)
        continue
      }
      const r = await categories.create({ name })
      if (!r.error && r.data) {
        createdByName.set(name, (r.data as { id: string }).id)
      } else {
        console.error('confirmImport category create failed', name, r.error)
        failed.push({ kind: 'category', name })
      }
    }

    const resolveCategory = (d: (typeof selected)[number]): string | null => {
      if (!d.category_id) return null
      if (d.category_id.startsWith('new:')) return createdByName.get(d.category_id.slice(4)) ?? null
      return d.category_id
    }
    const toRow = (d: (typeof selected)[number]) => ({
      name: d.name.trim(),
      description: d.description.trim() || null,
      price: d.price,
      emoji: d.emoji,
      category_id: resolveCategory(d),
    })
    // OPT-5: UN singur INSERT în lot + UN singur refetch (createMany) — la 50
    // de produse: ~100 RTT-uri seriale → 2. Fallback pe bucla per-rând DOAR
    // dacă batch-ul eșuează (păstrează raportarea per-produs a eșecurilor).
    const batch = selected.length > 0 ? await products.createMany(selected.map(toRow)) : null
    if (batch?.error && isProductLimitError(batch.error)) {
      // Plafonul planului: inserarea în lot e ATOMICĂ (trigger la nivel de
      // instrucțiune) → nu s-a salvat nimic. UN singur mesaj, rămânem în ecranul
      // de revizuire cu tot draftul intact — fără N inserări care eșuează fiecare.
      setError({ kind: 'serverLimit', message: String(batch.error.message) })
      setBusy(false)
      return
    }
    if (batch && !batch.error) {
      ok = batch.data?.length ?? selected.length
    } else if (selected.length > 0) {
      if (batch?.error) console.error('confirmImport batch insert failed, per-row fallback', batch.error)
      for (let i = 0; i < selected.length; i++) {
        const d = selected[i]!
        const r = await products.create(toRow(d))
        if (!r.error) ok++
        else if (isProductLimitError(r.error)) {
          // Plafonul s-a atins pe parcurs: oprim aici, cu UN singur mesaj. Produsul
          // curent și TOATE cele de după rămân nesalvate (intră în draft).
          failed.push({ kind: 'limit' })
          unsaved.push(...selected.slice(i))
          break
        } else {
          console.error('confirmImport product create failed', r.error)
          failed.push({ kind: 'product', name: d.name.trim() })
          unsaved.push(d)
        }
      }
    }
    setImported(ok)
    setImportErrors(failed)
    setBusy(false)
    // Draftul păstrează EXACT ce nu s-a salvat: produsele eșuate/neîncercate + rândurile
    // pe care omul nu le-a selectat. Cele salvate dispar (o reluare ar duplica
    // produsele). Nimic nesalvat → draftul se șterge de tot. Produsele debifate de
    // plafon contează ca nesalvate și revin BIFATE (omul nu le-a refuzat).
    const keepInDraft = [...unsaved, ...deferred]
    if (keepInDraft.length === 0) {
      clearImportDraft(restaurantId)
      setStored(null)
      setLeftInDraft(0)
    } else {
      const deferredSet = new Set(deferred)
      const remaining = remainingAfterImport(drafts, selected, keepInDraft).map((d) =>
        deferredSet.has(d) ? { ...d, include: true } : d,
      )
      saveImportDraft(restaurantId, remaining)
      setDrafts(remaining)
      setStored(null)
      setLeftInDraft(keepInDraft.length)
    }
    setDeferredByPlan(deferred.length)
    setPlanDeferred(new Set())
    setStep('done')
    // Callerul află de succes AICI (nu la onClose): onboarding-ul marchează
    // pasul de meniu, ProductsTab emite telemetria — fără să ghicească din refetch.
    if (ok > 0) onImported?.(ok)
  }

  function patch(i: number, p: Partial<DraftProduct>) {
    setDrafts((prev) => prev.map((d, idx) => (idx === i ? { ...d, ...p } : d)))
  }

  // Numele de categorii NOI distincte din drafturi — opțiunile '➕ (nouă)'
  // din select (aceeași listă pentru toate rândurile, ca să poți muta un
  // produs într-o secțiune nouă găsită la alt produs).
  const newCategoryNames = [...new Set(
    drafts.filter((d) => d.category_id.startsWith('new:')).map((d) => d.category_id.slice(4)),
  )]

  const selectedCount = drafts.filter(isSelectedDraft).length
  const limitState = productLimitState(selectedCount, remainingSlots)
  const limitMessage = limitState ? productLimitText(limitState, tr) : null
  // „Păstrează primele N”: doar când încape ceva (pe 0 locuri nu e nimic de păstrat).
  const canKeepWithinPlan =
    limitMessage !== null && remainingSlots !== undefined && remainingSlots > 0

  function keepWithinPlan(): void {
    if (remainingSlots === undefined) return
    const over = overLimitIndices(drafts, remainingSlots)
    if (over.length === 0) return
    const overSet = new Set(over)
    setDrafts((prev) => prev.map((d, i) => (overSet.has(i) ? { ...d, include: false } : d)))
    setPlanDeferred((prev) => new Set([...prev, ...over]))
  }
  // Se poate relua fie draftul din memorie (după „Înapoi”), fie cel din sessionStorage.
  const resumableCount = drafts.length > 0 ? drafts.length : (stored?.drafts.length ?? 0)

  function resumeImport(): void {
    if (drafts.length === 0 && stored) {
      const known = new Set(categories.categories.map((c) => c.id))
      setDrafts(reconcileDraftCategories(stored.drafts, known))
      // Draft nou încărcat din storage: indicii vechi nu mai înseamnă nimic. Din
      // memorie (după „Înapoi”), debifările de plafon rămân valabile.
      setPlanDeferred(new Set())
    }
    setStored(null)
    setError(null)
    setStep('review')
  }

  async function discardDraft(): Promise<void> {
    const ok = await confirmDialog({
      title: t('ai_discardTitle'),
      description: tp('ai_discardDesc', resumableCount),
      confirmLabel: t('ai_discardBtn'),
      // EXPLICIT (precedentul SignOutButton, L4c): implicitul vine din cadru,
      // care urmează `<html lang>`, nu limba personalului — pe /onboarding în
      // engleză ar fi rămas „Anulează”.
      cancelLabel: tc.t('cancel'),
      destructive: true,
    })
    if (!ok) return
    clearImportDraft(restaurantId)
    setStored(null)
    setDrafts([])
  }

  const field = { background: D.s3, border: `1px solid ${D.border}`, borderRadius: 7, color: D.t1, padding: '7px 9px', fontSize: '0.82rem', fontFamily: 'DM Sans,sans-serif', boxSizing: 'border-box' as const }

  return (
    <div onClick={() => { if (step !== 'review' && !busy) onClose() }} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.75)', backdropFilter: 'blur(6px)', zIndex: 1000, display: 'flex', alignItems: isMobile ? 'flex-end' : 'center', justifyContent: 'center', padding: isMobile ? 0 : 16 }}>
      <div onClick={(e) => e.stopPropagation()} style={{ background: D.s1, border: `1px solid ${D.border}`, borderRadius: isMobile ? '18px 18px 0 0' : 18, width: '100%', maxWidth: 640, maxHeight: '90vh', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
        <div style={{ padding: '16px 20px', borderBottom: `1px solid ${D.border}`, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
          <span style={{ fontFamily: 'Fraunces,serif', fontSize: '1.1rem', color: D.t1 }}>{t('ai_title')}</span>
          <button onClick={onClose} aria-label={tc.t('close')} style={{ background: 'transparent', border: 'none', color: D.t2, cursor: 'pointer', fontSize: 18 }}>✕</button>
        </div>

        <div style={{ padding: 20, overflowY: 'auto' }}>
          {error && (
            <div style={{ marginBottom: 14 }}>
              <div style={{ background: D.redA, border: `1px solid ${alpha(D.red, 27)}`, color: D.red, borderRadius: 9, padding: '10px 13px', fontSize: '0.84rem' }}>{menuImportErrorText(error, tr, tc, MAX_PHOTOS)}</div>
              {/* Eroarea nu mai e fundătură: căi de ieșire concrete spre CSV /
                  adăugare manuală, când callerul le pune la dispoziție. */}
              {(onFallbackCsv || onFallbackManual) && (
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8, marginTop: 8 }}>
                  <span style={{ fontSize: '0.78rem', color: D.t2 }}>{t('ai_fallbackLead')}</span>
                  {onFallbackCsv && (
                    <button onClick={onFallbackCsv} style={{ background: D.s3, color: D.t1, border: `1px solid ${D.border}`, borderRadius: 7, padding: '8px 12px', minHeight: 40, fontSize: '0.78rem', cursor: 'pointer', fontFamily: 'DM Sans,sans-serif' }}>
                      {t('ai_fallbackCsv')}
                    </button>
                  )}
                  {onFallbackManual && (
                    <button onClick={onFallbackManual} style={{ background: D.s3, color: D.t1, border: `1px solid ${D.border}`, borderRadius: 7, padding: '8px 12px', minHeight: 40, fontSize: '0.78rem', cursor: 'pointer', fontFamily: 'DM Sans,sans-serif' }}>
                      {t('ai_fallbackManual')}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {step === 'upload' && resumableCount > 0 && (
            <div data-testid="resume-import" style={{ background: D.s2, border: `1px solid ${alpha(D.gold, 33)}`, borderRadius: 10, padding: '12px 14px', marginBottom: 14 }}>
              <p style={{ color: D.t1, fontSize: '0.86rem', margin: '0 0 10px' }}>
                {tp('ai_resume', resumableCount)}
              </p>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <button onClick={resumeImport} className="pressable" style={{ background: D.gold, color: '#000', border: 'none', borderRadius: 8, padding: '10px 16px', minHeight: 40, fontSize: '0.84rem', fontWeight: 700, cursor: 'pointer' }}>
                  {t('ai_resumeBtn')}
                </button>
                <button onClick={() => void discardDraft()} style={{ background: 'transparent', color: D.t2, border: `1px solid ${D.border}`, borderRadius: 8, padding: '10px 16px', minHeight: 40, fontSize: '0.84rem', cursor: 'pointer' }}>
                  {t('ai_discardBtn')}
                </button>
              </div>
            </div>
          )}

          {step === 'upload' && (
            <div style={{ textAlign: 'center', padding: '20px 0' }}>
              <p style={{ color: D.t2, fontSize: '0.9rem', lineHeight: 1.5, marginBottom: 20 }}>
                {t('ai_uploadIntro', { max: MAX_PHOTOS })}
              </p>
              <label style={{ display: 'inline-block', background: D.gold, color: '#000', borderRadius: 10, padding: '13px 28px', fontSize: '0.9rem', fontWeight: 700, cursor: uploadLocked(resumableCount, busy) ? 'default' : 'pointer', opacity: uploadLocked(resumableCount, busy) ? 0.6 : 1 }}>
                {busy ? t('ai_processing') : t('ai_pickPhotos')}
                <input type="file" accept="image/*" multiple disabled={uploadLocked(resumableCount, busy)} onChange={(e) => { if (e.target.files && e.target.files.length > 0) void handleFiles(e.target.files) }} style={{ display: 'none' }} />
              </label>
            </div>
          )}

          {step === 'review' && (
            <>
              <p style={{ color: D.t1, fontSize: '0.92rem', marginBottom: 4, fontWeight: 600 }}>{tp('ai_found', drafts.length)}</p>
              <p style={{ color: D.t2, fontSize: '0.8rem', marginBottom: 16 }}>
                {t('ai_reviewHint')}
                {newCategoryNames.length === 0 ? null : ` ${t('ai_reviewNewSections')}`}
              </p>
              {limitMessage && (
                <div role="alert" data-testid="plan-limit" style={{ background: D.redA, border: `1px solid ${alpha(D.red, 27)}`, color: D.red, borderRadius: 9, padding: '10px 13px', fontSize: '0.84rem', marginBottom: canKeepWithinPlan ? 8 : 14 }}>
                  {limitMessage}
                </div>
              )}
              {canKeepWithinPlan && (
                <button
                  onClick={keepWithinPlan}
                  style={{ display: 'block', width: '100%', background: D.s3, color: D.t1, border: `1px solid ${alpha(D.gold, 33)}`, borderRadius: 9, padding: '10px 13px', minHeight: 44, fontSize: '0.84rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'DM Sans,sans-serif', marginBottom: 14 }}
                >
                  {tp('ai_keepWithin', remainingSlots ?? 0)}
                </button>
              )}
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {drafts.map((d, i) => (
                  <div key={i} style={{ background: d.include ? D.s2 : D.s1, border: `1px solid ${D.border}`, borderRadius: 10, padding: 12, opacity: d.include ? 1 : 0.55 }}>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 8 }}>
                      <input type="checkbox" checked={d.include} onChange={(e) => patch(i, { include: e.target.checked })} style={{ width: 18, height: 18, accentColor: D.gold }} />
                      <input style={{ ...field, width: 56, textAlign: 'center' }} value={d.emoji} onChange={(e) => patch(i, { emoji: e.target.value })} placeholder="🍽️" />
                      <input style={{ ...field, flex: 1 }} value={d.name} onChange={(e) => patch(i, { name: e.target.value })} placeholder={t('ai_namePh')} />
                      <input style={{ ...field, width: 80 }} type="number" value={d.price} onChange={(e) => patch(i, { price: parseFloat(e.target.value) || 0 })} />
                    </div>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <input style={{ ...field, flex: 1 }} value={d.description} onChange={(e) => patch(i, { description: e.target.value })} placeholder={t('ai_descPh')} />
                      <select style={{ ...field, width: 170 }} value={d.category_id} onChange={(e) => patch(i, { category_id: e.target.value })}>
                        <option value="">{t('ai_noCategory')}</option>
                        {categories.categories.map((c) => (
                          <option key={c.id} value={c.id}>{c.emoji} {c.name}</option>
                        ))}
                        {newCategoryNames.map((name) => (
                          <option key={`new:${name}`} value={`new:${name}`}>{t('ai_newCategory', { name })}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                ))}
              </div>
            </>
          )}

          {step === 'done' && (
            <div style={{ textAlign: 'center', padding: '24px 0' }}>
              <div style={{ fontSize: 40, marginBottom: 12 }}>{importErrors.length > 0 ? '⚠️' : '✅'}</div>
              <p style={{ color: D.t1, fontSize: '1rem', fontWeight: 600, marginBottom: 6 }}>
                {importErrors.length === 0
                  ? tp('ai_doneAdded', imported)
                  : t('ai_doneSavedWithIssues', {
                      saved: tp('ai_doneSaved', imported),
                      issues: tp('ai_doneIssues', importErrors.length),
                    })}
              </p>
              <p style={{ color: D.t2, fontSize: '0.85rem', marginBottom: importErrors.length > 0 || leftInDraft > 0 ? 14 : 0 }}>{t('ai_doneWhere')}</p>
              {leftInDraft > 0 && (
                <p data-testid="left-in-draft" style={{ color: D.gold, fontSize: '0.85rem', marginBottom: importErrors.length > 0 || deferredByPlan > 0 ? 14 : 0 }}>
                  {tp('ai_leftInDraft', leftInDraft)}
                </p>
              )}
              {deferredByPlan > 0 && (
                <p data-testid="deferred-by-plan" style={{ color: D.t2, fontSize: '0.82rem', marginBottom: importErrors.length > 0 ? 14 : 0 }}>
                  {tp('ai_deferred', deferredByPlan)}
                </p>
              )}
              {importErrors.length > 0 && (
                <div style={{ textAlign: 'left', background: D.redA, border: `1px solid ${alpha(D.red, 27)}`, borderRadius: 9, padding: '10px 13px', fontSize: '0.8rem', color: D.red, display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {importErrors.map((issue, i) => (
                    <span key={i}>• {importIssueText(issue, tr)}</span>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {step === 'review' && (
          <div style={{ padding: 16, borderTop: `1px solid ${D.border}`, display: 'flex', gap: 10 }}>
            <button onClick={() => setStep('upload')} style={{ background: 'transparent', color: D.t2, border: `1px solid ${D.border}`, borderRadius: 10, padding: '12px 18px', fontSize: '0.86rem', cursor: 'pointer' }}>
              {tc.t('back')}
            </button>
            <button onClick={() => void confirmImport()} disabled={busy || limitMessage !== null} className="pressable" style={{ flex: 1, background: D.gold, color: '#000', border: 'none', borderRadius: 10, padding: '12px 0', fontSize: '0.9rem', fontWeight: 700, cursor: busy || limitMessage !== null ? 'default' : 'pointer', opacity: busy || limitMessage !== null ? 0.6 : 1 }}>
              {busy ? t('ai_saving') : tp('ai_saveN', drafts.filter((d) => d.include).length)}
            </button>
          </div>
        )}
        {step === 'done' && (
          <div style={{ padding: 16, borderTop: `1px solid ${D.border}` }}>
            <button onClick={onClose} className="pressable" style={{ width: '100%', background: D.gold, color: '#000', border: 'none', borderRadius: 10, padding: '12px 0', fontSize: '0.9rem', fontWeight: 700, cursor: 'pointer' }}>
              {t('done')}
            </button>
          </div>
        )}
      </div>
    </div>
  )
}
