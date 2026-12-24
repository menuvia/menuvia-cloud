// ─────────────────────────────────────────────────────────────
// VatRatesEditor — Editor pentru cele 4 cote TVA per restaurant
// ─────────────────────────────────────────────────────────────
import { useState, useEffect, useCallback, useRef } from 'react'
import { D } from '../lib/constants'
import { useToast } from './ui/useToast'
import { fetchVatRates, updateVatRate } from '../lib/vat'
import type { VatRate } from '../lib/vat'
import { confirm as confirmDialog } from './ui/confirm'
import { FISCAL_CONFIRM } from '../lib/fiscalScreens'
import { VAT_PRESETS, applyVatPreset, describeVatPresetError } from '../lib/quickSetup'
import { toUserMessage } from '../lib/userMessages'
import { alpha } from '../lib/color'
import { QueryError } from './PageLoader'
import { chromeT } from '../i18n/chrome'

// Presetul legal (L.141/2025) — aceeași sursă ca serverul (`vat_rate_defaults_ro`,
// mig 285; QS3 leagă preview-ul de SQL). A stat în „asistentul detaliat" de pe
// Acasă, care a fost scos (dubla checklist-ul); locul lui firesc e lângă cote.
const LEGAL_PRESET = VAT_PRESETS[0]
const LEGAL_RATES_TEXT = LEGAL_PRESET.rates.map((r) => `grupa ${r.group}: ${r.rate}%`).join(', ')

interface Props {
  restaurantId: string
  /**
   * Un rând are modificări nesalvate (lotul C7c): SettingsTab le adaugă la
   * paza de modificări nesalvate a panoului. Editorul rămâne cu salvare PE RÂND
   * (componentă fiscală) — pagina doar întreabă înainte să le piardă.
   * SettingsTab îl montează cu `key={restaurant.id}`: alt restaurant = altă
   * instanță, iar demontarea celei vechi raportează `false`.
   */
  onDirtyChange?: (dirty: boolean) => void
}

interface EditForm {
  rate_percent: string
  label: string
  description: string
}

// Construiește intrarea din harta de editare pornind de la o cotă existentă.
// Folosit la încărcare, după salvarea unui rând și la „Anulează" (reset la
// valorile salvate).
const toEditForm = (r: VatRate): EditForm => ({
  rate_percent: String(r.rate_percent),
  label: r.label,
  description: r.description ?? '',
})

const sameEditForm = (a: EditForm, b: EditForm): boolean =>
  a.rate_percent === b.rate_percent && a.label === b.label && a.description === b.description

