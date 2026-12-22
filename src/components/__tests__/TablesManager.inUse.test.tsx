// Lotul C5c — ștergerea unei mese FOLOSITE e refuzată de server (mig 336,
// hint `table_in_use`, DETAIL = codurile blocanților), iar ecranul spune CE o
// blochează și oferă dezactivarea în loc.
//
//   C5cTM1  refuzul `table_in_use` (comenzi deschise + plăți online) → dialogul
//           „Masa … e folosită acum” cu blocanții numiți și butonul „Dezactivează
//           masa”; confirmat → UPDATE `is_active=false` + „Masă dezactivată”;
//           niciun „Masă ștearsă”.
//           Mutația care pică: `handleDelete` fără `tableInUseBlockers` (codul
//           de dinainte: toast-ul cu textul serverului, fără ofertă).
//   C5cTM2  dialogul închis fără confirmare → NICIUN update.
//           Mutația care pică: dezactivarea fără să aștepte confirmarea.
//   C5cTM3  masa e DEJA inactivă → fără dialog (n-ai ce oferi), mesajul spune
//           că rămâne în istoric și ce o ține.
//           Mutația care pică: ramura `!table.is_active` scoasă (oferta de
//           dezactivare a unei mese deja inactive).
//   C5cTM4  personalul în engleză: titlul, blocanții și butonul în engleză
//           (nu textul românesc al serverului).
//           Mutația care pică: descrierea luată din `error.message`.
// (Numărătorile de dinaintea ștergerii — lotul C2c, `countOpenTableOrders` /
// `countTableOnlinePayments` — dau aici zero: exact cursa pe care o închide
// serverul, masa a devenit folosită după deschiderea dialogului.)
//   C5cTM5  control: alt refuz (drepturi, 42501) → fără dialog, mesajul de
//           eroare ca înainte.
import { Suspense, type ReactNode } from 'react'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { Restaurant } from '../../hooks/useData'

const h = vi.hoisted(() => ({
  active: true,
  deleteResult: {
    data: null as unknown[] | null,
    error: null as { message: string; code?: string; hint?: string; details?: string } | null,
  },
  updates: [] as Array<Record<string, unknown>>,
  confirm: vi.fn<(opts: { title: string; description?: string; confirmLabel?: string }) => Promise<boolean>>(),
}))

vi.mock('../../hooks/useFeatures', () => ({
  useFeatures: () => ({ features: null, loading: false, has: () => false, limit: () => null }),
}))
vi.mock('qrcode', () => ({
  default: { toDataURL: () => Promise.resolve('data:image/png;base64,x') },
}))
vi.mock('../ui/confirm', () => ({ confirm: h.confirm }))
vi.mock('../../lib/supabase', () => {
  const tableRow = () => ({
    id: 't1',
    restaurant_id: 'r1',
    name: 'Masa 1',
    slug: 'masa-1',
    seats: 4,
    zone: null,
    is_active: h.active,
    created_at: '2026-10-01T10:00:00Z',
    updated_at: '2026-10-01T10:00:00Z',
  })
  const tokenRow = {
    id: 'tk1',
    restaurant_id: 'r1',
    table_id: 't1',
    token: 'abc123',
    is_active: true,
    created_at: '2026-10-01T10:00:00Z',
  }
  return {
    supabase: {
      from: (table: string) => {
        if (table === 'tables')
          return {
            select: () => ({
              eq: () => {
                const res = { data: [tableRow()], error: null }
                return {
                  order: () => Promise.resolve(res),
                  then: (ok: (v: unknown) => unknown, ko?: (e: unknown) => unknown) =>
                    Promise.resolve(res).then(ok, ko),
                }
              },
            }),
            delete: () => ({
              eq: () => ({ select: () => Promise.resolve(h.deleteResult) }),
            }),
            update: (payload: Record<string, unknown>) => ({
              eq: () => ({
                select: () => {
                  h.updates.push(payload)
                  return Promise.resolve({ data: [{ id: 't1' }], error: null })
                },
              }),
            }),
          }
        if (table === 'qr_tokens')
          return {
            select: () => ({
              in: () => ({ eq: () => Promise.resolve({ data: [tokenRow], error: null }) }),
            }),
          }
        if (table === 'orders' || table === 'table_payments') {
          // Numărătorile (`count: 'exact', head: true`): lanțul se termină pe
          // `.not(…)` la comenzi și pe `.in(…)` la plăți.
          const c = {
            select: () => c,
            eq: () => c,
            not: () => Promise.resolve({ count: 0, error: null }),
            in: () => Promise.resolve({ count: 0, error: null }),
          }
          return c
        }
        throw new Error('tabelă neașteptată: ' + table)
      },
      rpc: () => Promise.resolve({ data: null, error: null }),
    },
  }
})

