// src/lib/tableDelete.ts — refuzul serverului la ștergerea unei mese folosite
// (lotul C5c, mig 336). Trigger-ul `trg_tables_block_delete_in_use` respinge
// ștergerea cu hint `table_in_use` și pune în DETAIL codurile a ceea ce o
// blochează (`open_orders,open_session,…`), ca ecranul să le poată spune în
// limba personalului. Contractul e HINT-ul (convenția mig 290); textul
// românesc al mesajului NU se parsează.

export type TableDeleteBlocker = 'open_orders' | 'open_session' | 'reservations' | 'online_payments'

const KNOWN: readonly TableDeleteBlocker[] = ['open_orders', 'open_session', 'reservations', 'online_payments']

/**
 * `null` = eroarea NU e refuzul „masa e folosită” (altă eroare / niciuna);
 * altfel lista blocanților cunoscuți, în ordinea serverului — goală dacă
 * DETAIL lipsește sau are doar coduri necunoscute (un server mai nou):
 * refuzul rămâne refuz, ecranul îl spune generic.
 */
export function tableInUseBlockers(err: unknown): TableDeleteBlocker[] | null {
  if (err == null || typeof err !== 'object') return null
  if ((err as { hint?: unknown }).hint !== 'table_in_use') return null
  const details = (err as { details?: unknown }).details
  if (typeof details !== 'string') return []
  const out: TableDeleteBlocker[] = []
  for (const raw of details.split(',')) {
    const code = raw.trim()
    const hit = KNOWN.find((k) => k === code)
    if (hit && !out.includes(hit)) out.push(hit)
  }
  return out
}
