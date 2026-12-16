import { mergeMessage } from './messages'
import { isFixedDay, isNote, parseTask } from './plan'
import { normalizeSubject, statusOf } from './redo'
import { importUnits } from './units'
import { KUBUN, type AppState, type Checklist, type Kubun, type Mock, type PlanDay, type PlanProposal, type Priority, type RedoItem, type RedoRecord, type SpinSummary, type Status, type Task } from './types'

type Json = Record<string, unknown>
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const str = (v: unknown) => (v == null ? '' : String(v))
const num = (v: unknown) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))
const oneOf = <T extends string>(v: unknown, list: readonly T[], d: T): T => (list.includes(v as T) ? (v as T) : d)

export const emptyChecklists = (): Checklist[] => [
  { id: 'eisaku', 科目: '英語', 題: '英作文', 目安: 15, items: [], 済: [], at: 0 },
  { id: 'sugaku', 科目: '数学', 題: '数学', 目安: 27, items: [], 済: [], at: 0 },
  { id: 'kokugo60', 科目: '国語', 題: '国語の60秒チェック', 目安: null, items: [], 済: [], at: 0 },
]
export const emptyState = (): AppState => ({
  version: 1, items: [], days: [], tasks: [], mocks: [], checklists: emptyChecklists(), 最終バックアップ: null,
})

// ---- 読み込んだファイルをアプリの形にする ----

function toRecord(id: string, r: Json, n: number): RedoRecord {
  const rec = { 日付: str(r.日付).slice(0, 10), 結果: oneOf(r.結果, ['○', '△', '×'] as const, '△'), 時間分: num(r.時間分), メモ: str(r.メモ) }
  return { rid: str(r.rid) || `${id}-f${n}-${rec.日付}${rec.結果}`, ...rec, at: num(r.at) ?? n }
}

export function toItem(r: Json, 順: number): RedoItem {
  const id = str(r.id)
  if (!id) throw new Error(`${順 + 1}件目に id がありません`)
  return {
    id,
    区分: oneOf<Kubun>(r.区分, KUBUN, '私大'),
    科目: normalizeSubject(str(r.科目)) || '未設定',
    出典: str(r.出典), 大問: str(r.大問), 設問: str(r.設問), 分野: str(r.分野), 型: str(r.型),
    得点: num(r.得点), 満点: num(r.満点),
    失点の原因: str(r.失点の原因), 次にやること: str(r.次にやること),
    優先度: oneOf<Priority>(r.優先度, ['A', 'B', 'C'], 'C'),
    初期状態: oneOf<Status>(r.状態, ['未着手', '解き直し中', 'できた'], '未着手'),
    記録: Array.isArray(r.解き直し記録) ? r.解き直し記録.filter(isObj).map((x, n) => toRecord(id, x, n)) : [],
    消した記録: [], 手動: null, 順, 自分で追加: false, 編集at: 0, 削除: false,
  }
}

export function toPlan(raw: unknown[]): { days: PlanDay[]; tasks: Task[] } {
  const days: PlanDay[] = []
  const tasks: Task[] = []
  for (const d of raw) {
    if (!isObj(d) || !/^\d{4}-\d{2}-\d{2}$/.test(str(d.date))) throw new Error('plan.json に日付のない行があります')
    const list = (k: string) => (Array.isArray(d[k]) ? (d[k] as unknown[]).map(str) : [])
    const date = str(d.date)
    const 予定: string[] = []
    const seen = new Map<string, number>()
    for (const 種類 of ['予定', '共テ', '二次'] as const) {
      for (const s of list(種類)) {
        const p = parseTask(s)
        if (isNote(s) || (種類 === '予定' && p.時間h == null)) {
          予定.push(isNote(s) ? s.replace(/^（|）$/g, '') : s)
          continue
        }
        const key = `${date}|${種類}|${s}`
        const n = seen.get(key) ?? 0
        seen.set(key, n + 1)
        tasks.push({ id: n ? `${key}|${n}` : key, 元の日: date, 日: date, 種類, ...p, できた: false, 実際の分: null, at: 0 })
      }
    }
    const 区分 = str(d.区分)
    days.push({ date, 曜: str(d.曜), 区分, 上限h: num(d['勉強時間の上限h']) ?? 0, 予定, 動かさない: isFixedDay({ 区分, 予定: list('予定') }) })
  }
  days.sort((a, b) => a.date.localeCompare(b.date))
  return { days, tasks }
}