import TablesManager from '../TablesManager'
import { preloadNamespace } from '../../i18n/core'
import { tablesNs } from '../../i18n/ns/tables'
import { commonNs } from '../../i18n/ns/common'
import { UiLangScope } from '../../i18n/UiLangContext'
import type { StaffLang } from '../../i18n/langs'

beforeAll(async () => {
  await Promise.all([preloadNamespace(tablesNs, 'en'), preloadNamespace(commonNs, 'en')])
})

const restaurant = {
  id: 'r1',
  name: 'La Bella',
  slug: 'la-bella',
  primary_color: '#C8963C',
  pickup_settings: null,
} as unknown as Restaurant

const IN_USE = {
  message: 'Masa „Masa 1” nu poate fi ștearsă: are comenzi deschise, plăți online (în curs sau încasate).',
  code: 'P0001',
  hint: 'table_in_use',
  details: 'open_orders,online_payments',
}

beforeEach(() => {
  h.active = true
  h.deleteResult = { data: null, error: IN_USE }
  h.updates = []
  h.confirm.mockReset()
  h.confirm.mockImplementation(() => Promise.resolve(true))
})

function tree(lang: StaffLang | null, node: ReactNode) {
  const inner = <Suspense fallback={null}>{node}</Suspense>
  return lang ? <UiLangScope lang={lang}>{inner}</UiLangScope> : inner
}

async function deleteTable(lang: StaffLang | null = null, labels = { del: 'Șterge masă', ok: 'Șterge' }) {
  const user = userEvent.setup()
  render(tree(lang, <TablesManager restaurant={restaurant} canRotateQr />))
  await user.click(await screen.findByRole('button', { name: labels.del }))
  // „Șterge” e dezactivat cât se numără comenzile și plățile (lotul C2c).
  const ok = screen.getByRole('button', { name: labels.ok })
  await waitFor(() => expect(ok).toBeEnabled())
  await user.click(ok)
}

describe('TablesManager — masa folosită (lotul C5c)', () => {
  it('C5cTM1 refuzul table_in_use → blocanții numiți + „Dezactivează masa”', async () => {
    await deleteTable()
    expect(await screen.findByText('Masă dezactivată')).toBeInTheDocument()
    expect(h.confirm).toHaveBeenCalledTimes(1)
    const opts = h.confirm.mock.calls[0][0]
    expect(opts.title).toBe('Masa „Masa 1” e folosită acum')
    expect(opts.description).toBe(
      'Nu poate fi ștearsă cât timp are: comenzi deschise, plăți online (în curs sau încasate). ' +
        'Dezactiveaz-o în loc s-o ștergi — istoricul rămâne intact.',
    )
    expect(opts.confirmLabel).toBe('Dezactivează masa')
    expect(h.updates).toEqual([{ is_active: false }])
    expect(screen.queryByText('Masă ștearsă')).not.toBeInTheDocument()
    // Dialogul de ștergere s-a închis (oferta îl înlocuiește).
    expect(screen.queryByRole('dialog', { name: 'Șterge masă' })).not.toBeInTheDocument()
  })

  it('C5cTM2 fără confirmare → niciun update', async () => {
    h.confirm.mockImplementation(() => Promise.resolve(false))
    await deleteTable()
    await vi.waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1))
    expect(h.updates).toEqual([])
    expect(screen.queryByText('Masă dezactivată')).not.toBeInTheDocument()
  })

  it('C5cTM3 masa deja inactivă → fără ofertă, mesajul spune ce o ține', async () => {
    h.active = false
    await deleteTable()
    expect(
      await screen.findByText(
        'Masa „Masa 1” e deja dezactivată și rămâne în istoric. Nu poate fi ștearsă cât timp are: ' +
          'comenzi deschise, plăți online (în curs sau încasate).',
      ),
    ).toBeInTheDocument()
    expect(h.confirm).not.toHaveBeenCalled()
    expect(h.updates).toEqual([])
  })

  it('C5cTM4 în engleză: blocanții și butonul în limba personalului', async () => {
    await deleteTable('en', { del: 'Delete table', ok: 'Delete' })
    await vi.waitFor(() => expect(h.confirm).toHaveBeenCalledTimes(1))
    const opts = h.confirm.mock.calls[0][0]
    expect(opts.title).toBe('Table “Masa 1” is in use')
    expect(opts.description).toContain('open orders, online payments (in progress or collected)')
    expect(opts.description).not.toContain('comenzi')
    expect(opts.confirmLabel).toBe('Deactivate table')
  })

  it('C5cTM5 control: refuzul de drepturi rămâne eroare, fără ofertă', async () => {
    h.deleteResult = { data: null, error: { message: 'permission denied for table tables', code: '42501' } }
    await deleteTable()
    expect(await screen.findByText('Nu ai drepturi pentru această acțiune.')).toBeInTheDocument()
    expect(h.confirm).not.toHaveBeenCalled()
    expect(h.updates).toEqual([])
  })
})
