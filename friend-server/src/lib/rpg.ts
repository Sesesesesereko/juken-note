import { jstDate } from './date'
import { wallet } from './rewards'
import type { AppState } from './types'

// ご褒美のお金で装備を買い、オリジナルの敵を弱い順に倒していくミニRPG。
// 買った装備と倒した記録は buys に入れる（追記だけで同期でき、お金の計算もそのまま使える）

export const RPG_PREFIX = 'rpg:'
const WIN_PREFIX = 'rpg-win:'
const FEE_PREFIX = 'rpg-fee:'

/** 挑戦料（コイン）。負けても戻らない。強い敵ほど高い */
export const FEE = Array.from({ length: 30 }, (_, i) => 1 + Math.floor(i / 10))

export type Slot = '武器' | '防具' | '魔法'
export interface Gear { id: string; 種類: Slot; 段: number; 名前: string; 説明: string; 値段: number; atk?: number; def?: number; hp?: number; spell?: number }

const NAMES: Record<Slot, [string, string][]> = {
  武器: [['30cm定規', 'しなる。地味に痛い'], ['鉄のシャーペン', '芯が折れない'], ['蛍光ペンソード', '大事なところが光る'], ['消しゴムハンマー', 'まちがいごと消し飛ばす'], ['コンパスの槍', '針の先は正確'], ['三角定規ブーメラン', '投げると戻ってくる'], ['単語帳ヌンチャク', 'めくるたびに強くなる'], ['電子辞書ブレード', '全部の言葉が入っている'], ['合格祈願の剣', '神社の力が宿る'], ['黒板消しアックス', 'チョークの粉が舞う'], ['赤本ブレード', '過去問の重みで斬る'], ['伝説の万年筆', '書いた答えが全部正解になる']],
  防具: [['制服アーマー', 'いつもの制服。安心感'], ['ジャージの鎧', '動きやすい'], ['ノートの盾', 'まとめたページが硬い'], ['耳栓ヘルム', '雑音を通さない'], ['参考書の盾', '分厚いほど硬い'], ['お守りの首飾り', 'なんとなく守られる'], ['徹夜明けマント', '眠気に強くなる'], ['模試判定アーマー', 'A判定に近づくほど硬い'], ['過去問の盾', '同じ攻撃は二度効かない'], ['偏差値の鎧', '上がるほど硬くなる'], ['桜のマント', '花びらが攻撃をそらす'], ['合格の鎧', '桜色に光る最強の鎧']],
  魔法: [['ファイア暗記', '覚えた単語を燃やして撃つ'], ['単語アイス', '単語を凍らせて飛ばす'], ['音読ウィンド', '声が風になる'], ['公式サンダー', '公式が雷になって落ちる'], ['漢字ストーム', '画数の多い漢字が降る'], ['年号ブリザード', '年号の吹雪で凍らせる'], ['長文トルネード', '長文が渦を巻く'], ['英作文レーザー', '完璧な文がまっすぐ飛ぶ'], ['鉛筆ミサイル', '削りたての鉛筆が降る'], ['微積フレア', '接線の炎が燃え上がる'], ['集中ゾーン', '時間が止まって見える'], ['合格メテオ', '桜の隕石が降ってくる']],
}
const SLOTS: Slot[] = ['武器', '防具', '魔法']
const ID: Record<Slot, string> = { 武器: 'w', 防具: 'a', 魔法: 'm' }

/** 装備36個。値段はコイン（1コイン＝10円）。武器→防具→魔法の順に1段ずつ買うと、少しずつ高くなる */
export const GEAR: Gear[] = SLOTS.flatMap((slot, si) =>
  NAMES[slot].map(([名前, 説明], i) => {
    const t = i + 1, k = i * 3 + si
    const g: Gear = { id: ID[slot] + t, 種類: slot, 段: t, 名前, 説明, 値段: Math.round(6 + k * 1.2) }
    if (slot === '武器') g.atk = Math.round(4 + 5 * t + 0.25 * t * t)
    if (slot === '防具') { g.def = Math.round(1.5 * t + 0.1 * t * t); g.hp = Math.round(15 * t + 1.2 * t * t) }
    if (slot === '魔法') g.spell = Math.round(10 * t + t * t)
    return g
  }),
)

