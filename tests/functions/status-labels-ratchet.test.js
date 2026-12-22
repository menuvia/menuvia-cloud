// tests/functions/status-labels-ratchet.test.js
// CLICHET (lotul C2f): aceeași stare are ACELAȘI nume pe orice ecran de
// personal — comanda, masa, rezervarea.
//
// Înainte, fiecare ecran își ținea propria hartă stare → etichetă: cardul
// ospătarului (`orders.card_status_*`), coloanele Bucătăriei (`kitchen.col_*`),
// secțiunea „Gata de servit” (`waiter.section_ready`), „Stadiu mese”
// (`waiter.state_*`), harta sălii (`floorplan.status_*`), Rezervările
// (`reservations.status_*` + `RESERVATION_STATUS_LABEL`) și o a șaptea copie,
// moartă, `STATUS_META` din lib/constants. Numele divergeau deja: „În
// preparare” pe card vs „În pregătire” în Bucătărie; „Cheamă” pe hartă vs
// „Cheamă ospătar” la Ospătar (și la fel în en/fr/de).
//
// Sursa unică: blocul `status_(order|table|resv)_*` din namespace-ul `common`
// (texte, patru limbi) + `src/lib/statusLabels.ts` (legătura stare → cheie).
//
//   NR1  sursa e COMPLETĂ și COERENTĂ: hărțile din statusLabels.ts acoperă
//        EXACT stările din tipuri (`OrderStatus` din lib/orders.ts,
//        `ReservationStatus` din hooks/useReservations.ts, `TableStateName`
//        ⊇ `TableStatus` din lib/floorPlan.ts ∪ `TableState` din
//        TableStatusBoard.tsx), iar cheile lor sunt EXACT blocul `status_*` din
//        common, în toate patru limbile, ne-goale; în fiecare limbă, numele
//        stărilor aceluiași domeniu sunt distincte. Mutația: o stare nouă în
//        tip fără nume, o cheie orfană în common, două stări cu același nume.
//   NR2  niciun alt namespace nu definește, în aceeași limbă, un text EGAL cu
//        numele unei stări — o copie care azi coincide e o divergență de
//        mâine. Scutirile (butoane de ACȚIUNE: „Servit” = marchează servit)
//        au motiv și trebuie să mai fie găsite. Mutația: `waiter.section_ready:
//        'Gata de servit'` readus.
//   NR3  niciun alt namespace nu are o cheie cu FORMA unei etichete de stare
//        (`…status_<stare>`, `…state_<stare>`, `col_<stare>`,
//        `section_<stare>`) — prinde și sinonimul divergent pe care NR2 nu-l
//        vede („În preparare” ≠ „În pregătire”). Mutația:
//        `orders.card_status_preparing: 'În preparare'` readus.
//   NR4  în cod (src/, fără teste și fără dicționare), nicio hartă stare →
//        etichetă (`preparing: { label… }`, `pending: 'În așteptare'`,
//        `case 'paid': return 'Plătit'`) în afara statusLabels.ts, cu excepția
//        fișierelor din ALT domeniu (bonuri, facturi, afiliați…) sau ale
//        oaspetelui, fiecare cu motiv și verificată că mai potrivește.
//        Mutația: `STATUS_META` cu `label: 'Nou'` readus în lib/constants.ts.
//   NR5  control pe text sintetic: extractoarele văd formele de mai sus.
//
// Rulează în jobul „Bridge tests" (`cd tests/functions && npm test`); vitest nu
// vede tests/functions.
'use strict'

const { describe, it } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const ROOT = path.join(__dirname, '..', '..')
const NS_DIR = path.join(ROOT, 'src', 'i18n', 'ns')
const LANGS = ['ro', 'en', 'fr', 'de']
const SOURCE_FILE = 'src/lib/statusLabels.ts'
const DOMAINS = ['order', 'table', 'resv']

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

/** Textele simple (nu pluralele) ale unui dicționar: cheie → text. Acceptă
 *  valoarea pe rândul următor și ambele tipuri de ghilimele. */
