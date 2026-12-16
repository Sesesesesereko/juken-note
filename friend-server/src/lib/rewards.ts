import { bossIncome } from './bounty'
import { addDays } from './date'
import type { AppState, Task } from './types'

// ご褒美：メダルとコインは保存せず、記録と予定から毎回数える

export const REWARD_START = '2026-12-13'
/** スロット1回のメダル（2026-12-17 から6） */
export const SPIN_COST = 6
const OLD_SPIN_COST = 3
/** いまの記録の版 */
export const V = 3 as const
/** お金の単位：版ごとに、いまのコインに直す倍率（v なし＝12/16まで、v2＝12/16、v3＝12/17から） */
export const unit = (r: { v?: number }) => (r.v === 3 ? 1 : r.v === 2 ? 50 : 0.5)
/** perHour：終わったタスク1つにつき、時間1時間あたり。noHour：時間の書いていないタスク */
export const MEDAL = { pos: 30, plan: 90, extraMin: 3, extraMax: 120, perHour: 10, noHour: 5 }

/** 終わったタスク1つでもらえるメダル：見積もり1時間で10枚（四捨五入）。時間のないタスクは5枚 */
export const taskMedals = (t: Pick<Task, '時間h'>) => (t.時間h == null ? MEDAL.noHour : Math.round(t.時間h * MEDAL.perHour))

export function dayMedals(s: AppState, date: string): { pos: number; task: number; plan: number; extra: number; total: number } {
  if (date < REWARD_START) return { pos: 0, task: 0, plan: 0, extra: 0, total: 0 }
  const pos = (s.pos ?? []).some((p) => p.日付 === date && !p.削除) ? MEDAL.pos : 0
  const tasks = s.tasks.filter((t) => t.日 === date && !t.削除)
  // 終わらずに先の日へ移したタスクは、元の日の「やり残し」として数える
  const putOff = s.tasks.some((t) => t.元の日 === date && t.日 > date && !t.削除 && !t.できた)
  const task = tasks.filter((t) => t.できた).reduce((a, t) => a + taskMedals(t), 0)
  const plan = tasks.length && tasks.every((t) => t.できた) && !putOff ? MEDAL.plan : 0
  const min = (s.extras ?? []).filter((e) => e.日付 === date && !e.削除).reduce((a, e) => a + e.分, 0)
  const extra = Math.min(MEDAL.extraMax, Math.floor(min / MEDAL.extraMin))
  return { pos, task, plan, extra, total: pos + task + plan + extra }
}

/** メダルがもらえる可能性のある日（始めた日から今日まで、記録か予定がある日） */
function medalDays(s: AppState, today: string): string[] {
  const days = new Set<string>()
  for (const p of s.pos ?? []) days.add(p.日付)
  for (const e of s.extras ?? []) days.add(e.日付)
  for (const t of s.tasks) days.add(t.日)
  return [...days].filter((d) => d >= REWARD_START && d <= today)
}

export function wallet(s: AppState, today: string): { medals: number; coins: number; earned: number; streak: number } {
  const got = medalDays(s, today).reduce((a, d) => a + dayMedals(s, d).total, 0)
  const spins = s.spins ?? []
  const base = s.スロット集計
  const raw = (base ? base.コイン * unit(base) : 0) + spins.reduce((a, x) => a + x.コイン * unit(x), 0) + bossIncome(s, today)
  const spent = (s.buys ?? []).reduce((a, b) => a + b.値段 * unit(b), 0)
  // 前の版の記録で端数が出るので、切り捨てて整数にする
  const earned = Math.floor(raw + 1e-6)
  const has = new Set((s.pos ?? []).filter((p) => !p.削除).map((p) => p.日付))
  let d = has.has(today) ? today : addDays(today, -1)
  let streak = 0
  while (has.has(d)) {
    streak++
    d = addDays(d, -1)
  }
  return { medals: got - (base?.費用 ?? 0) - spins.reduce((a, x) => a + (x.費用 ?? OLD_SPIN_COST), 0), coins: Math.floor(raw - spent + 1e-6), earned, streak }
}

