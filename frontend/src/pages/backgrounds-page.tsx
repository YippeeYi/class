import { Check, Image as ImageIcon, Moon, Palette, Sparkles, Sun } from 'lucide-react'
import { type FocusEvent, useEffect, useRef, useState } from 'react'
import { ChronicleWordmark } from '@/components/archive/chronicle-logo'
import { textLinkClassName } from '@/components/archive/interaction'
import { PageHeading } from '@/components/archive/page-heading'
import { SegmentedTabsList } from '@/components/archive/segmented-tabs'
import {
  type AppearancePreference,
  type BackgroundId,
  backgrounds,
  readAppearance,
  setBackground,
  setThemePreset,
  type ThemePresetId,
  themePresets,
} from '@/components/layout/background-root'
import { AspectRatio } from '@/components/ui/aspect-ratio'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Label } from '@/components/ui/label'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Spinner } from '@/components/ui/spinner'
import { Tabs, TabsContent } from '@/components/ui/tabs'

type ThemePreset = (typeof themePresets)[number]

const themeModeGroups = [
  {
    mode: 'light' as const,
    label: '浅色模式',
    icon: Sun,
  },
  {
    mode: 'dark' as const,
    label: '深色模式',
    icon: Moon,
  },
]

const appearanceSections = [
  { value: 'palette', label: '配色', icon: Palette },
  { value: 'background', label: '背景', icon: ImageIcon },
] as const

function revealChoice(event: FocusEvent<HTMLLabelElement>) {
  if (event.target.matches(':focus-visible')) {
    event.currentTarget.scrollIntoView({ block: 'nearest', behavior: 'instant' })
  }
}

function ThemePresetOption({ preset, selected }: { preset: ThemePreset; selected: boolean }) {
  return (
    <Label
      onFocus={revealChoice}
      htmlFor={`theme-preset-${preset.id}`}
      data-theme-preset-option={preset.id}
      data-theme-mode={preset.mode}
      data-selected={selected ? 'true' : 'false'}
      className="appearance-choice grid min-w-0 grid-cols-[30%_minmax(0,1fr)] content-start items-start gap-3 p-2.5 font-normal leading-normal @sm:grid-cols-1"
    >
      <span
        data-theme-preview={preset.id}
        className="appearance-preset-preview flex h-full min-h-18 items-center justify-center rounded-md border p-1.5 @sm:h-20 @sm:px-4"
        aria-hidden="true"
      >
        <span className="appearance-preset-preview-card relative grid h-14 w-full max-w-32 place-items-center gap-1 rounded-sm border px-1 py-2">
          <span className="appearance-preset-preview-accent absolute inset-y-0 left-0 w-0.75 rounded-l-sm" />
          <ChronicleWordmark className="appearance-preset-preview-heading w-16 max-w-[82%]" />
          <span className="appearance-preset-preview-copy h-px w-2/3" />
        </span>
      </span>
      <span className="grid min-w-0 gap-1.5 px-0.5">
        <span className="flex items-center gap-2">
          <RadioGroupItem id={`theme-preset-${preset.id}`} value={preset.id} />
          <span className="font-medium">{preset.label}</span>
          <span className="ml-auto text-meta text-muted-foreground">{preset.category}</span>
        </span>
        <span className="text-meta leading-5 text-muted-foreground">{preset.description}</span>
      </span>
    </Label>
  )
}

function AutomaticThemeOption({ selected }: { selected: boolean }) {
  return (
    <Label
      onFocus={revealChoice}
      htmlFor="theme-preset-auto"
      data-theme-preset-option="auto"
      data-theme-mode="auto"
      data-selected={selected ? 'true' : 'false'}
      className="appearance-choice inline-flex min-h-11 min-w-44 items-center gap-2.5 px-3 py-2 font-normal leading-normal"
    >
      <RadioGroupItem id="theme-preset-auto" value="auto" />
      <Sparkles className="size-4 text-primary" aria-hidden="true" />
      <span className="font-medium">随背景</span>
      {selected && <Check className="ml-auto size-4 text-primary" aria-hidden="true" />}
    </Label>
  )
}

function BackgroundPreview({
  src,
  active,
  onError,
}: {
  src: string
  active: boolean
  onError: () => void
}) {
  const [ready, setReady] = useState(false)
  return (
    <>
      {!ready && (
        <span className="absolute inset-0 grid place-items-center" role="status">
          <Spinner className="size-5 text-muted-foreground" />
          <span className="sr-only">正在加载背景预览</span>
        </span>
      )}
      <img
        src={src}
        alt=""
        loading={active ? 'eager' : 'lazy'}
        decoding="async"
        onLoad={() => setReady(true)}
        onError={onError}
        className={`background-choice-preview absolute inset-0 size-full object-cover ${ready ? 'opacity-100' : 'opacity-0'}`}
      />
    </>
  )
}

