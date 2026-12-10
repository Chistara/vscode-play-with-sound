/** The files played recently, newest first, kept in VS Code's global state. */
export interface Entry {
  file: string
  /** When it was last opened, ms since the epoch. */
  at: number
  /** Where playback got to, seconds. */
  t: number
  /** Its length, seconds; 0 when unknown. */
  duration: number
}

export interface Store {
  get<T>(key: string): T | undefined
  update(key: string, value: unknown): Thenable<void>
}

const KEY = 'playWithSound.history'
const MAX = 100

export class History {
  constructor(private readonly store: Store) {}

  list(): Entry[] {
    return this.store.get<Entry[]>(KEY) ?? []
  }

  /** Puts `file` first, keeping where it got to. */
  async opened(file: string, now = Date.now()): Promise<void> {
    const old = this.list().find((e) => e.file === file)
    const rest = this.list().filter((e) => e.file !== file)
    await this.store.update(KEY, [{ file, at: now, t: old?.t ?? 0, duration: old?.duration ?? 0 }, ...rest].slice(0, MAX))
  }

  /** Records how far `file` got, without reordering. */
  async played(file: string, t: number, duration: number): Promise<void> {
    const list = this.list()
    const e = list.find((x) => x.file === file)
    if (!e) return
    e.t = t
    e.duration = duration
    await this.store.update(KEY, list)
  }

  async remove(file: string): Promise<void> {
    await this.store.update(KEY, this.list().filter((e) => e.file !== file))
  }

  async clear(): Promise<void> {
    await this.store.update(KEY, [])
  }
}
