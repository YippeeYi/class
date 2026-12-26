import { PenLine } from 'lucide-react'
import { useEffect, useState } from 'react'
import { AnnotationEditor } from '@/components/archive/annotation-editor'
import { PageHeaderActions } from '@/components/layout/page-header'
import { Button } from '@/components/ui/button'
import { useArchiveSnapshot } from '@/features/archive/archive-context'
import type { AnnotationSession } from '@/features/archive/use-annotations'
import type { RecordItem } from '@/types/domain'

export function AnnotationAction({
  records,
  preferred,
}: {
  records: RecordItem[]
  preferred: RecordItem[]
}) {
  const { annotations } = useArchiveSnapshot()
  const session = annotations?.session
  const [editor, setEditor] = useState<{ trigger: HTMLElement; session: AnnotationSession }>()
  const [sent, setSent] = useState(false)
  useEffect(() => {
    if (editor && editor.session !== session) setEditor(undefined)
  }, [session, editor])
  useEffect(() => {
    if (!sent) return
    const timer = window.setTimeout(() => setSent(false), 4000)
    return () => window.clearTimeout(timer)
  }, [sent])
  return (
    <>
      <PageHeaderActions pinned>
        <Button
          variant="ghost"
          className="h-10 min-w-10 px-2 text-primary"
          aria-label="撰写集注"
          title="撰写集注"
          aria-haspopup="dialog"
          disabled={!session || !records.length}
          onClick={(event) => {
            setSent(false)
            if (session) setEditor({ trigger: event.currentTarget, session })
          }}
        >
          <PenLine />
          <span className="hidden @min-[46rem]/topbar:inline">撰写集注</span>
        </Button>
        {sent && session && (
          <span
            role="status"
            className="app-overlay pointer-events-none absolute top-full right-4 mt-1 px-3 py-2 text-sm"
          >
            已提交，等待审核
          </span>
        )}
      </PageHeaderActions>
      {editor && editor.session === session && (
        <AnnotationEditor
          records={records}
          preferred={preferred}
          session={session}
          trigger={editor.trigger}
          onClose={(submitted) => {
            setEditor(undefined)
            setSent(submitted)
          }}
        />
      )}
    </>
  )
}
