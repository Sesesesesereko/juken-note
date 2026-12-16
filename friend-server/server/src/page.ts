import type { DayOut, MuseView } from '../../src/lib/museView'

// Muse 用の読み取りページ。JavaScript なし、見出しと表とフォームだけ

const esc = (v: unknown) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`
const fmtMin = (m: number) => (m < 60 ? `${m}分` : `${Math.floor(m / 60)}時間${m % 60 ? `${m % 60}分` : ''}`)

function dayTable(d: DayOut) {
  const rows = d.タスク.map((t) => `<tr><td>${t.できた ? '完了' : '未完了'}${t.タイマー ? `（タイマー${esc(t.タイマー)}）` : ''}</td><td>${esc(t.欄)}</td><td>${esc(t.内容)}</td><td>${t.実際の分 != null ? esc(fmtMin(t.実際の分)) : '—'}</td><td>${esc(t.task_id)}</td></tr>`).join('')
  const notes = d.予定のメモ.length ? `<p>予定：${d.予定のメモ.map(esc).join('／')}</p>` : ''
  const head = `<p>${esc(d.区分)}${d.動かさない日 ? '（動かさない日）' : ''}　予定 ${d.予定h合計}時間${d.上限h ? `（上限 ${d.上限h}時間）` : ''}　完了 ${d.タスク.filter((t) => t.できた).length}/${d.タスク.length}件</p>`
  return head + notes + (rows ? `<table><thead><tr><th>状態</th><th>欄</th><th>内容</th><th>実際</th><th>task_id</th></tr></thead><tbody>${rows}</tbody></table>` : '<p>タスクはありません。</p>')
}

export function renderPage(v: MuseView, key: string, action: string, message = '') {
  const left = (name: string, x: MuseView['二次まで']) => (x ? `${name}（${md(x.日付)}）まで ${x.残り日数}日` : '')
  const open = [...(v.今日の予定 ? [v.今日の予定] : []), ...v.この先6日].flatMap((d) => d.タスク.filter((t) => !t.できた).map((t) => ({ d: d.date, t })))
  const options = open.map(({ d, t }) => `<option value="${esc(t.task_id)}">${md(d)} ${esc(t.欄)}：${esc(t.内容)}</option>`).join('')
  const hidden = `<input type="hidden" name="key" value="${esc(key)}">`
  return `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow"><title>受験ノート（Muse用）${esc(v.今日)}</title>
<style>body{font-family:sans-serif;max-width:60rem;margin:1rem auto;padding:0 1rem;line-height:1.6}table{border-collapse:collapse;width:100%;margin:.5rem 0}th,td{border:1px solid #bbb;padding:.3rem .5rem;text-align:left;vertical-align:top}th{background:#eef3f1}.msg{padding:.6rem;border:2px solid #0b6b58}</style></head>
<body>
<h1>受験ノート：${md(v.今日)}（${esc(v.曜日)}）</h1>
${message ? `<p class="msg" role="status">${esc(message)}</p>` : ''}
<p>${[left('共通テスト', v.共通テストまで), left('二次', v.二次まで)].filter(Boolean).join('　／　')}</p>
${v.タイマー ? `<p>動いているタイマー：${md(v.タイマー.date)}「${esc(v.タイマー.内容)}」 ${v.タイマー.経過分}分経過</p>` : ''}
<p>学力POS：今日は${v.学力POS}　／　今日のメダル +${v.今日のメダル.total}（記録 +${v.今日のメダル.pos}・タスク +${v.今日のメダル.task}・全部やった +${v.今日のメダル.plan}・予定外 +${v.今日のメダル.extra}）　／　使えるメダル ${v.使えるメダル}枚</p>
<h2>今日の予定</h2>
${v.今日の予定 ? dayTable(v.今日の予定) : '<p>今日は計画にない日です。</p>'}
<h2>明日から6日分</h2>
${v.この先6日.map((d) => `<h3>${md(d.date)}（${esc(d.曜日)}）</h3>${dayTable(d)}`).join('\n') || '<p>計画がありません。</p>'}
<h2>直近7日の実績</h2>
<table><thead><tr><th>日付</th><th>勉強した時間</th><th>完了したタスク</th></tr></thead><tbody>${v.直近7日.map((d) => `<tr><td>${md(d.date)}</td><td>${esc(fmtMin(d.勉強した分))}</td><td>${d.完了}/${d.タスク数}件</td></tr>`).join('')}</tbody></table>
<h2>解き直し（優先度Aで、まだできていないもの 上位${v.解き直し_優先度A.length}件）</h2>
<table><thead><tr><th>redo_id</th><th>区分</th><th>科目</th><th>出典</th><th>次にやること</th></tr></thead><tbody>${v.解き直し_優先度A.map((i) => `<tr><td>${esc(i.redo_id)}</td><td>${esc(i.区分)}</td><td>${esc(i.科目)}</td><td>${esc(i.出典)}</td><td>${esc(i.次にやること)}</td></tr>`).join('')}</tbody></table>
<h2>動かさない日</h2>
<table><thead><tr><th>日付</th><th>区分</th><th>予定</th></tr></thead><tbody>${v.動かさない日.map((d) => `<tr><td>${md(d.date)}（${esc(d.曜日)}）</td><td>${esc(d.区分)}</td><td>${d.予定.map(esc).join('／')}</td></tr>`).join('')}</tbody></table>
<h2>完了にする</h2>
${options ? `<form method="post" action="${esc(action)}">${hidden}<input type="hidden" name="do" value="complete"><p><label>タスク <select name="task_id">${options}</select></label></p><p><label>かかった分（なければ空）<input name="minutes" type="number" min="0" max="1440"></label></p><p><button type="submit">完了にする</button></p></form>` : '<p>終わっていないタスクはありません。</p>'}
<h2>別の日へ移す</h2>
${options ? `<form method="post" action="${esc(action)}">${hidden}<input type="hidden" name="do" value="move"><p><label>タスク <select name="task_id">${options}</select></label></p><p><label>移す日 <input name="to_date" type="date" required></label></p><p><button type="submit">移す</button></p></form>` : ''}
<p>動かさない日（模試・通し演習・リハーサル・本番）への移動と、1日の上限を超える移動はできません。</p>
</body></html>`
}
