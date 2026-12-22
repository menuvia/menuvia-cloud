import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { supabase } from '../lib/supabase'
import { D } from '../lib/constants'
import { Icon } from './ui/Icon'
import { EmptyState } from './ui/EmptyState'
import { Skeleton } from './ui/Skeleton'
import { confirm as confirmDialog } from './ui/confirm'
import { Modal } from './_dashboard/sharedUI'
import { zeroRowsAsDenied } from '../lib/userMessages'
import { Button } from './ui/Button'
import { modifierGroupMin } from '../lib/qr'
import { MENU_LANGS, activeTranslationLangs, mergeTranslations, type Translations } from '../lib/i18nMenu'
import { fetchLinkableProducts, fetchModifierGroupLinks, setModifierGroupProducts } from '../lib/modifierLinks'
import { describeModifierError } from '../lib/modifierMessages'
import { parseSignedDecimalInput } from '../lib/decimal'
import { buildSearchIndex, filterSearchIndex } from '../lib/staffSearch'
import { menuLangName } from '../lib/translationMessages'
import { useT } from '../i18n/useT'
import { useUiLang } from '../i18n/UiLangContext'
import { staffLocale } from '../i18n/format'
import { modifiersNs } from '../i18n/ns/modifiers'
import { commonNs } from '../i18n/ns/common'
import { translationsNs } from '../i18n/ns/translations'
import { alpha } from '../lib/color'
import { InlineItemEditor, ReorderButtons, type ItemDraft } from './_dashboard/ItemEditControls'
import {
  OPTION_PRICE_RULES,
  acceptRead,
  beginRead,
  createPendingEdits,
  dropPending,
  holdPendingFields,
  holdPendingOrder,
  isReadSuperseded,
  moveInOrder,
  priceEditText,
  reconcilePending,
  restoreOrder,
  settlePending,
  validateItemEdit,
} from '../lib/optionEdit'

interface ModifierOption {
  id: string
  name: string
  price_delta: number
  is_available: boolean
  display_order: number
  translations?: Translations | null
}
interface ModifierGroup {
  id: string
  name: string
  selection_type: 'single' | 'multiple'
  is_required: boolean
  min_select: number
  max_select: number | null
  display_order: number
  modifier_options: ModifierOption[]
  translations?: Translations | null
}

// Eroarea ecranului ținută ca DATĂ (lotul L5b): validarea e o cheie, refuzul
// serverului e eroarea brută + cheia rezervei; textul se compune la RANDARE,
// în limba curentă — o schimbare de limbă cu eroarea pe ecran o retraduce.
type ModifiersError =
  | { kind: 'nameRequired' }
  // Prețul tastat la „opțiune nouă” n-are formă de număr (lotul C4a): eroarea
  // stă lângă câmpul grupului respectiv, nu în bannerul de sus.
  | { kind: 'priceInvalid'; groupId: string }
  | { kind: 'server'; err: unknown; fallback?: 'err_pickSave' | 'err_optionTr'; name?: string }

const btn = (e: React.CSSProperties = {}): React.CSSProperties => ({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  padding: '0 14px',
  height: 38,
  borderRadius: 9,
  fontSize: '0.85rem',
  fontWeight: 500,
  border: 'none',
  cursor: 'pointer',
  fontFamily: 'DM Sans,sans-serif',
  whiteSpace: 'nowrap',
  ...e,
})
const inp: React.CSSProperties = {
  width: '100%',
  background: D.s3,
  border: `1px solid ${D.border}`,
  borderRadius: 9,
  padding: '10px 13px',
  fontSize: '0.9rem',
  color: D.t1,
  outline: 'none',
  fontFamily: 'DM Sans,sans-serif',
  boxSizing: 'border-box',
}

