import { addDays, diffDays, md, weekday } from './date'
import { examDate, hoursOf, isProtected, lastKyotsu, overdue, parseTask, rawTask, tasksOn } from './plan'
import { statusOf, todaysRedo } from './redo'
import { lateUnits, unitRows } from './units'
import type { AiBackup, AppState, PlanDay, Status, Task, TaskKind } from './types'

// ---- AIが返す変更案（仕様書の形） ----
export interface Change {
  date: string
  欄: TaskKind
  操作: '追加' | '削除' | '置換' | '移動'
  対象: string
  新しい内容: string
  移動先: string
}
export interface Proposal {
  説明: string
  変更: Change[]
  解き直しの更新: { id: string; 状態: Status }[]
}

// 通信では英字の名前を使い、受け取ってから仕様書の形に直す（日本語の項目名で失敗しないように）
const OPS = { add: '追加', delete: '削除', replace: '置換', move: '移動' } as const
const COLS = { yotei: '予定', kyotsu: '共テ', niji: '二次' } as const
const STATES = { todo: '未着手', doing: '解き直し中', done: 'できた' } as const
const text = (description: string) => ({ type: 'STRING', description })
export const SCHEMA = {
  type: 'OBJECT',
  properties: {
    message: text('本人に見せる短い説明。変更の理由を必ず含める。日本語で3文以内'),
    changes: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          date: text('変更する日 YYYY-MM-DD。移動のときは元の日'),
          column: { type: 'STRING', enum: Object.keys(COLS), description: 'yotei=予定、kyotsu=共テ、niji=二次' },
          op: { type: 'STRING', enum: Object.keys(OPS) },
          target: text('delete・replace・move のとき、元のタスクの文字列をそのまま写す。add のときは空文字'),
          content: text('add・replace のとき、新しいタスク。末尾に必ず（1.5h）の形で時間を付ける。ほかは空文字'),
          to: text('move のとき、移動先の日 YYYY-MM-DD。ほかは空文字'),
        },
        required: ['date', 'column', 'op', 'target', 'content', 'to'],
      },
    },
    redo: {
      type: 'ARRAY',
      items: { type: 'OBJECT', properties: { id: text('解き直しの id'), status: { type: 'STRING', enum: Object.keys(STATES) } }, required: ['id', 'status'] },
    },
  },
  required: ['message', 'changes', 'redo'],
}

export function parseProposal(raw: string): Proposal {
  let j: { message?: unknown; changes?: unknown; redo?: unknown }
  try {
    j = JSON.parse(raw.replace(/^\s*```(?:json)?|```\s*$/g, ''))
  } catch {
    throw new Error('AIの返事を読み取れませんでした。もう一度送ってください')
  }
  if (typeof j?.message !== 'string') throw new Error('AIの返事の形が正しくありません。もう一度送ってください')
  const list = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : [])
  const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  return {
    説明: j.message,
    変更: list(j.changes).map((c) => ({
      date: s(c.date), 欄: COLS[c.column as keyof typeof COLS], 操作: OPS[c.op as keyof typeof OPS], 対象: s(c.target), 新しい内容: s(c.content), 移動先: s(c.to),
    })),
    解き直しの更新: list(j.redo).map((r) => ({ id: s(r.id), 状態: STATES[r.status as keyof typeof STATES] })),
  }
}

// ---- AIに渡すもの ----
export const SYSTEM = `あなたは受験生本人の学習計画を調整する係です。本人の話を聞き、計画の変更案を作ります。反映するかどうかは本人が決めます。

守るルール
- 「動かさない日」のタスクは、足す・消す・置き換える・移す、のどれもしない。移動先にもしない。
- 1日の合計時間は、その日の上限を超えない。元の合計と上限は渡したデータにある。移す前に、移動先の空きを計算する。
- 共通テストが終わるまでは、共テの勉強だけにする。二次のタスクを足したり、共テ前の日へ移したりしない。
- 数学の検算ログと、記述の書き直しの添削は、消さない・短くしない。
- 変更には理由を付ける。message に「何を、なぜ」を短く書く。
- 渡した期間の外の日は変えない。できたタスクは変えない。

考え方
- 「今日は〇時間しかない」ときは、残すものを優先度で選び、入りきらない分は空きのある日へ移す。空きがなければ、重要でないものを消して、消したと書く。毎日枠は翌日にもあるので、移さずに消す。
- 「〇〇が終わった」ときは、終わった分のタスクを先の日から消す。空いた時間に何を入れるかは、優先度Aの残りが多い科目から提案する。
- 特定の分野が崩れたと言われたら、その分野の解き直しを、空きのある日に足す。
- target は、渡したタスクの文字列を1字も変えずに写す。
- 変更が要らない質問や、情報が足りないときは、changes を空にして message で答えるか、1つだけ聞き返す。
- できると分からないことを約束しない。励ましや前置きは要らない。`

