import { checkProposal, type Change } from './ai'
import { addDays, diffDays, weekday } from './date'
import { examDate, hoursOf, overdue, rawTask, tasksOn } from './plan'
import { lastRecordDate, normalizeSubject, statusOf } from './redo'
import { elapsedMin, runningTask, startTimer, stopTimer } from './timer'
import { draftReview, kindKey } from './review'
import { dayMedals, REWARD_START, wallet } from './rewards'
import { pending } from './messages'
import type { MuseMessage, PlanProposal, AppState, Kubun, PlanDay, PosRecord, Priority, RedoItem, Result, Task, TaskKind } from './types'

// Muse（MCP）から呼ぶツール。状態を受け取り、結果と新しい状態を返すだけの関数にしておく（サーバーにもテストにも使える）

export class ToolError extends Error {}

/** 取り消しに使う控え */
export interface Undo {
  tasks: Task[]
  added: string[]
  records: { id: string; rid: string }[]
  /** 学力POS：前の記録（無かったら null） */
  pos?: { id: string; before: PosRecord | null; at?: number }
  /** 足した予定外の勉強 */
  extras?: string[]
  /** 変える前の日（上限時間・予定のメモ） */
  days?: PlanDay[]
  /** 変える前の解き直し */
  items?: RedoItem[]
  /** 足した解き直し */
  addedItems?: string[]
  /** 返事を書く前のメッセージ */
  messages?: MuseMessage[]
}
/** 開いているアプリに届ける命令 */
export const COMMANDS = ['start_timer', 'stop_timer', 'open_task', 'open_redo', 'notify'] as const
export type CommandType = (typeof COMMANDS)[number]
export interface Command {
  type: CommandType
  /** タスクの長い id（start_timer・open_task） */
  task?: string
  date?: string
  /** 解き直しの id（open_redo） */
  item?: string
  /** 通知と画面に出す文 */
  text: string
}
export interface ToolOutput {
  result: unknown
  state?: AppState
  change?: { summary: string; undo: Undo }
  command?: Command
}

/** タスクの長い id を、Muse が扱いやすい短い id にする（同じ id からはいつも同じ値） */
export function shortId(id: string): string {
  let h = 0x811c9dc5
  for (const c of id) h = Math.imul(h ^ c.codePointAt(0)!, 0x01000193) >>> 0
  return 't' + h.toString(36).padStart(7, '0')
}

