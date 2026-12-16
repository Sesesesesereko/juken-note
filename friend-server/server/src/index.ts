// Cloudflare Workers：Muse 用の MCP サーバーと、アプリとの同期
import { emptyState, exportBackup, importJson } from '../../src/lib/data'
import { jstDate } from '../../src/lib/date'
import { pending } from '../../src/lib/messages'
import { museView } from '../../src/lib/museView'
import { isWriteTool, NEEDS_OK, runTool, TOOLS, ToolError, undoChange, type Command, type Undo } from '../../src/lib/tools'
import type { AppState } from '../../src/lib/types'
import { renderPage } from './page'
import { sendPush, type PushSub } from './push'
import { isKit, setupPage, withTokens } from './setup'

// D1 のうち使う分だけの型
interface D1Result<T> { results: T[]; meta: { changes: number } }
interface D1Stmt {
  bind(...v: unknown[]): D1Stmt
  first<T>(): Promise<T | null>
  all<T>(): Promise<D1Result<T>>
  run(): Promise<D1Result<unknown>>
}
interface Stub { fetch(url: string | Request, init?: RequestInit): Promise<Response> }
export interface Env {
  DB: { prepare(sql: string): D1Stmt }
  /** 入れていないときは、ボタンで置いたサーバーとして /setup で作る（setup.ts） */
  APP_TOKEN: string
  MUSE_TOKEN: string
  /** Muse 用の読み取りページの鍵（URL の ?key=） */
  MUSE_PAGE_KEY?: string
  /** 開いているアプリへすぐ知らせる Durable Object */
  HUB?: { idFromName(n: string): unknown; get(id: unknown): Stub }
  VAPID_PUBLIC?: string
  /** VAPID の秘密鍵（JWK の JSON） */
  VAPID_PRIVATE?: string
}
export interface Ctx { waitUntil(p: Promise<unknown>): void }
const PUSH_SUBJECT = 'https://sesesesesereko.github.io/juken-note/'
export interface ChangeRow { id: number; at: number; tool: string; summary: string; undone: number }

const HEAD = { 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-store' }
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Max-Age': '86400' }
const json = (body: unknown, status = 200, extra: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { ...HEAD, ...extra, 'Content-Type': 'application/json; charset=utf-8' } })

const authorized = (req: Request, token: string | undefined) => same((req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, ''), token)
async function same(got: string, token: string | undefined) {
  if (!token || token.length < 32) return false
  const h = (s: string) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))
  const [a, b] = (await Promise.all([h(got), h(token)])).map((x) => new Uint8Array(x))
  return a.reduce((d, v, i) => d | (v ^ b[i]), 0) === 0
}

// ---- 保存 ----
interface Stored { state: AppState; json: string; ver: number }
async function load(env: Env): Promise<Stored> {
  const row = await env.DB.prepare('SELECT json, ver FROM state WHERE id = 1').first<{ json: string; ver: number }>()
  if (!row) return { state: emptyState(), json: '', ver: 0 }
  return { state: (JSON.parse(row.json) as { state: AppState }).state, json: row.json, ver: row.ver }
}
/** 模試の成績とこの端末だけの控えは置かない */
const strip = (s: AppState): AppState => ({ ...s, mocks: [], AI控え: null, 最終バックアップ: null })
const body = (s: AppState) => JSON.stringify(strip(s))

/** ver が変わっていなければ保存する。ほかの書き込みと重なったら false */
async function save(env: Env, cur: Stored, next: AppState): Promise<{ ok: boolean; json: string; ver: number }> {
  const text = exportBackup(strip(next))
  const now = Date.now()
  const r = cur.ver === 0 && !cur.json
    ? await env.DB.prepare('INSERT OR IGNORE INTO state (id, json, ver, at) VALUES (1, ?, 1, ?)').bind(text, now).run()
    : await env.DB.prepare('UPDATE state SET json = ?, ver = ver + 1, at = ? WHERE id = 1 AND ver = ?').bind(text, now, cur.ver).run()
  return { ok: r.meta.changes === 1, json: text, ver: cur.ver + 1 }
}

