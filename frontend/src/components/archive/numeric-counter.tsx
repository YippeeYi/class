type NumericCounterProps = {
  value: number | string
  label?: string
  total?: number
  selected?: boolean
  'aria-hidden'?: boolean
}

export function NumericCounter({
  value,
  label,
  total,
  selected,
  'aria-hidden': hidden,
}: NumericCounterProps) {
  const current = (
    <strong
      className={`numeric-value shrink-0 tabular-nums ${selected ? 'text-(--seal)' : 'text-foreground'}`}
      aria-hidden={hidden}
    >
      {value}
    </strong>
  )
  if (!label && total === undefined) return current
  return (
    <span className="text-meta font-normal whitespace-nowrap text-muted-foreground tabular-nums">
      {label && `${label} `}
      {current}
      {total !== undefined && <> / {total}</>}
    </span>
  )
}
