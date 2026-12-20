import {
  BookOpenText,
  CalendarDays,
  Clock,
  Link as LinkIcon,
  Paperclip,
  UserRound,
} from 'lucide-react'
import { memo, type ReactNode, useState } from 'react'
import { Link } from 'react-router'
import { textLinkClassName } from '@/components/archive/interaction'
import { MarkupContent } from '@/components/archive/markup-content'
import { RecordAnnotation } from '@/components/archive/record-annotation'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader } from '@/components/ui/card'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { recordAnchor } from '@/lib/markup'
import { recordDisplayTitle, recordHref, recordTypeLabel } from '@/lib/record-identity'
import { recordAnnotation } from '@/lib/record-stream'
import { signAssetUrl } from '@/services/data'
import type { Attachment, RecordItem } from '@/types/domain'

function AttachmentLink({ attachment }: { attachment: Attachment }) {
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const open = async () => {
    setLoading(true)
    setError('')
    try {
      const url = await signAssetUrl(attachment.file)
      if (!url) throw new Error('附件地址不可用')
      const { downloadProtectedMedia, isProtectedMediaUrl } = await import(
        '@/services/protected-media'
      )
      if (isProtectedMediaUrl(url)) {
        await downloadProtectedMedia(url, attachment.name || '打开附件'.split('/').pop() || '附件')
      } else {
        window.open(url, '_blank', 'noopener,noreferrer')
      }
    } catch {
      setError('附件打开失败，请重试。')
    } finally {
      setLoading(false)
    }
  }
  return (
    <span className="inline-grid min-w-0 max-w-full gap-1">
      <Button
        variant="outline"
        size="sm"
        className="h-auto min-h-8 min-w-0 whitespace-normal wrap-anywhere"
        disabled={loading}
        aria-busy={loading || undefined}
        onClick={open}
      >
        {loading ? <Spinner /> : <Paperclip data-icon="inline-start" />}
        {loading ? '正在打开…' : attachment.name || '打开附件'}
      </Button>
      {error && (
        <span className="text-sm text-destructive" role="status">
          {error}
        </span>
      )}
    </span>
  )
}

export const RecordCard = memo(function RecordCard({
  record,
  onRecordReference,
  onSourceAction,
  showSourceAction = false,
  jumpActions,
}: {
  record: RecordItem
  onRecordReference?: (recordId: string, source: HTMLElement) => void
  onSourceAction?: (record: RecordItem, source: HTMLElement) => void
  showSourceAction?: boolean
  jumpActions?: ReactNode
}) {
  const typeLabel = record.recordType ? recordTypeLabel(record) : ''
  const anchor = recordAnchor(record)
  const digital = record.sourceKind === 'digital'
  const annotation = recordAnnotation(record.annotation)
  const [copyStatus, setCopyStatus] = useState('')
  const copyLink = async () => {
    try {
      const root = new URL(import.meta.env.BASE_URL, window.location.origin)
      await navigator.clipboard.writeText(new URL(recordHref(record).slice(1), root).href)
      setCopyStatus('已复制链接')
    } catch {
      setCopyStatus('无法复制链接')
    }
  }

  return (
    <Collapsible className="relative min-w-0">
      <Card
        id={anchor}
        tabIndex={-1}
        className="record-surface group/record scroll-mt-24 gap-0 py-0"
      >
        <CardHeader className="border-b border-border/60 pt-3 !pb-3">
          {record.title && <h3 className="min-w-0 font-semibold wrap-anywhere">{record.title}</h3>}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-meta leading-5 text-muted-foreground">
            {record.importance === 'important' && <Badge variant="default">重要</Badge>}
            {record.hidden && <Badge variant="outline">私藏</Badge>}
            {typeLabel && <Badge variant="secondary">{typeLabel}</Badge>}
            {record.date && (
              <span className="inline-flex items-center gap-1.5">
                <CalendarDays className="size-3.5" />
                {record.date}
                {record.date.length === 4
                  ? ' · 月日待考'
                  : record.date.length === 7
                    ? ' · 日期待考'
                    : ''}
              </span>
            )}
            {!record.date && record.archiveId && !record.recordType && <span>日期待考</span>}
            {record.time && (
              <span className="inline-flex items-center gap-1.5">
                <Clock className="size-3.5" />
                {record.time}
              </span>
            )}
            {record.author && (
              <Link
                to={`/person?id=${encodeURIComponent(record.author)}`}
                className={`${textLinkClassName} inline-flex items-center gap-1.5`}
              >
                <UserRound className="size-3.5" />
                {record.author}
              </Link>
            )}
            {(annotation ||
              record.attachments.length > 0 ||
              showSourceAction ||
              record.archiveId) && (
              <span className="ml-auto inline-flex max-w-full flex-wrap items-center gap-1.5">
                {annotation && (
                  <RecordAnnotation
                    annotation={annotation}
                    label={recordDisplayTitle(record)}
                    onRecordReference={onRecordReference}
                  />
                )}
                {record.attachments.length > 0 && (
                  <CollapsibleTrigger
                    render={
                      <Button variant="ghost" size="xs">
                        <Paperclip data-icon="inline-start" />
                        附件 {record.attachments.length}
                      </Button>
                    }
                  />
                )}
                {record.archiveId && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label="复制记录链接"
                    onClick={copyLink}
                  >
                    <LinkIcon className="size-4" />
                  </Button>
                )}
                {copyStatus && (
                  <span role="status" className="sr-only">
                    {copyStatus}
                  </span>
                )}
                {showSourceAction && onSourceAction && (
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          aria-label={`${digital ? '阅读数字书页' : '在书面记录中查看'}${recordDisplayTitle(record)}`}
                          className="record-source-action text-muted-foreground"
                          onClick={(event) => onSourceAction(record, event.currentTarget)}
                        />
                      }
                    >
                      <BookOpenText className="size-4" />
                    </TooltipTrigger>
                    <TooltipContent>{digital ? '阅读数字书页' : '跳转到原记录'}</TooltipContent>
                  </Tooltip>
                )}
              </span>
            )}
          </div>
        </CardHeader>
        <CardContent className="py-3">
          <MarkupContent content={record.content} onRecordReference={onRecordReference} />
          {(record.writtenDate || record.sourceNote) && (
            <div className="mt-3 border-t pt-2 text-sm text-muted-foreground">
              {record.writtenDate && <p>编写于 {record.writtenDate}</p>}
              {record.sourceNote && <p>{record.sourceNote}</p>}
            </div>
          )}
          <CollapsibleContent className="h-(--collapsible-panel-height) overflow-hidden opacity-100 transition-[height,opacity] duration-(--interaction-duration-slow) ease-(--interaction-ease-standard) data-ending-style:h-0 data-ending-style:opacity-0 data-starting-style:h-0 data-starting-style:opacity-0">
            <div className="mt-3 flex flex-wrap gap-2 border-t border-border/60 pt-3">
              {record.attachments.map((attachment) => (
                <AttachmentLink key={attachment.file} attachment={attachment} />
              ))}
            </div>
          </CollapsibleContent>
        </CardContent>
      </Card>
      {jumpActions && (
        <div className="pointer-events-none absolute top-full left-0 z-20 mt-2 w-full">
          {jumpActions}
        </div>
      )}
    </Collapsible>
  )
})
