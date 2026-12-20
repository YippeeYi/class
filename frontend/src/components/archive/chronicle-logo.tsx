import { cn } from '@/lib/utils'

export function ChronicleLogo({ className }: { className?: string }) {
  return (
    <img
      src={`${import.meta.env.BASE_URL}favicon.svg`}
      alt="编日史项目标识"
      width="64"
      height="64"
      draggable={false}
      className={cn('size-10 shrink-0', className)}
    />
  )
}

export function ChronicleWordmark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 332 100"
      role="img"
      aria-label="编日史"
      focusable="false"
      fill="currentColor"
      className={cn('block h-auto w-full', className)}
    >
      <path d="M22 3l12 6-5 2C23 21 16 30 9 36l17-1 1 2-20 7-4-9c4-1 13-16 19-32ZM28 23l11 6-5 2A178 178 0 0 1 11 60l23-4v2L8 69l-5-9c5-1 19-24 25-37ZM2 82l31-11 1 2-24 16-1 4Z" />
      <path d="M55 2c10 1 19 5 17 11-1 5-7 5-9 0a30 30 0 0 0-9-10Z" />
      <path
        fillRule="evenodd"
        d="M41 15l10 4h32l4-5 10 7-4 3v16l-9 3v-5H50c0 25-5 45-24 58l-1-1c13-17 16-37 16-60Zm9 7v13h34V22Z"
      />
      <path d="M49 45l9 4h28l4-5 9 7-4 3v32q0 9-11 10c0-5-1-6-6-8v-2l7 1q2 0 2-2V52H57v41l-8 3Zm6 21h34v3H55Zm7-15h7v38l-7 2Zm12 0h7v35l-7 2Z" />
      <path
        fillRule="evenodd"
        d="M130 6l13 5h45l6-6 12 9-5 4v72l-11 4v-9h-49v7l-11 4Zm11 9v66h49V15Z"
      />
      <path d="M138 45h31l7-8 10 9-1 3h-47Z" />
      <path
        fillRule="evenodd"
        d="M243 17l11 5h52l5-6 12 9-5 4v22l-11 4v-6h-53v5l-11 4Zm11 9v19h53V26Z"
      />
      <path d="M275 3l16 3-5 4v31c0 35-13 48-53 56l-1-2c34-13 43-24 43-55Zm-20 54c15 17 38 26 76 26v2c-6 2-9 5-11 11-29-5-53-15-67-38Z" />
    </svg>
  )
}