export default function VatRatesEditor({ restaurantId, onDirtyChange }: Props) {
  const toast = useToast()
  const [rates, setRates] = useState<VatRate[]>([])
  const [loading, setLoading] = useState(true)
  // Citirea a eșuat: mesajul arătat ÎN LOCUL rândurilor (null = nicio eroare).
  const [loadError, setLoadError] = useState<string | null>(null)
  // Grupele cu salvarea în curs — pot fi mai multe deodată: salvarea unui rând
  // nu mai atinge celelalte, deci omul le poate salva repede, una după alta.
  const [savingGroups, setSavingGroups] = useState<ReadonlySet<number>>(() => new Set())
  const [applyingPreset, setApplyingPreset] = useState(false)
  const [editing, setEditing] = useState<Map<number, EditForm>>(new Map())
  // Generația datelor de pe ecran: crește la fiecare citire completă, la
  // schimbarea restaurantului și la demontare. Un răspuns pornit într-o
  // generație mai veche (citirea lentă a restaurantului ANTERIOR, o salvare
  // depășită de o recitire) nu mai atinge ecranul: altfel cotele lui A
  // apăreau sub B, iar „Salvează” scria eticheta lui A în `vat_rates` al lui B
  // (recenzia lotului C7c).
  const generationRef = useRef(0)
  // Excludere SINCRONĂ între „Aplică cotele legale” și salvările pe rând
  // (recenzia CodeRabbit pe #415): o salvare de rând încă în drum, depășită de
  // recitirea presetului, era aruncată de garda de generație — ecranul arăta
  // 11, iar `vat_rates` primea apoi 9, fără nicio modificare nesalvată. Acum
  // presetul nu pornește cât o salvare e în drum, iar rândurile nu se salvează
  // din momentul în care presetul a început (inclusiv cât e deschis dialogul
  // de confirmare). Refuri, nu stare: verificarea se face în aceeași tură cu
  // clicul, înainte de orice randare. Rândurile DIFERITE se salvează în
  // continuare în paralel.
  const savingRef = useRef<Set<number>>(new Set())
  const presetRef = useRef(false)

  const load = useCallback(async () => {
    generationRef.current += 1
    const generation = generationRef.current
    // Nimic din datele de dinainte nu supraviețuiește unei citiri complete:
    // pe o citire picată rămâneau pe ecran (și salvabile) cotele altui
    // restaurant sau cele de dinaintea presetului, ca și cum ar fi cele de acum.
    setLoading(true)
    setLoadError(null)
    setRates([])
    setEditing(new Map())
    try {
      const data = await fetchVatRates(restaurantId)
      if (generation !== generationRef.current) return
      setRates(data)
      const m = new Map<number, EditForm>()
      for (const r of data) {
        m.set(r.vat_group, toEditForm(r))
      }
      setEditing(m)
    } catch (err) {
      if (generation !== generationRef.current) return
      setLoadError(toUserMessage(err, 'Cotele TVA nu s-au putut încărca.'))
    } finally {
      if (generation === generationRef.current) setLoading(false)
    }
  }, [restaurantId])

  useEffect(() => {
    void load()
    // Alt restaurant sau demontarea: orice răspuns încă în drum e învechit.
    return () => {
      generationRef.current += 1
    }
  }, [load])

  function updateField(
    group: number,
    field: 'rate_percent' | 'label' | 'description',
    value: string,
  ) {
    setEditing((prev) => {
      const next = new Map(prev)
      const existing = next.get(group) ?? { rate_percent: '', label: '', description: '' }
      next.set(group, { ...existing, [field]: value })
      return next
    })
  }

  function isDirty(group: number): boolean {
    const orig = rates.find((r) => r.vat_group === group)
    const ed = editing.get(group)
    if (!orig || !ed) return false
    return (
      String(orig.rate_percent) !== ed.rate_percent ||
      orig.label !== ed.label ||
      (orig.description ?? '') !== ed.description
    )
  }

  const anyDirty = [1, 2, 3, 4].some(isDirty)
  useEffect(() => {
    onDirtyChange?.(anyDirty)
  }, [anyDirty, onDirtyChange])
  // La demontare (ieșirea din Setări, alt plan) editorul nu mai are ce pierde.
  // Între secțiunile Setărilor NU se demontează: SettingsTab doar îl ascunde,
  // ca rândurile nesalvate să rămână în paza de ieșire (recenzia lotului C7c).
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])

  async function save(group: number) {
    const ed = editing.get(group)
    if (!ed) return
    const rate = parseFloat(ed.rate_percent)
    if (isNaN(rate) || rate < 0 || rate > 100) {
      toast.error('Cota TVA trebuie să fie între 0 și 100')
      return
    }
    if (ed.label.trim().length === 0) {
      toast.error('Eticheta nu poate fi goală')
      return
    }
    if (presetRef.current || savingRef.current.has(group)) return
    const generation = generationRef.current
    savingRef.current.add(group)
    setSavingGroups((prev) => new Set(prev).add(group))
    try {
      const saved = await updateVatRate(restaurantId, group, {
        rate_percent: rate,
        label: ed.label.trim(),
        description: ed.description.trim().length > 0 ? ed.description.trim() : null,
      })
      // O citire completă pornită între timp (alt restaurant, „Aplică cotele
      // legale”, „Reîncearcă”) are ultimul cuvânt pe tot ecranul.
      if (generation !== generationRef.current) return
      // Se reface DOAR rândul salvat, din rândul scris de server (cota trece
      // prin `numeric(5,2)`). O recitire completă reconstruia toată harta de
      // editare: salvarea grupei 1 ștergea fără întrebare modificările
      // nesalvate din grupa 2 și, cu ele, paza de ieșire (recenzia lotului C7c).
      setRates((prev) => prev.map((r) => (r.vat_group === group ? saved : r)))
      setEditing((prev) => {
        const current = prev.get(group)
        // Ce s-a tastat în rând CÂT a durat salvarea e tot muncă nesalvată.
        if (current && !sameEditForm(current, ed)) return prev
        return new Map(prev).set(group, toEditForm(saved))
      })
    } catch (err) {
      toast.error(toUserMessage(err, 'Eroare la salvare.'))
    } finally {
      savingRef.current.delete(group)
      setSavingGroups((prev) => {
        const next = new Set(prev)
        next.delete(group)
        return next
      })
    }
  }

  /** Readuce cele 4 grupe la cotele legale (apply_vat_preset), după confirmare. */
  async function applyLegalRates() {
    // O salvare de rând în drum: presetul așteaptă (butonul e și dezactivat).
    if (presetRef.current || savingRef.current.size > 0) return
    presetRef.current = true
    try {
      // Generația de pe ecran la apăsare: dacă între timp s-a schimbat
      // restaurantul, recitirea de la final ar aduce cotele LUI peste ecranul
      // celuilalt — acolo citirea o face deja instanța/restaurantul nou.
      const generation = generationRef.current
      const ok = await confirmDialog({
        title: 'Aplici cotele legale?',
        description:
          `Grupele primesc cotele din Legea 141/2025 (${LEGAL_RATES_TEXT}) și etichetele ` +
          'implicite. Produsele își păstrează grupa, iar maparea pe casa de marcat rămâne neatinsă.',
        confirmLabel: 'Aplică cotele legale',
        ...FISCAL_CONFIRM,
      })
      if (!ok) return
      setApplyingPreset(true)
      try {
        const r = await applyVatPreset(restaurantId, LEGAL_PRESET.id)
        toast.success(`Cotele legale au fost aplicate pe ${r.rates_applied} grupe TVA.`)
      } catch (e) {
        toast.error(describeVatPresetError(e))
        return
      } finally {
        setApplyingPreset(false)
      }
      if (generation !== generationRef.current) return
      // O recitire picată arată eroarea (cu „Reîncearcă”) ÎN LOCUL rândurilor,
      // nu cotele de dinaintea presetului, ca și cum ar fi cele salvate.
      await load()
    } finally {
      // Abia după recitire: până atunci rândurile de pe ecran sunt cele de
      // dinaintea presetului, iar o salvare a lor ar rescrie cota legală.
      presetRef.current = false
    }
  }

  // O salvare de rând în drum: presetul nu pornește (vezi `savingRef`).
  const presetBlocked = applyingPreset || savingGroups.size > 0

  if (loading) {
    return <div style={{ fontSize: '0.82rem', color: D.t3, padding: 14 }}>Se încarcă cotele...</div>
  }

  if (loadError != null) {
    return (
      <QueryError
        message={loadError}
        onRetry={() => void load()}
        // Ecran fiscal, în română prin lege (lib/fiscalScreens.ts): butonul nu
        // urmează limba paginii, ca restul cardului.
        retryLabel={chromeT('ro', 'retry')}
      />
    )
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div
        style={{
          fontSize: '0.72rem',
          color: D.t3,
          lineHeight: 1.55,
          padding: '10px 12px',
          background: D.s3,
          borderRadius: 7,
        }}
      >
        💡 <strong style={{ color: D.t2 }}>Despre cote TVA:</strong> ai 4 grupe configurabile.
        Fiecare produs și ingredient se asociază cu o grupă (1, 2, 3 sau 4). Dacă statul schimbă
        cotele, modifici aici procentul fără să atingi produsele individual.
      </div>

      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          flexWrap: 'wrap',
          padding: '10px 12px',
          background: D.s2,
          border: `1px solid ${D.border}`,
          borderRadius: 10,
        }}
      >
        <div style={{ flex: '1 1 220px', fontSize: '0.78rem', lineHeight: 1.5 }}>
          <div style={{ color: D.t1, fontWeight: 600 }}>{LEGAL_PRESET.label}</div>
          <div style={{ color: D.t3, marginTop: 2 }}>{LEGAL_PRESET.description}</div>
        </div>
        <button
          disabled={presetBlocked}
          onClick={() => void applyLegalRates()}
          style={{
            padding: '8px 14px',
            minHeight: 40,
            background: 'transparent',
            color: D.gold,
            border: `1px solid ${alpha(D.gold, 40)}`,
            borderRadius: 8,
            fontSize: '0.8rem',
            fontWeight: 600,
            cursor: applyingPreset ? 'wait' : presetBlocked ? 'not-allowed' : 'pointer',
            opacity: presetBlocked ? 0.6 : 1,
            fontFamily: 'DM Sans, sans-serif',
          }}
        >
          {applyingPreset ? 'Se aplică…' : 'Aplică cotele legale'}
        </button>
      </div>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
        {[1, 2, 3, 4].map((group) => {
          const ed = editing.get(group)
          if (!ed) return null
          const dirty = isDirty(group)
          const saving = savingGroups.has(group)
          return (
            <div
              key={group}
              style={{
                background: D.s2,
                border: `1px solid ${dirty ? alpha(D.gold, 33) : D.border}`,
                borderRadius: 10,
                padding: 14,
                transition: 'border-color 0.15s',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
                <span
                  style={{
                    width: 28,
                    height: 28,
                    borderRadius: '50%',
                    background: D.gold,
                    color: '#000',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    fontSize: '0.78rem',
                    fontWeight: 700,
                    fontFamily: 'Fraunces, serif',
                  }}
                >
                  {group}
                </span>
                <span
                  style={{
                    fontSize: '0.78rem',
                    fontWeight: 600,
                    color: D.t2,
                    textTransform: 'uppercase',
                    letterSpacing: '0.06em',
                  }}
                >
                  Grupa {group}
                </span>
                {dirty && (
                  <span
                    style={{
                      marginLeft: 'auto',
                      fontSize: '0.7rem',
                      color: D.gold,
                      fontWeight: 600,
                    }}
                  >
                    Modificări nesalvate
                  </span>
                )}
              </div>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: '90px 1fr',
                  gap: 8,
                  marginBottom: 8,
                }}
              >
                <div>
                  <label style={lbl}>Cota %</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    max="100"
                    value={ed.rate_percent}
                    onChange={(e) => updateField(group, 'rate_percent', e.target.value)}
                    style={inp}
                  />
                </div>
                <div>
                  <label style={lbl}>Etichetă scurtă</label>
                  <input
                    value={ed.label}
                    onChange={(e) => updateField(group, 'label', e.target.value)}
                    placeholder={['Mâncare', 'Alcool', 'Special', 'Scutit'][group - 1]}
                    style={inp}
                  />
                </div>
              </div>

              <div style={{ marginBottom: 10 }}>
                <label style={lbl}>Descriere (opțional)</label>
                <input
                  value={ed.description}
                  onChange={(e) => updateField(group, 'description', e.target.value)}
                  placeholder="Ex: Mâncare, băuturi nealcoolice, apă, sucuri, cafea"
                  style={inp}
                />
              </div>

              {dirty && (
                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                  <button
                    onClick={() => {
                      const orig = rates.find((r) => r.vat_group === group)
                      if (orig) {
                        setEditing((prev) => new Map(prev).set(group, toEditForm(orig)))
                      }
                    }}
                    style={{
                      padding: '6px 14px',
                      background: 'transparent',
                      color: D.t3,
                      border: `1px solid ${D.border}`,
                      borderRadius: 6,
                      fontSize: '0.78rem',
                      fontWeight: 500,
                      cursor: 'pointer',
                      fontFamily: 'DM Sans, sans-serif',
                    }}
                  >
                    Anulează
                  </button>
                  <button
                    disabled={saving || applyingPreset}
                    onClick={() => void save(group)}
                    style={{
                      padding: '6px 14px',
                      background: D.gold,
                      color: '#000',
                      border: 'none',
                      borderRadius: 6,
                      fontSize: '0.78rem',
                      fontWeight: 700,
                      cursor: saving ? 'wait' : 'pointer',
                      opacity: saving ? 0.6 : 1,
                      fontFamily: 'DM Sans, sans-serif',
                    }}
                  >
                    {saving ? 'Salvez...' : 'Salvează'}
                  </button>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

const lbl: React.CSSProperties = {
  display: 'block',
  fontSize: '0.7rem',
  color: D.t3,
  marginBottom: 4,
  fontWeight: 500,
  fontFamily: 'DM Sans, sans-serif',
}

const inp: React.CSSProperties = {
  width: '100%',
  boxSizing: 'border-box',
  padding: '8px 12px',
  background: D.s3,
  border: `1px solid ${D.border}`,
  borderRadius: 6,
  color: D.t1,
  fontSize: '0.85rem',
  fontFamily: 'DM Sans, sans-serif',
  outline: 'none',
}
