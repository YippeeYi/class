import { Heart, Paperclip, Users } from 'lucide-react'

import { EmptyState, ErrorState, PageSkeleton } from '@/components/archive/async-state'
import { MarkupContent } from '@/components/archive/markup-content'
import { PageHeading } from '@/components/archive/page-heading'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { useArchiveSnapshot } from '@/features/archive/archive-context'
import { useAsyncData } from '@/hooks/use-async-data'
import { loadScopedCredits } from '@/services/data'

export function CreditsPage() {
  const { full } = useArchiveSnapshot()
  const resource = useAsyncData(() => loadScopedCredits(full), [full])
  const hasContent = Boolean(
    resource.data &&
      (resource.data.sections.length ||
        resource.data.thanks.length ||
        resource.data.originalImages.length),
  )
  return (
    <div>
      <PageHeading title={resource.data?.title || '致谢'} />
      {resource.loading && <PageSkeleton rows={4} />}
      {resource.error && <ErrorState title="致谢内容加载失败" onRetry={resource.retry} />}
      {!resource.loading && !resource.error && !hasContent && (
        <EmptyState title="暂无可展示内容" description="致谢页面还没有可显示的资料。" />
      )}
      {resource.data && hasContent && (
        <div className="grid gap-4 md:grid-cols-2">
          {resource.data.sections.map((section) => (
            <Card key={section.id} className="bg-card/80">
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Users className="size-4 text-primary" />
                  {section.title || '制作成员'}
                </CardTitle>
              </CardHeader>
              <CardContent>
                <ul className="grid gap-3">
                  {section.members.map((member) => (
                    <li
                      key={`${section.id}-${member}`}
                      className="rounded-xl bg-muted/55 px-4 py-3"
                    >
                      <MarkupContent content={member} />
                    </li>
                  ))}
                </ul>
              </CardContent>
            </Card>
          ))}
          {resource.data.thanks.length > 0 && (
            <Card className="bg-card/80 md:col-span-2">
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Heart className="size-4 text-primary" />
                  致谢
                </CardTitle>
              </CardHeader>
              <CardContent className="grid gap-4">
                {resource.data.thanks.map((item) => (
                  <MarkupContent key={item} content={item} />
                ))}
              </CardContent>
            </Card>
          )}
          {resource.data.originalImages.length > 0 && (
            <Card className="bg-card/80 md:col-span-2">
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Paperclip className="size-4 text-primary" />
                  附件
                </CardTitle>
              </CardHeader>
              <CardContent className="grid gap-4 sm:grid-cols-2">
                {resource.data.originalImages.map((item) => (
                  <Card
                    key={item.id}
                    className="gap-0 border-border/60 bg-transparent p-4 shadow-none"
                  >
                    <h3 className="mb-2 font-medium">{item.title}</h3>
                    <MarkupContent content={item.content} />
                  </Card>
                ))}
              </CardContent>
            </Card>
          )}
        </div>
      )}
    </div>
  )
}