/** 読んで、変えて、書く。重なったら3回までやり直す */
async function modify<T>(env: Env, f: (s: AppState) => { state: AppState | null; out: T }): Promise<{ out: T; json: string; ver: number; saved: boolean }> {
  for (let n = 0; n < 3; n++) {
    const cur = await load(env)
    const { state, out } = f(cur.state)
    if (!state || body(state) === body(cur.state)) return { out, json: cur.json, ver: cur.ver, saved: false }
    const r = await save(env, cur, state)
    if (r.ok) return { out, json: r.json, ver: r.ver, saved: true }
  }
  throw new Error('ほかの変更と重なりました。もう一度やってください')
}

const changes = async (env: Env) =>
  (await env.DB.prepare('SELECT id, at, tool, summary, undone FROM changes ORDER BY id DESC LIMIT 30').all<ChangeRow>()).results

// ---- 開いているアプリへ知らせる・通知する ----
/** つながっているアプリの数を返す */
async function broadcast(env: Env, msg: object): Promise<number> {
  if (!env.HUB) return 0
  try {
    const r = await env.HUB.get(env.HUB.idFromName('hub')).fetch('https://hub/broadcast', { method: 'POST', body: JSON.stringify(msg) })
    return ((await r.json()) as { count: number }).count
  } catch {
    return 0
  }
}
const changed = (env: Env, ctx: Ctx, ver: number) => ctx.waitUntil(broadcast(env, { t: 'changed', ver }))

async function pushAll(env: Env, payload: object) {
  if (!env.VAPID_PUBLIC || !env.VAPID_PRIVATE) return
  const subs = (await env.DB.prepare('SELECT endpoint, json FROM push_subs').all<{ endpoint: string; json: string }>()).results
  const vapid = { publicKey: env.VAPID_PUBLIC, privateJwk: JSON.parse(env.VAPID_PRIVATE) as JsonWebKey, subject: PUSH_SUBJECT }
  await Promise.all(subs.map(async (row) => {
    try {
      const r = await sendPush(JSON.parse(row.json) as PushSub, payload, vapid)
      if (r.gone) await env.DB.prepare('DELETE FROM push_subs WHERE endpoint = ?').bind(row.endpoint).run()
    } catch {
      /* 1台に届かなくても、ほかへは送る */
    }
  }))
}

// ---- 今日の振り返りの通知（毎晩。時刻は設定で変えられる） ----
const SETTINGS = 'CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL)'
async function getSetting(env: Env, k: string): Promise<string | null> {
  await env.DB.prepare(SETTINGS).run()
  return (await env.DB.prepare('SELECT v FROM settings WHERE k = ?').bind(k).first<{ v: string }>())?.v ?? null
}
async function setSetting(env: Env, k: string, v: string) {
  await env.DB.prepare(SETTINGS).run()
  await env.DB.prepare('INSERT OR REPLACE INTO settings (k, v) VALUES (?, ?)').bind(k, v).run()
}
const jst = (now: number) => new Date(now + 9 * 3600_000).toISOString()
/** 決めた時刻から1時間のあいだで、今日まだ送っておらず、振り返りも済んでいなければ送る */
export function reviewDue(now: number, time: string, sent: string | null, done: boolean): boolean {
  const m = /^(\d{2}):(\d{2})$/.exec(time)
  if (!m || done) return false
  const iso = jst(now)
  if (sent === iso.slice(0, 10)) return false
  const cur = Number(iso.slice(11, 13)) * 60 + Number(iso.slice(14, 16))
  const at = Number(m[1]) * 60 + Number(m[2])
  return cur >= at && cur < at + 60
}
async function reviewReminder(env: Env, now: number) {
  const time = (await getSetting(env, 'review_time')) ?? '22:30'
  const sent = await getSetting(env, 'review_sent')
  if (!reviewDue(now, time, sent, false)) return
  const today = jst(now).slice(0, 10)
  const done = (await load(env)).state.reviews?.some((r) => r.id === today) ?? false
  await setSetting(env, 'review_sent', today)
  if (!done) await pushAll(env, { title: '今日の振り返り（5分）', body: '今日やったことと、苦手だと感じたことを記録しましょう', cmd: 'review', url: '#review' })
}

