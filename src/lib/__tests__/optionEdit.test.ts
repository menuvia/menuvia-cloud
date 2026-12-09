// Partea pură a editării pe loc și a ordinii opțiunilor / extra-urilor (lotul
// C4c). Prefixul C4C-P: verificat cu grep în src/, tests/, e2e/, supabase/,
// docs/ și CLAUDE.md, nefolosit înainte.
//
//   C4C-P1  prețul cu virgulă sau punct, cu minus ASCII sau tipografic, rotunjit
//           la cenți ca `numeric(…, 2)`; gol → null; orice altceva → NaN.
//           [PICĂ: `parseFloat` — „4,50” devenea 4, „abc” devenea NaN tăcut 0]
//           Control pozitiv: „4.50” dă tot 4.5.
//   C4C-P2  minusul e refuzat acolo unde nu e permis (extra-ul, CHECK `>= 0`):
//           „-5” NU devine 5. [PICĂ: `Math.abs` / minus ignorat]
//   C4C-P3  validarea: numele tăiat și ne-gol; la opțiune câmpul gol = „Inclus”
//           (0), la extra e obligatoriu; plafonul de preț; lungimea numelui.
//           [PICĂ: gol → 0 și la extra (un extra gratuit nevoit)]
//   C4C-P4  mutarea RENUMEROTEAZĂ 0…n-1 și întoarce doar rândurile schimbate —
//           inclusiv pe poziții DUBLATE (rânduri vechi), unde schimbul a două
//           valori egale n-ar fi mutat nimic. [PICĂ: swap pe display_order]
//           Control: la margine sau pe id necunoscut → null (nimic de scris).
//   C4C-P5  ciorna unui editor e „nesalvată” DOAR dacă diferă de rând: prețul
//           ca valoare („5,00” = „5”), numele/emoji-ul tăiate. [PICĂ: comparare
//           pe text — „5,00” cerea confirmare la ✕ pe un editor doar atins]
//           Control pozitiv: un preț sau un nume schimbat contează.
//   C4C-P6  la EXTRA (golul e invalid, `emptyIsZero=false`) un preț salvat 0
//           șters e o modificare — altfel ✕ închidea fișa fără întrebare
//           (recenzia CodeRabbit pe #421). [PICĂ: echivalența gol≡0
//           necondiționată] Control pozitiv: la opțiune gol≡0 rămâne, iar
//           „5,00”≡„5” rămâne la amândouă.
//   C4C-P7  editările în aer se suprapun peste o citire: câmpurile și pozițiile
//           unei reordonări (cu sortare stabilă); `restoreOrder` readuce DOAR
//           ordinea, cu câmpurile actuale. [PICĂ: `reconcilePending` fără
//           sortare / `restoreOrder` care întoarce `prev`] Control pozitiv:
//           fără nimic în aer, citirea rămâne neatinsă.
//   C4C-P8  o scriere REUȘITĂ cât o citire e în aer rămâne suprapusă peste acea
//           citire (care a putut vedea rândul vechi) și se scoate abia la o
//           citire pornită DUPĂ reușită; un răspuns mai vechi decât unul deja
//           aplicat se aruncă; refuzul scoate intrarea imediat (recenzia
//           CodeRabbit pe #421, a doua rundă). [PICĂ: reușita care șterge
//           intrarea (`dropPending` în loc de `settlePending`) — citirea veche
//           readuce prețul 2 / ordinea veche] Control pozitiv: o citire pornită
//           după reușită NU mai e suprapusă (o valoare schimbată între timp în
//           bază, din alt dispozitiv, se vede).
//   C4C-P9  `moveInOrder` nu produce poziții DUBLATE: pe orice listă afișată
//           (poziții dublate, goluri, ordine stricată) rezultatul e 0…n-1, iar
//           fiecare rând a cărui poziție afișată diferă de țintă e în scrieri;
//           iar pe exemplul recenziei (bază a=1,b=0,c=2, citire veche aplicată
//           după reorder) lista suprapusă = baza, deci mutarea următoare lasă
//           baza fără dubluri. [PICĂ: același `dropPending` la reușită — lista
//           afișată a0 b1 c2, „c sus” scrie c=1,b=2 și a rămâne 1 → c și a pe 1]
//   C4C-P10 starea editărilor e PE CÂMP, în două straturi (reușit / în aer):
//           două editări pe același rând se adună; un 5 reușit urmat de un 7
//           refuzat lasă 5 peste o citire pornită înainte de reușită; un preț
//           reușit urmat de o disponibilitate reușită lasă AMBELE peste citirea
//           veche; la fel pentru poziții (recenzia CodeRabbit pe #421, runda 3).
//           [PICĂ pe 697d3180: `holdPendingFields` ÎNLOCUIA intrarea rândului,
//           iar `dropPending` o ȘTERGEA — prețul revenea la 3] Control pozitiv:
//           o citire pornită după reușită nu mai e suprapusă (3, fields gol).
import { describe, expect, it } from 'vitest'
import {
  EXTRA_NAME_MAX,
  EXTRA_PRICE_RULES,
  OPTION_PRICE_RULES,
  acceptRead,
  beginRead,
  createPendingEdits,
  dropPending,
  holdPendingFields,
  holdPendingOrder,
  isReadSuperseded,
  itemDraftDirty,
  moveInOrder,
  parseItemPrice,
  priceEditText,
  reconcilePending,
  restoreOrder,
  settlePending,
  validateItemEdit,
} from '../optionEdit'