const MUSE_WINDOW = 400
const DATE = /^\d{4}-\d{2}-\d{2}$/
const date = (v: unknown, name: string) => {
  if (typeof v !== 'string' || !DATE.test(v)) throw new ToolError(`${name} は YYYY-MM-DD の形で渡してください`)
  return v
}
const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
const minutes = (v: unknown) => {
  if (v == null || v === '') return null
  const n = Number(v)
  if (!Number.isFinite(n) || n < 0 || n > 1440) throw new ToolError('minutes は 0〜1440 の分で渡してください')
  return Math.round(n)
}
/** ご褒美の記録に使える日（始めた日から今日まで） */
const rewardDay = (v: unknown, today: string) => {
  const d = v == null || v === "" ? today : date(v, "date")
  if (d > today) throw new ToolError("未来の日は記録できません")
  if (d < REWARD_START) throw new ToolError(`${REWARD_START} より前の日は記録できません`)
  return d
}
/** 0以上の整数。空なら null */
const count = (v: unknown, name: string, max: number) => {
  if (v == null || v === "") return null
  const n = Number(v)
  if (!Number.isInteger(n) || n < 0 || n > max) throw new ToolError(`${name} は 0〜${max} の整数で渡してください`)
  return n
}
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`

function findTask(s: AppState, id: unknown): Task {
  const want = text(id)
  const t = s.tasks.find((x) => !x.削除 && (shortId(x.id) === want || x.id === want))
  if (!t) throw new ToolError(`task_id「${want}」のタスクが見つかりません。get_today か get_week で task_id を確かめてください`)
  return t
}

function dayView(s: AppState, d: string, now: number) {
  const day = s.days.find((x) => x.date === d)
  if (!day) throw new ToolError(`${d} は計画にない日です（計画は ${s.days[0]?.date ?? '—'} 〜 ${s.days.at(-1)?.date ?? '—'}）`)
  const list = tasksOn(s.tasks, d)
  return {
    date: d, 曜日: weekday(d), 区分: day.区分, 動かさない日: day.動かさない, 上限h: day.上限h, 予定h合計: hoursOf(list), 予定のメモ: day.予定,
    タスク: list.map((t) => ({ task_id: shortId(t.id), 欄: t.種類, 内容: rawTask(t), 時間h: t.時間h, できた: t.できた, 実際の分: t.実際の分, ...(t.正答率 != null ? { 正答率: t.正答率 } : {}), ...(t.タイマー != null ? { タイマー: `動いている（${elapsedMin(t, now)}分経過）` } : {}) })),
  }
}

/** アプリ内AIと同じ検査を通して、計画を変える */
function viaCheck(s: AppState, changes: Change[], today: string, now: number) {
  const c = checkProposal(s, { 説明: '', 変更: changes, 解き直しの更新: [] }, today, now, MUSE_WINDOW)
  if (c.errors.length) throw new ToolError(c.errors.join('／'))
  return { state: { ...s, tasks: c.tasks }, undo: { tasks: c.backup.tasks, added: c.backup.added, records: [] } }
}

const accuracy = (v: unknown) => {
  if (v == null || v === '') return null
  const n = Number(v)
  if (!Number.isFinite(n) || n < 0 || n > 100) throw new ToolError('accuracy は 0〜100 の数（%）で渡してください')
  return Math.round(n)
}

const RESULTS: Record<string, Result> = { '○': '○', '〇': '○', o: '○', O: '○', '◯': '○', '△': '△', '×': '×', x: '×', X: '×', '✕': '×', '✗': '×' }
const KINDS: TaskKind[] = ['予定', '共テ', '二次']

type Args = Record<string, unknown>
const READ: Record<string, (s: AppState, a: Args, today: string, now: number) => unknown> = {
  get_today: (s, a, today, now) => {
    const d = a.date == null ? today : date(a.date, "date")
    return { ...dayView(s, d, now), 学力POS: (s.pos ?? []).some((p) => p.日付 === d && !p.削除) ? "記録済み" : "まだ", その日のメダル: dayMedals(s, d).total, 使えるメダル: wallet(s, today).medals }
  },
  get_week: (s, a, today, now) => {
    const start = a.start_date == null ? today : date(a.start_date, 'start_date')
    return Array.from({ length: 7 }, (_, n) => addDays(start, n)).filter((d) => s.days.some((x) => x.date === d)).map((d) => dayView(s, d, now))
  },
  list_redo: (s, a) => {
    const subject = normalizeSubject(text(a.subject))
    const status = text(a.status) || '未完了'
    const limit = Math.min(100, Math.max(1, Number(a.limit) || 30))
    const hit = s.items.filter((i) => {
      if (i.削除) return false
      if (subject && !i.科目.includes(subject)) return false
      if (a.priority && i.優先度 !== text(a.priority).toUpperCase()) return false
      if (a.kubun && i.区分 !== text(a.kubun)) return false
      const st = statusOf(i)
      return status === 'すべて' || (status === '未完了' ? st !== 'できた' : st === status)
    })
    return {
      件数: hit.length,
      表示: Math.min(limit, hit.length),
      items: hit.slice(0, limit).map((i) => {
        const last = i.記録.filter((r) => r.日付 === lastRecordDate(i)).at(-1)
        return { redo_id: i.id, 区分: i.区分, 科目: i.科目, 出典: i.出典, 問題: `${i.大問} ${i.設問}`.trim(), 分野: i.分野, 型: i.型, 優先度: i.優先度, 状態: statusOf(i), 次にやること: i.次にやること, 最後の記録: last ? `${last.日付} ${last.結果}` : null }
      }),
    }
  },
  get_scores: (s, a, today) => {
    const n = a.days == null ? 30 : Math.min(120, Math.max(1, Math.round(Number(a.days)) || 30))
    const from = addDays(today, 1 - n)
    const rows = [
      ...s.tasks.filter((t) => !t.削除 && t.正答率 != null && t.日 >= from && t.日 <= today).map((t) => ({ 日付: t.日, 内容: rawTask(t), 正答率: t.正答率!, 種類: kindKey(t.文), 順: 0 })),
      ...(s.reviews ?? []).filter((r) => r.id >= from && r.id <= today).flatMap((r) => r.点数.map((x) => ({ 日付: r.id, 内容: `${x.科目} ${x.セット}（振り返り）`, 正答率: x.率, 種類: `${x.科目} ${x.セット}`.trim(), 順: 1 }))),
    ].sort((x, y) => y.日付.localeCompare(x.日付) || x.順 - y.順)
    const kinds = new Map<string, number[]>()
    for (const r of rows) kinds.set(r.種類, [...(kinds.get(r.種類) ?? []), r.正答率])
    return {
      期間: `${from} 〜 ${today}`,
      記録: rows.map(({ 日付, 内容, 正答率 }) => ({ 日付, 内容, 正答率 })),
      種類ごと: [...kinds].map(([種類, v]) => ({ 種類, 平均: Math.round(v.reduce((x, y) => x + y, 0) / v.length), 回数: v.length, 最新: v[0] })).sort((x, y) => x.平均 - y.平均),
      目安: '60%未満：その単元の解き直しを数日以内に足し、まちがえた問題は add_redo で解き直しリストへ。60〜85%：そのまま。85%以上：同じ単元の次の演習を軽くして、平均の低い種類に時間を回す。変える前に本人に案を見せて了解をもらう。',
    }
  },
  get_pending_messages: (s, a) => {
    const limit = Math.min(50, Math.max(1, Math.round(Number(a.limit)) || 10))
    const list = pending(s)
    const jst = (ms: number) => new Date(ms + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ')
    return { 件数: list.length, messages: list.slice(0, limit).map((m) => ({ message_id: m.id, body: m.本文, created_at: jst(m.送信at), ...(m.task_id ? { task_id: m.task_id } : {}), ...(m.文脈 ? { context: m.文脈 } : {}) })) }
  },
  get_progress: (s, _a, today) => {
    const left = (k: '共テ' | '二次') => {
      const d = examDate(s.days, k)
      return d ? { 日付: d, 残り日数: diffDays(today, d) } : null
    }
    const redo: Record<string, { 優先度Aの残り: number; 未完了: number; できた: number }> = {}
    for (const i of s.items) {
      if (i.削除) continue
      const r = (redo[`${i.区分} ${i.科目}`] ??= { 優先度Aの残り: 0, 未完了: 0, できた: 0 })
      if (statusOf(i) === 'できた') r.できた++
      else {
        r.未完了++
        if (i.優先度 === 'A') r.優先度Aの残り++
      }
    }
    const week = Array.from({ length: 7 }, (_, n) => addDays(today, n - 6)).map((d) => {
      const list = tasksOn(s.tasks, d)
      const redoMin = s.items.reduce((m, i) => m + i.記録.filter((r) => r.日付 === d).reduce((x, r) => x + (r.時間分 ?? 0), 0), 0)
      return { date: d, タスク数: list.length, 完了: list.filter((t) => t.できた).length, 勉強した分: list.reduce((m, t) => m + (t.実際の分 ?? 0), 0) + redoMin }
    })
    return { 今日: today, 共通テスト: left('共テ'), 二次: left('二次'), 前の日から残っているタスク: overdue(s.tasks, s.days, today).length, 解き直し: redo, 直近7日: week }
  },
}

const WRITE: Record<string, (s: AppState, a: Args, today: string, now: number) => ToolOutput> = {
  record_pos: (s, a, today, now) => {
    const d = rewardDay(a.date, today)
    const [学習分, 受講コマ, 高速マスター] = [count(a.study_minutes, "study_minutes", 1440), count(a.lectures, "lectures", 99999), count(a.kosoku, "kosoku", 99999)]
    if (学習分 == null && 受講コマ == null && 高速マスター == null) throw new ToolError("study_minutes・lectures・kosoku のどれかを渡してください")
    const before = (s.pos ?? []).find((p) => p.id === d) ?? null
    // 送られなかった項目は、同じ日の前の記録を残す
    const old = before && !before.削除 ? before : null
    const rec: PosRecord = { id: d, 日付: d, 学習分: 学習分 ?? old?.学習分 ?? null, 受講コマ: 受講コマ ?? old?.受講コマ ?? null, 高速マスター: 高速マスター ?? old?.高速マスター ?? null, at: now }
    const pos = [...(s.pos ?? []).filter((p) => p.id !== d), rec]
    const next = { ...s, pos }
    return {
      result: { 日付: d, 学習分: rec.学習分, 受講コマ: rec.受講コマ, 高速マスター: rec.高速マスター, その日のメダル: dayMedals(next, d).total },
      state: next,
      change: { summary: `${md(d)}の学力POSを記録（${[学習分 != null ? `学習${学習分}分` : "", 受講コマ != null ? `受講${受講コマ}コマ` : "", 高速マスター != null ? `高速マスター${高速マスター}` : ""].filter(Boolean).join("・")}）`, undo: { tasks: [], added: [], records: [], pos: { id: d, before, at: now } } },
    }
  },
  record_extra: (s, a, today, now) => {
    const d = rewardDay(a.date, today)
    const 科目 = text(a.subject).slice(0, 30)
    const 内容 = text(a.content).slice(0, 100)
    const 分 = Number(a.minutes)
    if (!科目) throw new ToolError("subject（科目）を渡してください")
    if (!Number.isInteger(分) || 分 < 1 || 分 > 600) throw new ToolError("minutes は 1〜600 の整数（分）で渡してください")
    const extras = s.extras ?? []
    const id = `e${now.toString(36)}${extras.length.toString(36)}`
    const next = { ...s, extras: [...extras, { id, 日付: d, 科目, 内容, 分, at: now, 削除: false }] }
    const total = next.extras.filter((e) => e.日付 === d && !e.削除).reduce((x, e) => x + e.分, 0)
    return {
      result: { 日付: d, 科目, 内容, 分, その日の予定外の合計分: total, その日のメダル: dayMedals(next, d).total },
      state: next,
      change: { summary: `${md(d)}に予定外の勉強「${科目}${内容 ? ` ${内容}` : ""}」${分}分を記録`, undo: { tasks: [], added: [], records: [], extras: [id] } },
    }
  },
  complete_task: (s, a, _today, now) => {
    const t = findTask(s, a.task_id)
    if (a.date != null && date(a.date, 'date') !== t.日) throw new ToolError(`そのタスクは ${t.日} の予定です。date を確かめてください`)
    const m = minutes(a.minutes)
    const acc = accuracy(a.accuracy)
    const next = { ...t, できた: true, 実際の分: m ?? t.実際の分, ...(acc != null ? { 正答率: acc } : {}), at: now }
    return {
      result: { 完了: rawTask(t), date: t.日, 実際の分: next.実際の分, ...(acc != null ? { 正答率: acc } : {}) },
      state: { ...s, tasks: s.tasks.map((x) => (x.id === t.id ? next : x)) },
      change: { summary: `${md(t.日)}「${t.文}」を完了${m != null ? `（${m}分）` : ''}`, undo: { tasks: [t], added: [], records: [] } },
    }
  },
  record_review: (s, a, today, now) => {
    const d = a.date == null ? today : date(a.date, 'date')
    const 体調 = a.condition == null ? null : Number(a.condition)
    if (体調 != null && ![1, 2, 3].includes(体調)) throw new ToolError('condition は 1（悪い）・2（ふつう）・3（よい）で渡してください')
    const h = a.tomorrow_hours == null ? null : Number(a.tomorrow_hours)
    if (h != null && (!Number.isFinite(h) || h < 0 || h > 24)) throw new ToolError('tomorrow_hours は 0〜24 の数で渡してください')
    const raw = Array.isArray(a.scores) ? (a.scores as Args[]) : []
    const 点数 = raw.map((x, i) => {
      const 率 = accuracy(x.accuracy)
      if (率 == null || !text(x.subject)) throw new ToolError('scores は { subject, set, accuracy(0〜100) } の並びで渡してください')
      return { id: `m${now.toString(36)}${i}`, 科目: text(x.subject).slice(0, 30), セット: text(x.set).slice(0, 60), 率, 単元: null }
    })
    const before = s.reviews?.find((r) => r.id === d) ?? null
    // 下書きのタスク欄は「送る」を付けない（タスクは Muse が個別の道具で動かしている）
    const draft = draftReview(s, d)
    const review = { ...draft, タスク: draft.タスク.map((t) => ({ ...t, 送る: false })), 点数: [...draft.点数, ...点数], 体調: (体調 as 1 | 2 | 3 | null) ?? draft.体調, 明日h: h ?? draft.明日h, at: Math.max(now, (before?.at ?? 0) + 1) }
    // 明日の上限は変えない（変えるときは propose_plan の limits で案を出す）
    return {
      result: { 日付: d, 体調: review.体調, 明日使える時間h: h, 点数: 点数.map((x) => `${x.科目} ${x.セット} ${x.率}%`) },
      state: { ...s, reviews: [...(s.reviews ?? []).filter((r) => r.id !== d), review] },
      change: { summary: `${md(d)}の振り返りを記録${h != null ? `（明日 ${h}h）` : ''}`, undo: { tasks: [], added: [], records: [] } },
    }
  },
  reply_to_message: (s, a, _today, now) => {
    const id = text(a.message_id)
    const m = (s.messages ?? []).find((x) => x.id === id)
    if (!m) throw new ToolError(`message_id「${id}」のメッセージが見つかりません。get_pending_messages で確かめてください`)
    if (m.返事 != null && !m.途中) throw new ToolError('このメッセージにはもう返事があります（上書きしません）')
    const partial = a.partial === true
    const reply = text(a.reply)
    if (!reply) throw new ToolError('reply（返事の文）を渡してください')
    if (reply.length > 4000) throw new ToolError('reply は4000文字までにしてください')
    const next = { ...m, 返事: reply, 返事at: now, 途中: partial, at: Math.max(now, m.at + 1) }
    return {
      result: { message_id: id, 返事を保存: true, 途中: partial },
      state: { ...s, messages: (s.messages ?? []).map((x) => (x.id === id ? next : x)) },
      change: { summary: `アプリからのメッセージ「${m.本文.slice(0, 20)}」に返事`, undo: { tasks: [], added: [], records: [], messages: [m] } },
    }
  },
  record_accuracy: (s, a, _today, now) => {
    const t = findTask(s, a.task_id)
    if (!t.できた) throw new ToolError(`「${t.文}」はまだ完了していません。complete_task に accuracy を付けて完了にしてください`)
    const acc = accuracy(a.accuracy)
    if (acc == null) throw new ToolError('accuracy（0〜100）を渡してください')
    return {
      result: { タスク: rawTask(t), date: t.日, 正答率: acc },
      state: { ...s, tasks: s.tasks.map((x) => (x.id === t.id ? { ...t, 正答率: acc, at: now } : x)) },
      change: { summary: `${md(t.日)}「${t.文}」の正答率を${acc}%に`, undo: { tasks: [t], added: [], records: [] } },
    }
  },
  move_task: (s, a, today, now) => {
    const t = findTask(s, a.task_id)
    const to = date(a.to_date, 'to_date')
    if (a.from_date != null && date(a.from_date, 'from_date') !== t.日) throw new ToolError(`そのタスクは今 ${t.日} にあります。from_date を確かめてください`)
    const r = viaCheck(s, [{ date: t.日, 欄: t.種類, 操作: '移動', 対象: rawTask(t), 新しい内容: '', 移動先: to }], today, now)
    return { result: { 移動: rawTask(t), from: t.日, to, 移動先の予定h合計: hoursOf(tasksOn(r.state.tasks, to)) }, state: r.state, change: { summary: `「${t.文}」を${md(t.日)}から${md(to)}へ移動`, undo: r.undo } }
  },
  add_task: (s, a, today, now) => {
    const d = date(a.date, 'date')
    const section = text(a.section) as TaskKind
    if (!KINDS.includes(section)) throw new ToolError('section は 予定・共テ・二次 のどれかにしてください')
    const body = text(a.text).replace(/（[\d.]+h）$/, '')
    const hours = Number(a.hours)
    if (!body) throw new ToolError('text が空です')
    if (!Number.isFinite(hours) || hours <= 0 || hours > 13) throw new ToolError('hours は 0 より大きい時間（例 1.5）で渡してください')
    const content = `${body}（${Math.round(hours * 100) / 100}h）`
    const r = viaCheck(s, [{ date: d, 欄: section, 操作: '追加', 対象: '', 新しい内容: content, 移動先: '' }], today, now)
    const added = r.state.tasks.find((t) => t.id === r.undo.added[0])!
    return { result: { 追加: content, date: d, task_id: shortId(added.id), その日の予定h合計: hoursOf(tasksOn(r.state.tasks, d)) }, state: r.state, change: { summary: `${md(d)}に「${content}」を追加`, undo: r.undo } }
  },
  delete_task: (s, a, today, now) => {
    const t = findTask(s, a.task_id)
    const r = viaCheck(s, [{ date: t.日, 欄: t.種類, 操作: '削除', 対象: rawTask(t), 新しい内容: '', 移動先: '' }], today, now)
    return { result: { 削除: rawTask(t), date: t.日, その日の予定h合計: hoursOf(tasksOn(r.state.tasks, t.日)) }, state: r.state, change: { summary: `${md(t.日)}「${t.文}」を削除`, undo: r.undo } }
  },
  edit_task: (s, a, today, now) => {
    const t = findTask(s, a.task_id)
    const body = text(a.text).replace(/（[\d.]+h）$/, '')
    const has = a.hours != null && a.hours !== ''
    if (!body && !has) throw new ToolError('text か hours のどちらかを渡してください')
    const hours = has ? Number(a.hours) : t.時間h
    if (hours == null || !Number.isFinite(hours) || hours <= 0 || hours > 13) throw new ToolError('hours は 0 より大きい時間（例 1.5）で渡してください')
    const content = `${body || t.文}（${Math.round(hours * 100) / 100}h）`
    const r = viaCheck(s, [{ date: t.日, 欄: t.種類, 操作: '置換', 対象: rawTask(t), 新しい内容: content, 移動先: '' }], today, now)
    return { result: { 前: rawTask(t), 後: content, date: t.日, その日の予定h合計: hoursOf(tasksOn(r.state.tasks, t.日)) }, state: r.state, change: { summary: `${md(t.日)}「${rawTask(t)}」を「${content}」に書き換え`, undo: r.undo } }
  },
  uncomplete_task: (s, a, _today, now) => {
    const t = findTask(s, a.task_id)
    if (!t.できた) throw new ToolError(`「${t.文}」はまだ完了していません`)
    return {
      result: { 未完了に戻した: rawTask(t), date: t.日 },
      state: { ...s, tasks: s.tasks.map((x) => (x.id === t.id ? { ...t, できた: false, at: now } : x)) },
      change: { summary: `${md(t.日)}「${t.文}」を未完了に戻した`, undo: { tasks: [t], added: [], records: [] } },
    }
  },
  apply_plan: (s, a, today, now) => applyPlan(s, a, today, now),
  propose_plan: (s, a, today, now) => {
    const 変更 = { changes: Array.isArray(a.changes) ? (a.changes as unknown[]) : [], limits: Array.isArray(a.limits) ? (a.limits as Args[]).map((x) => ({ date: text(x?.date), hours: Number(x?.hours) })) : [] }
    if (!変更.changes.length && !変更.limits.length) throw new ToolError('changes か limits に変更を1つ以上入れてください')
    const 題 = text(a.title).slice(0, 60) || '計画の案'
    const 内容 = preview(s, 題, 変更, today, now).lines
    const p: PlanProposal = { id: `P${now.toString(36)}${(s.proposals ?? []).length.toString(36)}`, 題, 変更, 内容, 状態: '待ち', message_id: text(a.message_id) || null, at: now }
    return {
      result: { proposal_id: p.id, 状態: '待ち（本人がアプリで「反映する」を押すと計画が変わる）', 内容 },
      state: { ...s, proposals: [...(s.proposals ?? []), p] },
      change: { summary: `計画の案「${題}」を出した（${内容.length}件・まだ反映していない）`, undo: { tasks: [], added: [], records: [] } },
    }
  },
  set_day: (s, a, _today, now) => {
    const d = date(a.date, 'date')
    const day = s.days.find((x) => x.date === d)
    if (!day) throw new ToolError(`${d} は計画にない日です`)
    const hasLimit = a.limit_hours != null && a.limit_hours !== ''
    const notes = Array.isArray(a.notes) ? a.notes.map(text).filter(Boolean) : typeof a.notes === 'string' ? a.notes.split(/\n/).map((x) => x.trim()).filter(Boolean) : null
    if (!hasLimit && notes == null) throw new ToolError('limit_hours か notes を渡してください')
    const limit = hasLimit ? Number(a.limit_hours) : day.上限h
    if (!Number.isFinite(limit) || limit < 0 || limit > 24) throw new ToolError('limit_hours は 0〜24 の時間で渡してください')
    const next: PlanDay = { ...day, 上限h: Math.round(limit * 100) / 100, 予定: notes ?? day.予定, at: now }
    const what = [hasLimit ? `上限を${day.上限h}h→${next.上限h}h` : '', notes != null ? '予定のメモを書き換え' : ''].filter(Boolean).join('・')
    return {
      result: { date: d, 上限h: next.上限h, 予定のメモ: next.予定, 予定h合計: hoursOf(tasksOn(s.tasks, d)) },
      state: { ...s, days: s.days.map((x) => (x.date === d ? next : x)) },
      change: { summary: `${md(d)}の${what}`, undo: { tasks: [], added: [], records: [], days: [day] } },
    }
  },
  add_redo: (s, a, _today, now) => {
    const 科目 = normalizeSubject(text(a.subject)).slice(0, 30)
    if (!科目) throw new ToolError('subject（科目）を渡してください')
    const 区分 = (text(a.kubun) || '共テ') as Kubun
    if (!['共テ', '二次', '私大'].includes(区分)) throw new ToolError('kubun は 共テ・二次・私大 のどれかにしてください')
    const 優先度 = (text(a.priority).toUpperCase() || 'B') as Priority
    if (!['A', 'B', 'C'].includes(優先度)) throw new ToolError('priority は A・B・C のどれかにしてください')
    const id = `N${now.toString(36)}${s.items.length.toString(36)}`
    const item: RedoItem = {
      id, 区分, 科目, 出典: text(a.source).slice(0, 60), 大問: text(a.question).slice(0, 60), 設問: '', 分野: text(a.field).slice(0, 40), 型: text(a.type).slice(0, 40), 得点: null, 満点: null,
      失点の原因: text(a.reason).slice(0, 200), 次にやること: text(a.next).slice(0, 200), 優先度, 初期状態: '未着手', 記録: [], 消した記録: [], 手動: null,
      順: s.items.reduce((m, i) => Math.max(m, i.順), -1) + 1, 自分で追加: true, 編集at: now, 削除: false,
    }
    return {
      result: { redo_id: id, 区分, 科目, 問題: [item.出典, item.大問].filter(Boolean).join(' '), 優先度 },
      state: { ...s, items: [...s.items, item] },
      change: { summary: `解き直しに ${科目}「${[item.出典, item.大問].filter(Boolean).join(' ') || item.分野}」を追加`, undo: { tasks: [], added: [], records: [], addedItems: [id] } },
    }
  },
  update_redo: (s, a, _today, now) => {
    const want = text(a.redo_id).toUpperCase()
    const item = s.items.find((i) => !i.削除 && i.id.toUpperCase() === want)
    if (!item) throw new ToolError(`redo_id「${text(a.redo_id)}」の問題が見つかりません。list_redo で確かめてください`)
    const patch: Partial<RedoItem> = {}
    if (a.priority != null && a.priority !== '') {
      const p = text(a.priority).toUpperCase() as Priority
      if (!['A', 'B', 'C'].includes(p)) throw new ToolError('priority は A・B・C のどれかにしてください')
      patch.優先度 = p
    }
    if (typeof a.next === 'string') patch.次にやること = text(a.next).slice(0, 200)
    if (typeof a.reason === 'string') patch.失点の原因 = text(a.reason).slice(0, 200)
    if (typeof a.field === 'string') patch.分野 = text(a.field).slice(0, 40)
    if (a.delete === true) patch.削除 = true
    if (!Object.keys(patch).length) throw new ToolError('何を変えるか（priority・next・reason・field・delete）を渡してください')
    const next = { ...item, ...patch, 編集at: now }
    const name = [item.科目, item.出典, item.大問, item.設問].filter(Boolean).join(' ')
    return {
      result: { redo_id: item.id, 問題: name, 優先度: next.優先度, 次にやること: next.次にやること, 削除: next.削除 },
      state: { ...s, items: s.items.map((i) => (i.id === item.id ? next : i)) },
      change: { summary: patch.削除 ? `解き直し ${item.id}（${name}）を削除` : `解き直し ${item.id}（${name}）を書き換え`, undo: { tasks: [], added: [], records: [], items: [item] } },
    }
  },
  log_redo: (s, a, today, now) => {
    const want = text(a.redo_id).toUpperCase()
    const item = s.items.find((i) => !i.削除 && i.id.toUpperCase() === want)
    if (!item) throw new ToolError(`redo_id「${text(a.redo_id)}」の問題が見つかりません。list_redo で確かめてください`)
    const 結果 = RESULTS[text(a.result)]
    if (!結果) throw new ToolError('result は ○・△・× のどれかにしてください')
    const rec = { rid: `muse-${now}`, 日付: today, 結果, 時間分: minutes(a.minutes), メモ: text(a.memo), at: now }
    const next = { ...item, 記録: [...item.記録, rec] }
    return {
      result: { redo_id: item.id, 科目: item.科目, 問題: `${item.出典} ${item.大問} ${item.設問}`.trim(), 結果, 状態: statusOf(next) },
      state: { ...s, items: s.items.map((i) => (i.id === item.id ? next : i)) },
      change: { summary: `解き直し ${item.id}（${[item.科目, item.大問, item.設問].filter(Boolean).join(" ")}）に${結果}`, undo: { tasks: [], added: [], records: [{ id: item.id, rid: rec.rid }] } },
    }
  },
}

const OP_ORDER = { delete: 0, edit: 1, move: 2, add: 3 } as const
type Op = keyof typeof OP_ORDER

/** いくつもの変更をまとめて入れる。消す→書き換える→移す→足すの順に入れ、1つでも断られたら何も変えない */
function applyPlan(s: AppState, a: Args, today: string, now: number): ToolOutput {
  const list = Array.isArray(a.changes) ? (a.changes as Args[]) : []
  if (!list.length) throw new ToolError('changes に変更を1つ以上入れてください')
  if (list.length > 60) throw new ToolError('changes は60個までにしてください')
  const ops = list.map((c, n) => {
    const op = text(c?.op) as Op
    if (!(op in OP_ORDER)) throw new ToolError(`${n + 1}つ目：op は add・delete・edit・move のどれかにしてください`)
    return { c, n, op }
  })
  ops.sort((x, y) => OP_ORDER[x.op] - OP_ORDER[y.op] || x.n - y.n)
  let cur = s
  const before = new Map<string, Task>()
  const added: string[] = []
  const lines: string[] = []
  const step = (n: number, op: Op, f: () => ToolOutput) => {
    let o: ToolOutput
    try {
      o = f()
    } catch (e) {
      if (e instanceof ToolError) throw new ToolError(`${n + 1}つ目（${op}）：${e.message}`)
      throw e
    }
    for (const t of o.change!.undo.tasks) if (!before.has(t.id)) before.set(t.id, t)
    added.push(...o.change!.undo.added)
    lines.push(o.change!.summary)
    cur = o.state!
  }
  for (const { c, n, op } of ops.filter((x) => x.op !== 'add')) {
    if (op === 'delete') step(n, op, () => WRITE.delete_task(cur, { task_id: c.task_id }, today, now))
    else if (op === 'edit') step(n, op, () => WRITE.edit_task(cur, { task_id: c.task_id, text: c.text, hours: c.hours }, today, now))
    else step(n, op, () => WRITE.move_task(cur, { task_id: c.task_id, to_date: c.to_date }, today, now))
  }
  // 足すものは1回の検査にまとめる（同じ時刻でも id が重ならない）
  const adds = ops.filter((x) => x.op === 'add')
  if (adds.length) {
    const changes: Change[] = adds.map(({ c, n }) => {
      const d = (() => { try { return date(c.date, 'date') } catch (e) { throw new ToolError(`${n + 1}つ目（add）：${(e as Error).message}`) } })()
      const section = text(c.section) as TaskKind
      if (!KINDS.includes(section)) throw new ToolError(`${n + 1}つ目（add）：section は 予定・共テ・二次 のどれかにしてください`)
      const body = text(c.text).replace(/（[\d.]+h）$/, '')
      const hours = Number(c.hours)
      if (!body || !Number.isFinite(hours) || hours <= 0 || hours > 13) throw new ToolError(`${n + 1}つ目（add）：text と hours（例 1.5）を渡してください`)
      return { date: d, 欄: section, 操作: '追加', 対象: '', 新しい内容: `${body}（${Math.round(hours * 100) / 100}h）`, 移動先: '' }
    })
    const r = viaCheck(cur, changes, today, now)
    for (const t of r.undo.tasks) if (!before.has(t.id)) before.set(t.id, t)
    added.push(...r.undo.added)
    lines.push(...changes.map((c) => `${md(c.date)}に「${c.新しい内容}」を追加`))
    cur = r.state
  }
  const title = text(a.title).slice(0, 60)
  const dates = [...new Set(cur.tasks.filter((t) => before.has(t.id) || added.includes(t.id)).flatMap((t) => [t.日, before.get(t.id)?.日 ?? t.日]))].sort()
  return {
    result: { 変更: list.length, 内容: lines, 日ごとの予定h: Object.fromEntries(dates.map((d) => [d, { 予定h: hoursOf(tasksOn(cur.tasks, d)), 上限h: cur.days.find((x) => x.date === d)?.上限h ?? null }])) },
    state: cur,
    change: { summary: `計画の提案${title ? `「${title}」` : ''}を反映（${list.length}件）`, undo: { tasks: [...before.values()].filter((t) => !added.includes(t.id)), added, records: [] } },
  }
}

/** 案を今の計画に当てたときの結果。だめなら ToolError */
function preview(s: AppState, 題: string, 変更: PlanProposal['変更'], today: string, now: number): { state: AppState; lines: string[]; undo: Undo } {
  let cur = s
  const lines: string[] = []
  const undo: Undo = { tasks: [], added: [], records: [], days: [] }
  // 上限時間を先に変える（空けた時間に足せるように）
  for (const [n, l] of 変更.limits.entries()) {
    let o: ToolOutput
    try {
      o = WRITE.set_day(cur, { date: l.date, limit_hours: l.hours }, today, now)
    } catch (e) {
      if (e instanceof ToolError) throw new ToolError(`limits の${n + 1}つ目：${e.message}`)
      throw e
    }
    const first = o.change!.undo.days![0]
    if (!undo.days!.some((x) => x.date === first.date)) undo.days!.push(first)
    lines.push(o.change!.summary)
    cur = o.state!
  }
  if (変更.changes.length) {
    const o = applyPlan(cur, { title: 題, changes: 変更.changes }, today, now)
    cur = o.state!
    lines.push(...(o.result as { 内容: string[] }).内容)
    undo.tasks = o.change!.undo.tasks
    undo.added = o.change!.undo.added
  }
  return { state: cur, lines, undo }
}

/** 本人がアプリで案を反映する */
export function applyProposal(s: AppState, id: string, today: string, now: number): { state: AppState; undo: Undo; summary: string } {
  const p = (s.proposals ?? []).find((x) => x.id === id)
  if (!p) throw new ToolError('その案が見つかりません')
  if (p.状態 !== '待ち') throw new ToolError(`この案はもう${p.状態 === '反映' ? '反映しました' : 'やめました'}`)
  const r = preview(s, p.題, p.変更, today, now)
  return {
    state: { ...r.state, proposals: (s.proposals ?? []).map((x) => (x.id === id ? { ...x, 状態: '反映' as const, at: Math.max(now, x.at + 1) } : x)) },
    undo: r.undo,
    summary: `Museの案「${p.題}」を反映`,
  }
}
export const rejectProposal = (s: AppState, id: string, now: number): AppState => ({ ...s, proposals: (s.proposals ?? []).map((x) => (x.id === id && x.状態 === '待ち' ? { ...x, 状態: 'やめた' as const, at: Math.max(now, x.at + 1) } : x)) })

/** Muse からは直接使わせない、計画を変える道具（案は propose_plan で出し、本人がアプリで反映する） */
export const NEEDS_OK = new Set(['move_task', 'add_task', 'delete_task', 'edit_task', 'apply_plan', 'set_day'])

function sendCommand(s: AppState, a: Args, _today: string, now: number): ToolOutput {
  const type = text(a.type) as CommandType
  if (!COMMANDS.includes(type)) throw new ToolError(`type は ${COMMANDS.join('・')} のどれかにしてください`)
  const message = text(a.message).slice(0, 200)
  const timerChange = (before: Task[], summary: string) => ({ summary, undo: { tasks: before, added: [], records: [] } })
  switch (type) {
    case 'start_timer': {
      const t = findTask(s, a.task_id)
      if (t.できた) throw new ToolError(`「${t.文}」はもう完了しています`)
      const prev = runningTask(s)
      const r = startTimer(s, t.id, now)
      const before = [t, ...(prev && prev.id !== t.id ? [prev] : [])]
      const stopped = r.stopped ? `（「${r.stopped.task.文}」は${r.stopped.min}分で止めました）` : ''
      return {
        result: { タイマー開始: rawTask(t), date: t.日, 止めたタイマー: r.stopped ? { 内容: r.stopped.task.文, 分: r.stopped.min } : null },
        state: r.state,
        change: timerChange(before, `「${t.文}」のタイマーを開始${stopped}`),
        command: { type, task: t.id, date: t.日, text: message || `「${t.文}」のタイマーを開始しました` },
      }
    }
    case 'stop_timer': {
      const t = runningTask(s)
      if (!t) throw new ToolError('動いているタイマーはありません')
      const r = stopTimer(s, now)
      const min = r.stopped!.min
      return {
        result: { タイマー停止: rawTask(t), 分: min, 実際の分の合計: r.stopped!.task.実際の分 },
        state: r.state,
        change: timerChange([t], `「${t.文}」のタイマーを停止（${min}分）`),
        command: { type, task: t.id, date: t.日, text: message || `「${t.文}」のタイマーを止めました（${min}分）` },
      }
    }
    case 'open_task': {
      const t = findTask(s, a.task_id)
      return { result: { 開く: rawTask(t), date: t.日 }, command: { type, task: t.id, date: t.日, text: message || `${md(t.日)}「${t.文}」を開きます` } }
    }
    case 'open_redo': {
      const want = text(a.redo_id).toUpperCase()
      const item = s.items.find((i) => !i.削除 && i.id.toUpperCase() === want)
      if (!item) throw new ToolError(`redo_id「${text(a.redo_id)}」の問題が見つかりません。list_redo で確かめてください`)
      const name = [item.科目, item.出典, item.大問, item.設問].filter(Boolean).join(' ')
      return { result: { 開く: item.id, 問題: name }, command: { type, item: item.id, text: message || `解き直し ${item.id}（${name}）を開きます` } }
    }
    case 'notify':
      if (!message) throw new ToolError('notify には message を入れてください')
      return { result: { 送った: message }, command: { type, text: message } }
  }
}
WRITE.send_command = sendCommand

export const isWriteTool = (name: string) => name in WRITE

export function runTool(s: AppState, name: string, args: Args, today: string, now: number): ToolOutput {
  const a = args ?? {}
  if (name in READ) return { result: READ[name](s, a, today, now) }
  if (name in WRITE) return WRITE[name](s, a, today, now)
  throw new ToolError(`${name} というツールはありません`)
}

/** Muse の変更を取り消す。取り消しが後から来た変更に負けないよう、時刻を今にする */
export function undoChange(s: AppState, u: Undo, now: number): AppState {
  const before = new Map(u.tasks.map((t) => [t.id, t]))
  const rids = new Map(u.records.map((r) => [r.rid, r.id]))
  return {
    ...s,
    tasks: s.tasks.map((t) => (before.has(t.id) ? { ...before.get(t.id)!, at: now } : u.added.includes(t.id) ? { ...t, 削除: true, at: now } : t)),
    items: undoItems(s.items, u, now).map((i) => {
      const gone = i.記録.filter((r) => rids.get(r.rid) === i.id).map((r) => r.rid)
      return gone.length ? { ...i, 記録: i.記録.filter((r) => !gone.includes(r.rid)), 消した記録: [...i.消した記録, ...gone] } : i
    }),
    ...(u.pos ? { pos: (s.pos ?? []).map((p) => (p.id !== u.pos!.id || (u.pos!.at != null && p.at > u.pos!.at) ? p : u.pos!.before ? { ...u.pos!.before, at: now } : { ...p, 削除: true, at: now })) } : {}),
    ...(u.days ? { days: s.days.map((d) => { const b = u.days!.find((x) => x.date === d.date); return b ? { ...b, at: now } : d }) } : {}),
    ...(u.messages ? { messages: (s.messages ?? []).map((x) => { const b = u.messages!.find((y) => y.id === x.id); return b ? { ...b, at: now } : x }) } : {}),
    ...(u.extras ? { extras: (s.extras ?? []).map((e) => (u.extras!.includes(e.id) ? { ...e, 削除: true, at: now } : e)) } : {}),
  }
}

function undoItems(items: RedoItem[], u: Undo, now: number): RedoItem[] {
  if (!u.items && !u.addedItems) return items
  const old = new Map((u.items ?? []).map((i) => [i.id, i]))
  return items.map((i) => (old.has(i.id) ? { ...i, ...pickEdit(old.get(i.id)!), 編集at: now } : u.addedItems?.includes(i.id) ? { ...i, 削除: true, 編集at: now } : i))
}
/** 取り消しで戻すのは、Muse が書き換えた項目だけ（その後についた記録は残す） */
const pickEdit = (i: RedoItem) => ({ 優先度: i.優先度, 次にやること: i.次にやること, 失点の原因: i.失点の原因, 分野: i.分野, 削除: i.削除 })

const day = { type: 'string', description: '日付 YYYY-MM-DD（日本時間）' }
const obj = (properties: Record<string, object>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false })
/** MCP の tools/list にそのまま返す */
export const TOOLS = [
  { name: 'get_today', description: 'その日の計画（予定のメモ、共テ・二次のタスク、完了したか、上限時間）を返す。date を省くと今日。', inputSchema: obj({ date: day }) },
  { name: 'get_week', description: 'start_date から7日分の計画を返す。省くと今日から。', inputSchema: obj({ start_date: day }) },
  { name: 'complete_task', description: 'タスクを完了にする。実際にかかった分（minutes）があれば記録する。演習なら正答率（accuracy, 0〜100）も記録する。task_id は get_today / get_week で得たもの。', inputSchema: obj({ task_id: { type: 'string' }, date: day, minutes: { type: 'number', description: '実際にかかった分' }, accuracy: { type: 'number', description: '演習の正答率（%）' } }, ['task_id']) },
  { name: 'record_accuracy', description: '完了した演習タスクに、あとから正答率（accuracy, 0〜100）を記録する。東進の演習は学力POSで見た点数から、ほかの演習は本人に聞いた点数から。', inputSchema: obj({ task_id: { type: 'string' }, accuracy: { type: 'number', description: '正答率（%）' } }, ['task_id', 'accuracy']) },
  { name: 'record_review', description: '振り返りを終えた印を残す（夜の振り返りの通知が止まる）。condition は体調・やる気 1〜3、tomorrow_hours は明日使える時間（記録だけ。明日の上限を変えるなら propose_plan の limits で案を出す）、scores はタスクに無い演習の点数 [{subject, set, accuracy}]。終わったタスクは先に complete_task で記録しておく。date を省くと今日。', inputSchema: obj({ date: day, condition: { type: 'number', enum: [1, 2, 3] }, tomorrow_hours: { type: 'number' }, scores: { type: 'array', items: obj({ subject: { type: 'string' }, set: { type: 'string' }, accuracy: { type: 'number' } }, ['subject', 'accuracy']) } }) },
  { name: 'get_scores', description: '直近 days 日（既定30）の演習の正答率を新しい順に返す。タスクに付けた正答率と、振り返りの点数。同じ種類ごとの平均（低い順）と、計画を変える目安も返す。', inputSchema: obj({ days: { type: 'number' } }) },
  { name: 'move_task', description: 'まだ終わっていないタスクを別の日へ移す。動かさない日（模試・通し演習・リハーサル・本番）には移せない。移動先の1日の上限時間を超えるときも移せない。', inputSchema: obj({ task_id: { type: 'string' }, from_date: day, to_date: day }, ['task_id', 'to_date']) },
  { name: 'add_task', description: 'タスクを足す。section は 予定・共テ・二次。共通テストまでは二次を足せない。1日の上限時間を超えるときと、動かさない日には足せない。', inputSchema: obj({ date: day, section: { type: 'string', enum: KINDS }, text: { type: 'string', description: 'タスクの内容（時間は書かない）' }, hours: { type: 'number', description: 'かかる時間（例 1.5）' } }, ['date', 'section', 'text', 'hours']) },
  { name: 'delete_task', description: 'タスクを消す（取り消しできる）。完了したタスク、動かさない日のタスク、検算ログ・添削は消せない。', inputSchema: obj({ task_id: { type: 'string' } }, ['task_id']) },
  { name: 'edit_task', description: 'タスクの内容（text）か時間（hours）を書き換える。片方だけでもよい。1日の上限時間を超えるときは断られる。', inputSchema: obj({ task_id: { type: 'string' }, text: { type: 'string', description: '新しい内容（時間は書かない）' }, hours: { type: 'number' } }, ['task_id']) },
  { name: 'uncomplete_task', description: '完了にしたタスクを未完了に戻す。', inputSchema: obj({ task_id: { type: 'string' } }, ['task_id']) },
  {
    name: 'apply_plan',
    description: '計画の作り直し・新しい提案を、いくつもの変更としてまとめて入れる（1回で取り消せる）。消す→書き換える→移す→足すの順に入れるので、空けた時間に足せる。1つでも断られたら何も変えず、何つ目がなぜだめかを返す。大きく変える前に、本人に案を見せて了解をもらうこと。',
    inputSchema: obj({
      title: { type: 'string', description: '提案の名前（例 化学の遅れを取り戻す）' },
      changes: { type: 'array', items: obj({ op: { type: 'string', enum: ['add', 'delete', 'edit', 'move'] }, task_id: { type: 'string', description: 'delete・edit・move のとき' }, date: { ...day, description: 'add のとき' }, section: { type: 'string', enum: KINDS, description: 'add のとき' }, text: { type: 'string', description: 'add・edit のとき（時間は書かない）' }, hours: { type: 'number', description: 'add・edit のとき' }, to_date: { ...day, description: 'move のとき' } }, ['op']) },
    }, ['changes']),
  },
  {
    name: 'propose_plan',
    description: '計画を変える案を出す。計画はまだ変わらず、本人がアプリで「反映する」を押したときだけ変わる。changes は add・delete・edit・move（apply_plan と同じ形）、limits は日の上限時間の変更 [{date, hours}]。今の計画に当てて断られる案はその場で理由を返す。message_id を付けると、そのメッセージへの案としてアプリに出る。出したら、何をなぜ変えるかを本人に短く伝える。',
    inputSchema: obj({
      title: { type: 'string', description: '案の名前（例 化学の遅れを取り戻す）' },
      changes: { type: 'array', items: obj({ op: { type: 'string', enum: ['add', 'delete', 'edit', 'move'] }, task_id: { type: 'string' }, date: day, section: { type: 'string', enum: KINDS }, text: { type: 'string' }, hours: { type: 'number' }, to_date: day }, ['op']) },
      limits: { type: 'array', items: obj({ date: day, hours: { type: 'number' } }, ['date', 'hours']) },
      message_id: { type: 'string' },
    }),
  },
  { name: 'set_day', description: 'その日の勉強時間の上限（limit_hours）や、予定のメモ（notes：学校・行事など、チェックの付かない行）を変える。上限を上げると、その日にもっと足せる。', inputSchema: obj({ date: day, limit_hours: { type: 'number' }, notes: { type: 'array', items: { type: 'string' } } }, ['date']) },
  { name: 'add_redo', description: '解き直しリストに問題を足す。', inputSchema: obj({ kubun: { type: 'string', enum: ['共テ', '二次', '私大'] }, subject: { type: 'string' }, source: { type: 'string', description: '出典（例 駿台 第2回）' }, question: { type: 'string', description: '大問・設問（例 第3問 問4）' }, field: { type: 'string', description: '分野' }, type: { type: 'string', description: '問題の型' }, reason: { type: 'string', description: '失点の原因' }, next: { type: 'string', description: '次にやること' }, priority: { type: 'string', enum: ['A', 'B', 'C'] } }, ['subject']) },
  { name: 'update_redo', description: '解き直しの優先度・次にやること・失点の原因・分野を書き換える。delete を true にすると消す。', inputSchema: obj({ redo_id: { type: 'string' }, priority: { type: 'string', enum: ['A', 'B', 'C'] }, next: { type: 'string' }, reason: { type: 'string' }, field: { type: 'string' }, delete: { type: 'boolean' } }, ['redo_id']) },
  { name: 'log_redo', description: '解き直しの結果を今日の日付で記録する。○が2回続くと「できた」になる。', inputSchema: obj({ redo_id: { type: 'string', description: 'list_redo の redo_id（例 R012）' }, result: { type: 'string', enum: ['○', '△', '×'] }, minutes: { type: 'number' }, memo: { type: 'string' } }, ['redo_id', 'result']) },
  { name: 'list_redo', description: '解き直しリストを探す。status を省くと「できた」以外。', inputSchema: obj({ subject: { type: 'string', description: '科目（例 化学、数学ⅠA）。一部でもよい' }, priority: { type: 'string', enum: ['A', 'B', 'C'] }, status: { type: 'string', enum: ['未完了', '未着手', '解き直し中', 'できた', 'すべて'] }, kubun: { type: 'string', enum: ['共テ', '二次', '私大'] }, limit: { type: 'number', description: '最大件数（既定30、最大100）' } }) },
  {
    name: 'send_command',
    description: '本人のアプリに命令を送る。開いていればすぐ動き、閉じていればスマホやPCに通知が出る。start_timer：タスクのタイマーを動かす（ほかに動いているタイマーは止める）。stop_timer：動いているタイマーを止めて、かかった分を記録する。open_task：そのタスクの画面を開く。open_redo：解き直しの1問を開く。notify：message を知らせるだけ。',
    inputSchema: obj({ type: { type: 'string', enum: COMMANDS }, task_id: { type: 'string', description: 'start_timer・open_task のとき' }, redo_id: { type: 'string', description: 'open_redo のとき' }, message: { type: 'string', description: '通知に出す文（notify では必須、200字まで）' } }, ['type']),
  },
  { name: "record_pos", description: "東進の学力POSで見た数字を記録する。study_minutes はその日の学習時間（分）、lectures は受講の累計コマ数、kosoku は高速マスターの累計。画面に出ている累計をそのまま入れる。date を省くと今日。同じ日にもう一度送ると、送った項目だけ書き換える。記録した日はメダルが30枚もらえる。", inputSchema: obj({ date: day, study_minutes: { type: "number" }, lectures: { type: "number" }, kosoku: { type: "number" } }) },
  { name: "record_extra", description: "予定にない勉強を記録する。subject は科目、content は内容、minutes は1〜600分。date を省くと今日。3分ごとにメダルが1枚（1日120枚まで）もらえる。", inputSchema: obj({ date: day, subject: { type: "string" }, content: { type: "string" }, minutes: { type: "number" } }, ["subject", "minutes"]) },
  { name: 'get_pending_messages', description: '本人がアプリから送ったメッセージのうち、まだ返事をしていないものを古い順に返す（limit 既定10）。context は送ったときに見ていた日とその日の計画の要約。新しいものがあれば本人の依頼として扱い、終わったら reply_to_message で返事を書く。', inputSchema: obj({ limit: { type: 'number' } }) },
  { name: 'reply_to_message', description: 'アプリから来たメッセージに返事を書く。返事はアプリの画面に出る。partial を true にすると途中経過（「今日の計画を見ています…」など）として書け、あとで最後の返事に書き換えられる。書き終えた返事は上書きしない。大きな計画変更や削除は実行せず、返事で確認を求める。', inputSchema: obj({ message_id: { type: 'string' }, reply: { type: 'string' }, partial: { type: 'boolean', description: '途中経過なら true' } }, ['message_id', 'reply']) },
  { name: 'get_progress', description: '共通テスト・二次までの残り日数、科目ごとの解き直しの残り、直近7日の実績（完了したタスク数と勉強した分）を返す。', inputSchema: obj({}) },
]