export function buy(s: AppState, today: string, itemId: string, now: number, id: string): AppState {
  const shop = (s.shop ?? []).find((i) => i.id === itemId && !i.削除)
  const item = CATALOG.find((c) => c.id === itemId) ?? shop
  if (!item) throw new Error("その商品はありません")
  const price = shop ? Math.max(1, Math.round(shop.値段 * unit(shop))) : item.値段
  if (wallet(s, today).coins < price) throw new Error("コインが足りません")
  return { ...s, buys: [...(s.buys ?? []), { id, at: now, 商品id: item.id, 名前: item.名前, 値段: price, v: V }] }
}

// ---- 予定外の勉強のタイマー ----

export function startExtra(s: AppState, 科目: string, 内容: string, now: number): AppState {
  if (!科目.trim()) throw new Error('科目を入れてください')
  return { ...s, 予定外タイマー: { 開始: now, 科目: 科目.trim().slice(0, 30), 内容: 内容.trim().slice(0, 100), at: now } }
}

/** 止めて、計った分（1〜600分）を今日の予定外の勉強に足す */
export function stopExtra(s: AppState, today: string, now: number): { state: AppState; 分: number } {
  const t = s.予定外タイマー
  if (!t || t.開始 == null) return { state: s, 分: 0 }
  const 分 = Math.min(600, Math.floor((now - t.開始) / 60000))
  const extras = s.extras ?? []
  const next: AppState = { ...s, 予定外タイマー: { ...t, 開始: null, at: now } }
  if (分 >= 1) next.extras = [...extras, { id: `e${t.開始.toString(36)}`, 日付: today, 科目: t.科目, 内容: t.内容, 分, at: now, 削除: false }]
  return { state: next, 分 }
}

/** コインは円で見せる（1コイン＝10円）。記録はコインのまま */
export const toYen = (coins: number) => Math.round(coins) * 10