const WINDOW = 7
const inWindow = (today: string) => addDays(today, WINDOW)

export function buildContext(s: AppState, today: string): string {
  const days = (from: string, to: string) => s.days.filter((d) => d.date >= from && d.date <= to)
  const week = addDays(today, -7)
  const left = (d: string | null) => (d ? diffDays(today, d) : null)
  const last = lastKyotsu(s.days)
  const open = s.items.filter((i) => !i.削除 && i.優先度 === 'A' && statusOf(i) !== 'できた')
  const count: Record<string, number> = {}
  open.forEach((i) => (count[`${i.区分} ${i.科目}`] = (count[`${i.区分} ${i.科目}`] ?? 0) + 1))
  // 「今日の解き直し」と同じ順（科目を順番に回す）。今日の記録も数えるため、翌日の時点で選ぶ
  const top = todaysRedo(s.items, addDays(today, 1), last, 20)
  return JSON.stringify({
    今日: `${today}（${weekday(today)}）`,
    共通テストまでの日数: left(examDate(s.days, '共テ')),
    二次までの日数: left(examDate(s.days, '二次')),
    計画: days(today, inWindow(today)).map((d) => {
      const t = tasksOn(s.tasks, d.date)
      const total = hoursOf(t)
      return {
        date: d.date, 曜: weekday(d.date), 区分: d.区分, 動かさない日: d.動かさない, 上限h: d.上限h, 合計h: total, 空きh: Math.max(0, Math.round((d.上限h - total) * 100) / 100), 予定のメモ: d.予定,
        タスク: t.map((x) => ({ 欄: x.種類, 文: rawTask(x), できた: x.できた })),
      }
    }),
    終わらずに残っているタスク: overdue(s.tasks, s.days, today).map((t) => ({ date: t.日, 欄: t.種類, 文: rawTask(t) })),
    直近7日の実績: {
      できたタスク: s.tasks.filter((t) => !t.削除 && t.できた && t.日 >= week && t.日 <= today).map((t) => ({ date: t.日, 文: t.文, 予定h: t.時間h, 実際の分: t.実際の分 })),
      解き直し: s.items.filter((i) => !i.削除).flatMap((i) => i.記録.filter((r) => r.日付 >= week).map((r) => ({ date: r.日付, 科目: i.科目, 分野: i.分野, 結果: r.結果, 分: r.時間分 }))),
    },
    直近7日の振り返り: (s.reviews ?? []).filter((r) => r.id >= week && r.id <= today).sort((a, b) => a.id.localeCompare(b.id)).map((r) => ({
      date: r.id,
      終わらなかった: r.タスク.filter((t) => t.結果 !== 'できた').map((t) => `${t.id.split('|')[2] ?? t.id}（${t.結果}）`),
      計画外: r.計画外.map((x) => `${x.科目} ${x.種別}：${x.内容} ${x.分}分`),
      苦手かも: r.苦手.map((x) => `${x.科目} ${x.分野} ${x.メモ}`.trim()),
      点数: r.点数.map((x) => `${x.科目} ${x.セット} ${x.率}%`),
      明日の使える時間h: r.明日h,
      体調: r.体調,
    })),
    遅れている単元: lateUnits(unitRows(s), today).slice(0, 30).map((u) => ({ 科目: u.科目, 教材: u.教材, 単元: u.単元, 予定: u.予定_開始, 済: `${u.済}/${u.目標}` })),
    優先度Aの残り件数: count,
    優先度Aの上位20件: top.map((i) => ({ id: i.id, 区分: i.区分, 科目: i.科目, 問題: `${i.大問} ${i.設問}`.trim(), 分野: i.分野, 型: i.型, 次にやること: i.次にやること })),
  })
}

