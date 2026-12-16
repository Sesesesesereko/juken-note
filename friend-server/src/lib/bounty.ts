import { diffDays, jstDate } from './date'
import type { AppState } from './types'

// ボス（3体ごとの「真・」）を倒すと、懸賞金がもらえ、次の日から毎日上納金が入る。
// 早く倒すほど多くもらえるので、お金をためて最後にまとめて倒すより得になる。
// 単位はコイン（1コイン＝10円）。rewards.ts の wallet から使うので rewards は読み込まない

const WIN_PREFIX = 'rpg-win:'
/** j体目のボス（敵番号 3j+2）の懸賞金 */
export const BOSS_PRIZE = Array.from({ length: 10 }, (_, j) => Math.round(5 + 2.5 * j))
/** j体目のボスの1日の上納金 */
export const BOSS_DAILY = Array.from({ length: 10 }, (_, j) => 1 + Math.floor(j / 2))

export const bossOf = (n: number) => (n % 3 === 2 ? (n - 2) / 3 : -1)

export function bossIncome(s: AppState, today: string): number {
  const first = new Map<number, number>()
  for (const b of s.buys ?? []) {
    if (!b.商品id.startsWith(WIN_PREFIX)) continue
    const j = bossOf(Number(b.商品id.slice(WIN_PREFIX.length)))
    if (j < 0 || j >= BOSS_PRIZE.length) continue
    first.set(j, Math.min(first.get(j) ?? Infinity, b.at))
  }
  let sum = 0
  for (const [j, at] of first) sum += BOSS_PRIZE[j] + BOSS_DAILY[j] * Math.max(0, diffDays(jstDate(at), today))
  return sum
}
