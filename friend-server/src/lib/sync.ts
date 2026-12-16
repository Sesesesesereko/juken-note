import { exportBackup } from './data'
import type { Command } from './tools'
import type { AppState } from './types'

// サーバー（Cloudflare）との同期。端末が主で、変えたときだけ全体を送り、ふだんは「変わった？」と聞くだけ

export interface SyncConfig {
  url: string
  token: string
}
export interface ServerChange {
  id: number
  at: number
  tool: string
  summary: string
  undone: number
}
export interface SyncStatus {
  at: number | null
  error: string
  busy: boolean
  changes: ServerChange[]
}
export type ServerCommand = Command & { id: number; at: number }
interface Reply {
  ver: number
  backup: string | null
  changes: ServerChange[]
  /** 通知の公開鍵（VAPID） */
  push?: string | null
  cmd?: number
  commands?: ServerCommand[]
}

const KEY = 'juken-sync'
const VER = 'juken-sync-ver'
const DIRTY = 'juken-sync-dirty'
/** この端末が最後に受け取った命令の番号 */
const CMD = 'juken-sync-cmd'
/** 最後に合わせた時刻（再起動しても残す） */
const LAST = 'juken-sync-at'
/** 同期を使わないと決めた端末（今日画面に注意を出さない） */
export const NO_SYNC = 'juken-sync-none'

export const lastSyncAt = () => {
  const n = Number(localStorage.getItem(LAST))
  return n > 0 ? n : null
}

/** 今日画面に出す同期の状態。null なら何も出さない */
export function syncNotice(v: { on: boolean; hidden: boolean; at: number | null; error: string }, now: number): { kind: 'off' | 'error' | 'old' | 'ok'; text: string } | null {
  if (!v.on) return v.hidden ? null : { kind: 'off', text: 'この端末はサーバーと同期していません。ほかの端末と記録がそろいません。' }
  if (v.error) return { kind: 'error', text: `同期できていません：${v.error}` }
  if (v.at == null || now - v.at > 24 * 3600_000) return { kind: 'old', text: '1日以上サーバーと合わせていません。ネットにつながっているか確かめてください。' }
  const t = new Date(v.at + 9 * 3600_000)
  return { kind: 'ok', text: `同期 ${t.getUTCHours()}:${String(t.getUTCMinutes()).padStart(2, '0')}` }
}

export function loadSync(): SyncConfig | null {
  try {
    const c = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    return c?.url && c?.token ? c : null
  } catch {
    return null
  }
}
/** 設定を変えたら、次は全部を送り直す */
export function saveSync(c: SyncConfig | null) {
  if (c) localStorage.setItem(KEY, JSON.stringify(c))
  else localStorage.removeItem(KEY)
  localStorage.removeItem(VER)
  localStorage.removeItem(CMD)
  localStorage.setItem(DIRTY, '1')
}

export const baseUrl = (c: SyncConfig) => c.url.trim().replace(/\/+$/, '')

/** 模試の成績と、この端末だけの控えは送らない */
export const forServer = (s: AppState) => exportBackup({ ...s, mocks: [], AI控え: null, 最終バックアップ: null })

export async function post(c: SyncConfig, path: string, body: unknown): Promise<Reply> {
  let res: Response
  try {
    res = await fetch(baseUrl(c) + path, { method: 'POST', headers: { Authorization: `Bearer ${c.token.trim()}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  } catch {
    throw new Error('サーバーにつながりませんでした。ネットの接続とURLを確認してください')
  }
  const j = await res.json().catch(() => null)
  if (res.status === 401) throw new Error('合言葉が違います。「データ」画面で入れ直してください')
  if (!res.ok || !j) throw new Error(j?.error ?? `サーバーに断られました（${res.status}）`)
  return j as Reply
}

export class Syncer {
  private edits = 0
  private busy = false
  private again = false
  private timer: ReturnType<typeof setTimeout> | undefined
  constructor(
    private get: () => AppState,
    private apply: (backup: string) => void,
    private report: (s: Partial<SyncStatus>) => void,
    private onCommands: (list: ServerCommand[]) => void = () => {},
  ) {}
  /** サーバーの通知の公開鍵（同期したときに受け取る） */
  pushKey: string | null = null

  /** アプリで何か変えたとき。数秒まとめてから送る */
  changed() {
    if (!loadSync()) return
    localStorage.setItem(DIRTY, '1')
    this.edits++
    this.later(3000)
  }
  later(ms: number) {
    clearTimeout(this.timer)
    this.timer = setTimeout(() => void this.run().catch(() => {}), ms)
  }

  /** 合わせる。undoId を渡すと、その Muse の変更を取り消してから合わせる */
  async run(undoId?: number): Promise<void> {
    const c = loadSync()
    if (!c) return
    if (this.busy) {
      if (undoId == null) {
        this.again = true
        return
      }
      while (this.busy) await new Promise((r) => setTimeout(r, 100))
    }
    this.busy = true
    this.report({ busy: true })
    const edits = this.edits
    const dirty = localStorage.getItem(DIRTY) === '1'
    const ver = Number(localStorage.getItem(VER) ?? -1)
    const cmd = Number(localStorage.getItem(CMD) ?? -1)
    try {
      const r = undoId != null
        ? await post(c, '/api/undo', { id: undoId })
        : await post(c, '/api/sync', dirty ? { backup: forServer(this.get()), ver, cmd } : { ver, cmd })
      if (undoId == null && dirty && this.edits === edits) localStorage.removeItem(DIRTY)
      if (r.backup) this.apply(r.backup)
      localStorage.setItem(VER, String(r.ver))
      if (r.push !== undefined) this.pushKey = r.push
      if (typeof r.cmd === 'number') localStorage.setItem(CMD, String(r.cmd))
      if (r.commands?.length) this.onCommands(r.commands)
      const at = Date.now()
      localStorage.setItem(LAST, String(at))
      this.report({ at, error: '', busy: false, changes: r.changes })
    } catch (e) {
      this.report({ error: (e as Error).message, busy: false })
      if (undoId != null) throw e
    } finally {
      this.busy = false
      if (this.again || (undoId != null && localStorage.getItem(DIRTY) === '1')) {
        this.again = false
        this.later(300)
      }
    }
  }
}