function parseDict(src) {
  const out = new Map()
  const re = /^ {2}(\w+):\s*(?:\n\s*)?(?:'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)")\s*,/gm
  for (const m of src.matchAll(re)) out.set(m[1], m[2] ?? m[3])
  return out
}

/** Membrii unei uniuni de literali `type X = | 'a' | 'b'` (sau pe un rând). */
function unionMembers(src, typeName) {
  const m = src.match(new RegExp(`type ${typeName}\\s*=([^;]*?)(?:\\n(?:export|type|interface|const|function|//|$)|;)`, 's'))
  assert.ok(m, `tipul ${typeName} nu a fost găsit`)
  return [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]).sort()
}

/** Hărțile din statusLabels.ts: domeniu → { stare → cheie }. */
function sourceMaps(src) {
  const maps = {}
  const names = { order: 'ORDER_STATUS_KEY', table: 'TABLE_STATE_KEY', resv: 'RESERVATION_STATUS_KEY' }
  for (const [d, name] of Object.entries(names)) {
    const m = src.match(new RegExp(`const ${name} = \\{([^}]*)\\}`))
    assert.ok(m, `${name} lipsește din ${SOURCE_FILE}`)
    maps[d] = Object.fromEntries([...m[1].matchAll(/(\w+):\s*'(\w+)'/g)].map((x) => [x[1], x[2]]))
  }
  return maps
}

const norm = (s) => s.normalize('NFC').trim().toLowerCase()

const ALL_STATES = [
  'new', 'confirmed', 'preparing', 'ready', 'served', 'paid', 'cancelled', 'closed',
  'pending', 'seated', 'completed', 'no_show', 'expired',
  'free', 'occupied', 'calling', 'reserved', 'bill',
]
const STATE_ALT = ALL_STATES.join('|')

/** NR3: chei cu forma unei etichete de stare. */
const KEY_SHAPE = new RegExp(`(?:^|_)(?:status|state|col|section)_(?:(?:order|table|resv)_)?(?:${STATE_ALT})$`)

function keyShapeHits(dict) {
  return [...dict.keys()].filter((k) => KEY_SHAPE.test(k))
}

/** NR4: forme de hartă stare → etichetă în cod. */
const LINE_SHAPES = [
  new RegExp(`\\b(?:${STATE_ALT})\\s*:\\s*\\{[^}\\n]*\\b(?:label|labelKey)\\s*:`),
  new RegExp(`\\b(?:${STATE_ALT})\\s*:\\s*['"][A-ZĂÂÎȘȚ][^'"\\n]*['"]`),
]
// `case 'paid':` și `return 'Plătit'` stau de obicei pe rânduri diferite.
const CASE_SHAPE = new RegExp(`case\\s+['"](?:${STATE_ALT})['"]\\s*:\\s*return\\s+['"][A-ZĂÂÎȘȚ][^'"\\n]*['"]`, 'g')

function codeShapeHits(src) {
  const lines = src.split('\n').filter((line) => LINE_SHAPES.some((re) => re.test(line)))
  const cases = [...src.matchAll(CASE_SHAPE)].map((m) => m[0].replace(/\s+/g, ' '))
  return [...lines, ...cases]
}

const namespaces = fs
  .readdirSync(NS_DIR, { withFileTypes: true })
  .filter((e) => e.isDirectory())
  .map((e) => e.name)
  .sort()

const dicts = {}
for (const ns of namespaces) {
  dicts[ns] = {}
  for (const l of LANGS) {
    const f = path.join(NS_DIR, ns, `${l}.ts`)
    dicts[ns][l] = fs.existsSync(f) ? parseDict(fs.readFileSync(f, 'utf8')) : new Map()
  }
}

/** Blocul sursă din common: limbă → domeniu → { cheie → text }. */
function canonical() {
  const out = {}
  for (const l of LANGS) {
    out[l] = {}
    for (const d of DOMAINS) {
      out[l][d] = new Map([...dicts.common[l]].filter(([k]) => k.startsWith(`status_${d}_`)))
    }
  }
  return out
}