// ---- 検査 ----
export interface Diff {
  date: string
  欄: TaskKind
  消す?: string
  足す?: string
  注?: string
}
export interface Checked {
  errors: string[]
  diffs: Diff[]
  totals: { date: string; 前: number; 後: number; 上限: number }[]
  tasks: Task[]
  backup: AiBackup
}

const norm = (s: string) => s.normalize('NFKC').replace(/\s/g, '')
function find(list: Task[], 欄: TaskKind, 対象: string): Task | undefined {
  const pools = [list.filter((t) => t.種類 === 欄), list]
  const want = norm(対象)
  const body = norm(parseTask(対象).文)
  if (!body) return undefined
  for (const pool of pools) {
    const exact = pool.find((t) => norm(rawTask(t)) === want)
    if (exact) return exact
    const same = pool.filter((t) => norm(t.文) === body)
    if (same.length === 1) return same[0]
  }
  return undefined
}

/** 変更案を仮に反映してみて、ルールに反するものを全部挙げる。errors が空のときだけ適用してよい */
/** window：今日から何日先まで変えてよいか（アプリ内AIは7日、Museは計画の最後まで） */
export function checkProposal(s: AppState, p: Proposal, today: string, now: number, window = WINDOW): Checked {
  const errors: string[] = []
  const diffs: Diff[] = []
  const touched = new Map<string, Task>()
  const added: string[] = []
  const dates = new Set<string>()
  const last = lastKyotsu(s.days)
  let tasks = s.tasks
  const dayOf = (d: string): PlanDay | undefined => s.days.find((x) => x.date === d)

  /** 変更先にしてよい日か */
  const checkDay = (d: string, 欄: TaskKind): string | null => {
    const day = dayOf(d)
    if (!day) return `${d || '日付なし'} は計画にない日です`
    if (d < today) return `${md(d)} は過ぎた日です`
    if (d > addDays(today, window)) return `${md(d)} は${window}日より先なので変えられません`
    if (day.動かさない) return `${md(d)} は動かさない日です`
    if (欄 === '二次' && last && d <= last) return `${md(d)} は共テ前なので、二次のタスクは入れられません`
    if (欄 === '共テ' && last && d > last) return `${md(d)} は共テの後なので、共テのタスクは入れられません`
    return null
  }
  const checkContent = (c: string): string | null => {
    const { 文, 時間h } = parseTask(c)
    if (!文) return '新しいタスクの内容が空です'
    if (時間h == null || 時間h <= 0) return `「${文}」に時間（1.5h の形）がありません`
    return null
  }
  const edit = (t: Task, patch: Partial<Task>) => {
    if (!touched.has(t.id) && !added.includes(t.id)) touched.set(t.id, t)
    tasks = tasks.map((x) => (x.id === t.id ? { ...x, ...patch, at: now } : x))
  }

  p.変更.forEach((c, n) => {
    if (!c.欄 || !c.操作) return void errors.push(`${n + 1}つ目の変更の形が正しくありません`)
    const fail = (e: string | null) => {
      if (e) errors.push(e)
      return e != null
    }
    if (c.操作 === '追加') {
      if (fail(checkDay(c.date, c.欄)) || fail(checkContent(c.新しい内容))) return
      const id = `ai|${now}|${n}`
      tasks = [...tasks, { id, 元の日: c.date, 日: c.date, 種類: c.欄, ...parseTask(c.新しい内容), できた: false, 実際の分: null, at: now }]
      added.push(id)
      dates.add(c.date)
      diffs.push({ date: c.date, 欄: c.欄, 足す: c.新しい内容 })
      return
    }
    const day = dayOf(c.date)
    if (!day) return void errors.push(`${c.date || '日付なし'} は計画にない日です`)
    if (day.動かさない) return void errors.push(`${md(c.date)} は動かさない日です`)
    if (c.date > addDays(today, window)) return void errors.push(`${md(c.date)} は${window}日より先なので変えられません`)
    const t = find(tasksOn(tasks, c.date), c.欄, c.対象)
    if (!t) return void errors.push(`${md(c.date)} に「${c.対象}」が見つかりません`)
    if (t.できた) return void errors.push(`「${t.文}」はもうできているので変えられません`)
    const raw = rawTask(t)
    if (c.操作 === '削除') {
      if (isProtected(t)) return void errors.push(`「${t.文}」は削らない決まりです（検算ログ・添削）`)
      edit(t, { 削除: true })
      dates.add(c.date)
      diffs.push({ date: c.date, 欄: t.種類, 消す: raw })
    } else if (c.操作 === '置換') {
      const next = parseTask(c.新しい内容)
      if (isProtected(t) && (!isProtected({ ...t, ...next }) || (next.時間h ?? Infinity) < (t.時間h ?? 0))) return void errors.push(`「${t.文}」は削らない決まりです（検算ログ・添削）`)
      if (fail(checkDay(c.date, t.種類)) || fail(checkContent(c.新しい内容))) return
      edit(t, next)
      dates.add(c.date)
      diffs.push({ date: c.date, 欄: t.種類, 消す: raw, 足す: c.新しい内容 })
    } else {
      if (c.移動先 === c.date) return void errors.push(`「${t.文}」の移動先が同じ日です`)
      if (fail(checkDay(c.移動先, t.種類))) return
      edit(t, { 日: c.移動先 })
      dates.add(c.date).add(c.移動先)
      diffs.push({ date: c.date, 欄: t.種類, 消す: raw, 注: `${md(c.移動先)}へ移す` }, { date: c.移動先, 欄: t.種類, 足す: raw, 注: `${md(c.date)}から` })
    }
  })

  const totals = [...dates].sort().map((date) => ({ date, 前: hoursOf(tasksOn(s.tasks, date)), 後: hoursOf(tasksOn(tasks, date)), 上限: dayOf(date)!.上限h }))
  for (const t of totals) if (t.後 > t.上限 && t.後 > t.前) errors.push(`${md(t.date)} の合計が${t.後}hになり、上限${t.上限}hを超えます`)

  const items: AiBackup['items'] = []
  for (const u of p.解き直しの更新) {
    const it = s.items.find((i) => i.id === u.id && !i.削除)
    if (!it) errors.push(`解き直し ${u.id || '（番号なし）'} が見つかりません`)
    else if (!u.状態) errors.push(`解き直し ${u.id} の状態が正しくありません`)
    else if (statusOf(it) !== u.状態) items.push({ id: u.id, 前: statusOf(it), 後: u.状態 })
  }
  return { errors, diffs: diffs.sort((a, b) => a.date.localeCompare(b.date)), totals, tasks, backup: { at: now, 説明: p.説明, tasks: [...touched.values()], added, items } }
}