/** 命令を残して、開いているアプリへ知らせる。開いているアプリが無ければ通知を出す */
async function dispatch(env: Env, ctx: Ctx, cmd: Command) {
  const now = Date.now()
  const row = await env.DB.prepare('INSERT INTO commands (at, type, payload) VALUES (?, ?, ?) RETURNING id').bind(now, cmd.type, JSON.stringify(cmd)).first<{ id: number }>()
  ctx.waitUntil((async () => {
    await env.DB.prepare('DELETE FROM commands WHERE at < ?').bind(now - 7 * 864e5).run()
    const open = await broadcast(env, { t: 'command', id: row?.id })
    if (open === 0) await pushAll(env, { title: '受験ノート', body: cmd.text, cmd: row?.id })
  })())
}

/** 命令の有効期限。これより古いものは、あとでアプリを開いても動かさない */
const COMMAND_TTL = 30 * 60000

/** Muse・読み取りページから計画を変える。変更の記録と命令の送り出しまでする */
async function write(env: Env, ctx: Ctx, name: string, args: Record<string, unknown>) {
  const today = jstDate()
  let summary = ''
  let undo: Undo | null = null
  let command: Command | undefined
  const r = await modify(env, (s) => {
    const o = runTool(s, name, args, today, Date.now())
    summary = o.change?.summary ?? ''
    undo = o.change?.undo ?? null
    command = o.command
    return { state: o.state ?? null, out: o.result }
  })
  if (undo) await env.DB.prepare('INSERT INTO changes (at, tool, summary, undo, undone) VALUES (?, ?, ?, ?, 0)').bind(Date.now(), name, summary, JSON.stringify(undo)).run()
  if (r.saved && name === 'reply_to_message') {
    // アプリを開いていなければ、返事が来たことを通知で知らせる
    const open = await broadcast(env, { t: 'changed', ver: r.ver })
    if (open === 0) ctx.waitUntil(pushAll(env, { title: 'Museから返事', body: String(args.reply ?? '').slice(0, 80), url: '#today' }))
  } else if (r.saved) changed(env, ctx, r.ver)
  if (command) await dispatch(env, ctx, command)
  return r.out
}

// ---- MCP（Streamable HTTP、1回ごとに完結） ----
const INSTRUCTIONS = `受験生本人の学習計画アプリです。日付は日本時間の YYYY-MM-DD。
まず get_today や get_week で task_id を確かめてください。
計画は勝手に変えられません。タスクの追加・削除・書き換え・移動と、日の上限時間の変更は、必ず propose_plan で案を出してください。計画が変わるのは、本人がアプリで「反映する」を押したときだけです。案を出したら、何をなぜ変えるかを本人に短く伝えてください。
記録はそのまま書けます：タスクの完了（complete_task・uncomplete_task）、正答率（record_accuracy）、学力POS（record_pos）、計画外の勉強（record_extra）、振り返り（record_review）、解き直し（add_redo・update_redo・log_redo）。どの変更も、アプリの「データ」画面の「Museの変更」から取り消せます。
動かさない日（模試・通し演習・リハーサル・本番）は変えられません。1日の上限時間を超える案は断られます（上限を上げる案は limits で一緒に出せます）。共通テストまでは二次のタスクを足せません。
正答率：演習のタスクが終わったら、正答率を complete_task の accuracy か record_accuracy で記録してください。東進の演習は、学力POSで点数を見て記録します。東進以外で点数が見られない演習は、本人に「何%（何点中何点）だった？」と聞いてから記録します。
計画の見直し：get_scores で正答率を見て、計画を変える案を propose_plan で出してください。60%未満の単元は数日以内に解き直しを足し、まちがえた問題は add_redo で解き直しリストに入れます。85%以上の単元は次の演習を軽くして、平均の低い種類に時間を回します。
振り返り：本人に頼まれたら（夜が多い）、その日の計画を get_today で見て、終わらなかったタスク（できたなら complete_task）、演習の正答率、計画外の勉強（record_extra）、苦手（add_redo）、明日使える時間を順に聞いて記録し、record_review で振り返りを終えた印（体調・明日の時間）を残してください。残ったタスクの送り先と明日以降の直しは、propose_plan で1つの案にまとめて出してください。
アプリからのメッセージ：本人はアプリからメッセージを送ります（get_pending_messages で読む。context に見ていた日とその日の計画の要約が入る）。読んだらまず reply_to_message に partial: true で「確認しています…」などの途中経過を書き、本人の依頼として処理してから、最後の返事を reply_to_message で書いてください。計画を変える依頼なら propose_plan に message_id を付けて案を出し、返事では「アプリの案を確かめて反映してね」と伝えてください。/daifuku-wait は新しいメッセージか入力開始を待つための道で、本文は返しません。
断られたときは、その理由を本人に伝えてください。`

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: { name?: string; arguments?: Record<string, unknown>; protocolVersion?: string } }
const ok = (id: Rpc['id'], result: unknown) => ({ jsonrpc: '2.0', id, result })
const fail = (id: Rpc['id'], code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } })

