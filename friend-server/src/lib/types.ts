export type Result = '○' | '△' | '×'
export type Status = '未着手' | '解き直し中' | 'できた'
export type Priority = 'A' | 'B' | 'C'
export const KUBUN = ['共テ', '二次', '私大'] as const
export type Kubun = (typeof KUBUN)[number]

export interface RedoRecord {
  rid: string
  日付: string
  結果: Result
  時間分: number | null
  メモ: string
  at: number
}

export interface RedoItem {
  id: string
  区分: Kubun
  科目: string
  出典: string
  大問: string
  設問: string
  分野: string
  型: string
  得点: number | null
  満点: number | null
  失点の原因: string
  次にやること: string
  優先度: Priority
  /** 読み込んだファイルに書いてあった状態。記録はこの上に積む */
  初期状態: Status
  記録: RedoRecord[]
  消した記録: string[]
  /** 手で状態を変えたとき（最後の1回だけ残す） */
  手動: { 状態: Status; 日付: string; at: number } | null
  /** 並び順（ファイルの順） */
  順: number
  自分で追加: boolean
  編集at: number
  削除: boolean
}

export type TaskKind = '予定' | '共テ' | '二次'
export interface Task {
  id: string
  元の日: string
  日: string
  種類: TaskKind
  文: string
  時間h: number | null
  分割: '途中まで' | '続き' | null
  できた: boolean
  実際の分: number | null
  /** 演習の正答率（0〜100）。付けていなければ無し */
  正答率?: number | null
  at: number
  /** タイマーを動かし始めた時刻（ミリ秒）。止まっていれば null か無し */
  タイマー?: number | null
  /** 消した印。ほかの端末のバックアップを合わせても復活しないように残す */
  削除?: boolean
}

/** AIの変更を反映する前の控え（1つ前に戻す用） */
export interface AiBackup {
  at: number
  説明: string
  tasks: Task[]
  added: string[]
  items: { id: string; 前: Status; 後: Status }[]
}

export interface PlanDay {
  date: string
  曜: string
  区分: string
  上限h: number
  /** チェックの付かない予定・注意書き */
  予定: string[]
  動かさない: boolean
  /** 計画ファイルから入れた時刻。端末どうしで合わせるとき、新しいほうを残す（古いデータには無い） */
  at?: number
}

export interface Mock {
  id: string
  日付: string
  名称: string
  主催: string
  種類: string
  得点: number | null
  満点: number | null
  偏差値: number | null
  判定: string
  メモ: string
  at: number
  削除: boolean
}

export interface Checklist {
  id: string
  科目: string
  題: string
  目安: number | null
  items: string[]
  済: number[]
  at: number
}

/** アプリから Museへのメッセージ。返事が null の間は「確認中」 */
export interface MuseMessage {
  id: string
  本文: string
  送信at: number
  返事: string | null
  返事at: number | null
  task_id: string | null
  /** 送ったときに見ていた日・その日の計画の要約など */
  文脈?: string
  /** 返事が途中経過のとき true（Muse が書き終えると false） */
  途中?: boolean
  at: number
}

/** Muse が出した計画の案。本人がアプリで「反映する」を押したときだけ計画が変わる */
export interface PlanProposal {
  id: string
  題: string
  /** apply_plan と同じ形の変更と、日の上限時間の変更 */
  変更: { changes: unknown[]; limits: { date: string; hours: number }[] }
  /** 何が変わるかの一覧（案を出したときの見込み） */
  内容: string[]
  状態: '待ち' | '反映' | 'やめた'
  message_id: string | null
  at: number
}

export interface AppState {
  version: 1
  items: RedoItem[]
  days: PlanDay[]
  tasks: Task[]
  mocks: Mock[]
  checklists: Checklist[]
  最終バックアップ: string | null
  AI控え?: AiBackup | null
  pos?: PosRecord[]
  extras?: Extra[]
  messages?: MuseMessage[]
  proposals?: PlanProposal[]
  予定外タイマー?: ExtraTimer | null
  spins?: Spin[]
  shop?: ShopItem[]
  buys?: Buy[]
  /** 古いスロットの記録をまとめたもの（前 より前の記録は spins から消してある） */
  スロット集計?: SpinSummary | null
  /** 全体マップの単元（units.json）。読み込み直すと入れ替わる */
  units?: UnitFile | null
  /** 単元の済・得点率を手で直したもの。units を読み込み直しても残る */
  単元の記録?: UnitEdit[]
  /** 今日の振り返り（1日1件。id は日付） */
  reviews?: Review[]
  /** 志望校の名前（カウントダウンや模試の画面に出す） */
  志望校?: { 名前: string; at: number } | null
}

