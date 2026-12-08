// useLoyaltyProgramForm — starea programului de fidelizare, ținută de
// SettingsTab (lotul C7c), nu de card: SettingsTab rămâne montat între cele
// patru secțiuni ale Setărilor (DashboardPage), cardul nu — o stare în card se
// pierdea la prima trecere pe altă secțiune. Pagina o salvează în același
// „Salvează" cu restul formularului, iar `dirty` intră în paza de modificări
// nesalvate. Citirea e fail-closed ca înainte (`LoadState`): pe orice altceva
// decât `ready` nimic nu e „murdar" și nimic nu se scrie.
import { useEffect, useRef, useState } from 'react'
import { supabase } from '../lib/supabase'
import { loyaltyDefaultReward } from '../lib/settingsLang'
import {
  loyaltyValuesEqual,
  parseLoyaltyValues,
  type LoyaltyFieldError,
  type LoyaltyLoadState,
  type LoyaltyValues,
} from '../lib/loyaltyProgramForm'

interface LoyaltyProgramRow {
  points_per_leu: number
  reward_threshold: number
  reward_description: string
}

export interface LoyaltyProgramForm {
  /** `idle` = programul nu se aplică (planul fără comenzi / fără module). */
  loadState: LoyaltyLoadState
  values: LoyaltyValues
  setField: (field: keyof LoyaltyValues, value: string) => void
  /** Programul are rând în `loyalty_programs` (a fost salvat cândva). */
  exists: boolean
  /** Câmpurile diferă de programul salvat (doar pe `ready`). */
  dirty: boolean
  reload: () => void
  /** `null` = valid; altfel cheia erorii (namespace `settingsCards`). */
  validate: () => LoyaltyFieldError | null
  /**
   * Scrie programul (`is_active`). Modificat (`dirty`): upsert — omul a tastat
   * valorile. Niciodată salvat și neatins: INSERT-dacă-lipsește, apoi recitire
   * — `exists=false` e citit o singură dată, la montare, deci poate fi vechi
   * (alt dispozitiv a salvat între timp programul), iar un upsert simplu ar fi
   * suprascris programul acela cu valorile implicite (recenzia lotului C7c).
   */
  save: () => Promise<{ error: unknown }>
}

/** Valorile unui program nesalvat; recompensa e în limba de bază a meniului. */
function loyaltyDefaults(baseLang: string): LoyaltyValues {
  return { pointsPerLeu: '1', threshold: '100', reward: loyaltyDefaultReward(baseLang) }
}

