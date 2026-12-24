import { Info, RotateCcw } from 'lucide-react'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { EmptyState, ErrorState } from '@/components/archive/async-state'
import { ContentFrame } from '@/components/archive/content-frame'
import { MarkupContent } from '@/components/archive/markup-content'
import { PageHeading, SectionHeading } from '@/components/archive/page-heading'
import { EMPTY_RECORD_CRITERIA, RecordFilters } from '@/components/archive/record-filters'
import { Alert, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip'
import { ContentPreferenceProvider } from '@/features/preferences/content-preferences'
import '@/styles/tailwind.css'

const inks = [
  ['海报朱红', 'poster-red'],
  ['印章', 'seal'],
  ['群青', 'primary'],
  ['正文', 'foreground'],
  ['背景', 'background'],
  ['卡纸', 'card'],
  ['浮层', 'popover'],
  ['次要', 'muted-foreground'],
]
function Samples() {
  const [filters, setFilters] = useState(EMPTY_RECORD_CRITERIA)
  const [long, setLong] = useState(false)
  const [retry, setRetry] = useState(false)
  return (
    <main className="record-index grid gap-8 px-4 py-8">
      <header>
        <Badge>仅开发环境 · 合成内容</Badge>
        <PageHeading
          title="排印与交互样本"
          showTitleInContent
          description="切换篇章、输入筛选条件，或用 Tab 键检查焦点。"
        />
      </header>
      <section className="grid gap-3">
        <SectionHeading>纸色与油墨</SectionHeading>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {inks.map(([label, token]) => (
            <div key={token} className="text-meta">
              <div className="mb-1 h-10 border" style={{ backgroundColor: `var(--${token})` }} />
              {label} · {token}
            </div>
          ))}
        </div>
      </section>
      <section className="min-w-0">
        <SectionHeading className="mb-3">档案与筛选</SectionHeading>
        <RecordFilters records={[]} value={filters} onChange={setFilters} />
        <label htmlFor="long-sample" className="flex items-center gap-2 text-control">
          <Switch id="long-sample" checked={long} onCheckedChange={setLong} />
          长段落
        </label>
        <article className="record-register mt-4">
          <div className="record-body">
            <h3 className="record-title">一张含有批注的草稿</h3>
            <MarkupContent
              content={'[[person:sample|同学[[latex:x^{2}]]甲]] 在纸上写下 [[del:旧稿[[anno:页边小注|①]]]]，还留下了 [[hide:一行谜底]]。'.repeat(
                long ? 12 : 1,
              )}
            />
          </div>
        </article>
      </section>
      <section className="grid min-w-0 gap-4">
        <SectionHeading>操作与说明</SectionHeading>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => setLong(!long)}>{long ? '收起长文' : '展开长文'}</Button>
          <Button variant="secondary" onClick={() => setFilters(EMPTY_RECORD_CRITERIA)}>
            重置筛选
          </Button>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="icon"
                  variant="ghost"
                  aria-label="恢复初始状态"
                  onClick={() => {
                    setLong(false)
                    setFilters(EMPTY_RECORD_CRITERIA)
                    setRetry(false)
                  }}
                >
                  <RotateCcw />
                </Button>
              }
            />
            <TooltipContent>恢复初始状态</TooltipContent>
          </Tooltip>
          <Popover>
            <PopoverTrigger
              render={
                <Button variant="outline">
                  <Info />
                  说明
                </Button>
              }
            />
            <PopoverContent>这组样本只在当前页面保留状态。</PopoverContent>
          </Popover>
          <Dialog>
            <DialogTrigger render={<Button variant="outline">打开对话框</Button>} />
            <DialogContent>
              <DialogHeader>
                <DialogTitle>核对样本</DialogTitle>
                <DialogDescription>按 Escape 返回，检查焦点是否回到打开按钮。</DialogDescription>
              </DialogHeader>
            </DialogContent>
          </Dialog>
          <Button disabled>不可用</Button>
          <Button variant="destructive" disabled>
            删除样本
          </Button>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Input aria-label="只读编号" readOnly value="校刊 012" />
          <div>
            <Input
              aria-label="年份"
              aria-invalid="true"
              aria-describedby="hint"
              defaultValue="20"
            />
            <span id="hint" className="text-meta text-destructive">
              请补全四位年份
            </span>
          </div>
        </div>
        <Card>
          <CardHeader>
            <CardTitle>资料卡</CardTitle>
          </CardHeader>
          <CardContent>
            <MarkupContent content="[[table:2x2|期号|页数|012|16]]" />
          </CardContent>
        </Card>
        <ContentFrame region="tools">
          <Alert role="status">
            <AlertTitle>
              已切换至{filters.chapter === 'main' ? '正篇' : filters.chapter ? '续篇' : '全部篇章'}
            </AlertTitle>
          </Alert>
        </ContentFrame>
        <EmptyState title="暂无条目" description="可以切换篇章或清空条件。" />
        {retry ? (
          <div className="grid gap-3" aria-busy="true">
            <Skeleton className="h-6" />
            <Skeleton className="h-12" />
            <Button variant="outline" onClick={() => setRetry(false)}>
              返回错误示例
            </Button>
          </div>
        ) : (
          <ErrorState title="加载失败示例" onRetry={() => setRetry(true)} />
        )}
      </section>
    </main>
  )
}
const root = document.getElementById('root')
if (import.meta.env.DEV && root)
  createRoot(root).render(
    <MemoryRouter>
      <ContentPreferenceProvider>
        <TooltipProvider>
          <Samples />
        </TooltipProvider>
      </ContentPreferenceProvider>
    </MemoryRouter>,
  )