describe('prețul unei opțiuni / al unui extra', () => {
  it('C4C-P1 virgula, punctul, minusul, cenții', () => {
    expect(parseItemPrice('4,50', true)).toBe(4.5)
    expect(parseItemPrice('4.50', true)).toBe(4.5)
    expect(parseItemPrice('-1,5', true)).toBe(-1.5)
    expect(parseItemPrice('−2', true)).toBe(-2)
    expect(parseItemPrice('1.005', true)).toBe(1.01)
    expect(parseItemPrice(' 3 ', true)).toBe(3)
    expect(parseItemPrice('', true)).toBeNull()
    expect(parseItemPrice('-0', true)).toBe(0)
    for (const bad of ['abc', '-', '--5', '4,5,0', '12 50']) expect(parseItemPrice(bad, true)).toBeNaN()
  })

  it('C4C-P2 minusul refuzat la extra', () => {
    expect(parseItemPrice('-5', false)).toBeNaN()
    expect(parseItemPrice('5', false)).toBe(5)
  })

  it('C4C-P3 validarea editării', () => {
    expect(validateItemEdit({ name: '  Picant  ', price: '' }, OPTION_PRICE_RULES)).toEqual({
      ok: true,
      name: 'Picant',
      price: 0,
    })
    expect(validateItemEdit({ name: 'Bacon', price: '' }, EXTRA_PRICE_RULES)).toEqual({ ok: false, error: 'priceInvalid' })
    expect(validateItemEdit({ name: '   ', price: '1' }, OPTION_PRICE_RULES)).toEqual({ ok: false, error: 'nameRequired' })
    expect(validateItemEdit({ name: 'X', price: '10000,01' }, OPTION_PRICE_RULES)).toEqual({
      ok: false,
      error: 'priceInvalid',
    })
    expect(validateItemEdit({ name: 'X', price: '-10000' }, OPTION_PRICE_RULES)).toEqual({ ok: true, name: 'X', price: -10000 })
    expect(validateItemEdit({ name: 'x'.repeat(EXTRA_NAME_MAX + 1), price: '1' }, EXTRA_PRICE_RULES, EXTRA_NAME_MAX)).toEqual({
      ok: false,
      error: 'nameTooLong',
    })
    expect(validateItemEdit({ name: 'Bacon', price: '5,5' }, EXTRA_PRICE_RULES, EXTRA_NAME_MAX)).toEqual({
      ok: true,
      name: 'Bacon',
      price: 5.5,
    })
    // Câmpul de pornire: opțiunea inclusă pornește goală, extra-ul cu „0”.
    expect(priceEditText(0, true)).toBe('')
    expect(priceEditText(0, false)).toBe('0')
    expect(priceEditText(-1.5, true)).toBe('-1.5')
  })
})

describe('ordinea', () => {
  it('C4C-P4 renumerotare, inclusiv pe poziții dublate', () => {
    const dup = [
      { id: 'a', display_order: 0 },
      { id: 'b', display_order: 0 },
      { id: 'c', display_order: 0 },
    ]
    const r = moveInOrder(dup, 'c', -1)
    expect(r?.items.map((x) => x.id)).toEqual(['a', 'c', 'b'])
    expect(r?.updates).toEqual([
      { id: 'c', display_order: 1 },
      { id: 'b', display_order: 2 },
    ])
    const clean = [
      { id: 'a', display_order: 0 },
      { id: 'b', display_order: 1 },
      { id: 'c', display_order: 2 },
    ]
    expect(moveInOrder(clean, 'a', 1)?.updates).toEqual([
      { id: 'b', display_order: 0 },
      { id: 'a', display_order: 1 },
    ])
    // Intrarea nu se modifică (starea React e imuabilă).
    expect(clean.map((x) => x.display_order)).toEqual([0, 1, 2])
    expect(moveInOrder(clean, 'a', -1)).toBeNull()
    expect(moveInOrder(clean, 'c', 1)).toBeNull()
    expect(moveInOrder(clean, 'zz', 1)).toBeNull()
  })
})

