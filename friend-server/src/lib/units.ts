import { addDays, diffDays } from './date'
import type { AppState, Unit, UnitEdit, UnitState } from './types'

// 全体マップ：units.json の単元に、タスクのチェック・手で直した値・振り返りの記録を重ねて、今の状態を出す

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown) => (v == null ? '' : String(v))
const day = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(str(v)) ? str(v) : '')

function toUnit(r: unknown): Unit {
  if (!isObj(r) || typeof r.id !== 'string' || !r.id || typeof r.単元 !== 'string') throw new Error('units.json に、id か単元のない行があります')
  const goal = Number(r.目標)
  const score = r.得点率 == null || r.得点率 === '' ? null : Number(r.得点率)
  return {
    id: r.id,
    区分: r.区分 === '二次' ? '二次' : '共テ',
    科目: str(r.科目),
    教材: str(r.教材),
    単元: r.単元,
    目標: Number.isFinite(goal) && goal > 0 ? goal : 1,
    済: Math.max(0, Number(r.済) || 0),
    状態: (['完了', '途中', '未着手'].includes(str(r.状態)) ? r.状態 : '未着手') as UnitState,
    予定_開始: day(r.予定_開始),
    予定_終了: day(r.予定_終了),
    得点率: score != null && Number.isFinite(score) ? score : null,
    メモ: str(r.メモ),
    対応タスクid: Array.isArray(r.対応タスクid) ? r.対応タスクid.map(str).filter(Boolean) : [],
  }
}

/** units.json を入れる（手で直した値は 単元の記録 にあるので、そのまま残る） */
export function importUnits(s: AppState, j: unknown, now: number): AppState {
  if (!isObj(j) || !Array.isArray(j.units)) throw new Error('units.json の形ではありません')
  const list = j.units.map(toUnit)
  const at = Math.max(now, (s.units?.at ?? 0) + 1)
  return { ...s, units: { 作成日: str(j.作成日), list, at } }
}

export interface UnitRow extends Unit {
  /** 済を手で直してある */
  手動: boolean
}

const stateOf = (done: number, goal: number): UnitState => (done >= goal ? '完了' : done > 0 ? '途中' : '未着手')
const clamp = (n: number, max: number) => Math.max(0, Math.min(max, Math.round(n)))

/** 振り返りで、その単元に結びつけた記録（計画外の勉強・点数） */
function reviewLinks(s: AppState) {
  const m = new Map<string, { at: number; 率: number | null }[]>()
  for (const r of s.reviews ?? []) {
    for (const x of r.計画外) if (x.単元) m.set(x.単元, [...(m.get(x.単元) ?? []), { at: r.at, 率: null }])
    for (const x of r.点数) if (x.単元) m.set(x.単元, [...(m.get(x.単元) ?? []), { at: r.at, 率: x.率 }])
  }
  return m
}

export function unitRows(s: AppState): UnitRow[] {
  const list = s.units?.list ?? []
  if (!list.length) return []
  const tasks = new Map(s.tasks.filter((t) => !t.削除).map((t) => [t.id, t]))
  const edits = new Map((s.単元の記録 ?? []).map((e) => [e.id, e]))
  const links = reviewLinks(s)
  return list.map((u) => {
    const ts = u.対応タスクid.map((id) => tasks.get(id)).filter((t) => t != null)
    const done = ts.filter((t) => t.できた).length
    const auto = u.対応タスクid.length ? (done * u.目標) / u.対応タスクid.length : 0
    const e = edits.get(u.id)
    const link = links.get(u.id) ?? []
    // 手で直したあとに振り返りで足した分は、その上に積む
    const after = e?.済 != null ? link.filter((l) => l.at > e.at) : link
    const base = e?.済 != null ? e.済 : Math.max(u.済, auto)
    const 済 = clamp(base + after.length, u.目標)
    // 得点率：手で直した値と、振り返りの点数のうち、新しいほう
    const scores = [...(e?.得点率 != null ? [{ at: e.at, 率: e.得点率 }] : []), ...link.filter((l) => l.率 != null)].sort((a, b) => a.at - b.at)
    const days = ts.map((t) => t.日).sort()
    return {
      ...u,
      済,
      状態: stateOf(済, u.目標),
      得点率: scores.at(-1)?.率 ?? u.得点率,
      予定_開始: days[0] ?? u.予定_開始,
      予定_終了: days.at(-1) ?? u.予定_終了,
      手動: e?.済 != null,
    }
  })
}

