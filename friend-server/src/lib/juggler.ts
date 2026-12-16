import { SPIN_COST, wallet } from './rewards'
import type { AppState, Spin, SpinSummary } from './types'

// ジャグラー風のスロット。抽選はレバーを引いた瞬間。リールは押した位置から最大4コマ滑って、抽選の結果に合わせて止まる。
// ボーナスが成立するとランプが光り（ペカる）、7をそろえるまで持ち越す。

export type Sym = '7' | 'BAR' | 'ぶどう' | 'リプレイ' | 'チェリー' | 'ベル' | '星'
const G = 'ぶどう', R = 'リプレイ', C = 'チェリー', L = 'ベル', S = '星', B = 'BAR'
/** 中段の位置 i のとき、上段は i+1、下段は i-1（下へ流れる） */
export const STRIPS: Sym[][] = [
  [G, '7', R, C, G, B, R, L, G, '7', R, S, G, C, R, B, G, L, R, S, '7'],
  [G, '7', R, L, G, B, R, S, G, '7', R, B, G, L, R, S, G, '7', R, B, L],
  [G, B, R, '7', G, L, R, S, G, B, R, '7', G, L, R, S, G, B, R, '7', S],
]
export const SLIP = 4
const N = 21
export const at = (r: number, i: number): Sym => STRIPS[r][((i % N) + N) % N]
export const center = at

/** 当たりの線（中段の位置からのずれ）。0 中段、1 上段、2 下段、3 左上→右下、4 左下→右上 */
export const LINES: [number, number, number][] = [[0, 0, 0], [1, 1, 1], [-1, -1, -1], [1, 0, -1], [-1, 0, 1]]
/** 止まった位置（中段）から、5本の線それぞれに並ぶ絵柄 */
export const linesOf = (stops: number[]): Sym[][] => LINES.map((d) => d.map((o, r) => at(r, stops[r] + o)))

export const ROLES = ['はずれ', 'ぶどう', 'リプレイ', 'チェリー', 'ベル', '星'] as const
export const BONUS_ROLES = ['BIG', 'REG'] as const
type Small = (typeof ROLES)[number]
type Bonus = (typeof BONUS_ROLES)[number]
export type Outcome = Small | Bonus

/** 1/65536 単位の当選の重さ（ボーナスは7のつく日に2倍） */
const WEIGHT: [Outcome, number][] = [
  ['BIG', 1456], // 約1/45
  ['REG', 728], // 約1/90（BIGと合わせて約1/30）
  ['ぶどう', 10923], // 約1/6
  ['リプレイ', 8978], // 約1/7.3
  ['チェリー', 1820], // 約1/36
  ['ベル', 66],
  ['星', 66],
]
export const PAY: Record<Outcome, number> = { BIG: 660, REG: 260, ぶどう: 10, チェリー: 20, ベル: 150, 星: 150, リプレイ: 0, はずれ: 0 }
/** ボーナス中に回せるゲーム数（コインはそろえた時に全部もらえる。ゲームは払い出しを見せる時間） */
export const BONUS_GAMES = { BIG: 8, REG: 3 } as const
/** 払い出しを毎ゲームに分ける（合計は total と同じ。端数は後ろのゲームに足す） */
export function bonusPays(kind: Bonus, total: number): number[] {
  // 円で見せるので10コイン（1円）単位で分け、10未満の端数は最後のゲームに足す
  const n = BONUS_GAMES[kind], tens = Math.floor(total / 10), base = Math.floor(tens / n), rest = tens - base * n
  const out = Array.from({ length: n }, (_, i) => (base + (i >= n - rest ? 1 : 0)) * 10)
  out[n - 1] += total - tens * 10
  return out
}
export const luckyDay = (date: string) => date.slice(8).includes('7')

export function lottery(rand: () => number, date: string): Outcome {
  let r = rand() * 65536
  const k = luckyDay(date) ? 2 : 1
  for (const [o, w] of WEIGHT) if ((r -= BONUS_ROLES.includes(o as Bonus) ? w * k : w) < 0) return o
  return 'はずれ'
}
/** ボーナスが終わったあと、もう1回続く確率（続いた先でも同じ確率で続く） */
export const CONTINUE = 1 / 3
/** 続くときに BIG になる確率（残りは REG） */
const CONTINUE_BIG = 2 / 3
const MAX_CHAIN = 9
/** 1回の継続の抽選（そろえた時に、どこまで続くかを先に決める） */
export function rollChain(rand: () => number): Bonus[] {
  const out: Bonus[] = []
  while (out.length < MAX_CHAIN && rand() < CONTINUE) out.push(rand() < CONTINUE_BIG ? 'BIG' : 'REG')
  return out
}
/** 1回まわしたときの平均のコイン（継続の分も入れる） */
export const expectedCoins = () => {
  const more = (CONTINUE / (1 - CONTINUE)) * (CONTINUE_BIG * PAY.BIG + (1 - CONTINUE_BIG) * PAY.REG)
  return WEIGHT.reduce((a, [o, w]) => a + ((PAY[o] + (BONUS_ROLES.includes(o as Bonus) ? more : 0)) * w) / 65536, 0)
}