describe('ciorna unui editor deschis (recenzia C4c)', () => {
  it('C4C-P5 nesalvată doar când diferă de rând', () => {
    const saved = { name: 'Bacon', price: '5', emoji: '' }
    expect(itemDraftDirty({ ...saved }, saved)).toBe(false)
    expect(itemDraftDirty({ name: ' Bacon ', price: '5,00', emoji: ' ' }, saved)).toBe(false)
    // Opțiunea inclusă: câmp gol = 0.
    expect(itemDraftDirty({ name: 'Sos', price: '0', emoji: '' }, { name: 'Sos', price: '', emoji: '' })).toBe(false)
    // Control pozitiv.
    expect(itemDraftDirty({ ...saved, price: '6,50' }, saved)).toBe(true)
    expect(itemDraftDirty({ ...saved, name: 'Bacon crocant' }, saved)).toBe(true)
    expect(itemDraftDirty({ ...saved, emoji: '🥓' }, saved)).toBe(true)
    expect(itemDraftDirty({ ...saved, price: 'abc' }, saved)).toBe(true)
    expect(itemDraftDirty({ ...saved, price: '' }, saved)).toBe(true)
  })
})

describe('ciorna extra-ului: golul nu e zero (recenzia CodeRabbit pe #421)', () => {
  it('C4C-P6 prețul 0 șters la extra e o modificare', () => {
    const saved = { name: 'Apă', price: '0', emoji: '' }
    expect(itemDraftDirty({ ...saved, price: '' }, saved, false)).toBe(true)
    expect(itemDraftDirty({ ...saved, price: '0' }, { ...saved, price: '' }, false)).toBe(true)
    // Control pozitiv: la opțiune (implicit) golul rămâne „Inclus” = 0.
    expect(itemDraftDirty({ ...saved, price: '' }, saved)).toBe(false)
    expect(itemDraftDirty({ ...saved, price: '' }, saved, true)).toBe(false)
    // Echivalența numerică rămâne la amândouă.
    expect(itemDraftDirty({ ...saved, price: '5,00' }, { ...saved, price: '5' }, false)).toBe(false)
    expect(itemDraftDirty({ ...saved, price: '0,00' }, saved, false)).toBe(false)
  })
})

describe('editările în aer peste o citire (recenzia CodeRabbit pe #421)', () => {
  type Row = { id: string; display_order: number; price: number }
  const read: Row[] = [
    { id: 'a', display_order: 0, price: 1 },
    { id: 'b', display_order: 1, price: 2 },
    { id: 'c', display_order: 2, price: 3 },
  ]

  it('C4C-P7 câmpuri, poziții și revenirea doar a ordinii', () => {
    const p = createPendingEdits<Row>()
    // Control pozitiv: nimic în aer → aceleași rânduri, aceeași ordine.
    expect(reconcilePending(read, p)).toEqual(read)
    holdPendingFields(p, 'b', { price: 9 })
    expect(reconcilePending(read, p).map((r) => r.price)).toEqual([1, 9, 3])
    // Reordonare pe jumătate scrisă: citirea are încă ordinea veche.
    holdPendingOrder(p, [
      { id: 'c', display_order: 1 },
      { id: 'b', display_order: 2 },
    ])
    const r = reconcilePending(read, p)
    expect(r.map((x) => x.id)).toEqual(['a', 'c', 'b'])
    expect(r.map((x) => x.display_order)).toEqual([0, 1, 2])
    expect(r.find((x) => x.id === 'b')?.price).toBe(9)
    // Intrarea nu se modifică.
    expect(read.map((x) => x.id)).toEqual(['a', 'b', 'c'])

    // restoreOrder: ordinea din `prev`, câmpurile din starea actuală.
    const cur: Row[] = [
      { id: 'a', display_order: 0, price: 1 },
      { id: 'c', display_order: 1, price: 3 },
      { id: 'b', display_order: 2, price: 9 },
    ]
    const back = restoreOrder(cur, read)
    expect(back.map((x) => x.id)).toEqual(['a', 'b', 'c'])
    expect(back.map((x) => x.display_order)).toEqual([0, 1, 2])
    expect(back.find((x) => x.id === 'b')?.price).toBe(9)
    // Un rând nou (absent din `prev`) rămâne la coadă.
    expect(restoreOrder([...cur, { id: 'z', display_order: 5, price: 0 }], read).map((x) => x.id)).toEqual([
      'a',
      'b',
      'c',
      'z',
    ])
  })
})