function edit(s: AppState, id: string, f: (e: UnitEdit) => UnitEdit, now: number): AppState {
  const list = s.単元の記録 ?? []
  const cur = list.find((e) => e.id === id) ?? { id, 済: null, 得点率: null, at: 0 }
  const next = { ...f(cur), at: Math.max(now, cur.at + 1) }
  return { ...s, 単元の記録: [...list.filter((e) => e.id !== id), next] }
}
/** 済を手で直す（目標を超えない）。null で自動に戻す */
export function setUnitDone(s: AppState, id: string, 済: number | null, now: number): AppState {
  const u = s.units?.list.find((x) => x.id === id)
  if (!u) return s
  return edit(s, id, (e) => ({ ...e, 済: 済 == null ? null : clamp(済, u.目標) }), now)
}

// ---- まとめ ----
export function summary(rows: UnitRow[], 区分: string) {
  const r = rows.filter((u) => u.区分 === 区分)
  const 目標計 = r.reduce((a, u) => a + u.目標, 0)
  const 済計 = r.reduce((a, u) => a + u.済, 0)
  const n = (k: UnitState) => r.filter((u) => u.状態 === k).length
  return { 単元数: r.length, 完了: n('完了'), 途中: n('途中'), 未着手: n('未着手'), 済計, 目標計, 率: 目標計 ? Math.round((済計 / 目標計) * 100) : 0 }
}

/** 科目ごと：済んだ大問・回、途中の単元の残り、未着手の単元 */
export function bySubject(rows: UnitRow[], 区分: string) {
  const m = new Map<string, { 科目: string; 済計: number; 途中計: number; 未着手計: number; 目標計: number }>()
  for (const u of rows.filter((x) => x.区分 === 区分)) {
    const o = m.get(u.科目) ?? { 科目: u.科目, 済計: 0, 途中計: 0, 未着手計: 0, 目標計: 0 }
    o.済計 += u.済
    o.目標計 += u.目標
    if (u.状態 === '途中') o.途中計 += u.目標 - u.済
    else o.未着手計 += u.目標 - u.済
    m.set(u.科目, o)
  }
  return [...m.values()].sort((a, b) => b.目標計 - a.目標計)
}

/** 週（月曜始まり）：12/14の週〜2/22の週 */
export const WEEKS = Array.from({ length: 11 }, (_, i) => addDays('2026-12-14', i * 7))
export const weekOf = (d: string) => addDays(d, -((((diffDays('2026-12-14', d) % 7) + 7) % 7)))

/** 科目 → 週 → その週に始める予定で、まだ完了していない単元の数 */
export function weekly(rows: UnitRow[], 区分: string) {
  const m = new Map<string, Map<string, number>>()
  for (const u of rows) {
    if (u.区分 !== 区分 || u.状態 === '完了' || !u.予定_開始) continue
    const w = weekOf(u.予定_開始)
    const s = m.get(u.科目) ?? new Map<string, number>()
    s.set(w, (s.get(w) ?? 0) + 1)
    m.set(u.科目, s)
  }
  return m
}

const ORDER: Record<UnitState, number> = { 途中: 0, 未着手: 1, 完了: 2 }
export const sortRows = (rows: UnitRow[]) =>
  [...rows].sort((a, b) => ORDER[a.状態] - ORDER[b.状態] || (a.予定_開始 || '9').localeCompare(b.予定_開始 || '9'))

/** 遅れている単元：未着手のまま、予定の開始が今日より前 */
export const lateUnits = (rows: UnitRow[], today: string) => rows.filter((u) => u.状態 === '未着手' && u.予定_開始 && u.予定_開始 < today)