const setStatus = (s: AppState, m: Map<string, Status>, today: string, now: number) =>
  m.size ? s.items.map((i) => (m.has(i.id) ? { ...i, 手動: { 状態: m.get(i.id)!, 日付: today, at: now } } : i)) : s.items

/** 検査を通った変更案を反映する。反映前の内容を1つだけ控えておく */
export function applyChecked(s: AppState, c: Checked, today: string): AppState {
  if (c.errors.length) throw new Error('ルールに反する変更は反映できません')
  return { ...s, tasks: c.tasks, items: setStatus(s, new Map(c.backup.items.map((i) => [i.id, i.後])), today, c.backup.at), AI控え: c.backup }
}

/** 1つ前に戻す。反映した後につけたチェックと時間は残す */
export function undoAi(s: AppState, today: string, now: number): AppState {
  const b = s.AI控え
  if (!b) return s
  const old = new Map(b.tasks.map((t) => [t.id, t]))
  return {
    ...s,
    tasks: s.tasks.map((t) => {
      const o = old.get(t.id)
      if (o) return { ...t, 日: o.日, 文: o.文, 時間h: o.時間h, 分割: o.分割, 削除: o.削除 ?? false, at: now }
      return b.added.includes(t.id) ? { ...t, 削除: true, at: now } : t
    }),
    items: setStatus(s, new Map(b.items.map((i) => [i.id, i.前])), today, now),
    AI控え: null,
  }
}
