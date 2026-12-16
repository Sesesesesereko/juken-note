import type { AppState, Task } from './types'

// タスクのタイマー。動かし始めた時刻をタスクに持たせるので、端末とサーバーで同じ規則（新しい方が勝つ）で合わさる

/** 1回で数えるのはここまで（止め忘れ対策） */
export const TIMER_MAX_MIN = 300

export const runningTask = (s: Pick<AppState, 'tasks'>): Task | null => s.tasks.find((t) => !t.削除 && t.タイマー != null) ?? null

export const elapsedMin = (t: Task, now: number) => (t.タイマー == null ? 0 : Math.min(TIMER_MAX_MIN, Math.max(0, Math.round((now - t.タイマー) / 60000))))

export interface Stopped {
  task: Task
  min: number
}

/** 止める。かかった分を「実際の分」に足す */
export function stopTimer(s: AppState, now: number): { state: AppState; stopped: Stopped | null } {
  const t = runningTask(s)
  if (!t) return { state: s, stopped: null }
  const min = elapsedMin(t, now)
  const next: Task = { ...t, タイマー: null, 実際の分: (t.実際の分 ?? 0) + min || (t.実際の分 ?? null), at: now }
  return { state: { ...s, tasks: s.tasks.map((x) => (x.id === t.id ? next : x)) }, stopped: { task: next, min } }
}

/** 動かす。ほかのタスクのタイマーが動いていたら、先に止める */
export function startTimer(s: AppState, id: string, now: number): { state: AppState; stopped: Stopped | null } {
  const cur = runningTask(s)
  if (cur?.id === id) return { state: s, stopped: null }
  const r = stopTimer(s, now)
  return { state: { ...r.state, tasks: r.state.tasks.map((t) => (t.id === id ? { ...t, タイマー: now, at: now } : t)) }, stopped: r.stopped }
}
