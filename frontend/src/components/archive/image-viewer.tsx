// biome-ignore-all lint/a11y/noNoninteractiveTabindex: The image canvas is a gesture surface with documented zoom and pan keyboard controls; toolbar buttons remain the simpler alternative.
import { Download, ImageIcon, Minus, Plus, RotateCcw, X } from 'lucide-react'
import {
  type ReactElement,
  type ReactNode,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Spinner } from '@/components/ui/spinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useBackgroundScrollLock } from '@/hooks/use-background-scroll-lock'
import { useBoundedImageRetry } from '@/hooks/use-bounded-image-retry'
import { useSignedAsset } from '@/hooks/use-signed-asset'
import { type ImageDimensions, validImageDimensions } from '@/lib/image-metadata'
import { signAssetUrl } from '@/services/data'
import { getImageDimensions, rememberImageDimensions } from '@/services/image-metadata'

const MIN_SCALE = 1
const MAX_SCALE = 8
const SCALE_STEP = 1.25
const VIEWPORT_PADDING = 32
const MAX_SESSION_ORIGINAL_URLS = 48
const FALLBACK_DIMENSIONS: ImageDimensions = { width: 4, height: 3 }
const loadedOriginalUrls = new Map<string, string>()
const loadingOriginals = new Map<string, Promise<void>>()
let originalLoadGeneration = 0

function loadedOriginalUrl(path: string) {
  return path ? loadedOriginalUrls.get(path) || '' : ''
}

function rememberLoadedOriginal(path: string, src: string) {
  if (!path || !src || src.startsWith('blob:')) return
  loadedOriginalUrls.delete(path)
  loadedOriginalUrls.set(path, src)
  while (loadedOriginalUrls.size > MAX_SESSION_ORIGINAL_URLS) {
    const oldest = loadedOriginalUrls.keys().next().value
    if (!oldest) break
    loadedOriginalUrls.delete(oldest)
  }
}

function forgetLoadedOriginal(path: string, src: string) {
  if (loadedOriginalUrls.get(path) === src) loadedOriginalUrls.delete(path)
}

function decodeOriginal(path: string, src: string) {
  const key = `${path}\u0000${src}`
  const pending = loadingOriginals.get(key)
  if (pending) return pending
  const image = new Image()
  image.decoding = 'async'
  image.fetchPriority = 'high'
  const promise = new Promise<void>((resolve, reject) => {
    image.onload = async () => {
      try {
        await image.decode()
      } catch {
        // A completed load is still displayable in browsers that reject decode().
      }
      resolve()
    }
    image.onerror = () => reject(new Error('Original image could not be decoded.'))
    image.src = src
  }).finally(() => {
    if (loadingOriginals.get(key) === promise) loadingOriginals.delete(key)
  })
  loadingOriginals.set(key, promise)
  return promise
}

if (typeof window !== 'undefined') {
  const clearOriginals = () => {
    originalLoadGeneration += 1
    loadedOriginalUrls.clear()
    loadingOriginals.clear()
  }
  window.addEventListener('classrecordcacheclearing', clearOriginals)
  window.addEventListener('pagehide', clearOriginals)
}

type ViewTransform = { scale: number; x: number; y: number }

function ViewerToolButton({
  label,
  disabled,
  onClick,
  children,
}: {
  label: string
  disabled?: boolean
  onClick: () => void
  children: ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            size="icon"
            className="size-10"
            variant="ghost"
            aria-label={label}
            disabled={disabled}
            onClick={onClick}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  )
}