const toMock = (m: Json, n: number): Mock => ({
  id: str(m.id) || `m-${str(m.日付)}-${str(m.名称)}-${n}`,
  日付: str(m.日付), 名称: str(m.名称), 主催: str(m.主催) || 'その他', 種類: str(m.種類) || '共テ',
  得点: num(m.得点), 満点: num(m.満点), 偏差値: num(m.偏差値), 判定: str(m.判定), メモ: str(m.メモ), at: num(m.at) ?? 0, 削除: m.削除 === true,
})

const toChecklist = (c: Json): Checklist => ({
  id: str(c.id) || `${str(c.科目)}-${str(c.題)}`, 科目: str(c.科目), 題: str(c.題) || str(c.科目), 目安: num(c.目安),
  items: Array.isArray(c.items) ? c.items.map(str).filter(Boolean) : [], 済: [], at: num(c.at) ?? 1,
})

// ---- 合わせる ----

const newer = <T extends { at: number }>(a: T, b: T) => (b.at > a.at ? b : a)

function mergeById<T extends { id: string }>(a: T[], b: T[], f: (x: T, y: T) => T): T[] {
  const m = new Map(a.map((x) => [x.id, x]))
  for (const y of b) {
    const x = m.get(y.id)
    m.set(y.id, x ? f(x, y) : y)
  }
  return [...m.values()]
}

/** 同じ問題の記録を両方残す。fromFile のとき、問題の情報はファイルを優先する（アプリで直した分は除く） */
export function mergeItem(a: RedoItem, b: RedoItem, fromFile = false): RedoItem {
  const 消した記録 = [...new Set([...a.消した記録, ...b.消した記録])]
  const recs = new Map([...a.記録, ...b.記録].map((r) => [r.rid, r]))
  消した記録.forEach((r) => recs.delete(r))
  const 手動 = !a.手動 ? b.手動 : !b.手動 ? a.手動 : newer(a.手動, b.手動)
  const base = fromFile ? (a.編集at > 0 ? a : b) : b.編集at > a.編集at ? b : a
  return { ...base, 記録: [...recs.values()], 消した記録, 手動 }
}

function mergePlan(s: AppState, days: PlanDay[], tasks: Task[], fromFile: boolean, from = ''): Pick<AppState, 'days' | 'tasks'> {
  // from：この日から後だけ入れ替える（前の日は今のまま。その日より前に予定されていたタスクも触らない）
  if (from) {
    days = days.filter((d) => d.date >= from)
    tasks = tasks.filter((t) => t.元の日 >= from)
    const before = s.tasks.filter((t) => t.元の日 < from)
    const r = mergePlan({ ...s, days: s.days.filter((d) => d.date >= from), tasks: s.tasks.filter((t) => t.元の日 >= from) }, days, tasks, fromFile)
    return { days: mergeDays(s.days.filter((d) => d.date < from), r.days), tasks: [...before, ...r.tasks] }
  }
  if (!days.length) return { days: s.days, tasks: s.tasks }
  if (!fromFile) return { days: mergeDays(s.days, days), tasks: mergeById(s.tasks, tasks, newer) }
  // 新しい plan.json：同じ日・同じ文のタスクは進み具合を引き継ぐ。
  // 消えたタスクは、できた分だけ残し、ほかは「消した印」を付ける（別の端末のバックアップで復活しないように）
  // 日には入れた時刻を付ける（古い端末の同期で、前の内容に戻らないように）
  const now = Math.max(Date.now(), ...s.days.map((d) => (d.at ?? 0) + 1))
  days = days.map((d) => ({ ...d, at: now }))
  const old = new Map(s.tasks.map((t) => [t.id, t]))
  const next = tasks.map((t) => {
    const o = old.get(t.id)
    return !o ? t : o.削除 ? { ...t, at: now } : o
  })
  const ids = new Set(next.map((t) => t.id))
  const gone = s.tasks.filter((t) => !ids.has(t.id)).map((t) => (t.できた || t.削除 ? t : { ...t, 削除: true, at: now }))
  return { days: mergeDays(s.days.filter((d) => gone.some((t) => !t.削除 && t.日 === d.date)), days), tasks: [...next, ...gone] }
}
/** 同じ日は、入れた時刻が新しいほうを残す（同じなら、あとから来たほう） */
function mergeDays(a: PlanDay[], b: PlanDay[]): PlanDay[] {
  const m = new Map(a.map((d) => [d.date, d]))
  for (const d of b) {
    const x = m.get(d.date)
    if (!x || (d.at ?? 0) >= (x.at ?? 0)) m.set(d.date, d)
  }
  return [...m.values()].sort((x, y) => x.date.localeCompare(y.date))
}

