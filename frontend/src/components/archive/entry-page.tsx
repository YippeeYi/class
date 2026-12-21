import type { ReactNode } from 'react'
import { ChronicleWordmark } from '@/components/archive/chronicle-logo'
import { Card } from '@/components/ui/card'
import { usePosterPointer } from '@/hooks/use-poster-pointer'
import '@/styles/entry.css'

export function EntryPage({ children }: { children: ReactNode }) {
  const { ornament, events } = usePosterPointer()
  return (
    <main {...events}>
      <Card className="entry-page grid min-h-svh gap-0 rounded-none bg-(--paper) py-0 ring-0">
        <div className="entry-poster" aria-hidden="true">
          <ChronicleWordmark className="entry-title" />
          <span ref={ornament} className="entry-hand" />
        </div>
        <div className="entry-form flex w-full min-w-0 max-w-lg flex-col justify-center gap-7 justify-self-center px-6 py-8 sm:p-10 lg:p-14">
          {children}
        </div>
      </Card>
    </main>
  )
}