/** 光り方：pre=レバーで光る、post=第3停止を離して光る、late=遅れて光る、blackout=レバーで消灯（late・blackout は BIG だけ）、lit=もう光っている */
export type Announce = 'pre' | 'post' | 'late' | 'blackout' | 'lit' | null
export interface Plan {
  id: string
  /** このゲームでリールが狙う役 */
  role: Small | 'ボーナス'
  /** 成立しているボーナス */
  bonus: Bonus | null
  announce: Announce
  /** メダルを使わなかった回 */
  free: boolean
  /** ボーナスが成立したレバーの id */
  flag?: string
}

export function judge(c: string[]): Outcome {
  if (c[0] === '7' && c[1] === '7' && c[2] === '7') return 'BIG'
  if (c[0] === '7' && c[1] === '7' && c[2] === 'BAR') return 'REG'
  if (c[0] === c[1] && c[1] === c[2] && ROLES.includes(c[0] as Small) && c[0] !== C) return c[0] as Small
  if (c[0] === C) return 'チェリー'
  return 'はずれ'
}

const target = (p: Plan, r: number): Sym | null => {
  if (p.role === 'ボーナス') return r < 2 ? '7' : p.bonus === 'REG' ? 'BAR' : '7'
  if (p.role === 'チェリー') return r === 0 ? C : null
  if (p.role === 'はずれ') return null
  return p.role
}
const allowed = (p: Plan): Outcome[] => ['はずれ', p.role === 'ボーナス' ? p.bonus! : p.role]

/** r 番目のリールを、位置 press で押したときに止まる中段の位置 */
export function stopAt(p: Plan, r: number, press: number, stops: (number | null)[]): number {
  const want = target(p, r)
  // 成立していない役が、どの線にもそろわないか（そろうと「そろったのに払わない」に見える）
  const bad = (i: number) => {
    if (r === 0 && p.role !== 'チェリー' && [-1, 0, 1].some((o) => at(0, i + o) === C)) return 1
    const next = stops.map((x, k) => (k === r ? i : x))
    if (next.some((x) => x == null)) return 0
    return linesOf(next as number[]).filter((l) => !allowed(p).includes(judge(l))).length
  }
  const cand = Array.from({ length: SLIP + 1 }, (_, s) => (((press + s) % N) + N) % N)
  // 狙う絵柄が、止めたリールすべてで同じ線に並んでいる線の数（多いほど、あとのリールでそろえやすい）
  const lines = (i: number) => {
    if (want == null) return 0
    const next = stops.map((x, k) => (k === r ? i : x))
    return LINES.filter((d) => next.every((x, k) => x == null || at(k, x + d[k]) === target(p, k) || (target(p, k) == null && k !== 0))).length
  }
  const safe = cand.filter((i) => !bad(i))
  if (!safe.length) return cand.reduce((a, b) => (bad(b) < bad(a) ? b : a))
  // 同じ数なら、中段にそろう位置を選ぶ（いつもの見た目）
  const rank = (i: number) => lines(i) * 2 + (want != null && at(r, i) === want ? 1 : 0)
  return safe.reduce((a, b) => (rank(b) > rank(a) ? b : a))
}

// ---- 記録 ----

/** 何日分の記録をそのまま残すか（それより前は1件にまとめる） */
export const KEEP_DAYS = 7
const ZERO: SpinSummary = { 前: 0, 費用: 0, コイン: 0, 回転: 0, BIG: 0, REG: 0, 区切り後: 0, at: 0 }

function tally(base: { 回転: number; BIG: number; REG: number; 区切り後: number }, list: Spin[]) {
  let { 回転, BIG, REG, 区切り後 } = base
  for (const x of list) {
    if (x.種類 === 'レバー') { 回転++; 区切り後++ }
    else if (x.種類 === '払い出し' && (x.役 === 'BIG' || x.役 === 'REG')) { for (const k of [x.役, ...(x.連 ?? [])]) { if (k === 'BIG') BIG++; else REG++ } 区切り後 = 0 }
  }
  return { 回転, BIG, REG, 区切り後 }
}

/** データカウンター：総回転・BIG・REG・最後のボーナスからの回転 */
export function counts(s: AppState): { games: number; big: number; reg: number; since: number } {
  const t = tally(s.スロット集計 ?? ZERO, s.spins ?? [])
  return { games: t.回転, big: t.BIG, reg: t.REG, since: t.区切り後 }
}