export default function ModifiersTab({
  restaurantId,
  menuLanguages = [],
  baseLang = 'ro',
}: {
  restaurantId: string
  // Lotul O6b: limbile active ale meniului și limba originalului — grupurile
  // și opțiunile se traduc în aceleași limbi ca produsele.
  menuLanguages?: readonly string[]
  baseLang?: string
}) {
  // Sus, înaintea oricărui return: dialogurile (grup, „Alege produsele”) și
  // confirmările folosesc aceleași namespace-uri — inclusiv `translations`,
  // pentru numele limbilor meniului —, deci nu suspendă fila (L4b/L4c).
  const mt = useT(modifiersNs)
  const { t, tp } = mt
  const tc = useT(commonNs)
  const trTr = useT(translationsNs)
  // Diferența de preț a opțiunii: separatorii urmează limba UTILIZATORULUI (LF2).
  const numberLocale = staffLocale(useUiLang().lang)
  const trLangs = activeTranslationLangs(menuLanguages, baseLang)
  // Traducerile din dialogul de grup: numele grupului și ale opțiunilor lui.
  const [gTr, setGTr] = useState<Record<string, string>>({})
  const [oTr, setOTr] = useState<Record<string, Record<string, string>>>({})
  const [trDirty, setTrDirty] = useState(false)
  const [groups, setGroups] = useState<ModifierGroup[]>([])
  const [loading, setLoading] = useState(true)
  const [editGroup, setEditGroup] = useState<ModifierGroup | 'add' | null>(null)
  const [gName, setGName] = useState('')
  const [gType, setGType] = useState<'single' | 'multiple'>('single')
  const [gRequired, setGRequired] = useState(false)
  // Plafon de selecții pentru grupurile „multiple" — string în input, gol = nelimitat.
  // Serverul (create_order, mig 145) respinge depășirea; aici owner-ul îl poate seta.
  const [gMaxSelect, setGMaxSelect] = useState('')
  const [saving, setSaving] = useState(false)
  // Draft-ul de „adaugă opțiune" e PER GRUP (map pe groupId): un singur state
  // partajat făcea ca textul tastat într-un grup să apară în toate cardurile.
  const [optDraft, setOptDraft] = useState<Record<string, { name: string; price: string }>>({})
  // Prețul pornește GOL (= „Inclus”), nu „0”: câmpul e text (lotul C4a), iar un
  // „0” rămas în față se lipea de ce tasta omul.
  const draftFor = (groupId: string) => optDraft[groupId] ?? { name: '', price: '' }
  const setDraftFor = (groupId: string, patch: Partial<{ name: string; price: string }>) =>
    setOptDraft((d) => ({ ...d, [groupId]: { ...draftFor(groupId), ...patch } }))
  const [error, setError] = useState<ModifiersError | null>(null)
  // Eroare de ÎNCĂRCARE ≠ „niciun grup": fără ea, un refuz RLS/blip de rețea
  // (supabase-js nu aruncă) randa fals empty state-ul peste date existente.
  const [loadError, setLoadError] = useState(false)
  // Produsele restaurantului și legăturile lor cu grupurile (lotul O1b): pe
  // fiecare grup se vede câte produse îl folosesc, iar „Alege produsele” îl
  // aplică pe cele bifate. Fără legătură, grupul nu ajunge la niciun produs.
  const [products, setProducts] = useState<{ id: string; name: string }[]>([])
  const [groupProducts, setGroupProducts] = useState<Record<string, string[]>>({})
  const [pickFor, setPickFor] = useState<ModifierGroup | null>(null)
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [pickQuery, setPickQuery] = useState('')
  const [pickSaving, setPickSaving] = useState(false)
  // Anti dublu-click pe „Adaugă” (MENU-11): pe o conexiune lentă al doilea
  // click crea aceeași opțiune de două ori.
  const [addingFor, setAddingFor] = useState<Set<string>>(new Set())
  // Lotul C4c: opțiunea editată pe loc (una singură odată), grupurile cu o
  // reordonare în aer (butoanele sus/jos dezactivate — fără dublu-submit) și
  // eroarea unui RÂND (id de opțiune sau de grup), ținută ca DATĂ, ca restul
  // erorilor ecranului: textul se compune la randare, în limba curentă.
  const [editingOption, setEditingOption] = useState<string | null>(null)
  const [reorderingFor, setReorderingFor] = useState<Set<string>>(new Set())
  // Opțiunile cu o salvare în aer: butonul lor de editare e dezactivat până
  // vine răspunsul. Fără el, o redeschidere + a doua salvare cât prima era în
  // aer, cu prima refuzată, readucea valorile de dinainte de AMBELE — lista
  // arăta vechiul nume, iar baza (și meniul oaspetelui) pe cel nou (recenzia C4c).
  const [optionPending, setOptionPending] = useState<ReadonlySet<string>>(new Set())
  const [optionGuard] = useState(() => new Set<string>())
  const [rowError, setRowError] = useState<
    | { id: string; kind: 'nameRequired' | 'priceInvalid' }
    | { id: string; kind: 'server'; err: unknown; fallback: 'err_optionSave' | 'err_optionReorder'; name?: string }
    | null
  >(null)

  // Editările optimiste încă în aer (salvarea unei opțiuni, pozițiile unei
  // reordonări): o citire liniștită le suprapune peste rândurile întoarse, ca
  // să nu readucă valorile DINAINTEA scrierii (recenzia CodeRabbit pe #421).
  const [pending] = useState(() => createPendingEdits<ModifierOption>())
  // Localul AFIȘAT acum. Componenta nu se remontează la schimbarea localului
  // (DashboardPage n-are `key`), deci o citire sau o recuperare pornită pentru
  // localul A poate răspunde după ce s-a ales B: rezultatul ei se aruncă, altfel
  // lista lui B ar fi înlocuită cu rândurile lui A, iar editările următoare ar
  // scrie pe id-urile lui A (recenzia CodeRabbit pe #421).
  const shownRestaurant = useRef(restaurantId)
  useEffect(() => {
    shownRestaurant.current = restaurantId
  }, [restaurantId])

  // `quiet`: reîncărcarea de după o acțiune păstrează lista pe ecran (înainte
  // fiecare bifă golea totul într-un schelet și pagina sărea sus).
  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true)
    setLoadError(false)
    // Bonul citirii, ÎNAINTEA primei cereri: o scriere reușită cât citirea e în
    // aer rămâne suprapusă peste ea (citirea a putut vedea rândul vechi).
    const ticket = beginRead(pending)
    const { data: gData, error: gErr } = await supabase
      .from('modifier_groups')
      .select('*')
      .eq('restaurant_id', restaurantId)
      .order('display_order')
    const gIds = (gData ?? []).map((g: Record<string, unknown>) => g.id as string)
    let opts: Record<string, unknown>[] = []
    let oErr: unknown = null
    if (gIds.length > 0) {
      const { data: oData, error: e2 } = await supabase
        .from('modifier_options')
        .select('*')
        .in('modifier_group_id', gIds)
        .order('display_order')
      opts = oData ?? []
      oErr = e2
    }
    // Produsele și legăturile pe pagini, legăturile citite pe GRUPURI: o
    // citire trunchiată aici ar fi pornit „Alege produsele” cu bife lipsă, iar
    // salvarea ar fi dezlegat tăcut produsele nebifate (recenzia O1b).
    let pData: { id: string; name: string }[] = []
    let links: { product_id: string; modifier_group_id: string }[] = []
    let lErr: unknown = null
    try {
      ;[pData, links] = await Promise.all([fetchLinkableProducts(restaurantId), fetchModifierGroupLinks(gIds)])
    } catch (e) {
      lErr = e
    }
    // Răspuns pentru alt local decât cel afișat acum: nu se aplică nimic.
    if (shownRestaurant.current !== restaurantId) return
    // O citire pornită mai târziu s-a aplicat deja: răspunsul acesta e mai vechi.
    if (isReadSuperseded(pending, ticket)) return
    if (gErr || oErr || lErr) {
      setLoadError(true)
      setLoading(false)
      return
    }
    acceptRead(pending, ticket)
    setProducts(pData)
    const byGroup: Record<string, string[]> = {}
    for (const l of links) (byGroup[l.modifier_group_id] ??= []).push(l.product_id)
    setGroupProducts(byGroup)
    const result: ModifierGroup[] = (gData ?? []).map((g: Record<string, unknown>) => ({
      id: g.id as string,
      name: g.name as string,
      selection_type: g.selection_type as 'single' | 'multiple',
      is_required: g.is_required as boolean,
      min_select: (g.min_select as number) ?? 0,
      max_select: g.max_select as number | null,
      display_order: (g.display_order as number) ?? 0,
      translations: (g.translations as Translations | null | undefined) ?? null,
      modifier_options: reconcilePending(
        opts
          .filter((o: Record<string, unknown>) => o.modifier_group_id === g.id)
          .map((o: Record<string, unknown>) => ({
            id: o.id as string,
            name: o.name as string,
            price_delta: o.price_delta as number,
            is_available: o.is_available as boolean,
            display_order: (o.display_order as number) ?? 0,
            translations: (o.translations as Translations | null | undefined) ?? null,
          })),
        pending,
      ),
    }))
    setGroups(result)
    setLoading(false)
  }, [restaurantId, pending])

  useEffect(() => {
    void load()
  }, [load])

  function openEdit(g: ModifierGroup | 'add') {
    setEditGroup(g)
    if (g === 'add') {
      setGName('')
      setGType('single')
      setGRequired(false)
      setGMaxSelect('')
    } else {
      setGName(g.name)
      setGType(g.selection_type)
      setGRequired(g.is_required)
      setGMaxSelect(g.max_select != null ? String(g.max_select) : '')
    }
    const nameIn = (tr: Translations | null | undefined) =>
      Object.fromEntries(trLangs.map((l) => [l, tr?.[l]?.name ?? '']))
    setGTr(g === 'add' ? {} : nameIn(g.translations))
    setOTr(
      g === 'add'
        ? {}
        : Object.fromEntries(g.modifier_options.map((o) => [o.id, nameIn(o.translations)])),
    )
    setTrDirty(false)
    setError(null)
  }

  async function saveGroup() {
    // Fără return tăcut: click pe „Salvează" cu numele gol arăta un buton „stricat".
    if (!gName.trim()) {
      setError({ kind: 'nameRequired' })
      return
    }
    setSaving(true)
    setError(null)
    // max_select se aplică DOAR la „multiple"; gol/0/negativ = nelimitat (null).
    // La „single" serverul plafonează oricum la 1 → trimitem null.
    const parsedMax = parseInt(gMaxSelect, 10)
    const maxSelect = gType === 'multiple' && parsedMax > 0 ? parsedMax : null
    if (editGroup === 'add') {
      // display_order al noului GRUP = max(display_order al grupurilor) + 1, NU max(nr. opțiuni)
      // (grupul nou ajungea aleatoriu în listă în funcție de câte opțiuni aveau alte grupuri).
      const maxOrder = groups.reduce((m, g) => Math.max(m, g.display_order), -1)
      const { error: e } = await supabase.from('modifier_groups').insert({
        restaurant_id: restaurantId,
        name: gName.trim(),
        selection_type: gType,
        is_required: gRequired,
        min_select: gRequired ? 1 : 0,
        max_select: maxSelect,
        display_order: maxOrder + 1,
      })
      // La eroare păstrăm modalul deschis (input-ul userului rămâne pentru corectare).
      if (e) {
        setError({ kind: 'server', err: e })
        setSaving(false)
        return
      }
    } else if (editGroup && typeof editGroup !== 'string') {
      const { error: e } = await supabase
        .from('modifier_groups')
        .update({
          name: gName.trim(),
          selection_type: gType,
          is_required: gRequired,
          min_select: gRequired ? 1 : 0,
          max_select: maxSelect,
          // Traducerile pleacă DOAR dacă au fost atinse: pe o bază fără mig
          // 321 coloana lipsește și ar strica orice salvare a grupului.
          ...(trDirty ? { translations: mergeTranslations(editGroup.translations, gTr, trLangs, baseLang) } : {}),
        })
        .eq('id', editGroup.id)
      if (e) {
        setError({ kind: 'server', err: e })
        setSaving(false)
        return
      }
      if (trDirty) {
        for (const o of editGroup.modifier_options) {
          const { error: oe } = await supabase
            .from('modifier_options')
            .update({ translations: mergeTranslations(o.translations, oTr[o.id] ?? {}, trLangs, baseLang) })
            .eq('id', o.id)
          if (oe) {
            setError({ kind: 'server', err: oe, fallback: 'err_optionTr', name: o.name })
            setSaving(false)
            return
          }
        }
      }
    }
    setSaving(false)
    setEditGroup(null)
    await load(true)
  }

  async function deleteGroup(id: string) {
    const g = groups.find((x) => x.id === id)
    const nOpts = g?.modifier_options.length ?? 0
    // Ștergere ireversibilă (FK on delete cascade pe opțiuni) — fără confirmare,
    // o atingere greșită pierdea tot grupul; inconsistent cu CategoriesTab.
    // `cancelLabel` EXPLICIT: implicitul urmează <html lang> (pe rutele de
    // personal `ro`), nu limba personalului (precedentul L5a2).
    const ok = await confirmDialog({
      title: t('del_title', { name: g?.name ?? '' }),
      description: nOpts === 0 ? t('del_descNone') : tp('del_descOptions', nOpts),
      confirmLabel: tc.t('delete'),
      cancelLabel: tc.t('cancel'),
      destructive: true,
    })
    if (!ok) return
    setError(null)
    // `.select('id')`: un DELETE refuzat de RLS dă 0 rânduri FĂRĂ eroare.
    const e = zeroRowsAsDenied(
      await supabase.from('modifier_groups').delete().eq('id', id).select('id'),
    )
    // Nu mai înghițim tăcut un refuz RLS / eroare de rețea: dacă pică, anunțăm
    // și NU re-încărcăm cu impresia că s-a șters (UI rămânea desincronizat).
    if (e) {
      setError({ kind: 'server', err: e })
      return
    }
    await load(true)
  }

  async function addOption(groupId: string) {
    const draft = draftFor(groupId)
    if (!draft.name.trim() || addingFor.has(groupId)) return
    // Lotul C4a: `parseFloat(draft.price) || 0` făcea din „4,50” (respins de un
    // `type=number`) o opțiune GRATUITĂ pe fiecare comandă. Gol = „Inclus” (0,
    // ales explicit); un text fără formă de număr e o eroare lângă câmp. Minusul
    // e permis: o reducere mică e legitimă (CHECK-ul din mig 120).
    const price = parseSignedDecimalInput(draft.price)
    if (price != null && Number.isNaN(price)) {
      setError({ kind: 'priceInvalid', groupId })
      return
    }
    setError(null)
    setAddingFor((s) => new Set(s).add(groupId))
    // Următoarea poziție = max + 1 (cu numărul de opțiuni, după o ștergere două
    // opțiuni ajungeau pe aceeași poziție și ordinea devenea aleatorie).
    const opts = groups.find((g) => g.id === groupId)?.modifier_options ?? []
    const nextOrder = opts.reduce((m, o) => Math.max(m, o.display_order), -1) + 1
    const { error: e } = await supabase.from('modifier_options').insert({
      modifier_group_id: groupId,
      name: draft.name.trim(),
      price_delta: price ?? 0,
      display_order: nextOrder,
    })
    setAddingFor((s) => {
      const n = new Set(s)
      n.delete(groupId)
      return n
    })
    if (e) {
      setError({ kind: 'server', err: e })
      return
    }
    setOptDraft((d) => ({ ...d, [groupId]: { name: '', price: '' } }))
    await load(true)
  }

  async function toggleOption(id: string, current: boolean) {
    setError(null)
    // Ultima opțiune disponibilă a unui grup OBLIGATORIU: fără ea, produsele
    // care îl folosesc nu se mai pot comanda deloc (MENU-11).
    const g = groups.find((x) => x.modifier_options.some((o) => o.id === id))
    const othersAvailable = g?.modifier_options.filter((o) => o.id !== id && o.is_available).length ?? 0
    const users = g ? (groupProducts[g.id] ?? []).length : 0
    if (current && g && g.is_required && othersAvailable === 0 && users > 0) {
      const ok = await confirmDialog({
        title: t('lastOff_title', { group: g.name }),
        description: tp('lastOff_desc', users),
        confirmLabel: t('opt_markUnavailable'),
        cancelLabel: tc.t('cancel'),
        destructive: true,
      })
      if (!ok) return
    }
    const { error: e } = await supabase
      .from('modifier_options')
      .update({ is_available: !current })
      .eq('id', id)
    if (e) {
      setError({ kind: 'server', err: e })
      return
    }
    await load(true)
  }

  async function deleteOption(id: string) {
    setError(null)
    const e = zeroRowsAsDenied(
      await supabase.from('modifier_options').delete().eq('id', id).select('id'),
    )
    if (e) {
      setError({ kind: 'server', err: e })
      return
    }
    await load(true)
  }

  // ── Lotul C4c: editarea pe loc și ordinea opțiunilor ──────────────────
  // Înainte o opțiune se putea doar adăuga, marca și șterge: un preț greșit
  // cerea ștergerea (cu traducerile ei) și re-crearea la coada listei, iar
  // ordinea văzută de oaspete (`display_order`) era cea a creării, fără nicio
  // cale de a o schimba.
  function patchOption(groupId: string, optionId: string, patch: Partial<ModifierOption>) {
    setGroups((gs) =>
      gs.map((g) =>
        g.id !== groupId
          ? g
          : { ...g, modifier_options: g.modifier_options.map((x) => (x.id === optionId ? { ...x, ...patch } : x)) },
      ),
    )
  }

  async function saveOption(groupId: string, o: ModifierOption, draft: ItemDraft) {
    const v = validateItemEdit(draft, OPTION_PRICE_RULES)
    if (!v.ok) {
      // Eroarea de validare rămâne în editor, lângă câmpuri.
      setRowError({ id: o.id, kind: v.error === 'priceInvalid' ? 'priceInvalid' : 'nameRequired' })
      return
    }
    setRowError(null)
    setEditingOption(null)
    if (v.name === o.name && v.price === Number(o.price_delta)) return
    if (optionGuard.has(o.id)) return
    optionGuard.add(o.id)
    setOptionPending(new Set(optionGuard))
    // Optimist: lista arată imediat valorile noi; la refuz revin cele vechi,
    // cu mesajul sub rând (un UPDATE refuzat de RLS = 0 rânduri, fără eroare).
    patchOption(groupId, o.id, { name: v.name, price_delta: v.price })
    const hold = holdPendingFields(pending, o.id, { name: v.name, price_delta: v.price })
    const e = zeroRowsAsDenied(
      await supabase
        .from('modifier_options')
        .update({ name: v.name, price_delta: v.price })
        .eq('id', o.id)
        .select('id'),
    )
    // Reușita lasă câmpurile suprapuse până la o citire pornită DUPĂ ea (o
    // citire deja în aer a putut vedea prețul vechi); refuzul le scoate.
    if (e) dropPending(pending, 'fields', [o.id], hold)
    else settlePending(pending, 'fields', [o.id], hold)
    optionGuard.delete(o.id)
    setOptionPending(new Set(optionGuard))
    if (e) {
      patchOption(groupId, o.id, { name: o.name, price_delta: o.price_delta })
      setRowError({ id: o.id, kind: 'server', err: e, fallback: 'err_optionSave', name: o.name })
    }
  }

  // Garda adevărată contra dublului click: starea `reorderingFor` dezactivează
  // butoanele abia la randarea următoare. O mulțime MUTABILĂ, stabilă pe toată
  // viața componentei (inițializatorul leneș rulează o singură dată).
  const [reorderBusy] = useState(() => new Set<string>())
  async function moveOption(groupId: string, optionId: string, dir: -1 | 1) {
    if (reorderBusy.has(groupId)) return
    const g = groups.find((x) => x.id === groupId)
    if (!g) return
    const moved = moveInOrder(g.modifier_options, optionId, dir)
    if (!moved) return
    const prev = g.modifier_options
    const rid = restaurantId
    reorderBusy.add(groupId)
    setReorderingFor((s) => new Set(s).add(groupId))
    setRowError(null)
    setGroups((gs) => gs.map((x) => (x.id === groupId ? { ...x, modifier_options: moved.items } : x)))
    // Cât scrierile sunt în aer, o citire liniștită (o bifă pe altă opțiune)
    // păstrează pozițiile noi: altfel, între două scrieri, lista arăta o
    // ordine pe jumătate scrisă și rămânea așa după reușită.
    const hold = holdPendingOrder(pending, moved.updates)
    let failure: { message: string; code: string } | null = null
    // Pe rând, nu în paralel: la primul refuz ne oprim (nu mai scriem peste).
    for (const u of moved.updates) {
      failure = zeroRowsAsDenied(
        await supabase
          .from('modifier_options')
          .update({ display_order: u.display_order })
          .eq('id', u.id)
          .select('id'),
      )
      if (failure) break
    }
    const ids = moved.updates.map((u) => u.id)
    // Ca la câmpuri: reușita ține pozițiile până la o citire pornită după ea.
    if (failure) dropPending(pending, 'order', ids, hold)
    else settlePending(pending, 'order', ids, hold)
    if (failure) {
      // Doar ORDINEA revine: câmpurile editate între timp (un preț salvat)
      // rămân — un `prev` brut le-ar fi șters de pe ecran.
      setGroups((gs) =>
        gs.map((x) => (x.id === groupId ? { ...x, modifier_options: restoreOrder(x.modifier_options, prev) } : x)),
      )
      // Recuperarea DOAR dacă localul e tot cel afișat (altfel ar citi lista
      // lui A peste B).
      if (shownRestaurant.current === rid) {
        setRowError({ id: groupId, kind: 'server', err: failure, fallback: 'err_optionReorder' })
        // O parte din poziții poate fi deja scrisă: lista se aliniază cu serverul.
        await load(true)
      }
    }
    reorderBusy.delete(groupId)
    setReorderingFor((s) => {
      const n = new Set(s)
      n.delete(groupId)
      return n
    })
  }

  function rowErrorText(id: string): string | null {
    if (rowError == null || rowError.id !== id) return null
    if (rowError.kind !== 'server')
      return rowError.kind === 'nameRequired' ? t('err_nameRequired') : t('edit_priceInvalid')
    return describeModifierError(rowError.err, mt, tc, t(rowError.fallback, { name: rowError.name ?? '' }))
  }

  function openPicker(g: ModifierGroup) {
    setPickFor(g)
    setPicked(new Set(groupProducts[g.id] ?? []))
    setPickQuery('')
    setError(null)
  }

  async function savePicker() {
    if (!pickFor || pickSaving) return
    setPickSaving(true)
    setError(null)
    try {
      // Ordinea listei de produse (alfabetică) — ordinea nu contează aici:
      // poziția grupului în fișa fiecărui produs o păstrează serverul.
      await setModifierGroupProducts(
        pickFor.id,
        products.filter((p) => picked.has(p.id)).map((p) => p.id),
      )
      setPickFor(null)
      await load(true)
    } catch (e) {
      setError({ kind: 'server', err: e, fallback: 'err_pickSave' })
    } finally {
      setPickSaving(false)
    }
  }

  // Eroarea de preț a unui grup se arată lângă câmpul lui (mai jos), nu aici.
  const priceErrorGroup = error?.kind === 'priceInvalid' ? error.groupId : null
  const errorText =
    error == null || error.kind === 'priceInvalid'
      ? null
      : error.kind === 'nameRequired'
        ? t('err_nameRequired')
        : describeModifierError(
            error.err,
            mt,
            tc,
            error.fallback ? t(error.fallback, { name: error.name ?? '' }) : undefined,
          )

  // „Alege produsele”: fără diacritice și fără spațiile de la capete (lotul
  // C4a) — „ciorba” găsește „Ciorbă”. Indexul se reface doar când lista se schimbă.
  const pickIndex = useMemo(() => buildSearchIndex(products, (p) => [p.name]), [products])
  const pickVisible = filterSearchIndex(pickIndex, pickQuery)

  return (
    <div>
      {/* Banner de eroare la nivel de listă (operațiile delete/toggle/add se fac
          fără modal deschis, deci eroarea lor n-ar fi vizibilă altfel). */}
      {errorText == null || editGroup != null || pickFor != null ? null : (
        <div
          role="alert"
          style={{
            color: D.red,
            fontSize: 13,
            marginBottom: 14,
            padding: '10px 12px',
            background: alpha(D.red, 8),
            border: `1px solid ${alpha(D.red, 33)}`,
            borderRadius: 8,
          }}
        >
          {errorText}
        </div>
      )}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 20,
          flexWrap: 'wrap',
          gap: 12,
        }}
      >
        <div>
          <p style={{ color: D.t2, fontSize: '0.78rem', marginTop: 3 }}>
            {t('intro')}
          </p>
        </div>
        <button
          onClick={() => openEdit('add')}
          style={btn({ background: D.gold, color: '#000', gap: 7 })}
        >
          <Icon name="plus" size={16} />
          {t('newGroup')}
        </button>
      </div>

      {loading ? (
        <Skeleton count={2} variant="card" />
      ) : loadError ? (
        <div
          style={{
            padding: 20,
            border: `1px solid ${D.border}`,
            borderRadius: 12,
            background: D.s2,
            color: D.t2,
            textAlign: 'center',
          }}
        >
          <div style={{ marginBottom: 12 }}>{t('loadError')}</div>
          <button onClick={() => void load()} style={btn({ background: D.gold, color: '#000' })}>
            {tc.t('retry')}
          </button>
        </div>
      ) : groups.length === 0 ? (
        <EmptyState
          icon="tag"
          title={t('empty_title')}
          description={t('empty_desc')}
          action={
            <button
              onClick={() => openEdit('add')}
              style={btn({ background: D.gold, color: '#000', gap: 7 })}
            >
              <Icon name="plus" size={16} />
              {t('newGroup')}
            </button>
          }
        />
      ) : (
        groups.map((g) => (
          <div
            key={g.id}
            style={{
              background: D.s2,
              border: `1px solid ${D.border}`,
              borderRadius: 14,
              padding: 18,
              marginBottom: 12,
            }}
          >
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                marginBottom: 12,
              }}
            >
              <div>
                <div style={{ fontSize: '0.95rem', fontWeight: 600, color: D.t1 }}>{g.name}</div>
                <div style={{ fontSize: '0.72rem', color: D.t2, marginTop: 2 }}>
                  {g.selection_type === 'single' ? t('card_single') : t('card_multiple')}
                  {/* Plafonul de selecții e vizibil pe card — altfel patronul trebuia
                      să redeschidă editorul ca să verifice ce aplică serverul la comenzi. */}
                  {g.max_select == null ? null : ` · ${tp('card_max', g.max_select)}`}
                  {g.is_required ? (
                    <span style={{ color: D.gold, marginLeft: 6 }}>{t('card_required')}</span>
                  ) : null}
                </div>
                <div
                  style={{
                    fontSize: '0.72rem',
                    color: (groupProducts[g.id] ?? []).length === 0 ? D.amber : D.t2,
                    marginTop: 2,
                  }}
                >
                  {(groupProducts[g.id] ?? []).length === 0
                    ? t('card_unused')
                    : tp('card_usedBy', (groupProducts[g.id] ?? []).length)}
                </div>
                {g.modifier_options.filter((o) => o.is_available).length < modifierGroupMin(g) ? (
                  <div role="note" style={{ fontSize: '0.72rem', color: D.red, marginTop: 2 }}>
                    {t('card_tooFew')}
                  </div>
                ) : null}
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                <Button variant="secondary" size="sm" onClick={() => openPicker(g)}>
                  {t('card_pick')}
                </Button>
                <button
                  onClick={() => openEdit(g)}
                  style={btn({
                    background: D.s3,
                    color: D.t2,
                    border: `1px solid ${D.border}`,
                    height: 32,
                    fontSize: '0.78rem',
                    gap: 5,
                  })}
                >
                  <Icon name="edit" size={14} />
                  {tc.t('edit')}
                </button>
                <button
                  aria-label={t('card_deleteAria')}
                  onClick={() => void deleteGroup(g.id)}
                  style={btn({
                    background: D.redA,
                    color: D.red,
                    height: 32,
                    minWidth: 44,
                    fontSize: '0.78rem',
                  })}
                >
                  <Icon name="trash" size={14} />
                </button>
              </div>
            </div>
            {g.modifier_options.map((o, oi) =>
              editingOption === o.id ? (
                <div
                  key={o.id}
                  style={{ padding: '8px 12px', background: D.s3, borderRadius: 8, marginBottom: 4 }}
                >
                  <InlineItemEditor
                    initial={{ name: o.name, price: priceEditText(Number(o.price_delta), true), emoji: '' }}
                    labels={{
                      name: t('opt_editName'),
                      price: t('opt_editPrice'),
                      save: tc.t('save'),
                      cancel: tc.t('cancel'),
                    }}
                    error={rowError?.id === o.id && rowError.kind !== 'server' ? rowErrorText(o.id) : null}
                    onSubmit={(d) => saveOption(g.id, o, d)}
                    onCancel={() => {
                      setEditingOption(null)
                      setRowError(null)
                    }}
                  />
                </div>
              ) : (
              <div
                key={o.id}
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  gap: 10,
                  padding: '8px 12px',
                  background: D.s3,
                  borderRadius: 8,
                  marginBottom: 4,
                  opacity: o.is_available ? 1 : 0.5,
                }}
              >
                <span style={{ flex: 1, fontSize: '0.85rem', color: D.t1 }}>{o.name}</span>
                {/* Negativul e o REDUCERE și trebuie văzut ca atare — afișat ca „Inclus"
                    ascundea o greșeală de introducere. Separatorii urmează limba
                    utilizatorului (`staffLocale`: în română exact „ro-RO” de
                    dinainte — un englez citea „1.234” drept unu virgulă doi). */}
                <span
                  style={{
                    fontSize: '0.82rem',
                    // `0 < x` = `x > 0` scris invers (fals-pozitivul SK5 pe
                    // `a > 0 ? … : a < 0 ? …`); orice altă valoare → „Inclus”, ca înainte.
                    color: 0 < o.price_delta ? D.gold : o.price_delta < 0 ? D.green : D.t3,
                  }}
                >
                  {0 < o.price_delta
                    ? t('price_plus', { amount: o.price_delta.toLocaleString(numberLocale) })
                    : o.price_delta < 0
                      ? t('price_minus', { amount: Math.abs(o.price_delta).toLocaleString(numberLocale) })
                      : t('price_included')}
                </span>
                {/* Ordinea văzută de oaspete (lotul C4c): sus/jos, fără tragere. */}
                <ReorderButtons
                  upLabel={t('opt_up', { name: o.name })}
                  downLabel={t('opt_down', { name: o.name })}
                  canUp={oi > 0}
                  canDown={oi < g.modifier_options.length - 1}
                  busy={reorderingFor.has(g.id)}
                  onMove={(dir) => void moveOption(g.id, o.id, dir)}
                />
                <button
                  aria-label={t('opt_edit', { name: o.name })}
                  title={tc.t('edit')}
                  disabled={optionPending.has(o.id)}
                  onClick={() => {
                    setRowError(null)
                    setEditingOption(o.id)
                  }}
                  style={{
                    background: 'none',
                    border: 'none',
                    cursor: optionPending.has(o.id) ? 'default' : 'pointer',
                    opacity: optionPending.has(o.id) ? 0.4 : 1,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: D.t2,
                    minWidth: 44,
                    minHeight: 44,
                  }}
                >
                  <Icon name="edit" size={14} />
                </button>
                <button
                  onClick={() => void toggleOption(o.id, o.is_available)}
                  aria-label={o.is_available ? t('opt_markUnavailable') : t('opt_markAvailable')}
                  title={o.is_available ? t('opt_available') : t('opt_unavailable')}
                  style={{
                    background: 'none',
                    border: 'none',
                    cursor: 'pointer',
                    fontSize: 14,
                    color: o.is_available ? D.green : D.t3,
                    minWidth: 44,
                    minHeight: 44,
                  }}
                >
                  {/* Caracterele ●/○ direct — entitatea HTML NU se decodează într-o
                      expresie JSX {} de tip string, ar fi randată literal „&#x25cf;". */}
                  {o.is_available ? '●' : '○'}
                </button>
                <button
                  aria-label={t('opt_deleteAria')}
                  onClick={() => void deleteOption(o.id)}
                  style={{
                    background: 'none',
                    border: 'none',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: D.red,
                    minWidth: 44,
                    minHeight: 44,
                  }}
                >
                  <Icon name="trash" size={14} />
                </button>
              </div>
              ),
            )}
            {/* Refuzul serverului la editare/reordonare (lotul C4c): în cardul
                grupului, după ce lista a revenit la valorile de dinainte. */}
            {rowError != null &&
            rowError.kind === 'server' &&
            (rowError.id === g.id || g.modifier_options.some((o) => o.id === rowError.id)) ? (
              <div role="alert" style={{ color: D.red, fontSize: '0.76rem', margin: '4px 0' }}>
                {rowErrorText(rowError.id)}
              </div>
            ) : null}
            <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
              <input
                value={draftFor(g.id).name}
                onChange={(e) => setDraftFor(g.id, { name: e.target.value })}
                placeholder={t('opt_namePh')}
                aria-label={t('opt_nameAria', { group: g.name })}
                style={{ ...inp, flex: '1 1 120px', height: 36, fontSize: '0.82rem' }}
              />
              <input
                type="text"
                inputMode="decimal"
                value={draftFor(g.id).price}
                onChange={(e) => {
                  setDraftFor(g.id, { price: e.target.value })
                  if (priceErrorGroup === g.id) setError(null)
                }}
                placeholder={t('opt_pricePh')}
                aria-label={t('opt_priceAria', { group: g.name })}
                aria-invalid={priceErrorGroup === g.id ? true : undefined}
                aria-describedby={priceErrorGroup === g.id ? `opt-price-err-${g.id}` : undefined}
                style={{
                  ...inp,
                  width: 70,
                  height: 36,
                  fontSize: '0.82rem',
                  border: `1px solid ${priceErrorGroup === g.id ? D.red : D.border}`,
                }}
              />
              <button
                onClick={() => void addOption(g.id)}
                disabled={addingFor.has(g.id)}
                style={btn({
                  background: D.s4,
                  color: D.t1,
                  height: 36,
                  fontSize: '0.78rem',
                  border: `1px solid ${D.border}`,
                  gap: 5,
                })}
              >
                <Icon name="plus" size={14} />
                {t('opt_add')}
              </button>
            </div>
            {priceErrorGroup === g.id && (
              <div
                id={`opt-price-err-${g.id}`}
                role="alert"
                style={{ color: D.red, fontSize: '0.76rem', marginTop: 6 }}
              >
                {t('err_priceInvalid')}
              </div>
            )}
          </div>
        ))
      )}

      {pickFor != null && (
        <Modal title={t('pick_title', { group: pickFor.name })} onClose={() => setPickFor(null)} width={440}>
          <div>
            <div style={{ fontSize: '0.78rem', color: D.t2, marginBottom: 10, lineHeight: 1.5 }}>
              {t('pick_desc')}
            </div>
            <input
              value={pickQuery}
              onChange={(e) => setPickQuery(e.target.value)}
              placeholder={t('pick_search')}
              aria-label={t('pick_search')}
              style={{ ...inp, marginBottom: 10 }}
            />
            <div style={{ maxHeight: 320, overflowY: 'auto', marginBottom: 14 }}>
              {pickVisible.length === 0 ? (
                <div style={{ fontSize: '0.8rem', color: D.t3, padding: '8px 0' }}>
                  {products.length === 0 ? t('pick_noProducts') : t('pick_noMatch')}
                </div>
              ) : (
                pickVisible.map((p) => (
                  <label
                    key={p.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      minHeight: 40,
                      fontSize: '0.85rem',
                      color: D.t1,
                      cursor: 'pointer',
                    }}
                  >
                    <input
                      type="checkbox"
                      checked={picked.has(p.id)}
                      onChange={() =>
                        setPicked((prev) => {
                          const next = new Set(prev)
                          if (next.has(p.id)) next.delete(p.id)
                          else next.add(p.id)
                          return next
                        })
                      }
                      style={{ width: 18, height: 18, accentColor: D.gold }}
                    />
                    {p.name}
                  </label>
                ))
              )}
            </div>
            {errorText == null ? null : (
              <div role="alert" style={{ color: D.red, fontSize: 13, marginBottom: 14 }}>
                {errorText}
              </div>
            )}
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end', alignItems: 'center' }}>
              <span style={{ fontSize: '0.75rem', color: D.t3, marginRight: 'auto' }}>
                {tp('pick_count', picked.size)}
              </span>
              <Button variant="secondary" onClick={() => setPickFor(null)}>
                {tc.t('cancel')}
              </Button>
              <Button onClick={() => void savePicker()} loading={pickSaving}>
                {tc.t('save')}
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {editGroup != null && (
        /* Modal partajat (sharedUI): portal la <body> + scroll-lock + maxHeight 90vh —
           overlay-ul construit manual lăsa pagina să deruleze sub modal pe mobil. */
        <Modal
          title={editGroup === 'add' ? t('newGroup') : t('edit_title')}
          onClose={() => setEditGroup(null)}
          width={400}
        >
          <div>
            <div style={{ marginBottom: 14 }}>
              <label
                style={{ display: 'block', fontSize: '0.78rem', color: D.t2, marginBottom: 5 }}
              >
                {t('field_name')}
              </label>
              <input
                value={gName}
                onChange={(e) => setGName(e.target.value)}
                placeholder={t('field_namePh')}
                style={inp}
              />
            </div>
            <div style={{ marginBottom: 14 }}>
              <label
                style={{ display: 'block', fontSize: '0.78rem', color: D.t2, marginBottom: 5 }}
              >
                {t('field_type')}
              </label>
              <div style={{ display: 'flex', gap: 8 }}>
                {(['single', 'multiple'] as const).map((kind) => (
                  <button
                    key={kind}
                    onClick={() => setGType(kind)}
                    style={btn({
                      flex: 1,
                      background: gType === kind ? D.goldA : D.s3,
                      color: gType === kind ? D.gold : D.t2,
                      border: `1px solid ${gType === kind ? D.gold : D.border}`,
                      height: 36,
                    })}
                  >
                    {kind === 'single' ? t('type_single') : t('type_multiple')}
                  </button>
                ))}
              </div>
              <div style={{ fontSize: '0.72rem', color: D.t3, marginTop: 5 }}>
                {gType === 'single' ? t('type_singleHint') : t('type_multipleHint')}
              </div>
            </div>
            {gType === 'multiple' && (
              <div style={{ marginBottom: 14 }}>
                <label
                  style={{ display: 'block', fontSize: '0.78rem', color: D.t2, marginBottom: 5 }}
                >
                  {t('field_max')}
                </label>
                <input
                  type="number"
                  min={1}
                  value={gMaxSelect}
                  onChange={(e) => setGMaxSelect(e.target.value)}
                  placeholder={t('field_maxPh')}
                  style={inp}
                />
                <div style={{ fontSize: '0.72rem', color: D.t3, marginTop: 5 }}>
                  {t('field_maxHint')}
                </div>
              </div>
            )}
            <div style={{ marginBottom: 20 }}>
              <label
                style={{ display: 'block', fontSize: '0.78rem', color: D.t2, marginBottom: 5 }}
              >
                {t('field_required')}
              </label>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  onClick={() => setGRequired(true)}
                  style={btn({
                    flex: 1,
                    background: gRequired ? D.goldA : D.s3,
                    color: gRequired ? D.gold : D.t2,
                    border: `1px solid ${gRequired ? D.gold : D.border}`,
                    height: 36,
                  })}
                >
                  {t('req_yes')}
                </button>
                <button
                  onClick={() => setGRequired(false)}
                  style={btn({
                    flex: 1,
                    background: !gRequired ? D.goldA : D.s3,
                    color: !gRequired ? D.gold : D.t2,
                    border: `1px solid ${!gRequired ? D.gold : D.border}`,
                    height: 36,
                  })}
                >
                  {t('req_no')}
                </button>
              </div>
              <div style={{ fontSize: '0.72rem', color: D.t3, marginTop: 5 }}>
                {gRequired ? t('req_yesHint') : t('req_noHint')}
              </div>
            </div>
            {/* Traduceri (lotul O6b): numele grupului și al opțiunilor, în
                limbile active ale meniului — altfel un oaspete englez vedea
                „Mărime” și „Mare” în română pe un meniu tradus. */}
            {editGroup === 'add' || editGroup == null || trLangs.length === 0 ? null : (
              <div style={{ marginBottom: 18 }}>
                <div style={{ fontSize: '0.78rem', color: D.t2, marginBottom: 8 }}>{t('tr_title')}</div>
                {[
                  { id: '__group__', label: gName || t('tr_groupFallback') },
                  ...editGroup.modifier_options.map((o) => ({ id: o.id, label: o.name })),
                ].map((row) => (
                  <div key={row.id} style={{ marginBottom: 10 }}>
                    <div style={{ fontSize: '0.75rem', color: D.t3, marginBottom: 4 }}>{row.label}</div>
                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                      {trLangs.map((l) => {
                        const meta = MENU_LANGS.find((x) => x.code === l)
                        // Numele limbii meniului (lotul L5b): în română EXACT
                        // `MENU_LANGS[].label` de dinainte (LX7); un cod
                        // necunoscut rămâne codul, ca înainte.
                        const langName = menuLangName(l, trTr, l)
                        const value = row.id === '__group__' ? (gTr[l] ?? '') : (oTr[row.id]?.[l] ?? '')
                        return (
                          <input
                            key={l}
                            value={value}
                            placeholder={`${meta?.flag ?? ''} ${langName}`}
                            aria-label={`${row.label} — ${langName}`}
                            onChange={(e) => {
                              const v = e.target.value
                              setTrDirty(true)
                              if (row.id === '__group__') setGTr((prev) => ({ ...prev, [l]: v }))
                              else
                                setOTr((prev) => ({ ...prev, [row.id]: { ...(prev[row.id] ?? {}), [l]: v } }))
                            }}
                            style={{ ...inp, height: 34, fontSize: '0.8rem' }}
                          />
                        )
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
            {errorText == null ? null : (
              <div style={{ color: D.red, fontSize: 13, marginBottom: 14 }}>{errorText}</div>
            )}
            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button
                onClick={() => setEditGroup(null)}
                style={btn({ background: D.s3, color: D.t2, border: `1px solid ${D.border}` })}
              >
                {tc.t('cancel')}
              </button>
              <button
                onClick={() => void saveGroup()}
                disabled={saving}
                style={btn({ background: D.gold, color: '#000', opacity: saving ? 0.7 : 1 })}
              >
                {saving ? t('saving') : tc.t('save')}
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}
