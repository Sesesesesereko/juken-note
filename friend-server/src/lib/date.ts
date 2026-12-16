const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Tokyo', year: 'numeric', month: '2-digit', day: '2-digit' })
/** 日本時間の YYYY-MM-DD */
export const jstDate = (d: Date | number = new Date()): string => fmt.format(d)

const utc = (s: string) => {
  const [y, m, d] = s.split('-').map(Number)
  return Date.UTC(y, m - 1, d ?? 15)
}
export const diffDays = (from: string, to: string) => Math.round((utc(to) - utc(from)) / 864e5)
export const addDays = (s: string, n: number) => new Date(utc(s) + n * 864e5).toISOString().slice(0, 10)
export const weekday = (s: string) => '日月火水木金土'[new Date(utc(s)).getUTCDay()]
export const dayIndex = (s: string) => new Date(utc(s)).getUTCDay()
export const toTime = (s: string) => utc(s)
export const md = (s: string) => {
  const [, m, d] = s.split('-').map(Number)
  return d ? `${m}/${d}` : `${m}月`
}
export const mdw = (s: string) => `${md(s)}（${weekday(s)}）`
