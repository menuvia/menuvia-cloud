import { useState, useRef, useCallback, useEffect, useMemo } from 'react'
import { D } from '../lib/constants'
import { supabase } from '../lib/supabase'
import { useIsMobile } from '../hooks/useIsMobile'
import { startPollingWhileVisible } from '../hooks/usePollWhileVisible'
import { DEFAULT_RESTAURANT_TZ, toZonedYMD, zonedDayRange } from '../lib/dates'
import Icon from './ui/Icon'
import { useT } from '../i18n/useT'
import { fillNodes } from '../i18n/fillNodes'
import type { StringKey } from '../i18n/core'
import { floorplanNs } from '../i18n/ns/floorplan'
import { commonNs } from '../i18n/ns/common'
import type floorplanRo from '../i18n/ns/floorplan/ro'
import { alpha } from '../lib/color'
// Tipurile + constantele canvas trăiesc acum în lib/floorPlan.ts (partajate cu
// vizualizatorul public FloorPlanViewer). Re-exportăm FloorLayout ca importurile
// existente (`import type { FloorLayout } from '../components/FloorPlanEditor'`)
// să continue să compileze.
import type {
  TableShape,
  TableStatus,
  WallType,
  DecoType,
  FloorTable,
  FloorDeco,
  FloorZone,
  Floor,
  FloorLayout,
} from '../lib/floorPlan'
import { CANVAS_W, CANVAS_H, floorDefaults } from '../lib/floorPlan'
import { OPEN_ORDER_STATUSES } from '../lib/homeMetrics'
import { sortTablesByName } from '../lib/tableSort'
import { tableStateLabel } from '../lib/statusLabels'
// Re-export local (binding-ul importat mai sus) — nu introduce dublă declarație.
export type { FloorLayout }

// ─── Types ────────────────────────────────────────────────────
type ToolType = 'select' | 'addTable' | 'addWall' | 'addZone' | 'addDeco'

// ─── Constants ────────────────────────────────────────────────
const GRID = 20

// Etichetele sunt CHEI din namespace-ul `floorplan` (lotul L6a): textul se
// alege la randare, în limba personalului.
type FpKey = StringKey<typeof floorplanRo>

const TABLE_SHAPES: Record<TableShape, { label: FpKey; icon: string; w: number; h: number }> = {
  round: { label: 'shape_round', icon: '●', w: 80, h: 80 },
  square: { label: 'shape_square', icon: '■', w: 80, h: 80 },
  rect: { label: 'shape_rect', icon: '▬', w: 120, h: 70 },
  bar: { label: 'shape_bar', icon: '━', w: 200, h: 50 },
}

// NUMELE stării mesei vine din sursa unică `lib/statusLabels` (lotul C2f) —
// același nume ca în „Stadiu mese” al Ospătarului; aici doar culorile.
const STATUS_COLORS: Record<TableStatus, { bg: string; glow: string }> = {
  free: { bg: D.green, glow: '0 0 12px rgba(76,175,110,.35)' },
  occupied: { bg: D.amber, glow: '0 0 12px rgba(232,160,32,.35)' },
  calling: { bg: D.red, glow: '0 0 14px rgba(224,85,85,.4)' },
  reserved: { bg: '#9B72CF', glow: '0 0 12px rgba(155,114,207,.35)' },
}

const WALL_META: Record<WallType, { label: FpKey; color: string; h: number }> = {
  wall: { label: 'wall_wall', color: '#64748b', h: 8 },
  window: { label: 'wall_window', color: '#7EB8F7', h: 5 },
  door: { label: 'wall_door', color: '#9B72CF', h: 10 },
}

const DECO_META: Record<DecoType, { label: FpKey; emoji: string; size: number }> = {
  plant: { label: 'deco_plant', emoji: '🌿', size: 38 },
  bar_counter: { label: 'deco_bar_counter', emoji: '🍸', size: 46 },
  wc: { label: 'deco_wc', emoji: '🚻', size: 42 },
  stairs: { label: 'deco_stairs', emoji: '🪜', size: 42 },
  kitchen_door: { label: 'deco_kitchen_door', emoji: '👨‍🍳', size: 46 },
  entrance: { label: 'deco_entrance', emoji: '🚪', size: 42 },
}

// Salvarea respinsă se ține ca CLASĂ (date), nu ca text: bannerul se traduce
// la randare, deci o schimbare de limbă îl retraduce.
type SaveErrorKind = 'plan' | 'tooLarge' | 'generic'
const SAVE_ERROR_KEY: Record<SaveErrorKind, FpKey> = {
  plan: 'err_plan',
  tooLarge: 'err_tooLarge',
  generic: 'err_generic',
}

const uid = () => Math.random().toString(36).slice(2, 9)
const snap = (v: number) => Math.round(v / GRID) * GRID
// Numele unui etaj NOU devine dată la salvare (`floorDefaults(baseLang)`: în
// limba de bază a meniului, nu a personalului — lib/floorPlan.ts).
const emptyFloor = (name: string): Floor => ({
  id: uid(),
  name,
  tables: [],
  walls: [],
  decos: [],
  zones: [],
})

// ─── Shared inline style helpers (same pattern as DashboardPage) ─
const btn = (e: React.CSSProperties = {}): React.CSSProperties => ({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  gap: 6,
  padding: '0 14px',
  height: 36,
  borderRadius: 9,
  fontSize: '0.82rem',
  fontWeight: 500,
  border: 'none',
  cursor: 'pointer',
  fontFamily: 'DM Sans,sans-serif',
  whiteSpace: 'nowrap',
  flexShrink: 0,
  outline: 'none',
  ...e,
})

const navBtn = (active: boolean, mobile = false): React.CSSProperties => ({
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  width: '100%',
  padding: '8px 11px',
  // Țintă touch ≥44px pe mobil (WCAG 2.5.5); pe desktop rămâne compact.
  minHeight: mobile ? 44 : undefined,
  border: `1px solid ${active ? alpha(D.gold, 27) : D.border}`,
  borderRadius: 8,
  cursor: 'pointer',
  background: active ? D.goldA : 'transparent',
  color: active ? D.goldL : D.t2,
  fontSize: '0.82rem',
  fontFamily: 'DM Sans,sans-serif',
  fontWeight: active ? 500 : 400,
  marginBottom: 3,
  transition: 'all .15s',
  outline: 'none',
  textAlign: 'left' as const,
})

// Inel de focus vizibil (outline e dezactivat global) — atașat pe butoanele/
// inputurile de chrome via onFocus/onBlur ca navigarea la tastatură să fie
// vizibilă. Nu afectează elementele care au deja boxShadow propriu.
const focusRing = {
  onFocus: (e: React.FocusEvent<HTMLElement>) => {
    e.currentTarget.style.boxShadow = `0 0 0 2px ${alpha(D.gold, 33)}`
  },
  onBlur: (e: React.FocusEvent<HTMLElement>) => {
    e.currentTarget.style.boxShadow = ''
  },
}

const propLabel: React.CSSProperties = {
  fontSize: '0.7rem',
  fontWeight: 500,
  color: D.t3,
  textTransform: 'uppercase',
  letterSpacing: '0.07em',
  marginBottom: 5,
}

const inp: React.CSSProperties = {
  width: '100%',
  background: D.s3,
  border: `1px solid ${D.border}`,
  borderRadius: 8,
  padding: '7px 10px',
  fontSize: '0.82rem',
  color: D.t1,
  outline: 'none',
  fontFamily: 'DM Sans,sans-serif',
  boxSizing: 'border-box',
}

const sectionLabel: React.CSSProperties = {
  fontSize: '0.65rem',
  fontWeight: 600,
  color: D.t3,
  textTransform: 'uppercase',
  letterSpacing: '0.1em',
  marginBottom: 7,
}