function BackgroundOption({
  item,
  selected,
}: {
  item: (typeof backgrounds)[number]
  selected: boolean
}) {
  const [failed, setFailed] = useState(false)
  const radio = useRef<HTMLSpanElement>(null)
  return (
    <div className="grid min-w-0 content-start gap-3">
      <div className="relative">
        <Label
          onFocus={revealChoice}
          htmlFor={`background-${item.id}`}
          data-background-id={item.id}
          data-selected={selected ? 'true' : 'false'}
          className="appearance-choice group/background-choice relative block min-w-0 overflow-hidden font-normal leading-normal"
        >
          <AspectRatio
            ratio={4 / 3}
            className="aspect-[4/3] overflow-hidden bg-muted"
            style={{ background: item.swatch }}
          >
            {item.preview ? (
              !failed && (
                <BackgroundPreview
                  src={item.preview}
                  active={selected}
                  onError={() => setFailed(true)}
                />
              )
            ) : (
              <div className="absolute inset-0 grid place-items-center bg-[repeating-linear-gradient(0deg,transparent_0_23px,color-mix(in_oklch,var(--primary)_9%,transparent)_24px),linear-gradient(155deg,var(--background),color-mix(in_oklch,var(--secondary)_32%,var(--background)))]">
                <ChronicleWordmark className="mb-10 w-1/3 text-primary" />
              </div>
            )}
            <div className="absolute inset-x-3 bottom-3 flex min-h-11 items-center gap-2 rounded-md border border-border/75 bg-background/90 px-3 backdrop-blur-md">
              <strong className="font-heading text-lg">{item.label}</strong>
              <span
                data-background-swatch
                className="h-2 w-8 shrink-0 rounded-full ring-1 ring-border"
                style={{ background: item.swatch }}
                aria-hidden="true"
              />
              <Badge variant={selected ? 'default' : 'outline'} className="ml-auto">
                {selected && <Check data-icon="inline-start" />}
                {selected ? '使用中' : item.category}
              </Badge>
            </div>
            <RadioGroupItem
              ref={radio}
              id={`background-${item.id}`}
              value={item.id}
              aria-label={`使用${item.label}背景`}
              className="absolute right-3 top-3 z-20 size-5 bg-background/90 shadow-sm after:-inset-2"
            />
          </AspectRatio>
        </Label>
        {failed && (
          <div className="pointer-events-none absolute inset-x-10 top-3 bottom-16 flex flex-col items-center justify-center gap-1.5 rounded-md bg-background/90 text-sm">
            <p role="status">预览加载失败</p>
            <Button
              variant="outline"
              className="pointer-events-auto min-h-10"
              onClick={() => {
                setFailed(false)
                radio.current?.focus({ preventScroll: true })
              }}
            >
              重试
            </Button>
          </div>
        )}
      </div>
      <div className="grid gap-1 px-1">
        <p className="text-sm leading-6">{item.description}</p>
        <p className="wrap-anywhere text-meta leading-5 text-muted-foreground">
          {item.credit.href ? (
            <a
              href={item.credit.href}
              target="_blank"
              rel="noopener noreferrer"
              className={textLinkClassName}
            >
              {item.credit.label}
            </a>
          ) : (
            item.credit.label
          )}
        </p>
      </div>
    </div>
  )
}

export function BackgroundsPage() {
  const [appearance, setAppearance] = useState<AppearancePreference>(readAppearance)
  const [section, setSection] = useState('palette')
  const current = appearance.background
  useEffect(() => {
    const update = (event: Event) =>
      setAppearance((event as CustomEvent<AppearancePreference>).detail || readAppearance())
    window.addEventListener('classrecord:appearance', update)
    return () => window.removeEventListener('classrecord:appearance', update)
  }, [])
  const automatic = themePresets.find((preset) => preset.mode === 'auto')
  return (
    <div className="mx-auto max-w-[66rem]">
      <PageHeading title="风格" />
      <Tabs value={section} onValueChange={setSection} className="gap-4">
        <SegmentedTabsList
          value={section as (typeof appearanceSections)[number]['value']}
          items={appearanceSections}
          ariaLabel="风格设置分区"
          className="w-full sm:max-w-sm"
          triggerClassName="min-h-10 min-w-0 px-3 py-2"
        />

        <TabsContent value="palette" className="app-tabs-content">
          <Card className="rounded-md bg-(--paper) p-3 sm:p-5">
            <RadioGroup
              aria-label="选择全站配色方案"
              value={appearance.theme}
              onValueChange={(value) => setThemePreset(value as ThemePresetId)}
              className="@container gap-5"
            >
              <div
                data-theme-mode-group="auto"
                className="flex flex-wrap items-center gap-x-4 gap-y-2"
              >
                <AutomaticThemeOption selected={appearance.theme === 'auto'} />
                <p className="text-sm leading-6 text-muted-foreground">{automatic?.description}</p>
              </div>
              {themeModeGroups.map((group) => {
                const Icon = group.icon
                const items = themePresets.filter((preset) => preset.mode === group.mode)
                return (
                  <section
                    key={group.mode}
                    data-theme-mode-group={group.mode}
                    className="grid gap-3 border-t pt-4"
                  >
                    <h2 className="flex items-center gap-2 font-heading text-lg font-semibold text-primary">
                      <Icon className="size-4" aria-hidden="true" />
                      {group.label}
                    </h2>
                    <div
                      className={
                        group.mode === 'light'
                          ? 'grid gap-2.5 @sm:grid-cols-2 @2xl:grid-cols-3 @4xl:grid-cols-5'
                          : 'grid gap-2.5 @sm:grid-cols-2 @2xl:grid-cols-4'
                      }
                    >
                      {items.map((preset) => (
                        <ThemePresetOption
                          key={preset.id}
                          preset={preset}
                          selected={appearance.theme === preset.id}
                        />
                      ))}
                    </div>
                  </section>
                )
              })}
            </RadioGroup>
          </Card>
        </TabsContent>

        <TabsContent value="background" className="app-tabs-content">
          <Card className="@container rounded-md bg-(--paper) p-3 sm:p-5">
            <RadioGroup
              aria-label="选择全站背景"
              value={current}
              onValueChange={(value) => setBackground(value as BackgroundId)}
              className="gap-5 @lg:grid-cols-2 @3xl:grid-cols-3"
            >
              {backgrounds.map((item) => (
                <BackgroundOption key={item.id} item={item} selected={current === item.id} />
              ))}
            </RadioGroup>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  )
}
