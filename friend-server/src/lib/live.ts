import { baseUrl, loadSync } from './sync'

// 開いているあいだだけサーバーとつながり、「変わった」「命令が来た」を受け取ったらすぐ同期する。
// 画面を閉じたり隠したりしたら切る（そのあいだに来た命令は、サーバーが通知で知らせる）

export class Live {
  private ws: WebSocket | null = null
  private ping: ReturnType<typeof setInterval> | undefined
  private retry: ReturnType<typeof setTimeout> | undefined
  private wait = 2000
  constructor(private onMessage: () => void) {}

  /** 見えていて、同期が設定されていればつなぐ。そうでなければ切る */
  update() {
    const c = loadSync()
    const want = c != null && document.visibilityState === 'visible' && navigator.onLine !== false && typeof WebSocket !== 'undefined'
    if (!want) return this.close()
    if (this.ws) return
    const url = baseUrl(c).replace(/^http/, 'ws') + '/api/live'
    let ws: WebSocket
    try {
      ws = new WebSocket(url, ['juken', c.token.trim()])
    } catch {
      return
    }
    this.ws = ws
    ws.onopen = () => {
      this.wait = 2000
      // つながる前に来ていた分を取りにいく
      this.onMessage()
      this.ping = setInterval(() => ws.readyState === WebSocket.OPEN && ws.send('ping'), 40_000)
    }
    ws.onmessage = (e) => {
      if (e.data !== 'pong') this.onMessage()
    }
    ws.onclose = () => {
      clearInterval(this.ping)
      if (this.ws !== ws) return
      this.ws = null
      clearTimeout(this.retry)
      this.retry = setTimeout(() => this.update(), this.wait)
      this.wait = Math.min(60_000, this.wait * 2)
    }
  }
  close() {
    clearTimeout(this.retry)
    clearInterval(this.ping)
    const ws = this.ws
    this.ws = null
    ws?.close()
  }
}