// ─── Component ────────────────────────────────────────────────
interface FloorPlanEditorProps {
  restaurantId: string
  initialLayout?: FloorLayout | null
  // Chemat DOAR după ce RPC-ul `save_floor_layout` a reușit, cu harta salvată:
  // panoul actualizează restaurantul în lista partajată (useRestaurants). Fără
  // el, o schimbare de tab remonta editorul cu harta VECHE din listă, iar o
  // nouă salvare de acolo suprascria harta mai nouă (mig 322).
  onSaved: (layout: FloorLayout) => void
  // Fusul OPERAȚIONAL al localului (`restaurantTimeZone`, lotul G2b): „azi”
  // din modul Live (rezervările zilei) se judecă în el. Implicit București.
  timeZone?: string
  // Limba de BAZĂ a meniului (`menuBaseLang(restaurant.language)`): numele
  // propuse pentru etajele și zonele noi sunt date văzute de oaspete.
  baseLang?: string
  // Lotul C5a: harta are modificări nesalvate (ciornă ≠ ultima hartă salvată).
  // Panoul o folosește ca să ceară confirmare înainte de a demonta editorul
  // (alt tab, alt restaurant, Back) — același tipar ca Setările.
  onDirtyChange?: (dirty: boolean) => void
}

export default function FloorPlanEditor({
  restaurantId,
  initialLayout,
  onSaved,
  timeZone = DEFAULT_RESTAURANT_TZ,
  baseLang = 'ro',
  onDirtyChange,
}: FloorPlanEditorProps) {
  // Sus, înaintea oricărui return: ambele namespace-uri ale editorului.
  const ft = useT(floorplanNs)
  const tc = useT(commonNs)
  const names = floorDefaults(baseLang)
  const [floors, setFloors] = useState<Floor[]>(
    () => initialLayout?.floors ?? [emptyFloor(names.ground)],
  )
  // Lotul C5a: ultima hartă CONFIRMATĂ de server (sau cea de la montare),
  // serializată. „Nesalvat" = ciorna diferă de ea; o anulare (undo) până la
  // starea salvată nu mai e nesalvată. NU se resincronizează din
  // `initialLayout`: o reîncărcare a listei de restaurante nu are voie să
  // rescrie ciorna (inițializatoarele de mai sus rulează doar la montare).
  const [savedJson, setSavedJson] = useState(() => JSON.stringify(floors))
  const draftJson = useMemo(() => JSON.stringify(floors), [floors])
  // Harta TRIMISĂ cât RPC-ul de salvare e în zbor (null = nicio salvare în
  // curs). Recenzia CodeRabbit pe #416: salvat A, trimis B, apoi undo la A
  // înainte de răspuns — comparația doar cu `savedJson` spunea „curat", deci
  // panoul lăsa omul să plece fără întrebare, iar succesul întârziat scria B
  // în restaurant. Cât o salvare e în curs, ciorna e curată DOAR dacă e și
  // harta salvată, și harta trimisă; fără salvare în curs, undo-ul până la
  // harta salvată rămâne curat.
  const [pendingJson, setPendingJson] = useState<string | null>(null)
  const dirty = draftJson !== savedJson || (pendingJson != null && draftJson !== pendingJson)
  const [fi, setFi] = useState(0)
  const [tool, setTool] = useState<ToolType>('select')
  const [shape, setShape] = useState<TableShape>('round')
  const [wallT, setWallT] = useState<WallType>('wall')
  const [decoT, setDecoT] = useState<DecoType>('plant')
  const [seats, setSeats] = useState(4)
  // Contorul de etichete pornește din layout-ul EXISTENT (max numeric + 1) —
  // constanta 1 producea etichete duplicate la redeschidere (strica auto-link-ul
  // POS pe nume și statusul Live).
  const [tblNum, setTblNum] = useState(() => {
    const nums = (initialLayout?.floors ?? []).flatMap((f) =>
      f.tables.map((t) => parseInt(t.label, 10)).filter((n) => Number.isFinite(n)),
    )
    return nums.length > 0 ? Math.max(...nums) + 1 : 1
  })
  const [sel, setSel] = useState<{ type: string; id: string } | null>(null)
  const [drag, setDrag] = useState<string | null>(null)
  const [wallDraw, setWallDraw] = useState<{
    x1: number
    y1: number
    x2: number
    y2: number
  } | null>(null)
  const [zoneDraw, setZoneDraw] = useState<{
    x1: number
    y1: number
    x2: number
    y2: number
  } | null>(null)
  const [showGrid, setShowGrid] = useState(true)
  const [live, setLive] = useState(false)
  // Mese reale (pentru linkare în editor) + status live calculat din
  // comenzi & rezervări (cheie = FloorTable.id).
  const [realTables, setRealTables] = useState<{ id: string; name: string }[]>([])
  const [liveStatus, setLiveStatus] = useState<Record<string, TableStatus>>({})
  const [saving, setSaving] = useState(false)
  // Gardă SINCRONĂ contra dublului click: `disabled={saving}` intră abia la
  // randarea următoare (lotul C5a).
  const savingRef = useRef(false)
  const [savedOk, setSavedOk] = useState(false)
  // Eroarea de salvare afișată inline în header (fostul window.alert) — se
  // șterge la următorul save reușit sau la reîncercare.
  const [saveError, setSaveError] = useState<SaveErrorKind | null>(null)
  const [hist, setHist] = useState<string[]>([])
  // Ajutorul „Cum funcționează" e pliat implicit pe mobil (deschis pe desktop).
  const [helpOpen, setHelpOpen] = useState(false)

  const canvasRef = useRef<HTMLDivElement>(null)
  const off = useRef({ x: 0, y: 0 })
  // Panoul de proprietăți — pe mobil coboară sub canvas; îl aducem în viewport
  // la selecție (altfel selectezi o masă și panoul e în afara ecranului).
  const propsRef = useRef<HTMLDivElement>(null)

  const floor = floors[fi] ?? emptyFloor(names.ground)

  const upd = useCallback(
    (fn: (f: Floor) => Floor) => {
      setFloors((prev) => {
        const next = [...prev]
        next[fi] = fn({ ...next[fi] })
        return next
      })
    },
    [fi],
  )

  const pushHist = useCallback(() => {
    setHist((h) => [...h.slice(-25), JSON.stringify(floors)])
  }, [floors])

  const undo = useCallback(() => {
    if (!hist.length) return
    setFloors(JSON.parse(hist[hist.length - 1]))
    setHist((h) => h.slice(0, -1))
  }, [hist])

  // ─── Canvas helpers ───────────────────────────────────────
  // PointerLike acoperă și MouseEvent și Touch (touches[0]) — handler-ele
  // folosesc doar coordonatele, deci mouse-ul și degetul merg prin același cod.
  type PointerLike = { clientX: number; clientY: number }
  const getPos = (e: PointerLike) => {
    if (!canvasRef.current) return { x: 0, y: 0 }
    const r = canvasRef.current.getBoundingClientRect()
    return { x: e.clientX - r.left, y: e.clientY - r.top }
  }

  const onDown = (e: PointerLike) => {
    if (live) return
    const p = getPos(e)

    if (tool === 'addTable') {
      pushHist()
      const sh = TABLE_SHAPES[shape]
      const t: FloorTable = {
        id: uid(),
        x: snap(p.x - sh.w / 2),
        y: snap(p.y - sh.h / 2),
        w: sh.w,
        h: sh.h,
        shape,
        label: String(tblNum),
        seats,
        rotation: 0,
        status: 'free',
      }
      upd((f) => ({ ...f, tables: [...f.tables, t] }))
      setTblNum((n) => n + 1)
      setSel({ type: 'table', id: t.id })
      setTool('select')
      return
    }
    if (tool === 'addWall') {
      setWallDraw({ x1: snap(p.x), y1: snap(p.y), x2: snap(p.x), y2: snap(p.y) })
      return
    }
    if (tool === 'addZone') {
      setZoneDraw({ x1: snap(p.x), y1: snap(p.y), x2: snap(p.x), y2: snap(p.y) })
      return
    }
    if (tool === 'addDeco') {
      pushHist()
      const info = DECO_META[decoT]
      const d: FloorDeco = {
        id: uid(),
        x: snap(p.x - info.size / 2),
        y: snap(p.y - info.size / 2),
        type: decoT,
        size: info.size,
      }
      upd((f) => ({ ...f, decos: [...f.decos, d] }))
      setSel({ type: 'deco', id: d.id })
      setTool('select')
      return
    }

    // Select mode
    for (let i = floor.tables.length - 1; i >= 0; i--) {
      const t = floor.tables[i]
      if (p.x >= t.x && p.x <= t.x + t.w && p.y >= t.y && p.y <= t.y + t.h) {
        // Snapshot ÎNAINTE de mutare — altfel pushHist din onUp captura starea
        // DE DUPĂ deplasare, iar undo devenea no-op (nu revenea la poziția veche).
        pushHist()
        setSel({ type: 'table', id: t.id })
        setDrag(t.id)
        off.current = { x: p.x - t.x, y: p.y - t.y }
        return
      }
    }
    for (const d of floor.decos) {
      if (p.x >= d.x && p.x <= d.x + d.size && p.y >= d.y && p.y <= d.y + d.size) {
        pushHist()
        setSel({ type: 'deco', id: d.id })
        setDrag(d.id)
        off.current = { x: p.x - d.x, y: p.y - d.y }
        return
      }
    }
    setSel(null)
  }

  const onMove = (e: PointerLike) => {
    const p = getPos(e)
    if (drag) {
      const nx = snap(p.x - off.current.x)
      const ny = snap(p.y - off.current.y)
      // Clamp la canvas: fără el, elementul putea fi tras complet în afara
      // zonei vizibile (overflow hidden) și devenea irecuperabil fără undo.
      if (sel?.type === 'table') {
        upd((f) => ({
          ...f,
          tables: f.tables.map((t) =>
            t.id === drag
              ? {
                  ...t,
                  x: Math.min(Math.max(nx, 0), CANVAS_W - t.w),
                  y: Math.min(Math.max(ny, 0), CANVAS_H - t.h),
                }
              : t,
          ),
        }))
      } else if (sel?.type === 'deco') {
        upd((f) => ({
          ...f,
          decos: f.decos.map((d) =>
            d.id === drag
              ? {
                  ...d,
                  x: Math.min(Math.max(nx, 0), CANVAS_W - d.size),
                  y: Math.min(Math.max(ny, 0), CANVAS_H - d.size),
                }
              : d,
          ),
        }))
      }
    }
    if (wallDraw) setWallDraw((w) => (w ? { ...w, x2: snap(p.x), y2: snap(p.y) } : null))
    if (zoneDraw) setZoneDraw((z) => (z ? { ...z, x2: snap(p.x), y2: snap(p.y) } : null))
  }

  const onUp = () => {
    if (drag) {
      // pushHist se face acum la ÎNCEPUTUL drag-ului (onDown), înainte de mutare.
      setDrag(null)
    }
    if (wallDraw) {
      const w = wallDraw
      const len = Math.sqrt((w.x2 - w.x1) ** 2 + (w.y2 - w.y1) ** 2)
      if (len > 20) {
        pushHist()
        upd((f) => ({ ...f, walls: [...f.walls, { id: uid(), ...w, type: wallT }] }))
      }
      setWallDraw(null)
    }
    if (zoneDraw) {
      const z = zoneDraw
      const w = Math.abs(z.x2 - z.x1),
        h = Math.abs(z.y2 - z.y1)
      if (w > 30 && h > 30) {
        pushHist()
        upd((f) => ({
          ...f,
          zones: [
            ...f.zones,
            {
              id: uid(),
              x: Math.min(z.x1, z.x2),
              y: Math.min(z.y1, z.y2),
              w,
              h,
              label: names.zone,
            },
          ],
        }))
      }
      setZoneDraw(null)
      setTool('select')
    }
  }

  const delSel = useCallback(() => {
    if (!sel) return
    pushHist()
    if (sel.type === 'table')
      upd((f) => ({ ...f, tables: f.tables.filter((t) => t.id !== sel.id) }))
    if (sel.type === 'deco') upd((f) => ({ ...f, decos: f.decos.filter((d) => d.id !== sel.id) }))
    if (sel.type === 'wall') upd((f) => ({ ...f, walls: f.walls.filter((w) => w.id !== sel.id) }))
    if (sel.type === 'zone') upd((f) => ({ ...f, zones: f.zones.filter((z) => z.id !== sel.id) }))
    setSel(null)
  }, [sel, pushHist, upd])

  const rotateSel = useCallback(() => {
    if (sel?.type !== 'table') return
    pushHist()
    upd((f) => ({
      ...f,
      tables: f.tables.map((t) =>
        t.id === sel.id ? { ...t, rotation: ((t.rotation || 0) + 45) % 360 } : t,
      ),
    }))
  }, [sel, pushHist, upd])

  const updTbl = (k: keyof FloorTable, v: unknown) =>
    upd((f) => ({ ...f, tables: f.tables.map((t) => (t.id === sel?.id ? { ...t, [k]: v } : t)) }))

  // Oglindă a lui updTbl pentru zone — folosit la redenumirea zonei selectate.
  const updZone = (k: keyof FloorZone, v: unknown) =>
    upd((f) => ({ ...f, zones: f.zones.map((z) => (z.id === sel?.id ? { ...z, [k]: v } : z)) }))

  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // Scurtăturile NU se aplică în câmpuri editabile: fără guard, Backspace în
      // „Etichetă masă"/„Nume zonă" ștergea chiar elementul editat, iar „r" îl rotea.
      const el = e.target as HTMLElement | null
      if (
        el &&
        (el.tagName === 'INPUT' ||
          el.tagName === 'TEXTAREA' ||
          el.tagName === 'SELECT' ||
          el.isContentEditable)
      ) {
        return
      }
      // Nici cât e deschis un dialog modal (ex. „Ai modificări nesalvate pe
      // harta sălii"): dialogul lasă editorul montat dedesubt, iar Delete
      // ștergea masa selectată din spatele lui, Ctrl+Z schimba ciorna pe care
      // omul tocmai decidea s-o păstreze (recenzia CodeRabbit pe #416). Orice
      // `aria-modal` deschis înseamnă că tastatura aparține dialogului.
      if (document.querySelector('[aria-modal="true"]')) return
      if (e.key === 'Delete' || e.key === 'Backspace') delSel()
      if (e.key === 'r' && sel) rotateSel()
      if ((e.metaKey || e.ctrlKey) && e.key === 'z') {
        e.preventDefault()
        undo()
      }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [delSel, rotateSel, undo, sel])

  // Starea „nesalvat" urcă spre panou; la demontare editorul nu mai are nimic
  // de pierdut (oglinda SettingsTab).
  useEffect(() => {
    onDirtyChange?.(dirty)
    return () => onDirtyChange?.(false)
  }, [dirty, onDirtyChange])
  // Reîncărcarea / închiderea paginii cu harta modificată cere confirmarea
  // browserului — singura ieșire pe care panoul n-o vede (lotul C5a).
  useEffect(() => {
    if (!dirty) return
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [dirty])

  const handleSave = async () => {
    if (savingRef.current) return
    savingRef.current = true
    setSaving(true)
    // Curăță eroarea anterioară la fiecare reîncercare.
    setSaveError(null)
    const payload: FloorLayout = { floors, version: 1, savedAt: new Date().toISOString() }
    // Ce am TRIMIS devine harta salvată: o modificare făcută cât RPC-ul e în
    // zbor rămâne nesalvată (lotul C5a).
    const sentJson = draftJson
    setPendingJson(sentJson)
    let error: { message?: string } | null
    try {
      const res = await supabase.rpc('save_floor_layout', {
        p_restaurant_id: restaurantId,
        p_layout: payload,
      })
      error = res.error
    } catch (e) {
      // O respingere de transport NU are voie să lase butonul blocat pe
      // „Se salvează…"; ciorna rămâne neatinsă, ca la orice eșec.
      error = { message: e instanceof Error ? e.message : '' }
    } finally {
      savingRef.current = false
      setSaving(false)
      setPendingJson(null)
    }
    if (error) {
      // Nu mai înghițim eroarea în tăcere (audit P2): gate de plan respins, RLS denial sau
      // layout prea mare trebuie să fie vizibile, altfel userul crede că a salvat.
      console.error('[FloorPlanEditor] save failed', error)
      // Nu expunem mesajul brut de la RPC/Postgres în UI (poate divulga tabele/politici);
      // detaliile rămân doar în console.error de mai sus.
      const rawMessage = error.message ?? ''
      const kind: SaveErrorKind = /feature|fiscal|plan/i.test(rawMessage)
        ? 'plan'
        : /too large|prea mare/i.test(rawMessage)
          ? 'tooLarge'
          : 'generic'
      // Banner inline în header (fostul window.alert) — același limbaj vizual ca „✓ Salvat".
      setSaveError(kind)
      return
    }
    // Doar pe succes: o salvare respinsă NU are voie să schimbe harta din listă
    // și nici să marcheze ciorna drept salvată.
    setSavedJson(sentJson)
    onSaved(payload)
    setSavedOk(true)
    setSaveError(null)
    setTimeout(() => setSavedOk(false), 2200)
  }

  const selTable = sel?.type === 'table' ? floor.tables.find((t) => t.id === sel.id) : null

  // Mese reale (public.tables) — pentru dropdown-ul de linkare în editor.
  useEffect(() => {
    if (!restaurantId) return
    let cancelled = false
    void supabase
      .from('tables')
      .select('id, name')
      .eq('restaurant_id', restaurantId)
      .eq('is_active', true)
      .order('name')
      .then(({ data }) => {
        // Dropdown-ul de legare în ordinea NATURALĂ (Masa 2 < Masa 10), nu
        // cea de text a lui `.order('name')` — lib/tableSort.ts (lotul C5b).
        if (!cancelled) setRealTables(sortTablesByName((data ?? []) as { id: string; name: string }[]))
      })
    return () => {
      cancelled = true
    }
  }, [restaurantId])

  // Status live: în mod Live, colorează mesele după comenzi active +
  // rezervări de azi. Rezolvă FloorTable → masă reală prin tableId
  // (explicit) sau, fallback, prin potrivire de nume (label == tables.name).
  useEffect(() => {
    if (!live || !restaurantId) {
      setLiveStatus({})
      return
    }
    let cancelled = false
    const nameToId = new Map(realTables.map((rt) => [rt.name.trim().toLowerCase(), rt.id]))
    const resolve = (t: FloorTable): string | null =>
      t.tableId ?? nameToId.get(t.label.trim().toLowerCase()) ?? null

    async function compute(): Promise<void> {
      // Ziua de AZI a localului (nu a dispozitivului), recalculată la fiecare
      // tick: [00:00, 23:59:59.999] — fără miezul nopții următor, pe care
      // vechiul `.lte(sfârșit)` îl includea.
      const day = zonedDayRange(toZonedYMD(new Date(), timeZone), timeZone)
      const [ordersRes, resvRes] = await Promise.all([
        // Ocupată = are o comandă DESCHISĂ: lista POZITIVĂ din homeMetrics
        // (aceeași ca fetchWaiterOrders, useOrders și Acasă). Vechiul
        // `.not('status','in','(paid,cancelled)')` număra și `closed` — starea
        // FINALĂ normală oriunde bonul fiscal e oprit (Planurile 1–2, Planul 3
        // în afara României, comenzile închise de `expire_stale_orders`), deci
        // orice masă care avusese vreodată o comandă rămânea „Ocupată” pe veci,
        // iar interogarea trăgea tot istoricul la fiecare 15 s (lotul C5b).
        supabase
          .from('orders')
          .select('table_id, status')
          .eq('restaurant_id', restaurantId)
          .in('status', [...OPEN_ORDER_STATUSES])
          .not('table_id', 'is', null),
        supabase
          .from('reservations')
          .select('table_id, status')
          .eq('restaurant_id', restaurantId)
          .in('status', ['confirmed', 'seated'])
          .not('table_id', 'is', null)
          .gte('starts_at', day.from)
          .lte('starts_at', day.to),
      ])
      if (cancelled) return
      const occupied = new Set(
        ((ordersRes.data ?? []) as { table_id: string }[]).map((o) => o.table_id),
      )
      const reserved = new Set(
        ((resvRes.data ?? []) as { table_id: string }[]).map((r) => r.table_id),
      )
      const map: Record<string, TableStatus> = {}
      for (const t of floor.tables) {
        const rid = resolve(t)
        if (rid && occupied.has(rid)) map[t.id] = 'occupied'
        else if (rid && reserved.has(rid)) map[t.id] = 'reserved'
        else map[t.id] = 'free'
      }
      setLiveStatus(map)
    }
    void compute()
    // Reîmprospătare la 15 s DOAR cu fila vizibilă; la revenire, imediat (perf-staff-6).
    const stopPolling = startPollingWhileVisible(() => void compute(), 15000)
    return () => {
      cancelled = true
      stopPolling()
    }
  }, [live, restaurantId, realTables, floor.tables, timeZone])
  const selDeco = sel?.type === 'deco' ? floor.decos.find((d) => d.id === sel.id) : null
  // Un tip de decor necunoscut (hartă salvată de altă versiune) nu are etichetă.
  const selDecoMeta: (typeof DECO_META)[DecoType] | undefined = selDeco
    ? DECO_META[selDeco.type]
    : undefined

  const totalTables = floor.tables.length
  const totalSeats = floor.tables.reduce((s, t) => s + (t.seats || 0), 0)
  // Contoarele din subsol în modul Live (calculate aici, nu în JSX).
  const liveFree = floor.tables.filter((t) => (liveStatus[t.id] ?? 'free') === 'free').length
  const liveOccupied = floor.tables.filter((t) => liveStatus[t.id] === 'occupied').length
  const liveReserved = floor.tables.filter((t) => liveStatus[t.id] === 'reserved').length

  // Sub 900px editorul se stivuiește vertical: bandă de unelte orizontală
  // scrollabilă sus, canvas panabil la mijloc, proprietăți/ajutor jos. Cele
  // trei coloane fixe (200 + 860 + 210px) nu încap pe un telefon.
  const isMobile = useIsMobile(900)
  // Secțiunile de unelte: coloane fixe în banda orizontală pe mobil.
  const toolSection: React.CSSProperties = isMobile
    ? { minWidth: 150, flexShrink: 0 }
    : { marginBottom: 12 }

  // Pe mobil panoul de proprietăți e sub canvas; la selectarea unui element îl
  // aducem lin în viewport ca userul să vadă imediat controalele.
  const selId = sel?.id
  useEffect(() => {
    if (!isMobile || !selId) return
    propsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
  }, [isMobile, selId])

  // Zona selectată (pentru redenumire în panoul de proprietăți).
  const selZone = sel?.type === 'zone' ? floor.zones.find((z) => z.id === sel.id) : null

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: isMobile ? 'auto' : '100%',
        minHeight: isMobile ? 0 : 640,
        background: D.bg,
        borderRadius: 14,
        border: `1px solid ${D.border}`,
        overflow: 'hidden',
      }}
    >
      {/* ── Header ── */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          // Pe mobil titlul + acțiunile pot trece pe rânduri diferite fără să se înghesuie.
          flexWrap: 'wrap',
          gap: 10,
          padding: '12px 18px',
          borderBottom: `1px solid ${D.border}`,
          background: D.s1,
          flexShrink: 0,
        }}
      >
        {/* Titlul paginii („Hartă sală") e al panoului (lotul R2); aici rămân
            cifrele sălii. minWidth:0 le lasă să se strângă în loc să împingă butoanele. */}
        <div style={{ minWidth: 0, flex: '1 1 auto' }}>
          <p style={{ color: D.t3, fontSize: '0.72rem', marginTop: 2 }}>
            {ft.tp('stats_tables', totalTables)} · {ft.tp('stats_seats', totalSeats)}
            {/* Lotul C5a: ciorna diferă de harta salvată (pe rândul cifrelor, ca
                bara de acțiuni să nu se lățească pe mobil). */}
            {dirty && !saving ? (
              <span style={{ color: D.gold }}> · {ft.t('unsaved')}</span>
            ) : null}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexShrink: 0 }}>
          <button
            onClick={() => setLive(!live)}
            // Buton-comutator: aria-pressed anunță starea; eticheta spune modul curent.
            aria-pressed={live}
            aria-label={live ? ft.t('mode_liveAria') : ft.t('mode_editAria')}
            title={live ? ft.t('mode_liveTitle') : ft.t('mode_editTitle')}
            style={btn({
              background: live ? D.gold : D.s3,
              color: live ? '#000' : D.t2,
              border: live ? 'none' : `1px solid ${D.border}`,
            })}
            {...focusRing}
          >
            <span style={{ fontSize: 7, color: live ? D.green : D.t3 }} aria-hidden="true">
              ●
            </span>
            {live ? ft.t('mode_live') : ft.t('mode_edit')}
          </button>
          <button
            onClick={undo}
            disabled={!hist.length}
            aria-label={ft.t('undo_aria')}
            style={btn({
              background: D.s3,
              color: D.t2,
              border: `1px solid ${D.border}`,
              opacity: hist.length ? 1 : 0.45,
              cursor: hist.length ? 'pointer' : 'not-allowed',
            })}
            title={ft.t('undo_title')}
            {...focusRing}
          >
            <Icon name="history" size={16} />
          </button>
          <button
            onClick={() => void handleSave()}
            disabled={saving}
            // minWidth fix ca butonul să nu-și schimbe lățimea între „Salvează" și „Se salvează...".
            style={btn({ background: D.gold, color: '#000', opacity: saving ? 0.7 : 1, minWidth: 104 })}
            {...focusRing}
          >
            {savedOk ? ft.t('saved') : saving ? ft.t('saving') : tc.t('save')}
          </button>
        </div>
        {/* Banner de eroare la salvare — inline, în același limbaj vizual ca „✓ Salvat". */}
        {saveError === null ? null : (
          <div
            role="alert"
            style={{
              flexBasis: '100%',
              display: 'flex',
              alignItems: 'center',
              gap: 8,
              padding: '8px 12px',
              borderRadius: 8,
              background: D.redA,
              border: `1px solid rgba(224,85,85,.28)`,
              color: D.red,
              fontSize: '0.78rem',
              fontFamily: 'DM Sans,sans-serif',
            }}
          >
            <span aria-hidden="true">⚠</span>
            <span>{ft.t(SAVE_ERROR_KEY[saveError])}</span>
          </div>
        )}
      </div>

      <div
        style={{
          display: 'flex',
          flexDirection: isMobile ? 'column' : 'row',
          flex: 1,
          overflow: 'hidden',
        }}
      >
        {/* ── Left Sidebar — pe mobil: bandă orizontală scrollabilă de secțiuni ── */}
        {!live && (
          // Wrapper: pe desktop e transparent la layout (display:contents, banda
          // își păstrează locul de coloană); pe mobil e container relativ pentru
          // overlay-ul de fade care semnalează scroll orizontal.
          <div style={isMobile ? { position: 'relative', width: '100%', flexShrink: 0 } : { display: 'contents' }}>
          <div
            style={
              isMobile
                ? {
                    display: 'flex',
                    flexDirection: 'row',
                    gap: 16,
                    width: '100%',
                    background: D.s1,
                    borderBottom: `1px solid ${D.border}`,
                    overflowX: 'auto',
                    flexShrink: 0,
                    padding: '10px 12px',
                    WebkitOverflowScrolling: 'touch',
                  }
                : {
                    width: 200,
                    background: D.s1,
                    borderRight: `1px solid ${D.border}`,
                    overflowY: 'auto',
                    flexShrink: 0,
                    padding: '10px 8px',
                  }
            }
          >
            <div style={toolSection}>
              <div style={sectionLabel}>{ft.t('section_tools')}</div>
              <button
                style={navBtn(tool === 'select', isMobile)}
                onClick={() => setTool('select')}
                aria-pressed={tool === 'select'}
                {...focusRing}
              >
                {ft.t('tool_select')}
              </button>
            </div>

            <div style={toolSection}>
              <div style={sectionLabel}>{ft.t('section_tables')}</div>
              {(
                Object.entries(TABLE_SHAPES) as [TableShape, (typeof TABLE_SHAPES)[TableShape]][]
              ).map(([k, v]) => (
                <button
                  key={k}
                  style={navBtn(tool === 'addTable' && shape === k, isMobile)}
                  onClick={() => {
                    setTool('addTable')
                    setShape(k)
                  }}
                  aria-pressed={tool === 'addTable' && shape === k}
                  {...focusRing}
                >
                  <span style={{ fontSize: 13, width: 16, textAlign: 'center' }}>{v.icon}</span>
                  {ft.t(v.label)}
                </button>
              ))}
              <div style={{ display: 'flex', alignItems: 'center', gap: 5, marginTop: 7 }}>
                <span style={{ fontSize: '0.7rem', color: D.t3 }}>{ft.t('seats_label')}</span>
                {[2, 4, 6, 8].map((n) => (
                  <button
                    key={n}
                    onClick={() => setSeats(n)}
                    aria-pressed={seats === n}
                    aria-label={ft.tp('seats_aria', n)}
                    style={btn({
                      // Țintă touch ≥44px pe mobil; desktop rămâne compact la 26px.
                      height: isMobile ? 44 : 26,
                      minWidth: isMobile ? 44 : undefined,
                      padding: '0 8px',
                      fontSize: '0.72rem',
                      background: seats === n ? D.goldA : D.s3,
                      color: seats === n ? D.goldL : D.t2,
                      border: `1px solid ${seats === n ? alpha(D.gold, 27) : D.border}`,
                    })}
                    {...focusRing}
                  >
                    {n}
                  </button>
                ))}
              </div>
            </div>

            <div style={toolSection}>
              <div style={sectionLabel}>{ft.t('section_structure')}</div>
              {(Object.entries(WALL_META) as [WallType, (typeof WALL_META)[WallType]][]).map(
                ([k, v]) => (
                  <button
                    key={k}
                    style={navBtn(tool === 'addWall' && wallT === k, isMobile)}
                    onClick={() => {
                      setTool('addWall')
                      setWallT(k)
                    }}
                    aria-pressed={tool === 'addWall' && wallT === k}
                    {...focusRing}
                  >
                    <span
                      style={{
                        width: 14,
                        height: v.h,
                        borderRadius: 2,
                        background: v.color,
                        flexShrink: 0,
                      }}
                    />
                    {ft.t(v.label)}
                  </button>
                ),
              )}
              <button
                style={navBtn(tool === 'addZone', isMobile)}
                onClick={() => setTool('addZone')}
                aria-pressed={tool === 'addZone'}
                {...focusRing}
              >
                {ft.t('tool_zone')}
              </button>
            </div>

            <div style={toolSection}>
              <div style={sectionLabel}>{ft.t('section_decos')}</div>
              {(Object.entries(DECO_META) as [DecoType, (typeof DECO_META)[DecoType]][]).map(
                ([k, v]) => (
                  <button
                    key={k}
                    style={navBtn(tool === 'addDeco' && decoT === k, isMobile)}
                    onClick={() => {
                      setTool('addDeco')
                      setDecoT(k)
                    }}
                    aria-pressed={tool === 'addDeco' && decoT === k}
                    {...focusRing}
                  >
                    <span style={{ fontSize: 13 }}>{v.emoji}</span> {ft.t(v.label)}
                  </button>
                ),
              )}
            </div>

            <div style={toolSection}>
              <div style={sectionLabel}>{ft.t('section_floors')}</div>
              {floors.map((f, i) => (
                <button
                  key={f.id}
                  style={navBtn(fi === i, isMobile)}
                  onClick={() => setFi(i)}
                  aria-pressed={fi === i}
                  {...focusRing}
                >
                  {f.name}
                </button>
              ))}
              <button
                style={btn({
                  background: D.s3,
                  color: D.t2,
                  border: `1px solid ${D.border}`,
                  width: '100%',
                  minHeight: isMobile ? 44 : undefined,
                  marginTop: 5,
                })}
                onClick={() => {
                  setFloors((prev) => [...prev, emptyFloor(names.floor(prev.length))])
                  setFi(floors.length)
                }}
                {...focusRing}
              >
                {ft.t('floor_add')}
              </button>
            </div>

            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 7,
                fontSize: '0.75rem',
                color: D.t3,
                cursor: 'pointer',
                // Țintă touch ≥44px pe mobil (label întreg e zona de atins).
                minHeight: isMobile ? 44 : undefined,
                flexShrink: 0,
              }}
            >
              <input
                type="checkbox"
                checked={showGrid}
                onChange={() => setShowGrid(!showGrid)}
                style={{ accentColor: D.gold, width: 18, height: 18 }}
              />
              {ft.t('grid')}
            </label>
          </div>
          {isMobile && (
            // Fade la marginea dreaptă = indiciu că banda mai continuă (scroll orizontal).
            <div
              aria-hidden="true"
              style={{
                position: 'absolute',
                top: 0,
                right: 0,
                bottom: 0,
                width: 40,
                background: `linear-gradient(90deg, transparent, ${D.s1})`,
                pointerEvents: 'none',
              }}
            />
          )}
          </div>
        )}

        {/* ── Canvas — pe mobil: înălțime fixă, pan liber pe ambele axe ── */}
        <div
          style={{
            flex: isMobile ? undefined : 1,
            height: isMobile ? 'min(60vh, 480px)' : undefined,
            display: 'flex',
            alignItems: isMobile ? 'flex-start' : 'center',
            justifyContent: isMobile ? 'flex-start' : 'center',
            padding: isMobile ? 10 : 16,
            background: D.bg,
            overflow: 'auto',
            WebkitOverflowScrolling: 'touch',
            flexShrink: 0,
          }}
        >
          <div
            ref={canvasRef}
            style={{
              position: 'relative',
              width: CANVAS_W,
              height: CANVAS_H,
              flexShrink: 0,
              borderRadius: 12,
              border: `1px solid ${D.border}`,
              overflow: 'hidden',
              cursor: tool !== 'select' ? 'crosshair' : 'default',
              // touch-action dinamic: în modul 'select' fundalul rămâne
              // panabil (scroll nativ); uneltele de plasare/desen blochează
              // scroll-ul ca touchmove-ul să ajungă la noi. Mesele/decorurile
              // au propriul touch-action: none, deci drag-ul lor merge și în
              // modul 'select'.
              touchAction: tool !== 'select' && !live ? 'none' : undefined,
              background: showGrid
                ? `linear-gradient(${alpha(D.t1, 2)} 1px, transparent 1px), linear-gradient(90deg, ${alpha(D.t1, 2)} 1px, transparent 1px), ${D.bg}`
                : D.bg,
              backgroundSize: showGrid ? `${GRID}px ${GRID}px` : undefined,
            }}
            onMouseDown={onDown}
            onMouseMove={onMove}
            onMouseUp={onUp}
            onMouseLeave={onUp}
            // Touch: un singur deget = plasare/desenare/drag prin același cod.
            onTouchStart={(e) => {
              if (e.touches.length === 1) onDown(e.touches[0])
            }}
            onTouchMove={(e) => {
              if (e.touches.length === 1) onMove(e.touches[0])
            }}
            onTouchEnd={onUp}
            onTouchCancel={onUp}
          >
            {/* Zones */}
            {floor.zones.map((z) => (
              <div
                key={z.id}
                onClick={() => setSel({ type: 'zone', id: z.id })}
                style={{
                  position: 'absolute',
                  left: z.x,
                  top: z.y,
                  width: z.w,
                  height: z.h,
                  borderRadius: 10,
                  background: D.goldA,
                  border: `1px dashed ${alpha(D.gold, 20)}`,
                  display: 'flex',
                  alignItems: 'flex-start',
                  padding: 6,
                }}
              >
                <span
                  style={{
                    // ≥0.7rem: sub ~11px numele zonei devenea ilizibil pe mobil.
                    fontSize: '0.7rem',
                    fontWeight: 600,
                    color: D.goldL,
                    textTransform: 'uppercase',
                    letterSpacing: '0.06em',
                  }}
                >
                  {z.label}
                </span>
              </div>
            ))}

            {/* Walls */}
            {floor.walls.map((w) => {
              const wm = WALL_META[w.type || 'wall']
              const angle = Math.atan2(w.y2 - w.y1, w.x2 - w.x1)
              const len = Math.sqrt((w.x2 - w.x1) ** 2 + (w.y2 - w.y1) ** 2)
              return (
                <div
                  key={w.id}
                  onClick={() => setSel({ type: 'wall', id: w.id })}
                  style={{
                    position: 'absolute',
                    left: w.x1,
                    top: w.y1 - wm.h / 2,
                    width: len,
                    height: wm.h,
                    background: wm.color,
                    borderRadius: wm.h / 2,
                    transformOrigin: `0 ${wm.h / 2}px`,
                    transform: `rotate(${angle}rad)`,
                    cursor: 'pointer',
                    opacity: 0.8,
                    boxShadow:
                      sel?.type === 'wall' && sel.id === w.id ? `0 0 8px ${D.gold}` : 'none',
                  }}
                />
              )
            })}

            {/* Wall preview */}
            {wallDraw && (
              <svg
                style={{
                  position: 'absolute',
                  inset: 0,
                  width: '100%',
                  height: '100%',
                  pointerEvents: 'none',
                }}
              >
                <line
                  x1={wallDraw.x1}
                  y1={wallDraw.y1}
                  x2={wallDraw.x2}
                  y2={wallDraw.y2}
                  stroke={WALL_META[wallT].color}
                  strokeWidth={WALL_META[wallT].h}
                  strokeLinecap="round"
                  opacity={0.5}
                />
              </svg>
            )}

            {/* Zone preview */}
            {zoneDraw && (
              <div
                style={{
                  position: 'absolute',
                  left: Math.min(zoneDraw.x1, zoneDraw.x2),
                  top: Math.min(zoneDraw.y1, zoneDraw.y2),
                  width: Math.abs(zoneDraw.x2 - zoneDraw.x1),
                  height: Math.abs(zoneDraw.y2 - zoneDraw.y1),
                  border: `2px dashed ${alpha(D.gold, 27)}`,
                  borderRadius: 10,
                  background: D.goldA,
                  pointerEvents: 'none',
                }}
              />
            )}

            {/* Decos */}
            {floor.decos.map((d) => {
              const info = DECO_META[d.type]
              const isSel = sel?.type === 'deco' && sel.id === d.id
              return (
                <div
                  key={d.id}
                  onMouseDown={(e) => {
                    if (live) return
                    e.stopPropagation()
                    setSel({ type: 'deco', id: d.id })
                    setDrag(d.id)
                    const r = canvasRef.current!.getBoundingClientRect()
                    off.current = { x: e.clientX - r.left - d.x, y: e.clientY - r.top - d.y }
                  }}
                  onTouchStart={(e) => {
                    if (live || e.touches.length !== 1) return
                    e.stopPropagation()
                    const t0 = e.touches[0]
                    setSel({ type: 'deco', id: d.id })
                    setDrag(d.id)
                    const r = canvasRef.current!.getBoundingClientRect()
                    off.current = { x: t0.clientX - r.left - d.x, y: t0.clientY - r.top - d.y }
                  }}
                  style={{
                    position: 'absolute',
                    left: d.x,
                    top: d.y,
                    width: d.size,
                    height: d.size,
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: d.size * 0.55,
                    cursor: live ? 'default' : 'grab',
                    // Atingerea pe decor = drag, nu scroll (fundalul rămâne panabil).
                    touchAction: live ? undefined : 'none',
                    borderRadius: '50%',
                    border: isSel ? `2px solid ${D.gold}` : '2px solid transparent',
                    background: isSel ? D.goldA : 'transparent',
                    userSelect: 'none',
                  }}
                >
                  {info?.emoji}
                </div>
              )
            })}

            {/* Tables */}
            {floor.tables.map((t) => {
              const isSel = sel?.type === 'table' && sel.id === t.id
              // În Live, statusul vine din comenzi/rezervări; în Edit, cel salvat.
              const effectiveStatus: TableStatus = live
                ? (liveStatus[t.id] ?? 'free')
                : t.status || 'free'
              const st = STATUS_COLORS[effectiveStatus]
              return (
                <div
                  key={t.id}
                  onMouseDown={(e) => {
                    if (live) return
                    e.stopPropagation()
                    setSel({ type: 'table', id: t.id })
                    setDrag(t.id)
                    const r = canvasRef.current!.getBoundingClientRect()
                    off.current = { x: e.clientX - r.left - t.x, y: e.clientY - r.top - t.y }
                  }}
                  onTouchStart={(e) => {
                    if (live || e.touches.length !== 1) return
                    e.stopPropagation()
                    const t0 = e.touches[0]
                    setSel({ type: 'table', id: t.id })
                    setDrag(t.id)
                    const r = canvasRef.current!.getBoundingClientRect()
                    off.current = { x: t0.clientX - r.left - t.x, y: t0.clientY - r.top - t.y }
                  }}
                  style={{
                    position: 'absolute',
                    left: t.x,
                    top: t.y,
                    width: t.w,
                    height: t.h,
                    borderRadius: t.shape === 'round' ? '50%' : t.shape === 'square' ? 10 : 8,
                    background: live ? alpha(st.bg, 9) : isSel ? D.goldA : alpha(D.t1, 2),
                    border: `2px solid ${live ? st.bg : isSel ? D.gold : D.border}`,
                    boxShadow: live ? st.glow : isSel ? `0 0 14px ${D.goldA}` : 'none',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: live ? 'default' : drag === t.id ? 'grabbing' : 'grab',
                    // Atingerea pe masă = drag, nu scroll (fundalul rămâne panabil).
                    touchAction: live ? undefined : 'none',
                    transform: `rotate(${t.rotation || 0}deg)`,
                    transition: drag === t.id ? 'none' : 'box-shadow .2s, border-color .2s',
                    zIndex: isSel ? 10 : 1,
                    userSelect: 'none',
                  }}
                >
                  <span
                    style={{
                      fontFamily: 'Fraunces,serif',
                      fontSize: '1rem',
                      fontWeight: 600,
                      color: live ? st.bg : isSel ? D.gold : D.t1,
                      transform: `rotate(-${t.rotation || 0}deg)`,
                    }}
                  >
                    {t.label}
                  </span>
                  <span
                    style={{
                      // ≥0.68rem: informația de locuri trebuie să rămână lizibilă scalat.
                      fontSize: '0.68rem',
                      color: D.t3,
                      fontWeight: 400,
                      transform: `rotate(-${t.rotation || 0}deg)`,
                    }}
                  >
                    {ft.tp('table_seats', t.seats)}
                  </span>
                  {live && (
                    <span
                      style={{
                        position: 'absolute',
                        bottom: -9,
                        // ≥0.68rem: badge-ul de status era sub pragul de lizibilitate (~8.8px).
                        fontSize: '0.68rem',
                        fontWeight: 700,
                        color: '#fff',
                        background: st.bg,
                        padding: '1px 5px',
                        borderRadius: 4,
                        textTransform: 'uppercase',
                        letterSpacing: '0.04em',
                        // „Cheamă ospătar” (C2f) e mai lung decât vechiul „Cheamă”: pe un rând.
                        whiteSpace: 'nowrap',
                        transform: `rotate(-${t.rotation || 0}deg)`,
                      }}
                    >
                      {tableStateLabel(tc, effectiveStatus)}
                    </span>
                  )}
                </div>
              )
            })}

            {/* Empty state */}
            {!floor.tables.length && !floor.walls.length && !floor.decos.length && (
              <div
                style={{
                  position: 'absolute',
                  inset: 0,
                  display: 'flex',
                  flexDirection: 'column',
                  alignItems: 'center',
                  justifyContent: 'center',
                  color: D.t3,
                  gap: 8,
                  pointerEvents: 'none',
                }}
              >
                {/* Icon vectorial în loc de emoji (randare consistentă între OS-uri). */}
                <span style={{ display: 'flex', opacity: 0.3 }} aria-hidden="true">
                  <Icon name="table" size={44} />
                </span>
                <span style={{ fontSize: '0.875rem', fontWeight: 500 }}>
                  {isMobile ? ft.t('empty_mobile') : ft.t('empty_desktop')}
                </span>
                <span style={{ fontSize: '0.78rem', opacity: 0.5 }}>
                  {ft.t('empty_hint')}
                </span>
              </div>
            )}
          </div>
        </div>

        {/* ── Right Sidebar (Properties) — pe mobil coboară SUB canvas ── */}
        <div
          ref={propsRef}
          style={
            isMobile
              ? {
                  width: '100%',
                  background: D.s1,
                  borderTop: `1px solid ${D.border}`,
                  padding: 14,
                  flexShrink: 0,
                }
              : {
                  width: 210,
                  background: D.s1,
                  borderLeft: `1px solid ${D.border}`,
                  padding: 14,
                  overflowY: 'auto',
                  flexShrink: 0,
                }
          }
        >
          {selTable && (
            <>
              <div
                style={{
                  fontFamily: 'Fraunces,serif',
                  fontSize: '0.9rem',
                  color: D.t1,
                  marginBottom: 14,
                }}
              >
                {ft.t('prop_tableTitle', { label: selTable.label })}
              </div>
              <div style={{ marginBottom: 10 }}>
                <div style={propLabel}>{ft.t('prop_label')}</div>
                <input
                  style={inp}
                  aria-label={ft.t('prop_labelAria')}
                  value={selTable.label}
                  onChange={(e) => updTbl('label', e.target.value)}
                  {...focusRing}
                />
              </div>
              <div style={{ marginBottom: 10 }}>
                <div style={propLabel}>{ft.t('prop_seats')}</div>
                <input
                  style={inp}
                  type="number"
                  min={1}
                  max={20}
                  aria-label={ft.t('prop_seatsAria')}
                  value={selTable.seats}
                  onChange={(e) => {
                    // Câmp golit în timpul tastării: +'' = NaN → „NaN loc."; păstrăm valoarea.
                    const n = parseInt(e.target.value, 10)
                    updTbl('seats', Number.isFinite(n) ? Math.max(1, n) : selTable.seats)
                  }}
                  {...focusRing}
                />
              </div>
              <div style={{ marginBottom: 10 }}>
                <div style={propLabel}>{ft.t('prop_shape')}</div>
                <select
                  style={{ ...inp, cursor: 'pointer' }}
                  aria-label={ft.t('prop_shapeAria')}
                  value={selTable.shape}
                  onChange={(e) => updTbl('shape', e.target.value as TableShape)}
                  {...focusRing}
                >
                  {(
                    Object.entries(TABLE_SHAPES) as [
                      TableShape,
                      (typeof TABLE_SHAPES)[TableShape],
                    ][]
                  ).map(([k, v]) => (
                    <option key={k} value={k}>
                      {ft.t(v.label)}
                    </option>
                  ))}
                </select>
              </div>
              <div style={{ marginBottom: 10 }}>
                <div style={propLabel}>{ft.t('prop_size')}</div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    style={{ ...inp, width: '50%' }}
                    type="number"
                    aria-label={ft.t('prop_widthAria')}
                    value={selTable.w}
                    onChange={(e) => {
                      // w=0 (câmp golit) făcea masa invizibilă pe canvas.
                      const n = parseInt(e.target.value, 10)
                      updTbl('w', Number.isFinite(n) ? Math.max(20, n) : selTable.w)
                    }}
                    placeholder={ft.t('prop_widthPh')}
                    {...focusRing}
                  />
                  <input
                    style={{ ...inp, width: '50%' }}
                    type="number"
                    aria-label={ft.t('prop_heightAria')}
                    value={selTable.h}
                    onChange={(e) => {
                      const n = parseInt(e.target.value, 10)
                      updTbl('h', Number.isFinite(n) ? Math.max(20, n) : selTable.h)
                    }}
                    placeholder={ft.t('prop_heightPh')}
                    {...focusRing}
                  />
                </div>
              </div>
              <div style={{ marginBottom: 12 }}>
                <div style={propLabel}>{ft.t('prop_rotation', { deg: selTable.rotation || 0 })}</div>
                <input
                  type="range"
                  min={0}
                  max={359}
                  step={15}
                  aria-label={ft.t('prop_rotationAria')}
                  value={selTable.rotation || 0}
                  onChange={(e) => updTbl('rotation', +e.target.value)}
                  style={{ width: '100%', accentColor: D.gold }}
                  {...focusRing}
                />
              </div>
              {/* Legătură cu masa reală (POS) — folosită pentru status Live
                  (comenzi/rezervări) și interconectare. Auto-link după nume
                  dacă nu e setat explicit. */}
              <div style={{ marginBottom: 12 }}>
                <div style={propLabel}>{ft.t('prop_pos')}</div>
                <select
                  value={selTable.tableId ?? ''}
                  onChange={(e) => updTbl('tableId', e.target.value || undefined)}
                  aria-label={ft.t('prop_posAria')}
                  style={{
                    width: '100%',
                    height: isMobile ? 44 : 32,
                    background: D.s1,
                    color: D.t1,
                    border: `1px solid ${D.border}`,
                    borderRadius: 6,
                    padding: '0 8px',
                    fontSize: '0.78rem',
                  }}
                  {...focusRing}
                >
                  <option value="">
                    {realTables.some(
                      (rt) => rt.name.trim().toLowerCase() === selTable.label.trim().toLowerCase(),
                    )
                      ? ft.t('prop_posAuto', { label: selTable.label })
                      : ft.t('prop_posNone')}
                  </option>
                  {realTables.map((rt) => (
                    <option key={rt.id} value={rt.id}>
                      {rt.name}
                    </option>
                  ))}
                </select>
                <div style={{ fontSize: '0.66rem', color: D.t3, marginTop: 4 }}>
                  {ft.t('prop_posHint')}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                <button
                  onClick={rotateSel}
                  style={btn({ background: D.s3, color: D.t2, border: `1px solid ${D.border}`, flex: 1 })}
                  {...focusRing}
                >
                  <Icon name="refresh" size={14} /> {ft.t('prop_rotate')}
                </button>
                <button
                  onClick={delSel}
                  aria-label={ft.t('prop_deleteTableAria')}
                  style={btn({
                    background: D.redA,
                    color: D.red,
                    border: `1px solid rgba(224,85,85,.2)`,
                    flex: 1,
                  })}
                  {...focusRing}
                >
                  <Icon name="trash" size={14} /> {tc.t('delete')}
                </button>
              </div>
            </>
          )}

          {selDeco && (
            <>
              <div
                style={{
                  fontFamily: 'Fraunces,serif',
                  fontSize: '0.9rem',
                  color: D.t1,
                  marginBottom: 10,
                }}
              >
                {ft.t('prop_deco')}
              </div>
              <p style={{ fontSize: '0.82rem', color: D.t2 }}>
                {selDecoMeta?.emoji} {selDecoMeta ? ft.t(selDecoMeta.label) : null}
              </p>
              <button
                onClick={delSel}
                style={{
                  ...btn({ background: D.redA, color: D.red, border: 'none' }),
                  marginTop: 10,
                }}
                {...focusRing}
              >
                <Icon name="trash" size={14} /> {tc.t('delete')}
              </button>
            </>
          )}

          {sel?.type === 'wall' && (
            <>
              <div
                style={{
                  fontFamily: 'Fraunces,serif',
                  fontSize: '0.9rem',
                  color: D.t1,
                  marginBottom: 10,
                }}
              >
                {ft.t('prop_wall')}
              </div>
              <button
                onClick={delSel}
                style={btn({ background: D.redA, color: D.red, border: 'none', marginTop: 6 })}
                {...focusRing}
              >
                <Icon name="trash" size={14} /> {tc.t('delete')}
              </button>
            </>
          )}

          {sel?.type === 'zone' && selZone && (
            <>
              <div
                style={{
                  fontFamily: 'Fraunces,serif',
                  fontSize: '0.9rem',
                  color: D.t1,
                  marginBottom: 10,
                }}
              >
                {ft.t('prop_zone')}
              </div>
              {/* Redenumire zonă — oglindește pattern-ul „Label" de la masă. */}
              <div style={{ marginBottom: 10 }}>
                <div style={propLabel}>{ft.t('prop_zoneName')}</div>
                <input
                  style={inp}
                  aria-label={ft.t('prop_zoneName')}
                  value={selZone.label}
                  onChange={(e) => updZone('label', e.target.value)}
                  {...focusRing}
                />
              </div>
              <button
                onClick={delSel}
                style={btn({ background: D.redA, color: D.red, border: 'none', marginTop: 6 })}
                {...focusRing}
              >
                <Icon name="trash" size={14} /> {tc.t('delete')}
              </button>
            </>
          )}

          {!sel && (
            // Pe mobil ajutorul e pliat (ocupă un rând, nu tot ecranul);
            // pe desktop rămâne mereu vizibil, ca înainte.
            <div style={{ color: D.t3, fontSize: '0.75rem', lineHeight: 1.9 }}>
              <button
                type="button"
                onClick={() => setHelpOpen((v) => !v)}
                disabled={!isMobile}
                aria-expanded={!isMobile || helpOpen}
                style={{
                  ...sectionLabel,
                  color: D.gold,
                  marginBottom: 10,
                  cursor: isMobile ? 'pointer' : 'default',
                  background: 'transparent',
                  border: 'none',
                  padding: 0,
                  fontFamily: 'DM Sans,sans-serif',
                  minHeight: isMobile ? 32 : undefined,
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                }}
              >
                {ft.t('help_title')}
                {isMobile && <span aria-hidden="true">{helpOpen ? '▾' : '▸'}</span>}
              </button>
              {(!isMobile || helpOpen) && (
                <>
              {isMobile ? (
                // Pe mobil scurtăturile de tastatură nu se aplică — arătăm gesturi touch.
                <>
                  <p>
                    <span style={{ color: D.t1, fontWeight: 500 }}>{ft.t('help_tap')}</span> {ft.t('help_tapDesc')}
                  </p>
                  <p>
                    <span style={{ color: D.t1, fontWeight: 500 }}>{ft.t('help_drag')}</span> {ft.t('help_dragDesc')}
                  </p>
                  <p>
                    <span style={{ color: D.t1, fontWeight: 500 }}>{ft.t('help_panel')}</span> {ft.t('help_panelDesc')}
                  </p>
                </>
              ) : (
                <>
                  <p>
                    <span style={{ color: D.t1, fontWeight: 500 }}>{ft.t('help_click')}</span> {ft.t('help_clickDesc')}
                  </p>
                  <p>
                    <span style={{ color: D.t1, fontWeight: 500 }}>{ft.t('help_dragDesktop')}</span> {ft.t('help_dragDesc')}
                  </p>
                  <p>
                    <span style={{ color: D.gold, fontFamily: 'monospace', fontSize: '0.7rem' }}>
                      {ft.t('help_keyRotate')}
                    </span>{' '}
                    {ft.t('help_keyRotateDesc')}
                  </p>
                  <p>
                    <span style={{ color: D.gold, fontFamily: 'monospace', fontSize: '0.7rem' }}>
                      {ft.t('help_keyDelete')}
                    </span>{' '}
                    {ft.t('help_keyDeleteDesc')}
                  </p>
                  <p>
                    <span style={{ color: D.gold, fontFamily: 'monospace', fontSize: '0.7rem' }}>
                      {ft.t('help_keyUndo')}
                    </span>{' '}
                    {ft.t('help_keyUndoDesc')}
                  </p>
                </>
              )}
              <div style={{ borderTop: `1px solid ${D.border}`, marginTop: 10, paddingTop: 10 }}>
                <p>
                  {ft.t('help_walls', {
                    how: isMobile ? ft.t('help_wallsMobile') : ft.t('help_wallsDesktop'),
                  })}
                </p>
                <p style={{ marginTop: 4 }}>
                  {fillNodes(ft.t('help_live'), {
                    live: <span style={{ color: D.gold }}>{ft.t('mode_live')}</span>,
                  })}
                </p>
              </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      {/* ── Footer stats ── */}
      <div
        style={{
          display: 'flex',
          gap: 20,
          padding: '8px 18px',
          borderTop: `1px solid ${D.border}`,
          background: D.s1,
          fontSize: '0.75rem',
          color: D.t3,
          flexShrink: 0,
        }}
      >
        {(
          [
            ['footer_tables', totalTables],
            ['footer_seats', totalSeats],
            ['footer_walls', floor.walls.length],
          ] as const
        ).map(([labelKey, val]) => (
          <span key={labelKey}>
            {ft.t(labelKey)}{' '}
            <span style={{ fontFamily: 'monospace', fontWeight: 600, color: D.t1 }}>{val}</span>
          </span>
        ))}
        {live && (
          <>
            <span style={{ color: D.green }}>
              ● {ft.tp('live_free', liveFree)}
            </span>
            <span style={{ color: D.amber }}>
              ● {ft.tp('live_occupied', liveOccupied)}
            </span>
            <span style={{ color: '#9B72CF' }}>
              ● {ft.tp('live_reserved', liveReserved)}
            </span>
          </>
        )}
      </div>
    </div>
  )
}
