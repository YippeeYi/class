import { Search, X } from 'lucide-react'
import { useRef } from 'react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

export function ArchiveSearchInput({
  label,
  clearLabel,
  placeholder = label,
  value,
  onValueChange,
  autoFocus,
}: {
  label: string
  clearLabel: string
  placeholder?: string
  value: string
  onValueChange: (query: string) => void
  autoFocus?: boolean
}) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <div className="relative min-w-0">
      <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        ref={input}
        className="h-full min-h-10 bg-card px-10 text-base"
        placeholder={placeholder}
        aria-label={label}
        autoComplete="off"
        spellCheck={false}
        autoFocus={autoFocus}
        value={value}
        onChange={(event) => onValueChange(event.target.value)}
      />
      {value && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={clearLabel}
          className="absolute inset-y-0 right-0 my-auto size-10"
          onClick={() => {
            onValueChange('')
            input.current?.focus()
          }}
        >
          <X />
        </Button>
      )}
    </div>
  )
}