async function rpc(env: Env, ctx: Ctx, m: Rpc): Promise<object | null> {
  if (typeof m !== 'object' || m === null || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return fail(m?.id, -32600, 'Invalid Request')
  if (m.id === undefined) return null // 通知には返事をしない
  switch (m.method) {
    case 'initialize':
      return ok(m.id, { protocolVersion: m.params?.protocolVersion ?? '2025-06-18', capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'juken-note', version: '1.0.0' }, instructions: INSTRUCTIONS })
    case 'ping':
      return ok(m.id, {})
    case 'tools/list':
      return ok(m.id, { tools: TOOLS.filter((t) => !NEEDS_OK.has(t.name)) })
    case 'tools/call': {
      const name = m.params?.name ?? ''
      const args = m.params?.arguments ?? {}
      const text = (v: unknown) => [{ type: 'text', text: typeof v === 'string' ? v : JSON.stringify(v, null, 1) }]
      try {
        if (NEEDS_OK.has(name)) throw new ToolError(`${name} は使えません。計画を変えるときは propose_plan で案を出し、本人がアプリで「反映する」を押すのを待ってください`)
        if (!isWriteTool(name)) return ok(m.id, { content: text(runTool((await load(env)).state, name, args, jstDate(), Date.now()).result) })
        return ok(m.id, { content: text(await write(env, ctx, name, args)) })
      } catch (e) {
        if (e instanceof ToolError) return ok(m.id, { content: text(e.message), isError: true })
        throw e
      }
    }
    default:
      return fail(m.id, -32601, `Method not found: ${m.method}`)
  }
}

async function mcp(req: Request, env: Env, ctx: Ctx) {
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405, { Allow: 'POST' })
  let msg: unknown
  try {
    msg = await req.json()
  } catch {
    return json(fail(null, -32700, 'Parse error'), 400)
  }
  const list = Array.isArray(msg) ? msg : [msg]
  const out = (await Promise.all(list.map((m) => rpc(env, ctx, m as Rpc)))).filter((x) => x !== null)
  if (!out.length) return new Response(null, { status: 202, headers: HEAD })
  return json(Array.isArray(msg) ? out : out[0])
}

// ---- アプリとの同期 ----
/** cmd：この端末が最後に受け取った命令の番号。-1 は「はじめて」（今までの命令は送らない） */
async function commandsAfter(env: Env, cmd: unknown) {
  const max = (await env.DB.prepare('SELECT MAX(id) AS m FROM commands').first<{ m: number | null }>())?.m ?? 0
  if (typeof cmd !== 'number' || cmd < 0) return { cmd: max, commands: [] }
  const rows = (await env.DB.prepare('SELECT id, at, payload FROM commands WHERE id > ? AND at > ? ORDER BY id LIMIT 10').bind(cmd, Date.now() - COMMAND_TTL).all<{ id: number; at: number; payload: string }>()).results
  return { cmd: max, commands: rows.map((r) => ({ id: r.id, at: r.at, ...(JSON.parse(r.payload) as Command) })) }
}