export interface ImportResult {
  state: AppState
  message: string
}

/** どのファイルかを中身で見分けて、今のデータに合わせる */
export function importJson(s: AppState, text: string, opt: { planFrom?: string } = {}): ImportResult {
  let j: unknown
  try {
    j = JSON.parse(text.replace(/^﻿/, ''))
  } catch {
    throw new Error('JSONとして読めませんでした。ファイルが途中で切れていないか確認してください')
  }
  if (isObj(j) && j.app === 'juken-app') {
    const b = j.state
    if (!isObj(b) || b.version !== 1 || !['items', 'days', 'tasks', 'mocks', 'checklists'].every((k) => Array.isArray(b[k]))) throw new Error('バックアップの形が正しくありません')
    const o = b as unknown as AppState
    return {
      state: {
        ...s,
        items: mergeById(s.items, o.items, (x, y) => mergeItem(x, y)),
        ...mergePlan(s, o.days, o.tasks, false),
        mocks: mergeById(s.mocks, o.mocks, newer),
        checklists: mergeById(s.checklists, o.checklists, newer),
        ...mergeRewards(s, o),
      },
      message: `バックアップを合わせました（解き直し${o.items.length}件）`,
    }
  }
  if (isObj(j) && Array.isArray(j.items) && !('lists' in j)) {
    const items = j.items.filter(isObj).map(toItem)
    return { state: { ...s, items: mergeById(s.items, items, (x, y) => mergeItem(x, y, true)) }, message: `解き直し ${items.length}件` }
  }
  if (isObj(j) && Array.isArray(j.mocks)) {
    const mocks = j.mocks.filter(isObj).map(toMock)
    return { state: { ...s, mocks: mergeById(s.mocks, mocks, newer) }, message: `模試 ${mocks.length}件` }
  }
  if (isObj(j) && Array.isArray(j.lists)) {
    const lists = j.lists.filter(isObj).map(toChecklist)
    return { state: { ...s, checklists: mergeById(s.checklists, lists, (x, y) => (y.items.length ? { ...y, at: Math.max(x.at, y.at) } : x)) }, message: `チェックリスト ${lists.length}種類` }
  }
  if (isObj(j) && Array.isArray(j.units)) {
    const st = importUnits(s, j, Date.now())
    return { state: st, message: `全体マップの単元 ${st.units!.list.length}件` }
  }
  if (Array.isArray(j) && j.length && isObj(j[0]) && 'date' in j[0]) {
    const p = toPlan(j)
    const from = opt.planFrom ?? ''
    const n = from ? p.days.filter((d) => d.date >= from).length : p.days.length
    return { state: { ...s, ...mergePlan(s, p.days, p.tasks, true, from) }, message: from ? `計画 ${n}日分（${from.slice(5).replace('-', '/')}から後を入れ替え）` : `計画 ${n}日分` }
  }
  throw new Error('このアプリで使えるデータではないようです。redo_all.json・plan.json・バックアップのどれかを選んでください')
}

