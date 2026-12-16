import type { AppState, MuseMessage } from './types'

// アプリから Museへ送るメッセージ。Muse は定期的に get_pending_messages で取りに来て、reply_to_message で返事を書く。
// 保存は AppState.messages（同期で端末とサーバーに行き渡る。送れるのは同期の合言葉を持つ本人だけ）

export const MSG_MAX = 2000
/** 続けて送れる間隔（ミリ秒）と、返事待ちにしておける数 */
export const MSG_GAP = 10_000
export const MSG_PENDING_MAX = 5

export const pending = (s: AppState) => (s.messages ?? []).filter((m) => m.返事 == null).sort((a, b) => a.送信at - b.送信at)

export function sendMessage(s: AppState, body: string, now: number, id: string, task_id: string | null = null, 文脈 = ''): AppState {
  const 本文 = body.trim()
  if (!本文) throw new Error('送る文を書いてください')
  if (本文.length > MSG_MAX) throw new Error(`${MSG_MAX}文字までにしてください`)
  const list = s.messages ?? []
  const last = Math.max(-Infinity, ...list.map((m) => m.送信at))
  if (now - last < MSG_GAP) throw new Error('少し待ってから送ってください')
  if (pending(s).length >= MSG_PENDING_MAX) throw new Error(`返事待ちが${MSG_PENDING_MAX}件あります。返事を待ってから送ってください`)
  const m: MuseMessage = { id, 本文, 送信at: now, 返事: null, 返事at: null, task_id, ...(文脈 ? { 文脈: 文脈.slice(0, 2000) } : {}), at: now }
  return { ...s, messages: [...list, m] }
}

/** 端末どうしで合わせるとき：返事のある方を残す。どちらも同じなら新しい方 */
const rank = (m: MuseMessage) => (m.返事 == null ? 0 : m.途中 ? 1 : 2)
export const mergeMessage = (a: MuseMessage, b: MuseMessage) => (rank(a) !== rank(b) ? (rank(a) > rank(b) ? a : b) : b.at >= a.at ? b : a)
