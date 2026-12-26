import { stripMarkup } from '../../lib/markup.ts'
import { visibleRecords } from '../../lib/record-stream.ts'
import type { RecordItem } from '../../types/domain.ts'

function validDay(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false
  const value = new Date(`${date}T00:00:00Z`)
  return Number.isFinite(value.getTime()) && value.toISOString().slice(0, 10) === date
}

const digit = '[0-9〇零一二三四五六七八九十廿两]'
const day = String.raw`${digit}{1,3}\s*[日号]`
const month = String.raw`${digit}{1,3}\s*月(?:\s*${digit}{1,3}(?:\s*[日号])?)?`
const dates = new RegExp(
  [
    String.raw`${digit}{2,4}\s*年(?:\s*${month})?`,
    month,
    day,
    String.raw`(?:${digit}{2,4}\s*[-./]\s*)?${digit}{1,2}\s*[-./]\s*${digit}{1,2}`,
    '(?:19|20)[0-9]{2}(?:[0-9]{4})?',
    '(?:星期|礼拜|周)[一二三四五六日天]',
  ].join('|'),
  'gu',
)

export function maskedText(record: RecordItem) {
  return stripMarkup(record.content).normalize('NFKC').replace(dates, '〔日期〕').trim()
}

export function timelineRound(records: RecordItem[], full: boolean, random = Math.random) {
  const pool = visibleRecords(records, full).filter((record) => {
    if (!validDay(record.date) || record.recordType === 'message') return false
    return /[\p{L}\p{N}]/u.test(maskedText(record).replaceAll('〔日期〕', ''))
  })
  const round: RecordItem[] = []
  while (round.length < 10 && pool.length)
    round.push(...pool.splice(Math.floor(random() * pool.length), 1))
  return round
}

export function insertEvent(timeline: RecordItem[], item: RecordItem, position: number) {
  const first = timeline.findIndex((r) => r.date >= item.date)
  const low = first < 0 ? timeline.length : first
  const after = timeline.findIndex((r) => r.date > item.date)
  const high = after < 0 ? timeline.length : after
  const correct = position >= low && position <= high
  const index = correct ? position : low
  return { correct, timeline: [...timeline.slice(0, index), item, ...timeline.slice(index)] }
}