// NR2: texte EGALE cu numele unei stări, dar care NU sunt eticheta stării
// (`ns/limbă.cheie` → motiv). Se scot când cheia dispare — una negăsită pică.
const ACTION_WHY = 'buton de ACȚIUNE (marchează starea), nu eticheta ei — participiul coincide cu numele'
const NIR_WHY = 'NIR — starea unei comenzi de APROVIZIONARE, alt domeniu decât comanda clientului'
const COUNT_WHY = 'contor PLURAL al panoului („Ocupate: 3”), nu numele stării unei mese; în română forma diferă'
const RECEIPT_WHY = 'starea BONULUI / tichetului din coada bridge-ului (pending_receipts, kitchen_tickets), alt domeniu'
const CALL_WHY = 'tipul APELULUI ospătarului (waiter_calls.call_type), nu starea mesei'
/** `ns/limbă.cheie` pentru fiecare limbă din `langs`. */
const each = (nsKey, langs, why) =>
  Object.fromEntries(langs.map((l) => [nsKey.replace('/', `/${l}.`), why]))
const VALUE_EXEMPT = {
  ...each('orders/ready_serve', LANGS, ACTION_WHY),
  ...each('orders/step_served', LANGS, ACTION_WHY),
  ...each('reservations/act_noShow', LANGS, ACTION_WHY),
  ...each('waiter/resv_noShow', LANGS, ACTION_WHY),
  // În română butonul e „Așezat”, iar starea „La masă”: coincid doar în en/fr/de.
  ...each('waiter/resv_seat', ['en', 'fr', 'de'], ACTION_WHY),
  ...each('stocks/nir_status_paid', LANGS, NIR_WHY),
  ...each('stocks/nir_status_cancelled', LANGS, NIR_WHY),
  ...each('stocks/stat_nirsPending', LANGS, NIR_WHY),
  ...each('products/diet_nou', ['ro', 'en', 'de'], 'eticheta de PRODUS „Nou” din meniu, alt domeniu decât comanda'),
  ...each('analytics/col_served', ['en', 'de'], 'coloană de METRICĂ (câte comenzi a servit ospătarul); în română „Servite”'),
  ...each('waiter/board_occupied', ['en', 'de'], COUNT_WHY),
  ...each('waiter/board_free', ['en', 'de'], COUNT_WHY),
  ...each('waiter/board_reserved', ['en', 'de'], COUNT_WHY),
  ...each('waiter/call_billAria', LANGS, CALL_WHY),
  'waiter/ro.call_billBadge': CALL_WHY,
  ...each('bridge/st_pending', ['ro', 'fr'], RECEIPT_WHY),
  ...each('bridge/st_cancelled', ['ro', 'en', 'de'], RECEIPT_WHY),
}

// NR3: chei cu formă de stare din ALT domeniu (`ns.cheie` → motiv).
const KEY_EXEMPT = {
  'stocks.nir_status_paid': NIR_WHY,
  'stocks.nir_status_cancelled': NIR_WHY,
  'kitchen.col_new': 'coloana „Comenzi noi” GRUPEAZĂ două stări (new + confirmed), nu numește una',
  'analytics.col_served': 'coloană de METRICĂ (câte comenzi a servit ospătarul), nu eticheta unei stări',
}

// NR4: fișiere cu hărți stare → etichetă din ALT domeniu sau ale oaspetelui.
// Scutirea e pe RÂNDURI (`lines`), nu pe fișier: o hartă de stare nouă în
// același fișier tot pică (ex. `STATUS_META` readus lângă planul `free`).
const FILE_EXEMPT = {
  'src/components/OrderTracker.tsx': {
    why: 'fluxul OASPETELUI: 7 limbi, tonul lui, `PUBLIC_MENU_STRINGS` (GI2) — nu e ecran de personal',
    lines: /labelKey: '(?:st_|ot_step_)/,
  },
  'src/lib/invoices.ts': { why: 'stările FACTURII Oblio, alt domeniu', lines: /^case 'cancelled'/ },
  'src/pages/AfiliatPage.tsx': {
    why: 'stările AFILIATULUI și ale plăților lui, alt domeniu',
    lines: /^case '(?:pending|expired|closed)'/,
  },
  'src/components/founder/SalesNetworkPanel.tsx': {
    why: 'stările LEAD-urilor de vânzări ale fondatorului, alt domeniu',
    lines: /^\s*closed: 'Închis'/,
  },
  'src/lib/constants.ts': { why: 'numele PLANULUI `free` („Demo gratuit”), nu o stare', lines: /free: 'Demo gratuit'/ },
}

