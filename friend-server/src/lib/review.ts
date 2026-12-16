import { addDays, dayIndex } from './date'
import { carryMany, examDate, tasksOn } from './plan'
import type { AppState, Extra, RedoItem, Review, Task } from './types'

// 今日の振り返り：実際にやったことを記録して、計画・予定外の記録・全体マップに反映する

const blank = (date: string): Review => ({ id: date, タスク: [], 計画外: [], 苦手: [], 点数: [], 明日h: null, 体調: null, at: 0 })

/** 明日の使える時間の初期値：明日の計画の上限。なければ平日6.5h・休日13h */
export function tomorrowHours(s: AppState, date: string): number {
  const t = addDays(date, 1)
  const d = s.days.find((x) => x.date === t)
  if (d?.上限h) return d.上限h
  const w = dayIndex(t)
  return w === 0 || w === 6 ? 13 : 6.5
}

/** 保存してあればそれを、なければその日のタスクから下書きを作る。新しく足されたタスクも並べる */
export function draftReview(s: AppState, date: string): Review {
  const saved = s.reviews?.find((r) => r.id === date)
  const r = saved ? structuredClone(saved) : { ...blank(date), 明日h: tomorrowHours(s, date) }
  const have = new Set(r.タスク.map((t) => t.id))
  for (const t of tasksOn(s.tasks, date)) {
    if (have.has(t.id)) continue
    r.タスク.push({ id: t.id, 結果: t.できた ? 'できた' : 'やってない', 分: t.実際の分, 送る: !t.できた })
  }
  return r
}

const reviewExtraId = (date: string, id: string) => `rv-${date}-${id}`

export function saveReview(s: AppState, r: Review, date: string, now: number): AppState {
  const at = Math.max(now, (s.reviews?.find((x) => x.id === date)?.at ?? 0) + 1)
  // 1. タスク
  const send: string[] = []
  let tasks = s.tasks.map((t): Task => {
    const x = r.タスク.find((y) => y.id === t.id)
    if (!x || t.削除) return t
    const 分 = x.分 ?? t.実際の分
    if (x.結果 === 'できた') return { ...t, できた: true, 実際の分: 分, at: now }
    // 送る・捨てるは、まだその日にあるタスクだけ（保存し直しても二重に送らない）
    if (t.日 === date && x.送る) send.push(t.id)
    if (t.日 === date && !x.送る) return { ...t, できた: false, 実際の分: 分, 削除: true, at: now }
    return { ...t, できた: false, 実際の分: 分, at: now }
  })
  tasks = carryMany(tasks, send, s.days, date, now).tasks
  // 2. 計画外の勉強 → 予定外の記録（メダルも付く）
  const mine = new Set(r.計画外.map((x) => reviewExtraId(date, x.id)))
  const prev = (s.extras ?? []).filter((e) => !e.削除 && e.id.startsWith(`rv-${date}-`) && !mine.has(e.id)).map((e) => ({ ...e, 削除: true, at: now }))
  const add: Extra[] = r.計画外.filter((x) => x.分 > 0).map((x) => ({ id: reviewExtraId(date, x.id), 日付: date, 科目: x.科目, 内容: `${x.種別}：${x.内容}`, 分: x.分, at: now, 削除: false }))
  const changed = new Set([...prev, ...add].map((e) => e.id))
  const extras = [...(s.extras ?? []).filter((e) => !changed.has(e.id)), ...prev, ...add]
  // 3. 明日の使える時間
  const t = addDays(date, 1)
  const days = s.days.map((d) => (d.date === t && r.明日h != null && r.明日h > 0 && r.明日h !== d.上限h ? { ...d, 上限h: r.明日h, at: Math.max(now, (d.at ?? 0) + 1) } : d))
  const review: Review = { ...r, id: date, at }
  return { ...s, tasks, extras, days, reviews: [...(s.reviews ?? []).filter((x) => x.id !== date), review] }
}

/** 苦手かもメモを、解き直しリストに優先度Bで入れる */
export function addWeak(s: AppState, w: { 科目: string; 分野: string; メモ: string }, date: string, now: number): { state: AppState; id: string } {
  const id = `N${now.toString(36)}${Math.random().toString(36).slice(2, 5)}`
  const kyo = examDate(s.days, '共テ')
  const item: RedoItem = {
    id, 区分: kyo && date <= kyo ? '共テ' : '二次', 科目: w.科目, 出典: `振り返り ${date.slice(5).replace('-', '/')}`, 大問: '', 設問: '', 分野: w.分野, 型: '',
    得点: null, 満点: null, 失点の原因: '苦手かもメモ', 次にやること: w.メモ, 優先度: 'B', 初期状態: '未着手', 記録: [], 消した記録: [], 手動: null,
    順: s.items.reduce((m, i) => Math.max(m, i.順), -1) + 1, 自分で追加: true, 編集at: now, 削除: false,
  }
  return { state: { ...s, items: [...s.items, item] }, id }
}

// ---- 見積もりの自動調整 ----
/** 回・数・「」の中身・かっこ書きを除いて、同じ種類のタスクをまとめる */
export const kindKey = (文: string) =>
  文.normalize('NFKC').replace(/「[^」]*」/g, '').replace(/[（(][^）)]*[）)]/g, '').replace(/第\d+回/g, '').replace(/\d+/g, '').replace(/\s/g, '')

/** 同じ種類の直近5回の「実際の分 ÷ 見積もり」の平均で、このタスクの分を見積もり直す。実績がなければ null */
export function estimateFor(tasks: Task[], task: Task): number | null {
  if (!task.時間h) return null
  const k = kindKey(task.文)
  const done = tasks
    .filter((t) => t.id !== task.id && !t.削除 && t.できた && t.実際の分 && t.時間h && kindKey(t.文) === k)
    .sort((a, b) => b.日.localeCompare(a.日))
    .slice(0, 5)
  if (!done.length) return null
  const ratio = done.reduce((a, t) => a + t.実際の分! / (t.時間h! * 60), 0) / done.length
  return Math.round(task.時間h * 60 * ratio)
}

// ---- 1週間のまとめ ----
export function weekSummary(s: AppState, end: string) {
  const from = addDays(end, -6)
  const reviews = (s.reviews ?? []).filter((r) => r.id >= from && r.id <= end)
  const dropped = new Set(reviews.flatMap((r) => r.タスク.filter((t) => t.結果 !== 'できた' && !t.送る).map((t) => t.id)))
  const planned = s.tasks.filter((t) => t.元の日 >= from && t.元の日 <= end && (!t.削除 || dropped.has(t.id)))
  const mins = new Map<string, number>()
  for (const r of reviews) for (const x of r.計画外) mins.set(x.科目, (mins.get(x.科目) ?? 0) + x.分)
  const weak = new Map<string, number>()
  for (const r of reviews) for (const x of r.苦手) {
    const k = `${x.科目} ${x.分野}`.trim()
    weak.set(k, (weak.get(k) ?? 0) + 1)
  }
  return {
    日数: reviews.length,
    計画: { できた: planned.filter((t) => t.できた && !t.削除).length, 全部: planned.length },
    計画外: [...mins].map(([科目, 分]) => ({ 科目, 分 })).sort((a, b) => b.分 - a.分),
    苦手: [...weak].map(([分野, 回数]) => ({ 分野, 回数 })).sort((a, b) => b.回数 - a.回数),
  }
}