/** 東進の学力POSで見た数字（1日1件。id は日付） */
export interface PosRecord {
  id: string
  日付: string
  /** その日の学習時間（分） */
  学習分: number | null
  /** 受講の累計コマ数 */
  受講コマ: number | null
  /** 高速マスターの累計 */
  高速マスター: number | null
  at: number
  削除?: boolean
}
/** 予定にない勉強 */
export interface Extra {
  id: string
  日付: string
  科目: string
  内容: string
  分: number
  at: number
  削除: boolean
}
/** 予定外の勉強のタイマー。開始が null なら止まっている */
export interface ExtraTimer {
  開始: number | null
  科目: string
  内容: string
  at: number
}
export type UnitState = '完了' | '途中' | '未着手'
export interface Unit {
  id: string
  区分: '共テ' | '二次'
  科目: string
  教材: string
  単元: string
  目標: number
  済: number
  状態: UnitState
  予定_開始: string
  予定_終了: string
  得点率: number | null
  メモ: string
  対応タスクid: string[]
}
export interface UnitFile {
  作成日: string
  list: Unit[]
  /** 読み込んだ時刻。端末どうしで合わせるとき、新しいほうを残す */
  at: number
}
export interface UnitEdit {
  id: string
  済: number | null
  得点率: number | null
  at: number
}

export type ReviewResult = 'できた' | '途中' | 'やってない'
export const EXTRA_KINDS = ['学校の授業', '学校の課題', '自分で', 'その他'] as const
export interface Review {
  /** 日付 YYYY-MM-DD */
  id: string
  タスク: { id: string; 結果: ReviewResult; 分: number | null; 送る: boolean }[]
  計画外: { id: string; 科目: string; 内容: string; 分: number; 種別: (typeof EXTRA_KINDS)[number]; 単元: string | null }[]
  苦手: { id: string; 科目: string; 分野: string; メモ: string; 解き直し: string | null }[]
  点数: { id: string; 科目: string; セット: string; 率: number; 単元: string | null }[]
  明日h: number | null
  体調: 1 | 2 | 3 | null
  at: number
}

/** 古いスロットの記録のまとめ */
export interface SpinSummary {
  /** この時刻より前の記録をまとめた。これより前の記録は、どの端末から来ても数えない */
  前: number
  /** 使ったメダルの合計 */
  費用: number
  /** 稼いだコインの合計 */
  コイン: number
  回転: number
  BIG: number
  REG: number
  /** まとめた時点の、最後のボーナスからの回転数 */
  区切り後: number
  at: number
  /** お金の単位の版（rewards.ts の unit）。3＝2026-12-17 から */
  v?: 2 | 3
}

export interface Spin {
  id: string
  at: number
  絵柄: [string, string, string]
  コイン: number
  /** レバー＝回した記録、払い出し＝そろって払った記録（古い記録には無い） */
  種類?: "レバー" | "払い出し"
  /** 使ったメダル（無ければ3） */
  費用?: number
  /** お金の単位の版（rewards.ts の unit）。3＝2026-12-17 から */
  v?: 2 | 3
  役?: string
  /** このレバーで成立したボーナス */
  成立?: "BIG" | "REG"
  /** そろえたボーナスのレバーの id */
  消化?: string
  /** そのボーナスのあとに続いたボーナス（継続・連チャン）。コインはこの記録にまとめて入っている */
  連?: ("BIG" | "REG")[]
}
export interface ShopItem {
  id: string
  名前: string
  値段: number
  at: number
  削除: boolean
  /** お金の単位の版（rewards.ts の unit）。3＝2026-12-17 から */
  v?: 2 | 3
}
export interface Buy {
  id: string
  at: number
  商品id: string
  名前: string
  /** 交換したときの値段 */
  値段: number
  /** お金の単位の版（rewards.ts の unit）。3＝2026-12-17 から */
  v?: 2 | 3
}