/** 武器→防具→魔法と1段ずつ、n 個買ったときの装備（敵の強さを決める目安） */
export const planGear = (n: number) => SLOTS.flatMap((_, si) => Array.from({ length: 12 }, (_, i) => ({ k: i * 3 + si, g: GEAR[si * 12 + i] }))).sort((x, y) => x.k - y.k).slice(0, n).map((x) => x.g)

export interface Enemy { 名前: string; 紹介: string; 技: string; 登場: string; 撃破: string; hp: number; atk: number; def: number; 色: string; 絵: number; 形: 0 | 1 | 2 }

const BASE = [
  { 名前: 'ねむスライム', 紹介: '布団から出られない', 技: '二度寝アタック', 登場: 'あと5分だけ…むにゃ', 撃破: 'ぐう…（起きなかった）', 色: '#5fd3c4' },
  { 名前: 'スキップ巨人ドスドス', 紹介: 'なぜかスキップで迫ってくる', 技: '予測不能スキップ', 登場: 'ドスッ ドスッ ドスッ♪', 撃破: 'スキップしながら帰っていった', 色: '#e8b07a' },
  { 名前: '一夜漬け剣士ツケマル', 紹介: '目の下のクマが本体', 技: '徹夜斬り', 登場: '昨日3時間しか寝てない…', 撃破: 'もう…寝ていいかな…', 色: '#8a5cd6' },
  { 名前: '赤ペン海賊ベニー', 紹介: '答案を真っ赤に染める海賊', 技: '赤ペン乱れ撃ち', 登場: 'その答え、バツだぜ！', 撃破: '…はなまるをやろう', 色: '#e0383e' },
  { 名前: '暗記ピエロ', 紹介: '単語カードで記憶を奪う', 技: '忘却トランプ', 登場: 'さっき覚えた単語、なんだっけ？', 撃破: 'ちゃんと覚えてたんだね…', 色: '#f0a020' },
  { 名前: 'サボり術師', 紹介: '浮かぶ座布団で授業をサボる', 技: '授業サボり結界', 登場: '今日は自習でいいっしょ', 撃破: '…明日からちゃんと出る', 色: '#6a4fd0' },
  { 名前: '脱力ジャージ男', 紹介: 'やる気ゼロ、なのに強い', 技: '本気の一発', 登場: 'あー…だる…', 撃破: '…ちょっと本気出せばよかった', 色: '#d63a4a' },
  { 名前: '前日覚醒の武道家', 紹介: 'テスト前日だけ最強になる', 技: '前日超覚醒', 登場: '明日テストだから、今の俺は強いぞ！', 撃破: '毎日やってるやつには勝てん…', 色: '#2f9e5a' },
  { 名前: '闇の覇王', 紹介: '受験生の不安から生まれた騎士', 技: '終焉の闇', 登場: '落ちたらどうする…？', 撃破: 'その自信…まぶしい…', 色: '#3b2a6b' },
  { 名前: '数式の大魔王', 紹介: '宇宙の数式をあやつる', 技: '必要十分・じゃないんだ！', 登場: 'この問題、解けるかな？', 撃破: '…証明終わり。君の勝ちだ', 色: '#7b1fa2' },
]

