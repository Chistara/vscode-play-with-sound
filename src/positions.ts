/**
 * Remembers where each file was left, so reopening it resumes there. Keys include the file's
 * size and modification time: a re-rendered film starts from the beginning.
 */
export interface Store {
  get<T>(key: string): T | undefined
  update(key: string, value: unknown): Thenable<void> | Promise<void>
}

const KEY = 'playWithSound.positions'
const MAX_ENTRIES = 200
/** Positions this close to the start or the end are not worth resuming. */
const EDGE_SECONDS = 5

type Entry = { t: number; at: number }

export class Positions {
  constructor(private readonly store: Store) {}

  private all(): Record<string, Entry> {
    return { ...(this.store.get<Record<string, Entry>>(KEY) ?? {}) }
  }

  /** Where to resume `key`, or undefined to start at the beginning. */
  get(key: string, duration?: number): number | undefined {
    const e = this.all()[key]
    if (!e || e.t < EDGE_SECONDS) return undefined
    if (duration && e.t > duration - EDGE_SECONDS) return undefined
    return e.t
  }

  async set(key: string, t: number, duration?: number, now = Date.now()): Promise<void> {
    const all = this.all()
    if (t < EDGE_SECONDS || (duration && t > duration - EDGE_SECONDS)) delete all[key]
    else all[key] = { t: Math.round(t * 10) / 10, at: now }
    const keys = Object.keys(all)
    if (keys.length > MAX_ENTRIES) {
      keys.sort((a, b) => all[a].at - all[b].at)
      for (const k of keys.slice(0, keys.length - MAX_ENTRIES)) delete all[k]
    }
    await this.store.update(KEY, all)
  }
}