export function useLoyaltyProgramForm(
  restaurantId: string,
  enabled: boolean,
  /** Limba de bază a meniului: recompensa implicită e în ea (o vede oaspetele). */
  baseLang: string,
): LoyaltyProgramForm {
  // Valorile implicite se calculează din limba CURENTĂ, nu se îngheață la
  // prima randare (recenzia lotului C7c): SettingsTab nu se remontează între
  // secțiuni și nici la schimbarea restaurantului, deci o limbă de bază
  // schimbată pe „Aspect meniu” sau alt restaurant (fără program) ar fi
  // primit recompensa implicită în limba de la deschiderea Setărilor.
  const [values, setValues] = useState<LoyaltyValues>(() => loyaltyDefaults(baseLang))
  const [saved, setSaved] = useState<LoyaltyValues>(() => loyaltyDefaults(baseLang))
  const [exists, setExists] = useState(false)
  const [loadState, setLoadState] = useState<LoyaltyLoadState>('loading')
  const [reloadKey, setReloadKey] = useState(0)
  // Citite la momentul aplicării, nu la montare: limba (pentru citirea fără
  // rând) și restaurantul URMĂRIT acum (pentru o salvare terminată după o
  // schimbare de restaurant — rezultatul ei e al lui A, nu al lui B).
  const baseLangRef = useRef(baseLang)
  const restaurantIdRef = useRef(restaurantId)
  useEffect(() => {
    baseLangRef.current = baseLang
    restaurantIdRef.current = restaurantId
  }, [baseLang, restaurantId])
  // Recitirea de după crearea pe valorile implicite: valorile TRIMISE și
  // restaurantul lor. Câmpurile rămân editabile cât așteaptă upsert-ul, deci
  // recitirea înlocuiește valorile curente DOAR dacă omul nu le-a schimbat de la
  // trimitere; altfel ar fi șters editarea și ar fi ascuns-o de paza de
  // modificări nesalvate (recenzia CodeRabbit pe #415). Baza „salvat” se
  // actualizează mereu.
  const submittedRef = useRef<{ forId: string; values: LoyaltyValues } | null>(null)

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    setLoadState('loading')
    async function load(): Promise<void> {
      try {
        const { data, error } = await supabase
          .from('loyalty_programs')
          .select('points_per_leu, reward_threshold, reward_description')
          .eq('restaurant_id', restaurantId)
          .maybeSingle()
        if (cancelled) return
        // supabase-js NU aruncă: `{ error }` e o citire eșuată, nu „fără program".
        if (error) {
          setLoadState('error')
          return
        }
        const row = data as LoyaltyProgramRow | null
        const next: LoyaltyValues = row
          ? {
              pointsPerLeu: String(row.points_per_leu),
              threshold: String(row.reward_threshold),
              reward: row.reward_description,
            }
          : loyaltyDefaults(baseLangRef.current)
        const submitted = submittedRef.current
        submittedRef.current = null
        if (submitted && submitted.forId === restaurantId) {
          setValues((cur) => (loyaltyValuesEqual(cur, submitted.values) ? next : cur))
        } else {
          setValues(next)
        }
        setSaved(next)
        setExists(row != null)
        setLoadState('ready')
      } catch {
        // Respingere de transport (fetch picat) — aceeași stare ca `{ error }`.
        if (!cancelled) setLoadState('error')
      }
    }
    void load()
    return () => {
      cancelled = true
    }
  }, [restaurantId, enabled, reloadKey])

  // Program fără rând, neatins: urmează limba de bază a meniului. Valorile
  // tastate de om (`values` ≠ `saved`) nu se ating.
  useEffect(() => {
    if (loadState !== 'ready' || exists) return
    const defaults = loyaltyDefaults(baseLang)
    if (loyaltyValuesEqual(saved, defaults) || !loyaltyValuesEqual(values, saved)) return
    setValues(defaults)
    setSaved(defaults)
  }, [baseLang, loadState, exists, values, saved])

  const state: LoyaltyLoadState = enabled ? loadState : 'idle'
  const dirty = state === 'ready' && !loyaltyValuesEqual(values, saved)

  return {
    loadState: state,
    values,
    setField: (field, value) => setValues((v) => ({ ...v, [field]: value })),
    exists,
    dirty,
    reload: () => setReloadKey((k) => k + 1),
    validate: () => {
      const parsed = parseLoyaltyValues(values)
      return parsed.ok ? null : parsed.error
    },
    save: async () => {
      const parsed = parseLoyaltyValues(values)
      if (!parsed.ok) return { error: new Error(parsed.error) }
      const written = values
      const forId = restaurantId
      const row = {
        restaurant_id: restaurantId,
        ...parsed.fields,
        is_active: true,
        updated_at: new Date().toISOString(),
      }
      // Crearea pe valorile implicite: ON CONFLICT DO NOTHING pe cheia
      // primară (`restaurant_id`, mig 226) — un program salvat între timp
      // rămâne neatins, iar recitirea îl aduce în câmpuri.
      const createOnly = !exists && !dirty
      const { error } = createOnly
        ? await supabase
            .from('loyalty_programs')
            .upsert(row, { onConflict: 'restaurant_id', ignoreDuplicates: true })
        : await supabase.from('loyalty_programs').upsert(row)
      if (error) return { error }
      // Între timp s-a ales alt restaurant: starea hook-ului e a LUI acum —
      // „salvat”/„există” ale lui A ar fi făcut programul lui B „nesalvat”
      // și ar fi ascuns nota „Programul nu e salvat încă” (recenzia C7c).
      if (restaurantIdRef.current !== forId) return { error: null }
      if (createOnly) {
        submittedRef.current = { forId, values: written }
        setReloadKey((k) => k + 1)
        return { error: null }
      }
      setSaved(written)
      setExists(true)
      return { error: null }
    },
  }
}