function listSrc() {
  const out = []
  ;(function walk(abs) {
    for (const ent of fs.readdirSync(abs, { withFileTypes: true })) {
      const full = path.join(abs, ent.name)
      const rel = path.relative(ROOT, full).split(path.sep).join('/')
      if (ent.isDirectory()) {
        if (ent.name === '__tests__' || ent.name === 'node_modules' || rel === 'src/i18n/ns') continue
        walk(full)
      } else if (/\.(ts|tsx)$/.test(ent.name) && !/\.(test|spec)\.tsx?$/.test(ent.name) && rel !== SOURCE_FILE) {
        out.push(rel)
      }
    }
  })(path.join(ROOT, 'src'))
  return out.sort()
}

describe('numele stărilor: o singură sursă', () => {
  it('NR1 sursa acoperă exact stările din tipuri și exact blocul status_* din common', () => {
    const maps = sourceMaps(read(SOURCE_FILE))
    assert.deepEqual(Object.keys(maps.order).sort(), unionMembers(read('src/lib/orders.ts'), 'OrderStatus'))
    assert.deepEqual(
      Object.keys(maps.resv).sort(),
      unionMembers(read('src/hooks/useReservations.ts'), 'ReservationStatus'),
    )
    const tableStates = Object.keys(maps.table).sort()
    assert.deepEqual(tableStates, unionMembers(read(SOURCE_FILE), 'TableStateName'))
    for (const s of [
      ...unionMembers(read('src/lib/floorPlan.ts'), 'TableStatus'),
      ...unionMembers(read('src/components/TableStatusBoard.tsx'), 'TableState'),
    ]) {
      assert.ok(tableStates.includes(s), `starea mesei „${s}” nu are nume în ${SOURCE_FILE}`)
    }
    const canon = canonical()
    for (const d of DOMAINS) {
      const wanted = Object.values(maps[d]).sort()
      for (const k of wanted) assert.ok(k.startsWith(`status_${d}_`), `${k}: cheie în afara blocului status_${d}_*`)
      for (const l of LANGS) {
        assert.deepEqual([...canon[l][d].keys()].sort(), wanted, `common/${l}: blocul status_${d}_* ≠ ${SOURCE_FILE}`)
        const values = [...canon[l][d].values()]
        for (const v of values) assert.ok(v.trim().length > 0, `common/${l}: nume de stare gol`)
        assert.equal(new Set(values.map(norm)).size, values.length, `common/${l}: două stări ${d} cu același nume`)
      }
    }
  })

  it('NR2 niciun alt namespace nu copiază numele unei stări (aceeași limbă)', () => {
    const canon = canonical()
    const hits = []
    const seen = new Set()
    for (const ns of namespaces) {
      if (ns === 'common') continue
      for (const l of LANGS) {
        const names = new Map()
        for (const d of DOMAINS) for (const [k, v] of canon[l][d]) names.set(norm(v), k)
        for (const [k, v] of dicts[ns][l]) {
          const hit = names.get(norm(v))
          if (!hit) continue
          const id = `${ns}/${l}.${k}`
          seen.add(id)
          if (!Object.prototype.hasOwnProperty.call(VALUE_EXEMPT, id)) hits.push(`${id} = „${v}” (copie a common.${hit})`)
        }
      }
    }
    assert.deepEqual(hits, [], 'Numele stării vine din lib/statusLabels (common.status_*), nu dintr-o copie:\n' + hits.join('\n'))
    for (const [id, why] of Object.entries(VALUE_EXEMPT)) {
      assert.ok(why.length > 10, `${id}: scutire fără motiv`)
      assert.ok(seen.has(id), `${id}: scutirea nu mai potrivește nimic — scoate-o`)
    }
  })

  it('NR3 niciun alt namespace nu are chei cu forma unei etichete de stare', () => {
    const hits = []
    const seen = new Set()
    for (const ns of namespaces) {
      if (ns === 'common') continue
      for (const k of keyShapeHits(dicts[ns].ro)) {
        const id = `${ns}.${k}`
        seen.add(id)
        if (!Object.prototype.hasOwnProperty.call(KEY_EXEMPT, id)) hits.push(id)
      }
    }
    assert.deepEqual(hits, [], 'Etichete de stare în afara sursei unice (folosește lib/statusLabels):\n' + hits.join('\n'))
    for (const [id, why] of Object.entries(KEY_EXEMPT)) {
      assert.ok(why.length > 10, `${id}: scutire fără motiv`)
      assert.ok(seen.has(id), `${id}: scutirea nu mai potrivește nimic — scoate-o`)
    }
    // Anti-vacuitate: sursa însăși are EXACT forma pe care o caută clichetul
    // (o copie a blocului `common.status_*` în alt namespace ar pica aici).
    assert.equal(keyShapeHits(dicts.common.ro).length, 21)
  })

  it('NR4 în cod, nicio hartă stare → etichetă în afara statusLabels.ts', () => {
    const files = listSrc()
    assert.ok(files.length > 200, `prea puține fișiere scanate: ${files.length}`)
    const hits = []
    const seen = new Set()
    for (const rel of files) {
      const lines = codeShapeHits(read(rel))
      if (lines.length === 0) continue
      const ex = FILE_EXEMPT[rel]
      for (const line of lines) {
        if (ex && ex.lines.test(line)) seen.add(rel)
        else hits.push(`${rel}: ${line.trim()}`)
      }
    }
    assert.deepEqual(hits, [], 'Hărți stare → etichetă în afara lib/statusLabels.ts:\n' + hits.join('\n'))
    for (const [rel, { why }] of Object.entries(FILE_EXEMPT)) {
      assert.ok(why.length > 10, `${rel}: scutire fără motiv`)
      assert.ok(seen.has(rel), `${rel}: scutirea nu mai potrivește nimic — scoate-o`)
    }
    // Anti-vacuitate: sursa are hărțile (pe chei, nu pe texte — NR4 nu o scanează).
    assert.ok(/ORDER_STATUS_KEY[\s\S]*preparing:\s*'status_order_preparing'/.test(read(SOURCE_FILE)))
  })

  it('NR5 control pe text sintetic: extractoarele văd formele vechi', () => {
    const dict = parseDict(
      [
        'const ro = {',
        "  card_status_preparing: 'În preparare',",
        "  col_ready: 'Gata de servit',",
        "  section_ready: 'Gata de servit',",
        "  state_calling: 'Cheamă ospătar',",
        "  status_no_show: 'No-show',",
        '  lang_columnMissing:',
        "    'Pe rândul următor',",
        `  pdf_line: "Chiffre d'affaires",`,
        "  items: { one: '{n} produs', other: '{n} produse' },",
        "  board_openMin: 'de {n} min',",
        '}',
      ].join('\n'),
    )
    assert.equal(dict.get('lang_columnMissing'), 'Pe rândul următor')
    assert.equal(dict.get('pdf_line'), "Chiffre d'affaires")
    assert.ok(!dict.has('items'))
    assert.deepEqual(keyShapeHits(dict).sort(), [
      'card_status_preparing',
      'col_ready',
      'section_ready',
      'state_calling',
      'status_no_show',
    ])
    const code = [
      "  new: { label: 'Nou', color: D.t2, bg: D.s3 },",
      "  preparing: { labelKey: 'card_status_preparing', color: D.goldL, bg: D.goldA },",
      "  calling: { bg: D.red, label: 'status_calling', glow: '0 0 14px' },",
      "  pending: 'În așteptare',",
      "    case 'paid': return 'Plătit'",
      // Nu sunt etichete: culori, chei de stare fără text, comparații.
      "  paid: { color: D.t3, bg: D.s2 },",
      "  ready: 'status_order_ready',",
      "  if (o.status === 'ready') return 'ready'",
    ].join('\n')
    assert.equal(codeShapeHits(code).length, 5)
    assert.deepEqual(unionMembers("export type X =\n  | 'a'\n  | 'b_c'\nexport type Y = 'z'", 'X'), ['a', 'b_c'])
  })
})