/** 30体の強さ（体力・攻撃・守備）。1日1つ進むように合わせてある */
export const STATS: [number, number, number][] = [
  [85, 8, 0], [132, 13, 0], [147, 15, 0], [215, 12, 7], [237, 13, 8], [259, 14, 8], [220, 22, 5], [259, 26, 5], [275, 27, 6], [289, 29, 13],
  [303, 30, 14], [345, 35, 15], [342, 40, 14], [366, 43, 15], [390, 46, 17], [484, 41, 25], [511, 44, 26], [531, 45, 28], [652, 47, 19], [713, 52, 21],
  [749, 54, 22], [585, 73, 31], [603, 75, 32], [656, 83, 35], [848, 70, 35], [886, 73, 36], [931, 77, 38], [1025, 82, 39], [1058, 85, 40], [1086, 87, 41],
]

/** 各キャラに「ふつう → 改 → 真（ボス）」の3段階。3体ごとにボス */
export const ENEMIES: Enemy[] = BASE.flatMap((b, k) =>
  ([0, 1, 2] as const).map((形) => {
    const [hp, atk, def] = STATS[k * 3 + 形]
    const last = k === BASE.length - 1 && 形 === 2
    return {
      ...b,
      名前: 形 === 0 ? b.名前 : 形 === 1 ? `${b.名前}改` : `真・${b.名前}`,
      紹介: 形 === 0 ? b.紹介 : 形 === 1 ? `パワーアップした${b.名前}` : last ? 'すべての問題を支配するラスボス' : `${b.名前}の真の姿。ボス`,
      技: 形 === 0 ? b.技 : 形 === 1 ? `${b.技}・改` : `真・${b.技}`,
      登場: 形 === 0 ? b.登場 : 形 === 1 ? 'さっきの借りを返しにきたぞ！' : `${b.登場}……本気でいくぞ！`,
      hp, atk, def, 絵: k, 形,
    }
  }),
)

const owned = (s: AppState) => new Set((s.buys ?? []).filter((b) => b.商品id.startsWith(RPG_PREFIX)).map((b) => b.商品id.slice(RPG_PREFIX.length)))
export const ownedGear = (s: AppState) => GEAR.filter((g) => owned(s).has(g.id))

/** Lv t の装備が買える・使えるようになる、倒した敵の数（Lv1・2 ははじめから） */
export const UNLOCK = Array.from({ length: 13 }, (_, t) => (t <= 2 ? 0 : Math.ceil(2.4 * (t - 2))))
export const gearUnlocked = (s: AppState, 段: number) => progress(s) >= UNLOCK[段]

/** 一番いい武器・防具・魔法（解放されていない装備は、持っていても使えない） */
export function equipped(s: AppState): Partial<Record<Slot, Gear>> {
  const best: Partial<Record<Slot, Gear>> = {}
  for (const g of ownedGear(s)) if (gearUnlocked(s, g.段) && (!best[g.種類] || g.段 > best[g.種類]!.段)) best[g.種類] = g
  return best
}

export interface Hero { hp: number; atk: number; def: number; spell: number; spellName: string }
export function heroStats(s: AppState): Hero {
  const e = equipped(s)
  return {
    hp: 100 + (e.防具?.hp ?? 0),
    atk: 8 + (e.武器?.atk ?? 0),
    def: e.防具?.def ?? 0,
    spell: e.魔法?.spell ?? 0,
    spellName: e.魔法?.名前 ?? '',
  }
}

export function buyGear(s: AppState, today: string, gearId: string, now: number, id: string): AppState {
  const g = GEAR.find((x) => x.id === gearId)
  if (!g) throw new Error('その装備はありません')
  if (owned(s).has(g.id)) throw new Error('もう持っています')
  if (!gearUnlocked(s, g.段)) throw new Error(`あと${UNLOCK[g.段] - progress(s)}体倒すと買えます`)
  if (wallet(s, today).coins < g.値段) throw new Error('お金が足りません')
  return { ...s, buys: [...(s.buys ?? []), { id, at: now, 商品id: RPG_PREFIX + g.id, 名前: g.名前, 値段: g.値段, v: 2 }] }
}

