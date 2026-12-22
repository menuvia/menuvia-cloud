import { useState } from 'react'
import { D } from '../../lib/constants'
import { productThumbSources } from '../../lib/images'

// ─────────────────────────────────────────────────────────────
// ProductThumb — poza produsului din lista panoului (lotul C4d).
//
// Până acum lista din Produse arăta DOAR emoji-ul, deși meniul oaspetelui
// afișa poza: omul nu vedea ce poză are produsul (sau că n-are) decât
// deschizând fișa fiecăruia. Aici:
//   - thumb-ul ~320px (`{uuid}_t.webp`, convenția OPT-6 din lib/images), NU
//     originalul de 1200px — o listă de 80 de produse ar trage altfel ~10 MB;
//   - `loading="lazy"`: rândurile de sub ecran nu cer nimic până nu ajung în
//     viewport;
//   - o SINGURĂ trecere pe original la eroarea thumb-ului (imagini vechi, fără
//     pereche `_t`), apoi emoji-ul — niciodată iconița „imagine spartă”;
//   - fără thumb derivabil (imagine AI / URL extern) se cere direct originalul.
// `alt=""`: imaginea e decorativă, numele produsului e scris chiar alături.
// ─────────────────────────────────────────────────────────────

export function ProductThumb({
  imageUrl,
  emoji,
  size = 36,
}: {
  imageUrl: string | null | undefined
  emoji: string | null | undefined
  size?: number
}) {
  const sources = productThumbSources(imageUrl)
  // Indexul sursei curente; `sources.length` = toate au eșuat → emoji.
  // Încercările se RESETEAZĂ la fiecare TRANZIȚIE de URL (A → B → A reia
  // lanțul pentru A): o cheie doar derivată (`failed.url === url`) păstra
  // eșecul epuizat al lui A cât timp B se încărca fără erori, iar la
  // revenirea pe A se arăta direct emoji-ul, fără nicio cerere.
  const url = imageUrl ?? ''
  const [failed, setFailed] = useState<{ url: string; n: number }>({ url, n: 0 })
  if (failed.url !== url) setFailed({ url, n: 0 })
  const attempt = failed.url === url ? failed.n : 0
  const src = sources[attempt]

  const box = {
    width: size,
    height: size,
    borderRadius: 9,
    background: D.s4,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    fontSize: '1rem',
    flexShrink: 0,
    overflow: 'hidden',
  } as const

  if (!src) return <div style={box}>{emoji}</div>
  return (
    <div style={box}>
      <img
        src={src}
        alt=""
        loading="lazy"
        decoding="async"
        width={size}
        height={size}
        onError={() => setFailed({ url, n: attempt + 1 })}
        style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
      />
    </div>
  )
}