// ---- 商品取引所：最初から並んでいる景品。値段はコイン（1コイン＝10円） ----
export interface Prize {
  id: string
  名前: string
  値段: number
  /** 絵の名前（PrizeArt で描く） */
  絵: string
  区分: '今すぐ' | '受験後'
  説明: string
}
export const CATALOG: Prize[] = [
  { id: 'c-gacha', 名前: 'ガチャガチャ 3回', 値段: 750, 絵: 'gacha', 区分: '今すぐ', 説明: '推しが出るまで…は3回まで' },
  { id: 'c-sleepin', 名前: '朝30分 寝坊していい券', 値段: 1000, 絵: 'sleep', 区分: '今すぐ', 説明: '休みの日に1回。目覚ましを30分遅く' },
  { id: 'c-video', 名前: '好きな動画 1時間 見放題', 値段: 1500, 絵: 'video', 区分: '今すぐ', 説明: '罪悪感ゼロで見ていい1時間' },
  { id: 'c-sweets', 名前: 'コンビニの新作スイーツ', 値段: 1500, 絵: 'cake', 区分: '今すぐ', 説明: '気になってたあれを1つ' },
  { id: 'c-gamehour', 名前: 'ゲーム 1時間 解禁', 値段: 2000, 絵: 'game', 区分: '今すぐ', 説明: 'ログボだけじゃなく、ちゃんと遊ぶ' },
  { id: 'c-boba', 名前: 'タピオカ・好きなドリンク', 値段: 2500, 絵: 'boba', 区分: '今すぐ', 説明: 'トッピング増しもOK' },
  { id: 'c-frappe', 名前: 'カフェの新作フラペチーノ', 値段: 3250, 絵: 'cafe', 区分: '今すぐ', 説明: 'カスタム自由・サイズ最大で' },
  { id: 'c-kakin', 名前: 'スマホゲーの課金 1,000円分', 値段: 5000, 絵: 'phone', 区分: '今すぐ', 説明: 'ガチャでもスキンでも' },
  { id: 'c-manga', 名前: '読みたかった漫画 2冊', 値段: 6000, 絵: 'manga', 区分: '今すぐ', 説明: '新刊でも、一気読み用でも' },
  { id: 'c-cosme', 名前: 'ちょっといいコスメ・ヘアケア', 値段: 7500, 絵: 'cosme', 区分: '今すぐ', 説明: 'リップ・ワックス・ヘアオイルなど' },
  { id: 'c-sushi', 名前: '回転寿司 好きなだけ', 値段: 10000, 絵: 'sushi', 区分: '今すぐ', 説明: '皿の枚数を気にしない日' },
  { id: 'c-oshi', 名前: '推しのグッズ 1つ', 値段: 10000, 絵: 'star', 区分: '今すぐ', 説明: 'アクスタ・缶バッジ・タオルなど' },
  { id: 'c-karaoke', 名前: 'カラオケ フリータイム', 値段: 7500, 絵: 'mic', 区分: '受験後', 説明: '友だちと声が枯れるまで' },
  { id: 'c-clothes', 名前: '好きな服 ひとそろい', 値段: 25000, 絵: 'shirt', 区分: '受験後', 説明: '春から着る服を全身で' },
  { id: 'c-game', 名前: 'ゲームソフト 1本', 値段: 30000, 絵: 'game', 区分: '受験後', 説明: '受験が終わったら思いきり' },
  { id: 'c-sneaker', 名前: '欲しかったスニーカー', 値段: 35000, 絵: 'sneaker', 区分: '受験後', 説明: '新しい通学路はこれで' },
  { id: 'c-earphone', 名前: 'ワイヤレスイヤホン', 値段: 40000, 絵: 'earphone', 区分: '受験後', 説明: 'ノイキャン付きのいいやつ' },
  { id: 'c-themepark', 名前: 'テーマパークで1日遊ぶ', 値段: 50000, 絵: 'ticket', 区分: '受験後', 説明: 'チケット代＋食べ歩き' },
  { id: 'c-travel', 名前: '卒業旅行の資金 1万円', 値段: 50000, 絵: 'travel', 区分: '受験後', 説明: '友だちとの旅行の足しに' },
  { id: 'c-live', 名前: '推しのライブに行く', 値段: 60000, 絵: 'penlight', 区分: '受験後', 説明: 'チケット＋グッズ＋交通費' },
]

// ---- おすすめのご褒美（景品）。1コイン＝10円。1日がんばると、およそ1,000〜1,500コイン ----

export const SHOP_PRESETS: [名前: string, 値段: number][] = [
  ['駄菓子 10個', 500],
  ['好きなジュース 1本', 750],
  ['コンビニスイーツ', 1500],
  ['お菓子の詰め合わせ', 2500],
  ['ギフト券 500円分', 2500],
  ['好きな漫画 1冊', 3000],
  ['カフェの好きなドリンク', 3500],
  ['ちょっといいシャーペン', 4000],
  ['図書カード 1,000円分', 5000],
  ['コンビニで1,000円分 好きなもの', 5000],
  ['推しのグッズ 1つ', 10000],
  ['ギフト券 3,000円分', 15000],
  ['お取り寄せグルメ', 15000],
  ['好きな服 1着', 25000],
  ['受験後：ゲームソフト 1本', 30000],
  ['受験後：ワイヤレスイヤホン', 40000],
  ['受験後：旅行券 1万円分', 50000],
]

/** おすすめのご褒美を、まだショップにない名前の分だけ並べる */
export function addPresets(s: AppState, now: number): { state: AppState; added: number } {
  const have = new Set((s.shop ?? []).filter((i) => !i.削除).map((i) => i.名前))
  const add = SHOP_PRESETS.filter(([名前]) => !have.has(名前)).map(([名前, 値段], k) => ({ id: `p${now.toString(36)}-${k}`, 名前, 値段, at: now, 削除: false, v: V }))
  return { state: add.length ? { ...s, shop: [...(s.shop ?? []), ...add] } : s, added: add.length }
}
