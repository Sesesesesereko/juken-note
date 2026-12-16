import { addDays, weekday } from './date'
import { lastKyotsu } from './plan'
import { todaysRedo } from './redo'
import { elapsedMin, runningTask } from './timer'
import { runTool, ToolError } from './tools'
import { dayMedals, wallet } from './rewards'
import type { AppState } from './types'

// Muse 用の読み取りページ（方式C）に出す中身。HTML と JSON の両方をこれから作る

export interface DayOut {
  date: string
  曜日: string
  区分: string
  動かさない日: boolean
  上限h: number
  予定h合計: number
  予定のメモ: string[]
  タスク: { task_id: string; 欄: string; 内容: string; 時間h: number | null; できた: boolean; 実際の分: number | null; タイマー?: string }[]
}
interface Progress {
  共通テスト: { 日付: string; 残り日数: number } | null
  二次: { 日付: string; 残り日数: number } | null
  直近7日: { date: string; タスク数: number; 完了: number; 勉強した分: number }[]
}

export function museView(s: AppState, today: string, now: number) {
  const day = (d: string): DayOut | null => {
    try {
      return runTool(s, 'get_today', { date: d }, today, now).result as DayOut
    } catch (e) {
      if (e instanceof ToolError) return null
      throw e
    }
  }
  const p = runTool(s, 'get_progress', {}, today, now).result as Progress
  const t = runningTask(s)
  return {
    今日: today,
    曜日: weekday(today),
    共通テストまで: p.共通テスト,
    二次まで: p.二次,
    タイマー: t ? { 内容: t.文, date: t.日, 経過分: elapsedMin(t, now) } : null,
    学力POS: (s.pos ?? []).some((x) => x.日付 === today && !x.削除) ? '記録済み' : 'まだ',
    今日のメダル: dayMedals(s, today),
    使えるメダル: wallet(s, today).medals,
    今日の予定: day(today),
    この先6日: Array.from({ length: 6 }, (_, n) => day(addDays(today, n + 1))).filter((d): d is DayOut => d != null),
    直近7日: p.直近7日,
    解き直し_優先度A: todaysRedo(s.items, today, lastKyotsu(s.days), 20).map((i) => ({ redo_id: i.id, 区分: i.区分, 科目: i.科目, 出典: [i.出典, i.大問, i.設問].filter(Boolean).join(' '), 次にやること: i.次にやること })),
    動かさない日: s.days.filter((d) => d.動かさない && d.date >= today).map((d) => ({ date: d.date, 曜日: weekday(d.date), 区分: d.区分, 予定: d.予定 })),
  }
}
export type MuseView = ReturnType<typeof museView>
