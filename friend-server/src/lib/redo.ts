import type { RedoItem, RedoRecord, Status } from './types'

type Event = { 日付: string; at: number; rec?: RedoRecord; manual?: Status }

const events = (it: RedoItem): Event[] => {
  const ev: Event[] = it.記録.map((r) => ({ 日付: r.日付, at: r.at, rec: r }))
  if (it.手動) ev.push({ 日付: it.手動.日付, at: it.手動.at, manual: it.手動.状態 })
  return ev.sort((a, b) => a.日付.localeCompare(b.日付) || a.at - b.at)
}

/**
 * 記録を古い順にたどって状態を決める。
 * ○が2回続いたら「できた」。「できた」の後でも △× なら「解き直し中」に戻る。
 * until を渡すと、その日の終わりの状態になる。
 */
export function statusOf(it: RedoItem, until?: string): Status {
  let s = it.初期状態
  let streak = 0
  for (const e of events(it)) {
    if (until && e.日付 > until) break
    if (e.manual) {
      s = e.manual
      streak = 0
    } else if (e.rec!.結果 === '○') {
      streak++
      if (streak >= 2) s = 'できた'
      else if (s !== 'できた') s = '解き直し中'
    } else {
      streak = 0
      s = '解き直し中'
    }
  }
  return s
}

export const lastRecordDate = (it: RedoItem) => it.記録.reduce<string | null>((m, r) => (!m || r.日付 > m ? r.日付 : m), null)

/** 満点か得点が分からないものは null（集計に入れない） */
export const lossOf = (it: RedoItem): number | null => (it.得点 == null || it.満点 == null ? null : Math.max(0, it.満点 - it.得点))

/** 古い順：まだ解いていないもの（ファイルの順）→ 最後に解いた日が古いもの */
export const byOldest = (a: RedoItem, b: RedoItem) =>
  (lastRecordDate(a) ?? '').localeCompare(lastRecordDate(b) ?? '') || a.順 - b.順

/**
 * 今日の解き直し。優先度Aで「できた」以外から n 件。
 * 科目を順番に回す：最後に解いた日が古い科目から1問ずつ。科目の中では古い順。
 * 共テ最終日（その日を含む）までは共テの問題を、その後は共テ以外の問題を先に出す。
 * 今日つけた記録は無いものとして選ぶので、記録しても一覧が入れ替わらない。
 */
export function todaysRedo(items: RedoItem[], today: string, 共テ最終日: string | null = null, n = 3): RedoItem[] {
  const 共テ優先 = 共テ最終日 != null && today <= 共テ最終日
  const groups = new Map<string, { 後回し: boolean; last: string; list: { i: RedoItem; before: RedoItem }[] }>()
  for (const i of items) {
    if (i.削除) continue
    const before = { ...i, 記録: i.記録.filter((r) => r.日付 < today), 手動: i.手動 && i.手動.日付 < today ? i.手動 : null }
    const key = `${i.区分}|${i.科目}`
    const g = groups.get(key) ?? { 後回し: 共テ最終日 != null && (i.区分 === '共テ') !== 共テ優先, last: '', list: [] }
    groups.set(key, g)
    const d = lastRecordDate(before) ?? ''
    if (d > g.last) g.last = d
    if (i.優先度 === 'A' && statusOf(before) !== 'できた') g.list.push({ i, before })
  }
  const out: RedoItem[] = []
  for (const 後回し of [false, true]) {
    const gs = [...groups.values()].filter((g) => g.後回し === 後回し && g.list.length)
    gs.forEach((g) => g.list.sort((x, y) => byOldest(x.before, y.before)))
    gs.sort((x, y) => x.last.localeCompare(y.last) || x.list[0].i.順 - y.list[0].i.順)
    const deepest = Math.max(0, ...gs.map((g) => g.list.length))
    for (let k = 0; k < deepest && out.length < n; k++) for (const g of gs) if (g.list[k] && out.length < n) out.push(g.list[k].i)
  }
  return out
}

/** 「内容説明（④・③）」→「内容説明」。全体がかっこのときは中身を使う */
export const baseName = (s: string) => {
  const t = s.replace(/（[^（）]*）/g, '').trim()
  return t || s.replace(/^（|）$/g, '').trim() || '未設定'
}

/** 半角の IA・IIBC と全角の ⅠA・ⅡBC を同じ科目として扱い、表示は全角にそろえる */
export const normalizeSubject = (s: string) =>
  s.normalize('NFKC').trim().replace(/^数学?(II|I)(BC|A|B|C)$/, (_, r, t) => `数学${r === 'II' ? 'Ⅱ' : 'Ⅰ'}${t}`)

export interface Bar {
  name: string
  残り: number
  できた: number
  合計: number
}

/** 分類ごとの件数か失点の合計。残りの多い順 */
export function aggregate(items: RedoItem[], key: '型' | '分野', metric: '件数' | '失点'): Bar[] {
  const m = new Map<string, Bar>()
  for (const it of items) {
    const v = metric === '件数' ? 1 : lossOf(it)
    if (v == null) continue
    const name = baseName(it[key])
    const b = m.get(name) ?? { name, 残り: 0, できた: 0, 合計: 0 }
    if (statusOf(it) === 'できた') b.できた += v
    else b.残り += v
    b.合計 += v
    m.set(name, b)
  }
  return [...m.values()].filter((b) => b.合計 > 0).sort((a, b) => b.残り - a.残り || b.合計 - a.合計)
}

/** 日ごとの残り（件数・失点） */
export function remainingTrend(items: RedoItem[], days: string[], metric: '件数' | '失点') {
  return days.map((date) => {
    let 残り = 0
    for (const it of items) {
      const v = metric === '件数' ? 1 : lossOf(it)
      if (v != null && statusOf(it, date) !== 'できた') 残り += v
    }
    return { date, 残り }
  })
}