export const exportBackup = (s: AppState) => JSON.stringify({ app: 'juken-app', 書き出し: new Date().toISOString(), state: s })

/** redo_all.json と同じ形で書き出す */
export const exportRedo = (s: AppState, today: string) => {
  const items = s.items.filter((i) => !i.削除)
  return JSON.stringify({
    作成日: today, 件数: items.length,
    items: items.map((i) => ({
      区分: i.区分, 科目: i.科目, 出典: i.出典, 大問: i.大問, 設問: i.設問, 分野: i.分野, 型: i.型, 得点: i.得点, 満点: i.満点,
      失点の原因: i.失点の原因, 次にやること: i.次にやること, 優先度: i.優先度, id: i.id, 状態: statusOf(i),
      解き直し記録: i.記録.map(({ rid, 日付, 結果, 時間分, メモ, at }) => ({ 日付, 結果, 時間分, メモ, rid, at })),
    })),
  }, null, 1)
}

const keep = <T,>(a: T) => a
/** ご褒美まわり。spins と buys は追記だけなので和集合、ほかは新しいほう */
function mergeRewards(s: AppState, o: AppState): Partial<AppState> {
  const out: Partial<AppState> = {}
  const two = <K extends 'pos' | 'extras' | 'shop' | 'spins' | 'buys' | '単元の記録' | 'reviews' | 'messages' | 'proposals'>(k: K, f: (x: never, y: never) => never) => {
    if (s[k] || o[k]) (out as Record<string, unknown>)[k] = mergeById((s[k] ?? []) as { id: string }[], (o[k] ?? []) as { id: string }[], f as never)
  }
  two('pos', newer as never)
  two('extras', newer as never)
  two('shop', newer as never)
  two('spins', keep as never)
  // まとめた古いスロットの記録：あとでまとめたほうを残し、それより前の記録はどちらから来ても数えない
  const sa = s.スロット集計 ?? null, sb = okSummary(o.スロット集計) ? o.スロット集計 : null
  const sum = !sa ? sb : !sb ? sa : sb.前 > sa.前 || (sb.前 === sa.前 && sb.at > sa.at) ? sb : sa
  if (sum) {
    out.スロット集計 = sum
    out.spins = (out.spins ?? s.spins ?? []).filter((z) => z.at >= sum.前)
  }
  two('buys', keep as never)
  two('単元の記録', newer as never)
  two('reviews', newer as never)
  two('messages', mergeMessage as never)
  two('proposals', ((a: PlanProposal, b: PlanProposal) => ((a.状態 === '待ち') !== (b.状態 === '待ち') ? (a.状態 === '待ち' ? b : a) : b.at >= a.at ? b : a)) as never)
  const ua = s.units, ub = o.units && Array.isArray(o.units.list) && typeof o.units.at === 'number' ? o.units : null
  if (ua || ub) out.units = !ua ? ub : !ub ? ua : newer(ua, ub)
  const a = s.予定外タイマー, b = o.予定外タイマー
  if (a || b) out.予定外タイマー = !a ? b : !b ? a : newer(a, b)
  const x = s.志望校, y = okSchool(o.志望校) ? o.志望校 : null
  if (x || y) out.志望校 = !x ? y : !y ? x : newer(x, y)
  return out
}

const okSummary = (v: unknown): v is SpinSummary => isObj(v) && ['前', '費用', 'コイン', '回転', 'BIG', 'REG', '区切り後', 'at'].every((k) => typeof v[k] === 'number' && Number.isFinite(v[k] as number))

const okSchool = (v: unknown): v is { 名前: string; at: number } => isObj(v) && typeof v.名前 === 'string' && typeof v.at === 'number'

/** 志望校の名前。決めていなければ「志望校」 */
export const schoolName = (s: AppState) => s.志望校?.名前.trim() || '志望校'

/** 志望校の名前を決める（空なら決めていない状態に戻す。20文字まで） */
export const setSchool = (s: AppState, 名前: string, at = Date.now()): AppState => ({ ...s, 志望校: { 名前: 名前.trim().slice(0, 20), at } })
