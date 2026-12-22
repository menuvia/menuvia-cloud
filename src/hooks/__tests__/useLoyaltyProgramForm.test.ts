// useLoyaltyProgramForm — starea programului e a FORMULARULUI (SettingsTab),
// care NU se remontează între secțiuni și nici la schimbarea restaurantului
// (recenzia lotului C7c). Prefixul QL: verificat cu grep în src/, tests/,
// e2e/, supabase/, docs și CLAUDE.md, nefolosit înainte.
//   QL1  program fără rând, neatins: recompensa implicită urmează limba de
//        bază CURENTĂ a meniului (schimbată pe „Aspect meniu”), nu cea de la
//        prima randare. Mutația care pică: valorile implicite înghețate în
//        `useState` (varianta de dinainte — rămânea „Un desert…”).
//        Control pozitiv: o recompensă TASTATĂ nu e înlocuită la schimbarea
//        limbii.
//   QL2  alt restaurant (fără program) cu altă limbă: citirea fără rând pune
//        valorile implicite în limba lui. Mutația care pică: citirea care cade
//        pe valorile de la montare.
//   QL3  o salvare a lui A terminată DUPĂ trecerea pe B nu atinge starea lui
//        B: B rămâne „fără program” și neatins (nota „nu e salvat încă” stă,
//        fără „Ai modificări nesalvate” fantomă). Mutația care pică: garda
//        `restaurantIdRef.current !== forId` scoasă (B devine `exists` și
//        `dirty`). Control pozitiv: fără schimbare, aceeași salvare marchează
//        programul ca existent și curat.
//   QL4  crearea pe valorile implicite (program fără rând, neatins): o
//        editare făcută CÂT așteaptă upsert-ul (câmpurile rămân editabile)
//        supraviețuiește recitirii — baza „salvat” devine rândul recitit, deci
//        formularul rămâne `dirty` și paza de ieșire vede editarea. Mutația care
//        pică: recitirea care face `setValues(next)` necondiționat (varianta de
//        dinainte — pragul revenea la 100, `dirty=false`). Control pozitiv: fără
//        editare, recitirea aduce rândul stocat (alt dispozitiv l-a salvat
//        între timp) și formularul e curat.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { renderHook, act, waitFor } from '@testing-library/react'

interface LoadResult {
  data: unknown
  error: { message: string } | null
}

const h = vi.hoisted(() => ({
  maybeSingle: vi.fn(),
  upsert: vi.fn(),
}))

vi.mock('../../lib/supabase', () => {
  const builder: Record<string, unknown> = {}
  builder.select = () => builder
  builder.eq = () => builder
  builder.maybeSingle = () => h.maybeSingle()
  builder.upsert = (row: unknown) => h.upsert(row)
  return { supabase: { from: () => builder } }
})

import { useLoyaltyProgramForm } from '../useLoyaltyProgramForm'

const NO_ROW: LoadResult = { data: null, error: null }
const SAVED: LoadResult = {
  data: { points_per_leu: 2, reward_threshold: 250, reward_description: 'O cafea gratuită' },
  error: null,
}

interface Props {
  id: string
  lang: string
}

function mount(initial: Props) {
  return renderHook(({ id, lang }: Props) => useLoyaltyProgramForm(id, true, lang), {
    initialProps: initial,
  })
}

beforeEach(() => {
  h.maybeSingle.mockReset()
  h.upsert.mockReset().mockResolvedValue({ error: null })
})

describe('useLoyaltyProgramForm — valorile implicite', () => {
  it('QL1: recompensa implicită urmează limba de bază curentă', async () => {
    h.maybeSingle.mockResolvedValue(NO_ROW)
    const { result, rerender } = mount({ id: 'rest-1', lang: 'ro' })
    await waitFor(() => expect(result.current.loadState).toBe('ready'))
    expect(result.current.values.reward).toBe('Un desert din partea casei')

    rerender({ id: 'rest-1', lang: 'en' })
    await waitFor(() => expect(result.current.values.reward).toBe('A dessert on the house'))
    expect(result.current.dirty).toBe(false)
    expect(result.current.exists).toBe(false)

    // Control pozitiv: ce a tastat omul rămâne.
    act(() => result.current.setField('reward', 'Cafea gratis'))
    rerender({ id: 'rest-1', lang: 'ro' })
    expect(result.current.values.reward).toBe('Cafea gratis')
    expect(result.current.dirty).toBe(true)
  })

  it('QL2: alt restaurant fără program primește valorile în limba lui', async () => {
    h.maybeSingle.mockResolvedValueOnce(SAVED).mockResolvedValueOnce(NO_ROW)
    const { result, rerender } = mount({ id: 'rest-a', lang: 'ro' })
    await waitFor(() => expect(result.current.values.reward).toBe('O cafea gratuită'))

    rerender({ id: 'rest-b', lang: 'en' })
    await waitFor(() => expect(result.current.exists).toBe(false))
    expect(result.current.loadState).toBe('ready')
    expect(result.current.values.reward).toBe('A dessert on the house')
    expect(result.current.dirty).toBe(false)
  })
})