async function reply(env: Env, ver: number, jsonText: string, known: unknown, force: boolean, cmd?: unknown) {
  return json({ ver, backup: force || ver !== known ? jsonText || null : null, changes: await changes(env), push: env.VAPID_PUBLIC ?? null, ...(await commandsAfter(env, cmd)) }, 200, CORS)
}

async function sync(req: Request, env: Env, ctx: Ctx) {
  const b = (await req.json().catch(() => ({}))) as { backup?: string; ver?: number; cmd?: number }
  if (typeof b.backup === 'string') {
    if (b.backup.length > 1_800_000) return json({ error: 'データが大きすぎます' }, 413, CORS)
    const r = await modify(env, (s) => ({ state: importJson(s, b.backup!).state, out: null }))
    if (r.saved) changed(env, ctx, r.ver)
    return reply(env, r.ver, r.json, b.ver, true, b.cmd)
  }
  const row = await env.DB.prepare('SELECT ver FROM state WHERE id = 1').first<{ ver: number }>()
  const ver = row?.ver ?? 0
  if (ver === b.ver) return reply(env, ver, '', b.ver, false, b.cmd)
  return reply(env, ver, (await load(env)).json, b.ver, true, b.cmd)
}

async function push(req: Request, env: Env) {
  const b = (await req.json().catch(() => ({}))) as { action?: string; sub?: PushSub; endpoint?: string }
  if (b.action === 'add') {
    const sub = b.sub
    if (!sub || typeof sub.endpoint !== 'string' || !/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) return json({ error: '通知の登録の形が正しくありません' }, 400, CORS)
    const count = (await env.DB.prepare('SELECT COUNT(*) AS n FROM push_subs').first<{ n: number }>())?.n ?? 0
    if (count >= 10) return json({ error: '通知を受け取る端末が多すぎます（10台まで）' }, 400, CORS)
    await env.DB.prepare('INSERT OR REPLACE INTO push_subs (endpoint, json, at) VALUES (?, ?, ?)').bind(sub.endpoint, JSON.stringify({ endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } }), Date.now()).run()
    return json({ ok: true }, 200, CORS)
  }
  if (b.action === 'remove' && typeof b.endpoint === 'string') {
    await env.DB.prepare('DELETE FROM push_subs WHERE endpoint = ?').bind(b.endpoint).run()
    return json({ ok: true }, 200, CORS)
  }
  if (b.action === 'review-time') {
    const t = (b as { time?: unknown }).time
    if (t === undefined) return json({ time: (await getSetting(env, 'review_time')) ?? '22:30' }, 200, CORS)
    if (t !== 'off' && !(typeof t === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(t))) return json({ error: '時刻は 22:30 の形で入れてください' }, 400, CORS)
    await setSetting(env, 'review_time', t)
    return json({ time: t }, 200, CORS)
  }
  if (b.action === 'test') {
    await pushAll(env, { title: '受験ノート', body: '通知のテストです。届いていれば設定できています' })
    return json({ ok: true }, 200, CORS)
  }
  return json({ error: 'action が正しくありません' }, 400, CORS)
}

