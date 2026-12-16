// 共通テスト本番の時間割（2027年度）。時刻はその日の0時からの分。
// 出典：大学入試センターの受験案内をもとにした各社のまとめ（2026年12月時点）。
// 地歴公民・理科の2科目は「第1解答科目60分 → 答案回収10分 → 第2解答科目60分」。
// 英語リスニングは17:20〜18:20の枠のうち、解答は最後の30分（それまではICプレーヤーの確認など）。

export interface Sess {
  name: string
  start: number
  end: number
  /** exam＝解く時間、collect＝答案回収（休憩ではない。席を立てない） */
  kind: 'exam' | 'collect'
}

export interface ExamOpt {
  地歴公民: 0 | 1 | 2
  国語: boolean
  英語: boolean
  リスニング: boolean
  理科: 0 | 1 | 2
  数学1: boolean
  数学2: boolean
  情報: boolean
}
export const DEFAULT_OPT: ExamOpt = { 地歴公民: 1, 国語: true, 英語: true, リスニング: true, 理科: 1, 数学1: true, 数学2: true, 情報: true }

const hm = (h: number, m: number) => h * 60 + m
export const clock = (min: number) => `${Math.floor(min / 60)}:${String(min % 60).padStart(2, '0')}`

function twoOrOne(name: string, n: 0 | 1 | 2): Sess[] {
  if (n === 2) return [
    { name: `${name} 第1解答科目`, start: hm(9, 30), end: hm(10, 30), kind: 'exam' },
    { name: '答案回収', start: hm(10, 30), end: hm(10, 40), kind: 'collect' },
    { name: `${name} 第2解答科目`, start: hm(10, 40), end: hm(11, 40), kind: 'exam' },
  ]
  if (n === 1) return [{ name, start: hm(10, 40), end: hm(11, 40), kind: 'exam' }]
  return []
}

export function buildDay(day: 1 | 2, o: ExamOpt): Sess[] {
  const e = (name: string, s: number, t: number): Sess => ({ name, start: s, end: t, kind: 'exam' })
  if (day === 1) return [
    ...twoOrOne('地歴・公民', o.地歴公民),
    ...(o.国語 ? [e('国語', hm(13, 0), hm(14, 30))] : []),
    ...(o.英語 ? [e('英語リーディング', hm(15, 20), hm(16, 40))] : []),
    ...(o.リスニング ? [e('英語リスニング', hm(17, 50), hm(18, 20))] : []),
  ]
  return [
    ...twoOrOne('理科', o.理科),
    ...(o.数学1 ? [e('数学①', hm(13, 0), hm(14, 10))] : []),
    ...(o.数学2 ? [e('数学②', hm(15, 0), hm(16, 10))] : []),
    ...(o.情報 ? [e('情報Ⅰ', hm(17, 0), hm(18, 0))] : []),
  ]
}

export type Phase =
  | { kind: 'before' | 'break'; next: Sess; remain: number; endsAt: number }
  | { kind: 'exam' | 'collect'; sess: Sess; next: Sess | null; remain: number; endsAt: number }
  | { kind: 'done' }

/** origin＝時間割の0時にあたる時刻（ms）。本番どおりならその日の0時、「今から」ならずらした時刻 */
export function phaseAt(day: Sess[], origin: number, now: number): Phase {
  const t = (m: number) => origin + m * 60_000
  for (let i = 0; i < day.length; i++) {
    const s = day[i]
    if (now < t(s.start)) return { kind: i === 0 ? 'before' : 'break', next: s, remain: t(s.start) - now, endsAt: t(s.start) }
    if (now < t(s.end)) return { kind: s.kind, sess: s, next: day[i + 1] ?? null, remain: t(s.end) - now, endsAt: t(s.end) }
  }
  return { kind: 'done' }
}
