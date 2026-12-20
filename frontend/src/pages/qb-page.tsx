import { Expand } from 'lucide-react'
import { useState } from 'react'

import { EmptyState, ErrorState } from '@/components/archive/async-state'
import { ImageViewer } from '@/components/archive/image-viewer'
import { interactiveSurfaceVariants } from '@/components/archive/interaction'
import { PageHeading } from '@/components/archive/page-heading'
import { Button } from '@/components/ui/button'
import { Spinner } from '@/components/ui/spinner'
import { useBoundedImageRetry } from '@/hooks/use-bounded-image-retry'
import { useSignedAsset } from '@/hooks/use-signed-asset'
import qbAsset from '@/lib/qb-asset.json'
import { rememberImageDimensions } from '@/services/image-metadata'

import '@/styles/image-pages.css'

export function QbPage() {
  const path = qbAsset.ready ? qbAsset.path : ''
  const asset = useSignedAsset(path)
  const image = useBoundedImageRetry(path, asset.retry)
  const src = image.retrying ? '' : asset.src
  const [loadedSource, setLoadedSource] = useState('')
  const ready = Boolean(src && src === loadedSource)
  const failed = image.failed || (!image.retrying && !src && Boolean(asset.error))

  return (
    <div className="qb-page relative grid h-full min-h-0 place-items-center overflow-y-auto">
      <PageHeading title="QB" />
      {!path ? (
        <EmptyState title="图片尚未提供" />
      ) : failed ? (
        <ErrorState title="图片加载失败" onRetry={() => void image.retryManually()} />
      ) : (
        <>
          {!ready && (
            <div
              className="absolute flex items-center gap-3 text-sm text-muted-foreground"
              role="status"
            >
              <Spinner />
              {image.retrying ? '正在重试…' : '正在加载图片…'}
            </div>
          )}
          {src && (
            <ImageViewer
              path={path}
              initialUrl={src}
              alt="QB"
              trigger={
                <Button
                  type="button"
                  variant="ghost"
                  className={`${interactiveSurfaceVariants({ kind: 'media' })} qb-print h-auto flex-col gap-3 border p-4`}
                  aria-label="查看 QB 大图"
                  disabled={!ready}
                >
                  <img
                    key={src}
                    src={src}
                    alt="QB"
                    decoding="async"
                    onLoad={(event) => {
                      image.markLoaded()
                      setLoadedSource(src)
                      rememberImageDimensions(path, {
                        width: event.currentTarget.naturalWidth,
                        height: event.currentTarget.naturalHeight,
                      })
                    }}
                    onError={image.markFailed}
                    className="object-contain"
                  />
                  <span className="image-open-action">
                    <Expand />
                    查看大图
                  </span>
                </Button>
              }
            />
          )}
        </>
      )}
    </div>
  )
}
