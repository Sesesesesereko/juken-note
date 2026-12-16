// ボタンで置いたサーバー（友達用）：合言葉を Cloudflare に入れていないときは、サーバーが自分で作って D1 にしまう
import type { Env } from './index'

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK (id = 1), json TEXT NOT NULL, ver INTEGER NOT NULL, at INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS changes (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, tool TEXT NOT NULL, summary TEXT NOT NULL, undo TEXT NOT NULL, undone INTEGER NOT NULL DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS commands (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, type TEXT NOT NULL, payload TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS settings (k TEXT PRIMARY KEY, v TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS push_subs (endpoint TEXT PRIMARY KEY, json TEXT NOT NULL, at INTEGER NOT NULL)',
]
const KEY = 'kit-tokens'
const APP_URL = 'https://sesesesesereko.github.io/juken-note/'
interface Tokens { app: string; muse: string; page: string }

/** 合言葉を Cloudflare に入れていない＝ボタンで置いたサーバー */
export const isKit = (env: Env) => !env.APP_TOKEN && !env.MUSE_TOKEN

const ready = new WeakSet<object>()
async function prepare(env: Env) {
  if (ready.has(env.DB)) return
  for (const sql of SCHEMA) await env.DB.prepare(sql).run()
  ready.add(env.DB)
}
async function stored(env: Env): Promise<Tokens | null> {
  const v = (await env.DB.prepare('SELECT v FROM settings WHERE k = ?').bind(KEY).first<{ v: string }>())?.v
  return v ? (JSON.parse(v) as Tokens) : null
}

/** ボタンで置いたサーバーなら、表を用意し、しまってある合言葉を env に入れて返す */
export async function withTokens(env: Env): Promise<Env> {
  if (!isKit(env)) return env
  await prepare(env)
  const t = await stored(env)
  return { ...env, APP_TOKEN: t?.app ?? '', MUSE_TOKEN: t?.muse ?? '', MUSE_PAGE_KEY: t?.page ?? '' }
}

const token = () => btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

const shell = (body: string) => new Response(`<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>受験ノートのサーバー</title>
<style>body{font-family:system-ui,sans-serif;max-width:640px;margin:0 auto;padding:16px;line-height:1.7;background:#1d2422;color:#e8ece9}h1{font-size:1.3em}h2{font-size:1.05em;margin-top:1.6em}
code{display:block;word-break:break-all;background:#2b3431;padding:8px;border-radius:6px;font-size:.9em}button{font:inherit;padding:10px 16px;border-radius:8px;border:0;background:#7cc4a4;color:#10201a;font-weight:bold;margin:6px 0}
.warn{background:#5a4a1c;padding:10px;border-radius:8px}textarea{width:100%;height:9em;background:#2b3431;color:inherit;border:0;border-radius:6px;padding:8px;font-size:.85em}a{color:#9fd9bf}</style></head><body>${body}
<script>document.querySelectorAll('[data-copy]').forEach(b=>b.onclick=async()=>{const t=document.getElementById(b.dataset.copy);await navigator.clipboard.writeText(t.value??t.textContent);b.textContent='コピーしました'})</script></body></html>`,
  { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; form-action 'self'" } })

const done = () => shell(`<h1>受験ノートのサーバー</h1><p>合言葉はもう作ってあります。このページではもう見られません（作ったときに保存した、スクショやメモを見てください）。</p>
<p>なくしてしまったときは、Cloudflare の画面で「Workers と Pages」→ このサーバー →「設定」→「変数とシークレット」に、<b>APP_TOKEN</b> と <b>MUSE_TOKEN</b> を自分で入れると、そちらが使われるようになります。</p>`)

const MUSE = (url: string) => `受験勉強の計画アプリ「受験ノート」を、あなた（Muse）とつないで使います。
受験ノートのコネクタ（${url}/mcp）をつないだので、ツールを一通り試して、これからの会話でも使えるように覚えて。決まり：
・計画は勝手に変えない。変えるときは propose_plan で案を出す（私がアプリで「反映する」を押す）。
・演習が終わったら正答率を記録する。点数が見えないものは私に聞く。
それから、アプリの「Museに相談」から私が話しかけられるように、${url}/daifuku-wait に GET で接続して待つチェックを設定して。認証はコネクタと同じ Bearer の合言葉。?since= に前回の latest_id を付ける（初回は付けない）。返事は最大50秒待ってから来る。pending が 1 なら get_pending_messages で読み、reply_to_message に partial: true で「確認しています…」と書いてから処理して、最後の返事を書く。typing が true なら先に get_today を読んで待つ。返ってきたら5秒あけてまた接続。
設定できたら教えて。アプリから「テスト」と送るので返事して。`

const shown = (url: string, t: Tokens) => shell(`<h1>できました！あなた専用の合言葉です</h1>
<p class="warn"><b>このページは1回しか見られません。</b>いま<b>スクショ</b>を撮るか、下の3つをメモに貼って保存してください。人には見せないでください。</p>
<h2>サーバーのURL</h2><code id="u">${esc(url)}</code><button data-copy="u">コピー</button>
<h2>アプリ用の合言葉</h2><code id="a" data-k="app">${t.app}</code><button data-copy="a">コピー</button>
<h2>Muse用の合言葉</h2><code id="m" data-k="muse">${t.muse}</code><button data-copy="m">コピー</button>
<h2>Muse用ページの鍵（使わなくてもOK）</h2><code id="p" data-k="page">${t.page}</code>
<h2>1. アプリにつなぐ</h2><p><a href="${APP_URL}" target="_blank" rel="noopener">受験ノートのアプリ</a>を開き（スマホは「ホーム画面に追加」がおすすめ）、計画を作ったあと、「データ」→「サーバーと同期（Museから使う）」に<b>サーバーのURL</b>と<b>アプリ用の合言葉</b>を貼って保存します。</p>
<h2>2. Muse につなぐ</h2><p>Muse の設定 →「コネクタ」→ カスタムコネクタを追加 で、URL に <b>${esc(url)}/mcp</b>、認証は Bearer トークンで <b>Muse用の合言葉</b> を貼ります。</p>
<h2>3. Muse に送る</h2><p>Muse の新しい会話に、これを貼って送ります（合言葉は入っていません）。</p><textarea id="t" readonly>${esc(MUSE(url))}</textarea><button data-copy="t">コピー</button>`)

/** /setup：GET は案内、POST で合言葉を作って1回だけ見せる */
export async function setupPage(req: Request, env: Env): Promise<Response> {
  await prepare(env)
  const url = new URL(req.url).origin
  if (await stored(env)) return done()
  if (req.method !== 'POST') {
    return shell(`<h1>受験ノートのサーバー</h1><p>サーバーを置けました。下のボタンで、あなた専用の合言葉を作ります。</p>
<p class="warn">作った合言葉は<b>1回しか見られません</b>。押したら、すぐにスクショを撮ってください。</p>
<form method="post"><button>合言葉を作る</button></form>`)
  }
  const t: Tokens = { app: token(), muse: token(), page: token() }
  // 同時に押されても、先にしまった1つだけを見せる
  await env.DB.prepare('INSERT OR IGNORE INTO settings (k, v) VALUES (?, ?)').bind(KEY, JSON.stringify(t)).run()
  const now = await stored(env)
  return now?.app === t.app ? shown(url, t) : done()
}
