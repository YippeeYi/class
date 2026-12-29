import { cn } from '@/lib/utils'

export function ChronicleLogo({ className }: { className?: string }) {
  return (
    <img
      src={`${import.meta.env.BASE_URL}favicon.svg?v=ri`}
      alt="编日史项目标识"
      width="64"
      height="64"
      draggable={false}
      className={cn('size-10 shrink-0', className)}
    />
  )
}

export const wordmarkPaths = [
  'M25 2h19L18 37l15-2-9 14L2 53v-9Zm5 24h19L20 63l22-6-2 15L2 82V66ZM0 89l39-11-3 13L0 100Z',
  'M64 0h24l8 10H74Zm-16 13h71v33H64l-2 29-6 17-22 7 10-21 4-33Zm17 13v8h36v-8Z',
  'M65 50h54v45l-13 4V81h-5v14l-9 3V81h-5v14l-8 3V81h-5v15l-12 4Zm10 12v9h5v-9Zm13 0v9h5v-9Zm13 0v9h5v-9Z',
  'm127 10 86-6v88l-21 6v-5h-45l-20 6Zm20 15v18l46-3V22Zm0 32v20h46V54Z',
  'M223 19l99-5v42l-99 4Zm20 13v13l59-3V29Z',
  'm264 5 21-5v40l-5 19-12 17-14 11-39 13 29-23 13-15 7-18Z',
  'm223 67 17-9 32 12 60 5-17 22-47-12Z',
]

export function ChronicleWordmark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 332 100"
      preserveAspectRatio="none"
      role="img"
      aria-label="编日史"
      focusable="false"
      fill="currentColor"
      fillRule="evenodd"
      className={cn('block h-auto w-full', className)}
    >
      {wordmarkPaths.map((d, i) => (
        <path key={d} d={d} fillRule={i === 0 ? 'nonzero' : 'evenodd'} />
      ))}
    </svg>
  )
}
