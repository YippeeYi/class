import type { ReactNode } from 'react'

import { EmptyState, ErrorState, PageSkeleton } from '@/components/archive/async-state'
import { MarkupContent } from '@/components/archive/markup-content'
import { PageHeading, SectionHeading } from '@/components/archive/page-heading'
import { Card } from '@/components/ui/card'
import { useArchiveSnapshot, useReadingPosition } from '@/features/archive/archive-context'
import { useAsyncData } from '@/hooks/use-async-data'
import { loadScopedCredits } from '@/services/data'

function CreditSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="grid gap-2 border-b border-(--rule) py-5 last:border-0 @xl:grid-cols-[10rem_minmax(0,1fr)] @xl:gap-6 @xl:py-6">
      <SectionHeading className="text-xl font-extrabold leading-8 text-foreground">
        <span
          aria-hidden="true"
          className="mr-2 inline-block size-3 -skew-x-12 bg-(--poster-accent)"
        />
        {title}
      </SectionHeading>
      <div className="grid min-w-0 gap-3">{children}</div>
    </section>
  )
}

export function CreditsPage() {
  const { full } = useArchiveSnapshot()
  const resource = useAsyncData(() => loadScopedCredits(full), [full], { readingKey: 'credits' })
  const credits = resource.data
  const hasContent = Boolean(
    credits && (credits.sections.length || credits.thanks.length || credits.originalImages.length),
  )
  useReadingPosition(null, hasContent, () => undefined)
  return (
    <div className="mx-auto max-w-[58rem]">
      {resource.loading && <PageSkeleton rows={4} />}
      {resource.error && <ErrorState title="致谢内容加载失败" onRetry={resource.retry} />}
      {!resource.loading && !resource.error && !hasContent && (
        <EmptyState title="暂无可展示内容" description="致谢页面还没有可显示的资料。" />
      )}
      {credits && hasContent ? (
        <Card className="@container gap-0 rounded-none bg-(--paper) px-5 pt-7 pb-1 wrap-anywhere ring-0 sm:px-10 sm:pt-9 sm:pb-4 lg:px-12">
          <PageHeading
            title={credits.title || '致谢'}
            showTitleInContent
            className="mb-5 max-w-none text-center text-foreground [&>h1]:-skew-x-6 [&>h1]:font-sans [&>h1]:text-4xl [&>h1]:font-black @xl:[&>h1]:text-5xl"
          />
          <div className="flex items-center gap-2" aria-hidden="true">
            <span className="h-px flex-1 bg-foreground" />
            <span className="size-1.5 rounded-full bg-(--seal)" />
            <span className="size-4 rounded-full bg-(--seal)" />
            <span className="size-1.5 rounded-full bg-(--seal)" />
            <span className="h-px flex-1 bg-foreground" />
          </div>
          {credits.sections.map((section) => (
            <CreditSection key={section.id} title={section.title || '制作成员'}>
              <ul className="grid gap-2">
                {section.members.map((member) => (
                  <li key={member}>
                    <MarkupContent content={member} />
                  </li>
                ))}
              </ul>
            </CreditSection>
          ))}
          {credits.thanks.length > 0 && (
            <CreditSection title="致谢">
              {credits.thanks.map((item) => (
                <MarkupContent key={item} content={item} />
              ))}
            </CreditSection>
          )}
          {credits.originalImages.length > 0 && (
            <CreditSection title="附件">
              {credits.originalImages.map((item) => (
                <div key={item.id} className="min-w-0">
                  {item.title && (
                    <h3 className="mb-2 text-data font-medium leading-8">{item.title}</h3>
                  )}
                  <MarkupContent content={item.content} />
                </div>
              ))}
            </CreditSection>
          )}
        </Card>
      ) : (
        <PageHeading title={credits?.title || '致谢'} />
      )}
    </div>
  )
}