describe('scrierile reușite cât o citire e în aer (recenzia CodeRabbit pe #421, runda 2)', () => {
  type Row = { id: string; display_order: number; price: number }
  const stale: Row[] = [
    { id: 'a', display_order: 0, price: 1 },
    { id: 'b', display_order: 1, price: 2 },
    { id: 'c', display_order: 2, price: 3 },
  ]

  it('C4C-P8 citire pornită → scriere reușită → citire aplicată: valoarea salvată rămâne', () => {
    const p = createPendingEdits<Row>()
    holdPendingFields(p, 'b', { price: 9 })
    const old = beginRead(p)
    settlePending(p, 'fields', ['b'])
    // Răspunsul citirii vechi (prețul 2) sosește DUPĂ reușită.
    expect(acceptRead(p, old)).toBe(true)
    expect(reconcilePending(stale, p).map((r) => r.price)).toEqual([1, 9, 3])
    // Control pozitiv: citirea pornită după reușită vede baza așa cum e (aici
    // 7, schimbat între timp din alt dispozitiv) — intrarea nu mai acoperă nimic.
    const fresh = beginRead(p)
    const server = stale.map((r) => (r.id === 'b' ? { ...r, price: 7 } : r))
    expect(acceptRead(p, fresh)).toBe(true)
    expect(reconcilePending(server, p).map((r) => r.price)).toEqual([1, 7, 3])
    expect(p.fields.size).toBe(0)

    // Răspunsurile în altă ordine: cel mai vechi, sosit după unul aplicat, se aruncă.
    const r1 = beginRead(p)
    const r2 = beginRead(p)
    expect(acceptRead(p, r2)).toBe(true)
    expect(isReadSuperseded(p, r1)).toBe(true)
    expect(acceptRead(p, r1)).toBe(false)

    // Refuzul: nimic de suprapus, baza are valoarea veche.
    holdPendingFields(p, 'c', { price: 99 })
    const r3 = beginRead(p)
    dropPending(p, 'fields', ['c'])
    expect(acceptRead(p, r3)).toBe(true)
    expect(reconcilePending(stale, p).map((r) => r.price)).toEqual([1, 2, 3])
  })

  it('C4C-P9 mutarea nu lasă două rânduri pe aceeași poziție', () => {
    // Proprietatea helper-ului, pe liste afișate „stricate”.
    const lists: Row[][] = [
      [
        { id: 'a', display_order: 1, price: 0 },
        { id: 'b', display_order: 0, price: 0 },
        { id: 'c', display_order: 2, price: 0 },
      ],
      [
        { id: 'a', display_order: 0, price: 0 },
        { id: 'b', display_order: 0, price: 0 },
        { id: 'c', display_order: 5, price: 0 },
        { id: 'd', display_order: 5, price: 0 },
      ],
    ]
    for (const list of lists)
      for (const x of list)
        for (const dir of [-1, 1] as const) {
          const r = moveInOrder(list, x.id, dir)
          if (!r) continue
          expect(r.items.map((i) => i.display_order)).toEqual(list.map((_, k) => k))
          const written = new Map(r.updates.map((u) => [u.id, u.display_order]))
          // Afișat + scrieri = rezultatul (niciun rând cu poziție greșită nescris).
          for (const row of r.items)
            expect(written.get(row.id) ?? list.find((l) => l.id === row.id)?.display_order).toBe(row.display_order)
        }

    // Exemplul recenziei: „b sus” reușit în bază (a=1, b=0), iar o citire
    // pornită ÎNAINTE de reușită întoarce ordinea veche a0 b1 c2.
    const p = createPendingEdits<Row>()
    const first = moveInOrder(stale, 'b', -1)
    expect(first).not.toBeNull()
    if (!first) return
    holdPendingOrder(p, first.updates)
    const old = beginRead(p)
    settlePending(
      p,
      'order',
      first.updates.map((u) => u.id),
    )
    const db = new Map<string, number>([
      ['a', 1],
      ['b', 0],
      ['c', 2],
    ])
    expect(acceptRead(p, old)).toBe(true)
    const shown = reconcilePending(stale, p)
    expect(shown.map((r) => [r.id, r.display_order])).toEqual([
      ['b', 0],
      ['a', 1],
      ['c', 2],
    ])
    // Mutarea următoare, calculată din lista AFIȘATĂ, aplicată pe bază.
    const next = moveInOrder(shown, 'c', -1)
    expect(next).not.toBeNull()
    for (const u of next?.updates ?? []) db.set(u.id, u.display_order)
    const positions = [...db.values()]
    expect(new Set(positions).size).toBe(positions.length)
  })
})

