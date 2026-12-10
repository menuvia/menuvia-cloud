// ─────────────────────────────────────────────────────────────
// productBulk — acțiunile în lot din fila Produse (lotul C4e).
//
// Reguli pure, separate de componentă ca să poată fi testate fără DOM:
//   - ținta unei acțiuni = selecția ∩ ce e AFIȘAT acum (filtru + căutare).
//     Un produs bifat în altă categorie și ascuns apoi de filtru NU are voie
//     să fie șters/mutat fără să-l vezi — „Șterge 3” trebuie să însemne cele 3
//     de pe ecran;
//   - lotul pleacă în bucăți de `BULK_CHUNK` id-uri: filtrul `id=in.(…)` stă
//     în URL, iar 300 de uuid-uri ≈ 11 KB depășesc limita de URL a unor proxy-uri;
//   - un rând refuzat de RLS NU dă eroare (PostgREST: 200, mai puține rânduri),
//     deci rezultatul compară numărul cerut cu cel scris (`bulkOutcomeError`).
// ─────────────────────────────────────────────────────────────

export const BULK_CHUNK = 100

/** Împarte id-urile în bucăți de cel mult `size`. */
export function chunkIds(ids: readonly string[], size: number = BULK_CHUNK): string[][] {
  const step = Math.max(1, Math.floor(size))
  const out: string[][] = []
  for (let i = 0; i < ids.length; i += step) out.push(ids.slice(i, i + step))
  return out
}

/** Id-urile bifate care sunt și AFIȘATE, în ordinea listei. */
export function visibleSelection(
  selected: ReadonlySet<string>,
  visible: readonly { id: string }[],
): string[] {
  return visible.filter((p) => selected.has(p.id)).map((p) => p.id)
}

/** Bifează / debifează tot ce e afișat, fără să atingă bifele ascunse. */
export function toggleAllVisible(
  selected: ReadonlySet<string>,
  visible: readonly { id: string }[],
): Set<string> {
  const next = new Set(selected)
  const all = visible.every((p) => selected.has(p.id))
  for (const p of visible) {
    if (all) next.delete(p.id)
    else next.add(p.id)
  }
  return next
}

export interface BulkResult {
  /** Câte rânduri a confirmat serverul ca scrise. */
  done: number
  /** Câte s-au cerut. */
  requested: number
  /** Prima eroare a serverului, sau refuzul tăcut (mai puține rânduri). */
  error: { message: string; code: string } | null
}

/**
 * Eroarea de raportat pentru un lot: eroarea serverului dacă a fost una, altfel
 * „mai puține rânduri decât cerute” = refuz de drepturi (sau produse șterse
 * între timp de pe alt dispozitiv) — niciodată un „gata” tăcut.
 */
export function bulkOutcomeError(
  done: number,
  requested: number,
  serverError: { message: string; code?: string } | null,
  deniedMessage: string,
): { message: string; code: string } | null {
  if (serverError) return { message: serverError.message, code: serverError.code ?? '' }
  if (done < requested) return { message: deniedMessage, code: '42501' }
  return null
}