/** 倒した敵の数（＝次に戦う敵の番号） */
export function progress(s: AppState): number {
  const won = new Set((s.buys ?? []).filter((b) => b.商品id.startsWith(WIN_PREFIX)).map((b) => Number(b.商品id.slice(WIN_PREFIX.length))))
  let n = 0
  while (won.has(n)) n++
  return n
}

export function recordWin(s: AppState, n: number, now: number, id: string): AppState {
  const p = progress(s)
  if (n > p || n >= ENEMIES.length) throw new Error('まだ戦えない敵です')
  if (n < p) return s
  return { ...s, buys: [...(s.buys ?? []), { id, at: now, 商品id: WIN_PREFIX + n, 名前: `${ENEMIES[n].名前}を倒した`, 値段: 0, v: 2 }] }
}

/** 1日に挑める回数 */
export const TRIES_PER_DAY = 3
const fees = (s: AppState) => (s.buys ?? []).filter((b) => b.商品id.startsWith(FEE_PREFIX))
/** 今の挑戦料：その敵に負けた回数だけ倍になる（最大16倍） */
export const feeFor = (s: AppState, n: number) => FEE[n] * Math.min(2 ** fees(s).filter((b) => b.商品id === FEE_PREFIX + n).length, 16)
/** 今日あと何回挑めるか */
export const triesLeft = (s: AppState, today: string) => Math.max(0, TRIES_PER_DAY - fees(s).filter((b) => jstDate(b.at) === today).length)

export function payFee(s: AppState, today: string, n: number, now: number, id: string): AppState {
  if (n >= ENEMIES.length) throw new Error('もう全員倒しました')
  if (triesLeft(s, today) <= 0) throw new Error('今日はもう挑めません')
  const fee = feeFor(s, n)
  if (wallet(s, today).coins < fee) throw new Error('お金が足りません')
  return { ...s, buys: [...(s.buys ?? []), { id, at: now, 商品id: FEE_PREFIX + n, 名前: `${ENEMIES[n].名前}に挑戦`, 値段: fee, v: 2 }] }
}

/** RPGの記録（装備・撃破・挑戦料）か */
export const isRpgBuy = (商品id: string) => [RPG_PREFIX, WIN_PREFIX, FEE_PREFIX].some((p) => 商品id.startsWith(p))

export type Turn = { who: 'hero' | 'enemy'; kind: 'hit' | 'crit' | 'spell' | 'special'; dmg: number; heroHp: number; enemyHp: number; name?: string }

/** 1回の戦い。勇者が先に動き、3ターンごとに魔法、敵は4ターンごとに必殺技 */
export function battle(h: Hero, e: Enemy, rand: () => number = Math.random): { win: boolean; turns: Turn[] } {
  let hh = h.hp, eh = e.hp
  const turns: Turn[] = []
  const wob = () => 0.9 + 0.2 * rand()
  for (let t = 1; t <= 40; t++) {
    const crit = rand() < 0.12
    const hit = crit ? Math.round(h.atk * 1.8) : Math.max(1, Math.round(h.atk * wob() - e.def))
    eh = Math.max(0, eh - hit)
    turns.push({ who: 'hero', kind: crit ? 'crit' : 'hit', dmg: hit, heroHp: hh, enemyHp: eh })
    if (eh > 0 && h.spell && t % 3 === 0) {
      const sp = Math.round(h.spell * wob())
      eh = Math.max(0, eh - sp)
      turns.push({ who: 'hero', kind: 'spell', dmg: sp, heroHp: hh, enemyHp: eh, name: h.spellName })
    }
    if (eh <= 0) return { win: true, turns }
    const sp = t % 4 === 0
    const x = Math.max(1, Math.round(e.atk * (sp ? 1.8 : 1) * wob() - h.def))
    hh = Math.max(0, hh - x)
    turns.push({ who: 'enemy', kind: sp ? 'special' : 'hit', dmg: x, heroHp: hh, enemyHp: eh, name: sp ? e.技 : undefined })
    if (hh <= 0) return { win: false, turns }
  }
  return { win: false, turns }
}
