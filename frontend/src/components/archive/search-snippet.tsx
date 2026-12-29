import { normalizeText } from '@/lib/archive'
import { previewSlice, previewText, type QuizMarkupNode } from '@/lib/markup'
import { QuizMarkupContent } from './markup-content'

export function Snippet({
  text,
  query,
  excerpt = false,
  preview,
}: {
  text: string
  query: string
  excerpt?: boolean
  preview?: QuizMarkupNode[]
}) {
  const plain = text.replace(/\s+/g, ' ').trim()
  const needle = normalizeText(query)
  const index = needle ? plain.toLocaleLowerCase('zh-CN').indexOf(needle) : -1
  const start = excerpt ? Math.max(0, index - 34) : 0
  const end = excerpt
    ? Math.min(plain.length, index >= 0 ? index + needle.length + 56 : 96)
    : plain.length
  if (preview) {
    const raw = previewText(preview)
    const match = raw.toLowerCase().indexOf(needle)
    const start = Math.max(0, match - 34)
    const offset = Array.from(new Intl.Segmenter('zh').segment(raw.slice(0, start))).length
    return (
      <QuizMarkupContent
        content={excerpt ? previewSlice(preview, 96 + needle.length, offset) : preview}
        highlight={needle}
      />
    )
  }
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