// ---- Muse 用の読み取りページ（方式C） ----
const html = (text: string, status = 200) => new Response(text, { status, headers: { ...HEAD, 'Content-Type': 'text/html; charset=utf-8', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'" } })
const notFound = () => new Response('not found', { status: 404, headers: { ...HEAD, 'Content-Type': 'text/plain' } })

async function page(req: Request, env: Env, ctx: Ctx, path: string) {
  const url = new URL(req.url)
  if (req.method === 'POST' && path === '/muse') {
    const form = await req.formData().catch(() => null)
    const key = String(form?.get('key') ?? '')
    if (!form || !(await same(key, env.MUSE_PAGE_KEY))) return notFound()
    const what = String(form.get('do') ?? '')
    let message: string
    try {
      if (what === 'complete') {
        const r = (await write(env, ctx, 'complete_task', { task_id: String(form.get('task_id') ?? ''), minutes: form.get('minutes') || undefined })) as { 完了: string; date: string }
        message = `${r.date}「${r.完了}」を完了にしました`
      } else message = 'できない操作です'
    } catch (e) {
      if (!(e instanceof ToolError)) throw e
      message = `できませんでした：${e.message}`
    }
    return html(renderPage(museView((await load(env)).state, jstDate(), Date.now()), key, '/muse', message))
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') return notFound()
  const key = url.searchParams.get('key') ?? ''
  if (!(await same(key, env.MUSE_PAGE_KEY))) return notFound()
  const v = museView((await load(env)).state, jstDate(), Date.now())
  return path === '/muse.json' ? json(v) : html(renderPage(v, key, '/muse'))
}

async function undo(req: Request, env: Env, ctx: Ctx) {
  const { id } = (await req.json().catch(() => ({}))) as { id?: number }
  const row = await env.DB.prepare('SELECT undo, undone FROM changes WHERE id = ?').bind(Number(id)).first<{ undo: string; undone: number }>()
  if (!row) return json({ error: 'その変更は見つかりません' }, 404, CORS)
  if (row.undone) return json({ error: 'もう取り消してあります' }, 409, CORS)
  const r = await modify(env, (s) => ({ state: undoChange(s, JSON.parse(row.undo) as Undo, Date.now()), out: null }))
  await env.DB.prepare('UPDATE changes SET undone = 1 WHERE id = ?').bind(Number(id)).run()
  if (r.saved) changed(env, ctx, r.ver)
  return reply(env, r.ver, r.json, null, true)
}

// ---- 開いているアプリとのつながり（WebSocket）。合言葉は Sec-WebSocket-Protocol で受け取る ----
async function live(req: Request, env: Env) {
  if (req.headers.get('Upgrade')?.toLowerCase() !== 'websocket' || !env.HUB) return json({ error: 'websocket only' }, 426)
  const protos = (req.headers.get('Sec-WebSocket-Protocol') ?? '').split(',').map((x) => x.trim())
  if (protos[0] !== 'juken' || !(await same(protos[1] ?? '', env.APP_TOKEN))) return json({ error: '合言葉が違います' }, 401)
  return env.HUB.get(env.HUB.idFromName('hub')).fetch(req)
}

// ---- Museを起こす待機用エンドポイント ----
// 本文・返事・個人情報は返さない。latest_id は秘密の合言葉でハッシュした、推測できない値
const TYPING_MS = 3 * 60_000
async function typing(_req: Request, env: Env) {
  await setSetting(env, 'typing_at', String(Date.now()))
  return json({ ok: true }, 200, CORS)
}
// 計画の中身を読み直すのは ver が変わったときだけ（無料枠の CPU 時間を使いすぎない）
async function marker(env: Env, now: number, memo: { ver: number; newest: string }) {
  const ver = (await env.DB.prepare('SELECT ver FROM state WHERE id = 1').first<{ ver: number }>())?.ver ?? 0
  if (ver !== memo.ver) {
    memo.ver = ver
    memo.newest = pending((await load(env)).state).at(-1)?.id ?? ''
  }
  const newest = memo.newest
  const t = Number((await getSetting(env, 'typing_at')) ?? 0)
  const typingOn = now - t < TYPING_MS
  const h = async (x: string) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(env.MUSE_TOKEN + '|' + x)))].slice(0, 12).map((b) => b.toString(16).padStart(2, '0')).join('')
  const p = newest ? await h('p' + newest) : '0'
  const ty = typingOn ? await h('t' + t) : '0'
  return { pending: newest ? 1 : 0, typing: typingOn, p, ty }
}
async function daifukuWait(req: Request, env: Env) {
  const url = new URL(req.url)
  const [sp = '', st = ''] = (url.searchParams.get('since') ?? '').split('.')
  const limit = Math.min(50, Math.max(0, Number(url.searchParams.get('wait') ?? 50) || 0)) * 1000
  const until = Date.now() + limit
  const memo = { ver: -1, newest: '' }
  for (;;) {
    const m = await marker(env, Date.now(), memo)
    const fresh = (m.p !== '0' && m.p !== sp) || (m.ty !== '0' && m.ty !== st)
    if (fresh || Date.now() >= until) {
      const latest_id = `${m.p}.${m.ty}`
      return json(fresh ? { pending: m.pending, typing: m.typing, latest_id } : { pending: 0, typing: m.typing, latest_id }, 200, { 'Cache-Control': 'no-store, max-age=0' })
    }
    await new Promise((r) => setTimeout(r, 2000))
  }
}

const API: Record<string, (req: Request, env: Env, ctx: Ctx) => Promise<Response>> = { '/api/sync': sync, '/api/undo': undo, '/api/push': push, '/api/typing': typing }

export default {
  async scheduled(ev: { scheduledTime: number }, env: Env): Promise<void> {
    await reviewReminder(await withTokens(env), ev.scheduledTime)
  },
  async fetch(req: Request, env: Env, ctx: Ctx = { waitUntil: () => {} }): Promise<Response> {
    const path = new URL(req.url).pathname
    try {
      if (path === '/setup') return isKit(env) ? await setupPage(req, env) : json({ error: 'not found' }, 404)
      env = await withTokens(env)
      if (path === '/mcp') {
        if (!(await authorized(req, env.MUSE_TOKEN))) return json({ error: 'unauthorized' }, 401, { 'WWW-Authenticate': 'Bearer' })
        return await mcp(req, env, ctx)
      }
      if (path === '/daifuku-wait') {
        const key = new URL(req.url).searchParams.get('key') ?? ''
        if (!(await authorized(req, env.MUSE_TOKEN)) && !(await same(key, env.MUSE_PAGE_KEY))) return json({ error: 'unauthorized' }, 401)
        return await daifukuWait(req, env)
      }
      if (path === '/api/live') return await live(req, env)
      if (path in API) {
        if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...HEAD, ...CORS } })
        if (req.method !== 'POST') return json({ error: 'POST only' }, 405, CORS)
        if (!(await authorized(req, env.APP_TOKEN))) return json({ error: '合言葉が違います' }, 401, CORS)
        return await API[path](req, env, ctx)
      }
      if (path === '/muse' || path === '/muse.json') return await page(req, env, ctx, path)
      if (path === '/robots.txt') return new Response('User-agent: *\nDisallow: /\n', { headers: { ...HEAD, 'Content-Type': 'text/plain' } })
      return json({ error: 'not found' }, 404)
    } catch (e) {
      return json({ error: (e as Error).message || 'サーバーで問題が起きました' }, 500, path.startsWith('/api/') ? CORS : {})
    }
  },
}

