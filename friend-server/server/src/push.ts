// Web Push（RFC 8291 の暗号化と RFC 8292 の VAPID）を Workers の WebCrypto だけで送る

export const b64u = {
  enc: (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''),
  dec: (s: string): B => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0)),
}
const te = new TextEncoder()
type B = Uint8Array<ArrayBuffer>
const cat = (...a: Uint8Array[]): B => {
  const out = new Uint8Array(a.reduce((n, x) => n + x.length, 0))
  let i = 0
  for (const x of a) (out.set(x, i), (i += x.length))
  return out
}
async function hmac(key: B, data: B): Promise<B> {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, data))
}

export interface PushSub {
  endpoint: string
  keys: { p256dh: string; auth: string }
}

/** 送る中身を暗号化する（aes128gcm）。テストでは salt と鍵を渡して決まった結果にする */
export async function encrypt(sub: PushSub, plaintext: B, fixed?: { salt: B; asKeys: CryptoKeyPair }) {
  const uaPublic = b64u.dec(sub.keys.p256dh)
  const auth = b64u.dec(sub.keys.auth)
  const asKeys = fixed?.asKeys ?? ((await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair)
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', asKeys.publicKey))
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const ecdh = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, asKeys.privateKey, 256))
  const prkKey = await hmac(auth, ecdh)
  const ikm = await hmac(prkKey, cat(te.encode('WebPush: info\0'), uaPublic, asPublic, new Uint8Array([1])))
  const salt = fixed?.salt ?? crypto.getRandomValues(new Uint8Array(16))
  const prk = await hmac(salt, ikm)
  const cek = (await hmac(prk, cat(te.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16)
  const nonce = (await hmac(prk, cat(te.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12)
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt'])
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, cat(plaintext, new Uint8Array([2]))))
  const rs = new Uint8Array([0, 0, 16, 0]) // 4096
  return cat(salt, rs, new Uint8Array([asPublic.length]), asPublic, ct)
}

/** VAPID の署名（ES256 の JWT） */
export async function vapidAuth(endpoint: string, publicKey: string, privateJwk: JsonWebKey, subject: string, now = Date.now()) {
  const head = b64u.enc(te.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
  const body = b64u.enc(te.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject })))
  const key = await crypto.subtle.importKey('jwk', privateJwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, te.encode(`${head}.${body}`))
  return `vapid t=${head}.${body}.${b64u.enc(sig)}, k=${publicKey}`
}

export interface Vapid {
  publicKey: string
  privateJwk: JsonWebKey
  subject: string
}

/** 1つの端末へ送る。返り値の gone が true なら、その登録はもう使えない */
export async function sendPush(sub: PushSub, payload: unknown, v: Vapid): Promise<{ status: number; gone: boolean }> {
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      Authorization: await vapidAuth(sub.endpoint, v.publicKey, v.privateJwk, v.subject),
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: '3600',
      Urgency: 'high',
    },
    body: await encrypt(sub, te.encode(JSON.stringify(payload))),
  })
  return { status: res.status, gone: res.status === 404 || res.status === 410 }
}