describe('editările succesive pe același rând (recenzia CodeRabbit pe #421, runda 3)', () => {
  type Row = { id: string; display_order: number; price: number; is_available: boolean }
  const stale: Row[] = [
    { id: 'a', display_order: 0, price: 1, is_available: true },
    { id: 'b', display_order: 1, price: 3, is_available: true },
  ]
  const priceOf = (rows: Row[], id: string) => rows.find((r) => r.id === id)?.price
  const availOf = (rows: Row[], id: string) => rows.find((r) => r.id === id)?.is_available

  it('C4C-P10 stare pe câmp, în straturi: reușita anterioară supraviețuiește editării următoare', () => {
    // (1) Două editări în aer pe același rând, pe câmpuri diferite: se adună.
    const p1 = createPendingEdits<Row>()
    holdPendingFields(p1, 'b', { price: 9 })
    holdPendingFields(p1, 'b', { is_available: false })
    const r1 = reconcilePending(stale, p1)
    expect(priceOf(r1, 'b')).toBe(9)
    expect(availOf(r1, 'b')).toBe(false)

    // (2) 5 reușit, apoi 7 refuzat: o citire pornită ÎNAINTE de reușită
    // (prețul 3) arată 5 — baza are 5.
    const p2 = createPendingEdits<Row>()
    const old2 = beginRead(p2)
    const t5 = holdPendingFields(p2, 'b', { price: 5 })
    settlePending(p2, 'fields', ['b'], t5)
    const t7 = holdPendingFields(p2, 'b', { price: 7 })
    expect(priceOf(reconcilePending(stale, p2), 'b')).toBe(7)
    dropPending(p2, 'fields', ['b'], t7)
    expect(acceptRead(p2, old2)).toBe(true)
    expect(priceOf(reconcilePending(stale, p2), 'b')).toBe(5)
    // Control pozitiv: o citire pornită DUPĂ reușită nu mai e suprapusă.
    const fresh2 = beginRead(p2)
    expect(acceptRead(p2, fresh2)).toBe(true)
    expect(priceOf(reconcilePending(stale, p2), 'b')).toBe(3)
    expect(p2.fields.size).toBe(0)

    // (3) Preț reușit, apoi disponibilitate reușită pe ALT câmp: citirea veche
    // arată AMBELE valori noi.
    const p3 = createPendingEdits<Row>()
    const old3 = beginRead(p3)
    settlePending(p3, 'fields', ['b'], holdPendingFields(p3, 'b', { price: 6 }))
    settlePending(p3, 'fields', ['b'], holdPendingFields(p3, 'b', { is_available: false }))
    expect(acceptRead(p3, old3)).toBe(true)
    const r3 = reconcilePending(stale, p3)
    expect(priceOf(r3, 'b')).toBe(6)
    expect(availOf(r3, 'b')).toBe(false)
    // Rândul vecin rămâne neatins.
    expect(r3.find((r) => r.id === 'a')).toEqual(stale[0])

    // (4) La fel pentru poziții: o reordonare reușită, apoi una refuzată pe
    // aceleași rânduri, lasă pozițiile reușite peste citirea veche.
    const p4 = createPendingEdits<Row>()
    const old4 = beginRead(p4)
    const o1 = holdPendingOrder(p4, [
      { id: 'b', display_order: 0 },
      { id: 'a', display_order: 1 },
    ])
    settlePending(p4, 'order', ['a', 'b'], o1)
    const o2 = holdPendingOrder(p4, [
      { id: 'a', display_order: 0 },
      { id: 'b', display_order: 1 },
    ])
    dropPending(p4, 'order', ['a', 'b'], o2)
    expect(acceptRead(p4, old4)).toBe(true)
    expect(reconcilePending(stale, p4).map((r) => r.id)).toEqual(['b', 'a'])
  })
})