// ---- Durable Object：開いているアプリの WebSocket を持ち、知らせを配る（眠っている間はお金も枠も使わない） ----
interface DOState {
  acceptWebSocket(ws: WebSocket): void
  getWebSockets(): WebSocket[]
  setWebSocketAutoResponse(pair: unknown): void
}
declare const WebSocketPair: { new (): { 0: WebSocket; 1: WebSocket } }
declare const WebSocketRequestResponsePair: { new (req: string, res: string): unknown }

export class Hub {
  constructor(private state: DOState) {
    state.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'))
  }
  async fetch(req: Request): Promise<Response> {
    if (req.headers.get('Upgrade')?.toLowerCase() === 'websocket') {
      const pair = new WebSocketPair()
      this.state.acceptWebSocket(pair[1])
      return new Response(null, { status: 101, webSocket: pair[0], headers: { 'Sec-WebSocket-Protocol': 'juken' } } as ResponseInit)
    }
    const msg = await req.text()
    const all = this.state.getWebSockets()
    let count = 0
    for (const ws of all) {
      try {
        ws.send(msg)
        count++
      } catch {
        /* 切れていたら数えない */
      }
    }
    return new Response(JSON.stringify({ count }))
  }
  webSocketMessage() {}
  webSocketClose(ws: WebSocket, code: number) {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code)
    } catch {
      /* もう閉じている */
    }
  }
}
