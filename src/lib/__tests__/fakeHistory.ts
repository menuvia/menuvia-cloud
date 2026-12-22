// Istoric fals pentru testele gărzii de Back/Forward (lotul C5a). jsdom
// implementează `history.go` asincron, dar fără control asupra momentului —
// aici traversările noastre (`go`) sosesc după un `setTimeout(0)`, ca în
// browser, iar traversările OMULUI (`traverse`) sunt sincrone: URL-ul se
// schimbă, apoi se emite `popstate`. Cu `mirror`, URL-ul intrării curente se
// oglindește în `window.location` (componentele citesc de acolo).
import type { HistoryLike } from '../routeLeaveGuard'

interface Entry {
  url: string
  state: unknown
}

export class FakeHistory implements HistoryLike {
  entries: Entry[]
  index: number
  /** Toate apelurile `go(delta)` (doar ale codului, nu ale omului). */
  goCalls: number[] = []
  /** Unde ajunge `popstate` (implicit nicăieri). */
  dispatch: (e: Event) => void = () => {}

  private readonly mirror: boolean

  constructor(entries: Entry[], index: number, mirror = false) {
    this.mirror = mirror
    this.entries = entries.map((e) => ({ ...e }))
    this.index = index
    this.sync()
  }

  /** Intrări cu index de poziție (`{__idx: i}`), ca după `pushHistoryUrl`. */
  static indexed(urls: string[], index: number, mirror = false): FakeHistory {
    return new FakeHistory(
      urls.map((url, i) => ({ url, state: { __idx: i } })),
      index,
      mirror,
    )
  }

  /** Intrări FĂRĂ index (fallback-ul). */
  static bare(urls: string[], index: number, mirror = false): FakeHistory {
    return new FakeHistory(
      urls.map((url) => ({ url, state: null })),
      index,
      mirror,
    )
  }

  get state(): unknown {
    return this.entries[this.index]?.state ?? null
  }

  url(): string {
    return this.entries[this.index]?.url ?? ''
  }

  urls(): string[] {
    return this.entries.map((e) => e.url)
  }

  pushState(data: unknown, _unused: string, url?: string | null): void {
    this.entries.splice(this.index + 1)
    this.entries.push({ url: url ?? this.url(), state: data })
    this.index += 1
    this.sync()
  }

  replaceState(data: unknown, _unused: string, url?: string | null): void {
    this.entries[this.index] = { url: url ?? this.url(), state: data }
    this.sync()
  }

  go(delta: number): void {
    this.goCalls.push(delta)
    setTimeout(() => this.move(delta), 0)
  }

  /** Back/Forward apăsat de OM: sincron. */
  traverse(delta: number): void {
    this.move(delta)
  }

  private move(delta: number): void {
    const next = this.index + delta
    // Ca browserul: o traversare în afara istoricului nu face nimic.
    if (next < 0 || next >= this.entries.length) return
    this.index = next
    this.sync()
    this.dispatch(new Event('popstate'))
  }

  private sync(): void {
    if (this.mirror) window.history.replaceState(null, '', this.url())
  }
}

/** Lasă să ruleze traversările cerute de cod (`go`, `setTimeout(0)` înlănțuite). */
export async function settleHistory(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await new Promise<void>((r) => setTimeout(r, 0))
  }
}
