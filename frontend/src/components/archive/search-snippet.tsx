import { normalizeText } from '@/lib/archive'

export function Snippet({
  text,
  query,
  excerpt = false,
}: {
  text: string
  query: string
  excerpt?: boolean
}) {
  const plain = text.replace(/\s+/g, ' ').trim()
  const needle = normalizeText(query)
  const index = needle ? plain.toLocaleLowerCase('zh-CN').indexOf(needle) : -1
  const start = excerpt ? Math.max(0, index - 34) : 0
  const end = excerpt
    ? Math.min(plain.length, index >= 0 ? index + needle.length + 56 : 96)
    : plain.length
  const before = plain.slice(start, index >= 0 ? index : end)
  const match = index >= 0 ? plain.slice(index, index + needle.length) : ''
  const after = index >= 0 ? plain.slice(index + needle.length, end) : ''
  return (
    <>
      {start > 0 && '…'}
      {before}
      {match && <mark>{match}</mark>}
      {after}
      {end < plain.length && '…'}
    </>
  )
}
