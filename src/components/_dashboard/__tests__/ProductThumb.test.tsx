// Poza produsului în lista panoului (lotul C4d).
//
//   C4T1  poza urcată din panou: se cere thumb-ul `_t.webp`, leneș (`loading=lazy`),
//        NU originalul de 1200px. [PICĂ: `src={imageUrl}` direct]
//   C4T2  thumb-ul lipsă (imagine veche) → O singură trecere pe original, apoi
//        emoji-ul, niciodată imaginea spartă. [PICĂ: fără onError / fallback
//        pe original scos — după prima eroare src rămâne thumb-ul]
//   C4T3  control pozitiv: fără poză → emoji-ul, nicio cerere de imagine.
//   C4T4  imagine AI / externă (fără pereche `_t`) → originalul direct, fără un
//        404 garantat pe thumb.
//   C4T5  o poză NOUĂ pe același rând reia lanțul (thumb întâi), nu rămâne pe
//        emoji-ul eșecului vechi.
//   C4T6  A eșuează complet → B se încarcă → revenirea pe A reia lanțul (thumb-ul
//        lui A e cerut din nou), nu restaurează eșecul epuizat. [PICĂ: starea de
//        eșec cheiată doar derivat pe URL, fără reset la tranziție — la revenirea
//        pe A se arată direct emoji-ul]. Control pozitiv: B (fără erori) își
//        arată thumb-ul, iar după reluare lanțul A merge tot thumb → original.
import { describe, it, expect } from 'vitest'
import { render, fireEvent } from '@testing-library/react'
import { ProductThumb } from '../ProductThumb'
import { productThumbSources } from '../../../lib/images'

const BASE = 'https://x.supabase.co/storage/v1/object/public/product-images/r1/abc'

describe('ProductThumb', () => {
  it('C4T1 cere thumb-ul, leneș', () => {
    const { container } = render(<ProductThumb imageUrl={`${BASE}.webp`} emoji="🍕" />)
    const img = container.querySelector('img')
    expect(img?.getAttribute('src')).toBe(`${BASE}_t.webp`)
    expect(img?.getAttribute('loading')).toBe('lazy')
    expect(img?.getAttribute('alt')).toBe('')
  })

  it('C4T2 thumb lipsă → original o dată → emoji', () => {
    const { container } = render(<ProductThumb imageUrl={`${BASE}.webp`} emoji="🍕" />)
    fireEvent.error(container.querySelector('img') as HTMLImageElement)
    expect(container.querySelector('img')?.getAttribute('src')).toBe(`${BASE}.webp`)
    fireEvent.error(container.querySelector('img') as HTMLImageElement)
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toBe('🍕')
  })

  it('C4T3 fără poză → emoji, fără imagine', () => {
    const { container } = render(<ProductThumb imageUrl={null} emoji="🍲" />)
    expect(container.querySelector('img')).toBeNull()
    expect(container.textContent).toBe('🍲')
  })

  it('C4T4 imagine AI / externă → originalul direct', () => {
    const ai = 'https://x.supabase.co/storage/v1/object/public/product-images/ai/r1/z.png'
    expect(productThumbSources(ai)).toEqual([ai])
    expect(productThumbSources('https://cdn.example.com/a.jpg')).toEqual(['https://cdn.example.com/a.jpg'])
    expect(productThumbSources(`${BASE}.jpg`)).toEqual([`${BASE}_t.jpg`, `${BASE}.jpg`])
    expect(productThumbSources(undefined)).toEqual([])
  })

  it('C4T5 o poză nouă reia lanțul', () => {
    const { container, rerender } = render(<ProductThumb imageUrl={`${BASE}.webp`} emoji="🍕" />)
    fireEvent.error(container.querySelector('img') as HTMLImageElement)
    fireEvent.error(container.querySelector('img') as HTMLImageElement)
    expect(container.querySelector('img')).toBeNull()
    rerender(<ProductThumb imageUrl={`${BASE}2.webp`} emoji="🍕" />)
    expect(container.querySelector('img')?.getAttribute('src')).toBe(`${BASE}2_t.webp`)
  })

  it('C4T6 A → B → A reia lanțul pentru A', () => {
    const A = `${BASE}.webp`
    const B = `${BASE}2.webp`
    const { container, rerender } = render(<ProductThumb imageUrl={A} emoji="🍕" />)
    fireEvent.error(container.querySelector('img') as HTMLImageElement)
    fireEvent.error(container.querySelector('img') as HTMLImageElement)
    expect(container.querySelector('img')).toBeNull()
    rerender(<ProductThumb imageUrl={B} emoji="🍕" />)
    expect(container.querySelector('img')?.getAttribute('src')).toBe(`${BASE}2_t.webp`)
    rerender(<ProductThumb imageUrl={A} emoji="🍕" />)
    expect(container.querySelector('img')?.getAttribute('src')).toBe(`${BASE}_t.webp`)
    fireEvent.error(container.querySelector('img') as HTMLImageElement)
    expect(container.querySelector('img')?.getAttribute('src')).toBe(A)
  })
})