/** データ表示器の履歴：ボーナスごとに、何回転で当たったか（新しい順、まとめる前の記録の分だけ） */
export function bonusHistory(s: AppState, n = 10): { kind: Bonus; games: number; chain: number; at: number }[] {
  const out: { kind: Bonus; games: number; chain: number; at: number }[] = []
  let g = s.スロット集計?.区切り後 ?? 0
  for (const x of s.spins ?? []) {
    if (x.種類 === 'レバー') g++
    else if (x.種類 === '払い出し' && (x.役 === 'BIG' || x.役 === 'REG')) {
      out.push({ kind: x.役, games: g, chain: x.連?.length ?? 0, at: x.at })
      g = 0
    }
  }
  return out.reverse().slice(0, n)
}

/** KEEP_DAYS 日より前の記録を、1件のまとめにする。そろえていないボーナスの記録は残す */
export function compactSpins(s: AppState, now: number): AppState {
  const list = s.spins ?? []
  const base = s.スロット集計 ?? ZERO
  const p = pending(s)
  const flagAt = p ? list.find((x) => x.id === p.id)?.at ?? Infinity : Infinity
  const cut = Math.max(base.前, Math.min(now - KEEP_DAYS * 864e5, flagAt))
  const old = list.filter((x) => x.at < cut)
  if (!old.length) return s
  const t = tally(base, old)
  const sum: SpinSummary = {
    前: cut,
    費用: base.費用 + old.reduce((a, x) => a + (x.費用 ?? SPIN_COST), 0),
    コイン: base.コイン + old.reduce((a, x) => a + x.コイン, 0),
    ...t,
    at: now,
  }
  return { ...s, スロット集計: sum, spins: list.filter((x) => x.at >= cut) }
}

const spins = (s: AppState) => s.spins ?? []
/** そろえていないボーナス */
export function pending(s: AppState): { bonus: Bonus; id: string } | null {
  const done = new Set(spins(s).map((x) => x.消化).filter(Boolean))
  const f = spins(s).filter((x) => x.成立 && !done.has(x.id)).at(-1)
  return f ? { bonus: f.成立!, id: f.id } : null
}
/** 直前がリプレイなら、次の1回はメダルを使わない */
export const freeNext = (s: AppState) => {
  const last = spins(s).at(-1)
  return last?.種類 === '払い出し' && last.役 === 'リプレイ'
}

export function lever(s: AppState, today: string, rand: () => number, now: number, id: string): { state: AppState; plan: Plan } {
  const pend = pending(s)
  const free = !!pend || freeNext(s)
  if (!free && wallet(s, today).medals < SPIN_COST) throw new Error('メダルが足りません')
  const rec: Spin = { id, at: now, 絵柄: ['', '', ''], コイン: 0, 種類: 'レバー', 費用: free ? 0 : SPIN_COST }
  let plan: Plan
  if (pend) plan = { id, role: 'ボーナス', bonus: pend.bonus, announce: 'lit', free, flag: pend.id }
  else {
    const o = lottery(rand, today)
    if (o === 'BIG' || o === 'REG') {
      const a = rand()
      const announce: Announce = o === 'BIG' && a < 0.06 ? 'late' : o === 'BIG' && a < 0.1 ? 'blackout' : a < (o === 'BIG' ? 0.32 : 0.25) ? 'pre' : 'post'
      // 先に光ったときだけ、その回から7を狙える
      plan = { id, role: announce === 'pre' || announce === 'blackout' ? 'ボーナス' : 'はずれ', bonus: o, announce, free, flag: id }
      rec.成立 = o
    } else plan = { id, role: o, bonus: null, announce: null, free }
    rec.役 = plan.role
  }
  return { state: { ...s, spins: [...spins(s), rec] }, plan }
}

/** 3つ止まったら、5本の線の絵柄（linesOf）を渡して呼ぶ。成立した役がどれかの線にそろえば、1回分払う */
export function finish(s: AppState, p: Plan, lines: string[][], now: number, id: string, rand: () => number = () => 1): { state: AppState; pay: number; outcome: Outcome; line: number | null; chain: Bonus[] } {
  const won = (o: Outcome) => o !== 'はずれ' && (allowed(p).includes(o) || ((o === 'BIG' || o === 'REG') && p.bonus === o))
  const line = lines.findIndex((l) => won(judge(l)))
  if (line < 0) return { state: s, pay: 0, outcome: 'はずれ', line: null, chain: [] }
  const o = judge(lines[line])
  const bonus = o === 'BIG' || o === 'REG'
  const chain = bonus ? rollChain(rand) : []
  const pay = PAY[o] + chain.reduce((a, k) => a + PAY[k], 0)
  const rec: Spin = { id, at: now, 絵柄: lines[line] as [string, string, string], コイン: pay, 種類: '払い出し', 費用: 0, 役: o }
  if (bonus && p.flag) rec.消化 = p.flag
  if (chain.length) rec.連 = chain
  return { state: { ...s, spins: [...spins(s), rec] }, pay, outcome: o, line, chain }
}