export function ImageViewer({
  path,
  alt,
  trigger,
  initialUrl = '',
  initialDimensions,
  downloadName,
}: {
  path: string
  alt: string
  trigger: ReactElement
  initialUrl?: string
  initialDimensions?: ImageDimensions | null
  downloadName?: string
}) {
  const [open, setOpen] = useState(false)
  const [downloadState, setDownloadState] = useState<'idle' | 'loading' | 'failed'>('idle')
  const downloadOriginal = async () => {
    if (!downloadName) return
    setDownloadState('loading')
    try {
      const url = await signAssetUrl(path)
      const { downloadProtectedMedia } = await import('@/services/protected-media')
      await downloadProtectedMedia(url, downloadName)
      setDownloadState('idle')
    } catch {
      setDownloadState('failed')
    }
  }
  const [scrollLockActive, setScrollLockActive] = useState(false)
  const asset = useSignedAsset(open ? path : '')
  const imageFailure = useBoundedImageRetry(open ? path : '', asset.retry)
  const [loadedOriginal, setLoadedOriginal] = useState(() => ({
    path,
    src: loadedOriginalUrl(path),
  }))
  const [viewTransform, setViewTransform] = useState<ViewTransform>({ scale: 1, x: 0, y: 0 })
  const transformRef = useRef(viewTransform)
  transformRef.current = viewTransform
  const [measuredDimensions, setMeasuredDimensions] = useState<{
    path: string
    value: ImageDimensions | null
  }>(() => ({ path, value: getImageDimensions(path) }))
  const [lockedDimensions, setLockedDimensions] = useState<{
    path: string
    value: ImageDimensions | null
  }>({ path: '', value: null })
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 })
  const [viewportElement, setViewportElement] = useState<HTMLElement | null>(null)
  const pointers = useRef(new Map<number, { x: number; y: number }>())
  const drag = useRef<{
    id: number
    x: number
    y: number
    transform: ViewTransform
  } | null>(null)
  const pinch = useRef<{
    distance: number
    focalX: number
    focalY: number
    transform: ViewTransform
  } | null>(null)
  const originalSrc = loadedOriginal.path === path ? loadedOriginal.src : loadedOriginalUrl(path)
  const src = originalSrc || initialUrl
  const rememberedDimensions = getImageDimensions(path)
  const availableDimensions = validImageDimensions(initialDimensions)
    ? initialDimensions
    : measuredDimensions.path === path && validImageDimensions(measuredDimensions.value)
      ? measuredDimensions.value
      : rememberedDimensions || FALLBACK_DIMENSIONS
  const dimensions =
    lockedDimensions.path === path && validImageDimensions(lockedDimensions.value)
      ? lockedDimensions.value
      : availableDimensions
  const usingPreviewFallback = Boolean(initialUrl && !originalSrc)
  const originalUnavailable = Boolean(imageFailure.failed || asset.error)
  useBackgroundScrollLock(scrollLockActive)

  useEffect(() => {
    const clear = () => setLoadedOriginal({ path, src: '' })
    window.addEventListener('classrecordcacheclearing', clear)
    return () => window.removeEventListener('classrecordcacheclearing', clear)
  }, [path])

  useEffect(() => {
    if (!open || !asset.src || asset.src === originalSrc) return
    let active = true
    const loadGeneration = originalLoadGeneration
    void decodeOriginal(path, asset.src).then(
      () => {
        if (!active || loadGeneration !== originalLoadGeneration) return
        imageFailure.markLoaded()
        rememberLoadedOriginal(path, asset.src)
        setLoadedOriginal({ path, src: asset.src })
      },
      () => {
        if (active && loadGeneration === originalLoadGeneration) imageFailure.markFailed()
      },
    )
    return () => {
      active = false
    }
  }, [asset.src, imageFailure.markFailed, imageFailure.markLoaded, open, originalSrc, path])

  useLayoutEffect(() => {
    if (!open || !viewportElement) return
    const element = viewportElement
    const update = () => {
      const box = element.getBoundingClientRect()
      setViewportSize((current) =>
        current.width === box.width && current.height === box.height
          ? current
          : { width: box.width, height: box.height },
      )
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [open, viewportElement])

  const base = useMemo(() => {
    if (!dimensions?.width || !dimensions.height || !viewportSize.width || !viewportSize.height)
      return { width: 0, height: 0 }
    const availableWidth = Math.max(1, viewportSize.width - VIEWPORT_PADDING)
    const availableHeight = Math.max(1, viewportSize.height - VIEWPORT_PADDING)
    const imageRatio = dimensions.width / dimensions.height
    const availableRatio = availableWidth / availableHeight
    return availableRatio > imageRatio
      ? { width: availableHeight * imageRatio, height: availableHeight }
      : { width: availableWidth, height: availableWidth / imageRatio }
  }, [dimensions, viewportSize])

  const clampTransform = useCallback(
    (candidate: ViewTransform): ViewTransform => {
      const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, candidate.scale))
      if (scale <= MIN_SCALE || !base.width || !base.height) return { scale: MIN_SCALE, x: 0, y: 0 }
      const availableWidth = Math.max(1, viewportSize.width - VIEWPORT_PADDING)
      const availableHeight = Math.max(1, viewportSize.height - VIEWPORT_PADDING)
      const boundX = Math.max(0, (base.width * scale - availableWidth) / 2)
      const boundY = Math.max(0, (base.height * scale - availableHeight) / 2)
      return {
        scale,
        x: Math.min(boundX, Math.max(-boundX, candidate.x)),
        y: Math.min(boundY, Math.max(-boundY, candidate.y)),
      }
    },
    [base.height, base.width, viewportSize.height, viewportSize.width],
  )

  useEffect(() => {
    setViewTransform((current) => {
      const next = clampTransform(current)
      transformRef.current = next
      return next.scale === current.scale && next.x === current.x && next.y === current.y
        ? current
        : next
    })
  }, [clampTransform])

  const commitTransform = useCallback(
    (candidate: ViewTransform) => {
      const next = clampTransform(candidate)
      transformRef.current = next
      setViewTransform(next)
    },
    [clampTransform],
  )

  const zoomTo = useCallback(
    (requestedScale: number, focal = { x: 0, y: 0 }) => {
      const current = transformRef.current
      const scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, requestedScale))
      const ratio = scale / current.scale
      commitTransform({
        scale,
        x: focal.x - (focal.x - current.x) * ratio,
        y: focal.y - (focal.y - current.y) * ratio,
      })
    },
    [commitTransform],
  )

  const reset = () => {
    commitTransform({ scale: MIN_SCALE, x: 0, y: 0 })
  }

  return (
    <Dialog
      modal="trap-focus"
      open={open}
      onOpenChange={(nextOpen) => {
        if (
          nextOpen &&
          !(lockedDimensions.path === path && validImageDimensions(lockedDimensions.value))
        )
          setLockedDimensions({ path, value: availableDimensions })
        if (nextOpen) {
          setScrollLockActive(true)
          setDownloadState((state) => (state === 'failed' ? 'idle' : state))
        }
        setOpen(nextOpen)
      }}
      onOpenChangeComplete={(nextOpen) => {
        if (nextOpen) return
        const nextTransform: ViewTransform = { scale: 1, x: 0, y: 0 }
        transformRef.current = nextTransform
        setViewTransform(nextTransform)
        setViewportSize({ width: 0, height: 0 })
        setLockedDimensions({ path: '', value: null })
        setScrollLockActive(false)
        pointers.current.clear()
        drag.current = null
        pinch.current = null
      }}
    >
      <DialogTrigger render={trigger} />
      <DialogContent
        data-image-viewer-dialog="true"
        showCloseButton={false}
        className="image-viewer-dialog inset-0! top-0! left-0! z-50! flex! h-dvh! min-h-0! w-screen! min-w-0 max-w-none! translate-x-0! translate-y-0! flex-col gap-3 overflow-hidden rounded-none! bg-transparent! p-[max(0.75rem,env(safe-area-inset-top))_max(0.75rem,env(safe-area-inset-right))_max(0.75rem,env(safe-area-inset-bottom))_max(0.75rem,env(safe-area-inset-left))] text-sm text-foreground ring-0! outline-none sm:max-w-none!"
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{alt}</DialogTitle>
          <DialogDescription>
            滚轮缩放，按住图片拖动浏览；使用工具栏可缩放或复位。
          </DialogDescription>
        </DialogHeader>
        <div className="image-viewer-toolbar">
          <div className="image-viewer-title flex min-w-0 items-center gap-2.5 pl-2">
            <ImageIcon className="size-4 shrink-0 text-primary" />
            <span className="truncate font-medium" title={alt}>
              {alt}
            </span>
          </div>
          <div className="image-viewer-tools flex items-center justify-center gap-1">
            <ViewerToolButton
              label="缩小"
              disabled={!base.width || viewTransform.scale <= MIN_SCALE}
              onClick={() => zoomTo(transformRef.current.scale / SCALE_STEP)}
            >
              <Minus />
            </ViewerToolButton>
            <span
              className="w-12 text-center text-sm font-medium tabular-nums"
              role="status"
              aria-live="polite"
            >
              {Math.round(viewTransform.scale * 100)}%
            </span>
            <ViewerToolButton
              label="放大"
              disabled={!base.width || viewTransform.scale >= MAX_SCALE}
              onClick={() => zoomTo(transformRef.current.scale * SCALE_STEP)}
            >
              <Plus />
            </ViewerToolButton>
            <ViewerToolButton
              label="适合窗口"
              disabled={!base.width || viewTransform.scale === MIN_SCALE}
              onClick={reset}
            >
              <RotateCcw />
            </ViewerToolButton>
            {downloadName && (
              <ViewerToolButton
                label="下载原件"
                disabled={downloadState === 'loading'}
                onClick={() => void downloadOriginal()}
              >
                {downloadState === 'loading' ? <Spinner /> : <Download />}
              </ViewerToolButton>
            )}
          </div>
          <DialogClose
            render={
              <Button
                className="size-10"
                size="icon"
                variant="ghost"
                aria-label="关闭大图"
                title="关闭大图"
              />
            }
          >
            <X />
          </DialogClose>
        </div>
        {downloadState === 'failed' && (
          <p
            className="self-center rounded-lg bg-popover px-4 py-2 text-sm text-destructive"
            role="status"
          >
            原件下载失败，请重试。
          </p>
        )}
        <section
          ref={setViewportElement}
          className={`image-viewer-viewport relative min-h-0 flex-1 touch-none overflow-hidden rounded-xl bg-transparent outline-none focus-visible:ring-2 focus-visible:ring-ring ${viewTransform.scale > MIN_SCALE ? 'cursor-grab active:cursor-grabbing' : 'cursor-zoom-in'}`}
          tabIndex={0}
          role="application"
          aria-label={`${alt} 大图查看区域`}
          aria-describedby="image-viewer-help"
          aria-keyshortcuts="Enter Space + - 0 ArrowUp ArrowDown ArrowLeft ArrowRight"
          onKeyDown={(event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              zoomTo(transformRef.current.scale > MIN_SCALE ? MIN_SCALE : 2)
              return
            }
            if (event.key === '+' || event.key === '=') {
              event.preventDefault()
              zoomTo(transformRef.current.scale * SCALE_STEP)
              return
            }
            if (event.key === '-' || event.key === '_') {
              event.preventDefault()
              zoomTo(transformRef.current.scale / SCALE_STEP)
              return
            }
            if (event.key === '0') {
              event.preventDefault()
              reset()
              return
            }
            const movement = event.shiftKey ? 64 : 28
            const offsets: Record<string, { x: number; y: number }> = {
              ArrowUp: { x: 0, y: movement },
              ArrowDown: { x: 0, y: -movement },
              ArrowLeft: { x: movement, y: 0 },
              ArrowRight: { x: -movement, y: 0 },
            }
            const offset = offsets[event.key]
            if (!offset || transformRef.current.scale <= MIN_SCALE) return
            event.preventDefault()
            commitTransform({
              ...transformRef.current,
              x: transformRef.current.x + offset.x,
              y: transformRef.current.y + offset.y,
            })
          }}
          onWheel={(event) => {
            event.preventDefault()
            const box = event.currentTarget.getBoundingClientRect()
            const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 18 : 1
            const sensitivity = event.ctrlKey ? 0.01 : 0.0018
            zoomTo(transformRef.current.scale * Math.exp(-event.deltaY * unit * sensitivity), {
              x: event.clientX - box.left - box.width / 2,
              y: event.clientY - box.top - box.height / 2,
            })
          }}
          onDoubleClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect()
            zoomTo(transformRef.current.scale > MIN_SCALE ? MIN_SCALE : 2, {
              x: event.clientX - box.left - box.width / 2,
              y: event.clientY - box.top - box.height / 2,
            })
          }}
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId)
            pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
            if (pointers.current.size >= 2) {
              const [first, second] = [...pointers.current.values()]
              if (!first || !second) return
              const box = event.currentTarget.getBoundingClientRect()
              pinch.current = {
                distance: Math.hypot(second.x - first.x, second.y - first.y),
                focalX: (first.x + second.x) / 2 - box.left - box.width / 2,
                focalY: (first.y + second.y) / 2 - box.top - box.height / 2,
                transform: transformRef.current,
              }
              drag.current = null
              return
            }
            if (transformRef.current.scale <= MIN_SCALE) return
            drag.current = {
              id: event.pointerId,
              x: event.clientX,
              y: event.clientY,
              transform: transformRef.current,
            }
          }}
          onPointerMove={(event) => {
            if (!pointers.current.has(event.pointerId)) return
            pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY })
            if (pinch.current && pointers.current.size >= 2) {
              const [first, second] = [...pointers.current.values()]
              if (!first || !second) return
              const gesture = pinch.current
              const box = event.currentTarget.getBoundingClientRect()
              const distance = Math.max(1, Math.hypot(second.x - first.x, second.y - first.y))
              const focalX = (first.x + second.x) / 2 - box.left - box.width / 2
              const focalY = (first.y + second.y) / 2 - box.top - box.height / 2
              const scale = gesture.transform.scale * (distance / Math.max(1, gesture.distance))
              const ratio = scale / gesture.transform.scale
              commitTransform({
                scale,
                x: focalX - (gesture.focalX - gesture.transform.x) * ratio,
                y: focalY - (gesture.focalY - gesture.transform.y) * ratio,
              })
              return
            }
            const current = drag.current
            if (!current || current.id !== event.pointerId) return
            commitTransform({
              scale: current.transform.scale,
              x: current.transform.x + event.clientX - current.x,
              y: current.transform.y + event.clientY - current.y,
            })
          }}
          onPointerUp={(event) => {
            pointers.current.delete(event.pointerId)
            if (pointers.current.size < 2) pinch.current = null
            drag.current = null
          }}
          onPointerCancel={(event) => {
            pointers.current.delete(event.pointerId)
            if (pointers.current.size < 2) pinch.current = null
            drag.current = null
          }}
          onLostPointerCapture={(event) => {
            pointers.current.delete(event.pointerId)
            if (pointers.current.size < 2) pinch.current = null
            drag.current = null
          }}
        >
          <span id="image-viewer-help" className="sr-only">
            使用加减按钮、滚轮、触控板手势或双击缩放；放大后拖动图片浏览，工具栏可复位。
          </span>
          {!originalUnavailable && !src && (
            <div className="grid size-full place-items-center">
              <span className="rounded-xl bg-popover p-3 text-primary">
                <Spinner className="size-6" aria-label="原图加载中" />
              </span>
            </div>
          )}
          {originalUnavailable && !src && (
            <div className="grid size-full place-items-center text-center">
              <div className="rounded-xl bg-popover p-5 shadow-sm">
                <p className="mb-3 text-sm text-muted-foreground">图片加载失败。</p>
                <Button
                  variant="outline"
                  disabled={imageFailure.retrying}
                  aria-busy={imageFailure.retrying || undefined}
                  onClick={() => void imageFailure.retryManually()}
                >
                  {imageFailure.retrying ? (
                    <>
                      <Spinner />
                      正在重试…
                    </>
                  ) : (
                    '重试'
                  )}
                </Button>
              </div>
            </div>
          )}
          {src && (!imageFailure.failed || usingPreviewFallback) && (
            <div
              className="image-viewer-image-stage absolute left-1/2 top-1/2 max-w-none select-none"
              style={{
                width: base.width ? `${base.width}px` : `calc(100% - ${VIEWPORT_PADDING}px)`,
                height: base.height ? `${base.height}px` : `calc(100% - ${VIEWPORT_PADDING}px)`,
                transform: `translate3d(calc(-50% + ${viewTransform.x}px), calc(-50% + ${viewTransform.y}px), 0) scale(${viewTransform.scale})`,
                transformOrigin: 'center',
              }}
            >
              <img
                key={src}
                src={src}
                alt={alt}
                draggable={false}
                decoding="async"
                fetchPriority="high"
                onLoad={(event) => {
                  if (!open) return
                  if (!usingPreviewFallback) imageFailure.markLoaded()
                  const nextDimensions = {
                    width: event.currentTarget.naturalWidth,
                    height: event.currentTarget.naturalHeight,
                  }
                  if (validImageDimensions(nextDimensions)) {
                    rememberImageDimensions(path, nextDimensions)
                    setMeasuredDimensions({ path, value: nextDimensions })
                  }
                }}
                onError={() => {
                  if (!open) return
                  if (!usingPreviewFallback) {
                    forgetLoadedOriginal(path, src)
                    setLoadedOriginal({ path, src: '' })
                    imageFailure.markFailed()
                  }
                }}
                className="image-viewer-image absolute inset-0 size-full object-contain"
              />
            </div>
          )}
          {originalUnavailable && src && (
            <div className="pointer-events-none absolute inset-x-0 bottom-4 z-10 flex justify-center px-4 text-center">
              <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-2 rounded-xl border border-border/70 bg-background/92 px-3 py-2 shadow-sm backdrop-blur">
                <p className="text-sm text-muted-foreground">高清图加载失败，当前保留压缩图。</p>
                <Button
                  variant="outline"
                  className="h-10"
                  disabled={imageFailure.retrying}
                  aria-busy={imageFailure.retrying || undefined}
                  onClick={() => void imageFailure.retryManually()}
                >
                  {imageFailure.retrying ? (
                    <>
                      <Spinner />
                      正在重试…
                    </>
                  ) : (
                    '重试高清图'
                  )}
                </Button>
              </div>
            </div>
          )}
        </section>
      </DialogContent>
    </Dialog>
  )
}
