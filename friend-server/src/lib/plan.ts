import { addDays } from './date'
import type { PlanDay, Task, TaskKind } from './types'

/** 「…（途中まで）（1.2h）」→ 文・分割・時間 */
export function parseTask(raw: string): Pick<Task, '文' | '時間h' | '分割'> {
  let 文 = raw.trim()
  let 時間h: number | null = null
  let 分割: Task['分割'] = null
  const h = 文.match(/（(\d+(?:\.\d+)?)h）$/)
  if (h) {
    時間h = Number(h[1])
    文 = 文.slice(0, -h[0].length)
  }
  const p = 文.match(/（(途中まで|続き)）$/)
  if (p) {
    分割 = p[1] as Task['分割']
    文 = 文.slice(0, -p[0].length)
  }
  return { 文, 時間h, 分割 }
}

/** plan.json と同じ書き方に戻す */
export const rawTask = (t: Pick<Task, '文' | '時間h' | '分割'>) => `${t.文}${t.分割 ? `（${t.分割}）` : ''}${t.時間h != null ? `（${t.時間h}h）` : ''}`

/** 削らない決まりのタスク：数学の検算ログと、記述の書き直しの添削 */
export const isProtected = (t: Pick<Task, '文'>) => /検算ログ|添削/.test(t.文)

/** 「（通し演習 約8h：上の予定を参照）」のような、文全体がかっこの注意書き */
export const isNote = (raw: string) => /^（.*）$/.test(raw.trim())

export const isFixedDay = (d: { 区分: string; 予定: string[] }) =>
  ['模試', '共テ', '二次'].includes(d.区分) ||
  d.予定.some((s) => /^(共テ通し演習|本番形式)/.test(s))

export const tasksOn = (tasks: Task[], date: string, kind?: TaskKind) => tasks.filter((t) => !t.削除 && t.日 === date && (!kind || t.種類 === kind))

export const hoursOf = (tasks: Task[]) => Math.round(tasks.reduce((s, t) => s + (t.時間h ?? 0), 0) * 100) / 100

export const examDate = (days: PlanDay[], kubun: '共テ' | '二次') => days.find((d) => d.区分 === kubun)?.date ?? null

/** 共テの最終日 */
export const lastKyotsu = (days: PlanDay[]) => days.findLast((d) => d.区分 === '共テ')?.date ?? null

export type Target = { ok: true; date: string; over: number } | { ok: false; reason: string }

/** 送り先：次の、動かさない日ではない日。過ぎた日のタスクは今日以降へ送る */
export function carryTarget(task: Task, days: PlanDay[], tasks: Task[], today: string): Target {
  const from = days.find((d) => d.date === task.日)
  if (task.種類 === '予定' && from?.動かさない) return { ok: false, reason: 'この日の予定は動かせません' }
  const next = addDays(task.日, 1)
  const min = next > today ? next : today
  const to = days.find((d) => d.date >= min && !d.動かさない)
  if (!to) return { ok: false, reason: '送れる日が残っていません' }
  const exam = examDate(days, '共テ')
  if (task.種類 === '共テ' && exam && to.date > exam) return { ok: false, reason: '次に空く日が共通テストより後なので、送れません' }
  const over = hoursOf(tasksOn(tasks, to.date)) + (task.時間h ?? 0) - to.上限h
  return { ok: true, date: to.date, over: Math.round(over * 100) / 100 }
}

/** 送り先に同じ文のタスクがある（毎日枠など）。まとめて送るときは重ねない */
export const isDailyRepeat = (task: Task, target: string, tasks: Task[]) =>
  task.分割 === null && tasks.some((t) => !t.削除 && t.id !== task.id && t.日 === target && t.種類 === task.種類 && t.文 === task.文)

/** 終わっていないタスクをまとめて送る。送り先にもう同じものがある毎日枠は、重ねずに残す */
export function carryMany(tasks: Task[], ids: string[], days: PlanDay[], today: string, now: number) {
  let cur = tasks
  let moved = 0
  const skipped: string[] = []
  const over = new Map<string, number>()
  for (const id of ids) {
    const t = cur.find((x) => x.id === id)
    if (!t || t.できた || t.削除) continue
    const to = carryTarget(t, days, cur, today)
    if (!to.ok || isDailyRepeat(t, to.date, cur)) {
      skipped.push(id)
      continue
    }
    cur = cur.map((x) => (x.id === id ? { ...x, 日: to.date, at: now } : x))
    moved++
    over.set(to.date, to.over)
  }
  return { tasks: cur, moved, skipped, over: [...over].filter(([, h]) => h > 0) }
}

/** 今日より前の日に残っていて、今日以降へ送れるタスク */
export const overdue = (tasks: Task[], days: PlanDay[], today: string) =>
  tasks.filter((t) => {
    if (t.日 >= today || t.できた || t.削除) return false
    const to = carryTarget(t, days, tasks, today)
    return to.ok && !isDailyRepeat(t, to.date, tasks)
  })
