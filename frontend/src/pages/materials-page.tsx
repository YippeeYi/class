import { BookOpenText, ChevronLeft, ChevronRight, List } from 'lucide-react'
import { useSearchParams } from 'react-router'

import { EmptyState, ErrorState, PageSkeleton } from '@/components/archive/async-state'
import { MarkupContent } from '@/components/archive/markup-content'
import { PageHeading } from '@/components/archive/page-heading'
import { Alert, AlertAction, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { ScrollArea } from '@/components/ui/scroll-area'
import { Select, SelectContent, SelectItem, SelectTrigger } from '@/components/ui/select'
import { useAsyncData } from '@/hooks/use-async-data'
import { loadMaterials } from '@/services/data'

import '@/styles/materials.css'

function revealSelected(item: HTMLButtonElement | null) {
  if (!item) return
  const observer = new ResizeObserver(() => {
    if (item.offsetWidth) item.scrollIntoView({ block: 'nearest', behavior: 'instant' })
  })
  observer.observe(item.closest('aside') || item)
  return () => observer.disconnect()
}

export function MaterialsPage() {
  const [params, setParams] = useSearchParams()
  const resource = useAsyncData(() => loadMaterials())
  const items = resource.data || []
  const target = params.get('id') || ''
  const requestedId = (target && items.find((item) => item.archiveId === target)?.id) || target
  const requestedIndex = items.findIndex((item) => item.id === requestedId)
  const index = Math.max(requestedIndex, 0)
  const active = items[index]
  const select = (id?: string | null) => {
    if (id) setParams({ id }, { replace: true })
  }
  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden materials-page">
      <PageHeading title="资料" />
      {!active ? (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
          {resource.loading ? (
            <PageSkeleton rows={4} />
          ) : resource.error ? (
            <ErrorState title="资料加载失败" onRetry={resource.retry} />
          ) : (
            <EmptyState title="暂无资料" description="补充材料与专题内容尚未上传。" />
          )}
        </div>
      ) : (
        <Card
          role="region"
          className="content-frame grid min-h-0 flex-1 gap-0 py-0 material-book"
          aria-label="资料阅读区"
        >
          <aside className="material-index min-h-0 min-w-0">
            <div className="material-index-title items-center gap-2 px-4 py-4 font-heading text-base font-semibold">
              <BookOpenText className="size-4 text-primary" />
              资料目录
            </div>
            <ScrollArea className="material-index-list min-h-0 flex-1">
              <nav className="grid gap-1 p-2 pr-4" aria-label="资料目录">
                {items.map((item, position) => (
                  <Button
                    ref={position === index ? revealSelected : undefined}
                    key={item.id}
                    variant={position === index ? 'secondary' : 'ghost'}
                    className="h-auto min-h-11 items-start justify-start gap-3 whitespace-normal px-3 py-2.5 text-left leading-6 aria-current:font-semibold"
                    aria-current={position === index ? 'true' : undefined}
                    onClick={() => select(item.id)}
                  >
                    <span aria-hidden="true" className="material-number shrink-0 tabular-nums">
                      {String(position + 1).padStart(2, '0')}
                    </span>
                    <span className="min-w-0 wrap-anywhere">{item.title}</span>
                  </Button>
                ))}
              </nav>
            </ScrollArea>
            <Select value={active.id} onValueChange={select}>
              <SelectTrigger aria-label="资料目录" className="material-picker min-h-10 bg-card">
                <List />
                资料目录
              </SelectTrigger>
              <SelectContent
                align="start"
                alignItemWithTrigger={false}
                className="w-80 max-w-[calc(100vw-2rem)]"
              >
                {items.map((item) => (
                  <SelectItem
                    key={item.id}
                    value={item.id}
                    className="py-2.5 leading-6 [&>span]:min-w-0 [&>span]:shrink"
                  >
                    <span className="min-w-0 whitespace-normal wrap-anywhere">{item.title}</span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <div className="material-steps flex items-center justify-between gap-1">
              <Button
                size="icon"
                className="size-10"
                variant="ghost"
                aria-label="上一份资料"
                disabled={!index}
                onClick={() => select(items[index - 1]?.id)}
              >
                <ChevronLeft />
              </Button>
              <span
                aria-live="polite"
                aria-atomic="true"
                className="text-meta tabular-nums text-muted-foreground"
              >
                <strong className="text-foreground">{index + 1}</strong> / {items.length}
                <span className="sr-only">，{active.title}</span>
              </span>
              <Button
                size="icon"
                className="size-10"
                variant="ghost"
                aria-label="下一份资料"
                disabled={index === items.length - 1}
                onClick={() => select(items[index + 1]?.id)}
              >
                <ChevronRight />
              </Button>
            </div>
          </aside>
          <article className="min-h-0 min-w-0 overflow-hidden" aria-labelledby="material-title">
            <ScrollArea key={active.id} className="h-full">
              <div className="material-reading motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-(--interaction-duration-slow)">
                {resource.error && (
                  <Alert className="mb-4 py-3">
                    <AlertTitle>资料加载失败</AlertTitle>
                    <AlertAction className="top-1/2 -translate-y-1/2">
                      <Button size="sm" variant="outline" onClick={resource.retry}>
                        重试
                      </Button>
                    </AlertAction>
                  </Alert>
                )}
                {target && requestedIndex < 0 && (
                  <Alert className="mb-4">
                    <AlertTitle>未找到指定资料</AlertTitle>
                    <AlertDescription>已为你显示资料目录中的第一项。</AlertDescription>
                  </Alert>
                )}
                <h2 id="material-title" className="font-heading font-semibold wrap-anywhere">
                  {active.title}
                </h2>
                {active.content ? (
                  <MarkupContent content={active.content} />
                ) : (
                  <EmptyState title="暂无资料" />
                )}
              </div>
            </ScrollArea>
          </article>
        </Card>
      )}
    </div>
  )
}