describe('useLoyaltyProgramForm — salvarea după schimbarea restaurantului', () => {
  it('QL3: salvarea lui A terminată pe B nu atinge starea lui B', async () => {
    h.maybeSingle.mockResolvedValueOnce(SAVED).mockResolvedValueOnce(NO_ROW)
    let finishUpsert: ((v: { error: null }) => void) | undefined
    h.upsert.mockImplementationOnce(
      () => new Promise<{ error: null }>((resolve) => (finishUpsert = resolve)),
    )
    const { result, rerender } = mount({ id: 'rest-a', lang: 'ro' })
    await waitFor(() => expect(result.current.exists).toBe(true))
    act(() => result.current.setField('threshold', '300'))

    let pending: Promise<{ error: unknown }> | undefined
    act(() => {
      pending = result.current.save()
    })
    rerender({ id: 'rest-b', lang: 'ro' })
    await waitFor(() => expect(result.current.exists).toBe(false))
    expect(result.current.loadState).toBe('ready')

    await act(async () => {
      finishUpsert?.({ error: null })
      await pending
    })
    expect(h.upsert).toHaveBeenCalledWith(expect.objectContaining({ restaurant_id: 'rest-a' }))
    expect(result.current.exists).toBe(false)
    expect(result.current.dirty).toBe(false)
    expect(result.current.values.threshold).toBe('100')
  })

  it('QL3 control: fără schimbare, salvarea marchează programul existent și curat', async () => {
    h.maybeSingle.mockResolvedValue(SAVED)
    const { result } = mount({ id: 'rest-a', lang: 'ro' })
    await waitFor(() => expect(result.current.exists).toBe(true))
    act(() => result.current.setField('threshold', '300'))
    expect(result.current.dirty).toBe(true)
    await act(async () => {
      await result.current.save()
    })
    expect(result.current.dirty).toBe(false)
    expect(result.current.exists).toBe(true)
    expect(result.current.values.threshold).toBe('300')
  })
})

describe('useLoyaltyProgramForm — crearea pe valorile implicite', () => {
  const STORED_DEFAULTS: LoadResult = {
    data: {
      points_per_leu: 1,
      reward_threshold: 100,
      reward_description: 'Un desert din partea casei',
    },
    error: null,
  }

  it('QL4: editarea din timpul creării nu e ștearsă de recitire', async () => {
    h.maybeSingle.mockResolvedValueOnce(NO_ROW).mockResolvedValueOnce(STORED_DEFAULTS)
    let finishUpsert: ((v: { error: null }) => void) | undefined
    h.upsert.mockImplementationOnce(
      () => new Promise<{ error: null }>((resolve) => (finishUpsert = resolve)),
    )
    const { result } = mount({ id: 'rest-1', lang: 'ro' })
    await waitFor(() => expect(result.current.loadState).toBe('ready'))
    expect(result.current.dirty).toBe(false)

    let pending: Promise<{ error: unknown }> | undefined
    act(() => {
      pending = result.current.save()
    })
    act(() => result.current.setField('threshold', '300'))
    await act(async () => {
      finishUpsert?.({ error: null })
      await pending
    })
    await waitFor(() => expect(result.current.exists).toBe(true))
    expect(result.current.loadState).toBe('ready')
    expect(result.current.values.threshold).toBe('300')
    expect(result.current.dirty).toBe(true)
  })

  it('QL4 control: fără editare, recitirea aduce rândul stocat și formularul e curat', async () => {
    h.maybeSingle.mockResolvedValueOnce(NO_ROW).mockResolvedValueOnce(SAVED)
    const { result } = mount({ id: 'rest-1', lang: 'ro' })
    await waitFor(() => expect(result.current.loadState).toBe('ready'))
    await act(async () => {
      await result.current.save()
    })
    await waitFor(() => expect(result.current.exists).toBe(true))
    expect(result.current.values.threshold).toBe('250')
    expect(result.current.values.reward).toBe('O cafea gratuită')
    expect(result.current.dirty).toBe(false)
  })
})
