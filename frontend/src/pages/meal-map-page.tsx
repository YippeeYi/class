import { Expand, RotateCcw } from 'lucide-react'
import { useEffect, useState } from 'react'

import { ImageViewer } from '@/components/archive/image-viewer'
import { interactiveSurfaceVariants } from '@/components/archive/interaction'
import { PageHeading } from '@/components/archive/page-heading'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Spinner } from '@/components/ui/spinner'
import { useAsyncData } from '@/hooks/use-async-data'
import { useBoundedImageRetry } from '@/hooks/use-bounded-image-retry'
import { useSignedAsset } from '@/hooks/use-signed-asset'
import { loadMealMapMetadata } from '@/services/data'
import { getImageDimensions, rememberImageDimensions } from '@/services/image-metadata'

import '@/styles/image-pages.css'

const MAP_PATH = 'images/private/meal-map.png'

export function MealMapPage() {
  const resource = useAsyncData(() => loadMealMapMetadata())
  const asset = useSignedAsset(MAP_PATH, { variant: 'preview', width: 1600 })
  const imageFailure = useBoundedImageRetry(MAP_PATH, asset.retry)
  const src = imageFailure.retrying ? '' : asset.src
  const [loadedSource, setLoadedSource] = useState('')
  const knownDimensions = getImageDimensions(MAP_PATH)
  const dimensions = resource.data || knownDimensions || { width: 4838, height: 2721 }
  const ready = Boolean(src && loadedSource === src)
  const failed = imageFailure.failed || (!imageFailure.retrying && !src && Boolean(asset.error))
  useEffect(() => {
    if (resource.data) rememberImageDimensions(MAP_PATH, resource.data)
  }, [resource.data])
  return (
    <div className="map-page flex h-full min-h-0 flex-col justify-center overflow-hidden">
      <PageHeading title="地图" />
      <Card className="content-frame min-h-0 flex-1 gap-0 py-0">
        <figure className="relative grid min-h-0 flex-1 place-items-center overflow-hidden">
          {failed ? (
            <div
              className="grid max-h-full max-w-sm gap-3 overflow-y-auto px-6 py-3 text-center"
              role="alert"
            >
              <p className="text-sm leading-6 text-muted-foreground">
                地图加载失败。访问地址可能已过期，请检查网络后重试。
              </p>
              <Button
                variant="outline"
                className="mx-auto min-h-10 px-5"
                onClick={() => {
                  resource.retry()
                  void imageFailure.retryManually()
                }}
              >
                <RotateCcw data-icon="inline-start" />
                重试
              </Button>
            </div>
          ) : (
            <>
              {!ready && (
                <div
                  className="absolute flex items-center gap-3 text-sm text-muted-foreground"
                  role="status"
                >
                  <Spinner />
                  {imageFailure.retrying ? '正在重试…' : '正在加载地图…'}
                </div>
              )}
              {src && (
                <ImageViewer
                  path={MAP_PATH}
                  initialUrl={src}
                  initialDimensions={dimensions}
                  alt="地图"
                  trigger={
                    <Button
                      type="button"
                      variant="ghost"
                      className={`${interactiveSurfaceVariants({ kind: 'media' })} map-print size-full min-h-0 gap-0 overflow-hidden rounded-none p-0`}
                      aria-label="查看地图大图"
                      aria-describedby="map-help"
                      disabled={!ready}
                    >
                      <span className="relative size-full min-h-0 min-w-0">
                        <img
                          key={src}
                          src={src}
                          width={dimensions.width}
                          height={dimensions.height}
                          alt="地图"
                          decoding="async"
                          fetchPriority="high"
                          onLoad={(event) => {
                            imageFailure.markLoaded()
                            setLoadedSource(src)
                            rememberImageDimensions(MAP_PATH, {
                              width: event.currentTarget.naturalWidth,
                              height: event.currentTarget.naturalHeight,
                            })
                          }}
                          onError={imageFailure.markFailed}
                          className="absolute inset-0 size-full object-contain p-2"
                        />
                      </span>
                      <span className="map-controls">
                        <span id="map-help" className="text-meta font-normal text-muted-foreground">
                          <span>滚轮缩放 · 拖动浏览 · 工具栏复位</span>
                          <span>双指缩放 · 拖动浏览</span>
                        </span>
                        <span className="image-open-action">
                          <Expand />
                          查看大图
                        </span>
                      </span>
                    </Button>
                  }
                />
              )}
            </>
          )}
        </figure>
      </Card>
    </div>
  )
}
