import type { ReactNode } from 'react'
import { Card } from '@/components/ui/card'

export function EntryPage({ children }: { children: ReactNode }) {
  return (
    <main className="grid min-h-svh place-items-center bg-background/65 p-4 sm:p-8">
      <Card className="grid w-full max-w-md gap-0 rounded-lg border py-0 shadow-lg ring-0 md:max-w-5xl md:grid-cols-[1fr_1.04fr]">
        <div className="relative h-[clamp(7rem,23svh,12rem)] overflow-hidden border-b md:h-auto md:min-h-[32rem] md:border-r md:border-b-0">
          <img
            alt=""
            className="absolute inset-0 size-full object-cover object-[85%_50%] md:object-[95%_50%] dark:brightness-75"
            src={`${import.meta.env.BASE_URL}images/campus.webp`}
            width={2061}
            height={763}
            draggable={false}
          />
        </div>
        <div className="flex min-w-0 flex-col justify-center gap-7 px-5 py-7 sm:p-9 lg:p-16">
          {children}
        </div>
      </Card>
    </main>
  )
}
