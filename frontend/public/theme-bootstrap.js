(() => {
  const appearanceKey = 'classRecord:appearance:v1'
  const paletteKey = 'classRecord:backgroundPalette:v1'
  const images = {
    mountain: 'mountain-preview.jpg',
    cloud: 'cloud-preview.jpg',
  }
  const themes = new Set([
    'auto',
    'paper',
    'mist',
    'apricot',
    'sage',
    'rose',
    'ink',
    'midnight',
    'pine',
    'aurora',
  ])
  const darkThemes = new Set(['ink', 'midnight', 'pine', 'aurora'])
  // sRGB equivalents of the background tokens used once the styles load.
  const themeColors = {
    auto: '#fff0d3',
    paper: '#fbf9f5',
    mist: '#eef7fd',
    apricot: '#fff4ea',
    ink: '#0c1219',
    sage: '#f1f6ee',
    rose: '#fef2f7',
    midnight: '#080f1c',
    pine: '#0b170e',
    aurora: '#110e1d',
  }
  const properties = [
    '--primary',
    '--ring',
    '--secondary',
    '--accent',
    '--border',
    '--input',
    '--sidebar-primary',
    '--sidebar-ring',
    '--chart-1',
    '--chart-2',
    '--chart-3',
  ]

  try {
    const appearance = JSON.parse(localStorage.getItem(appearanceKey) || 'null')
    const stored = appearance?.background
    const id = stored === 'mountain' || stored === 'cloud' ? stored : 'default'
    const theme = themes.has(appearance?.theme) ? appearance.theme : 'auto'
    const root = document.documentElement
    root.dataset.backgroundBootstrap = id
    root.dataset.themePreset = theme
    root.classList.toggle('dark', darkThemes.has(theme))
    root.style.backgroundColor = `var(--background, ${themeColors[theme]})`
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', themeColors[theme])

    const paletteCache = JSON.parse(localStorage.getItem(paletteKey) || '{}')
    const palette = paletteCache && typeof paletteCache === 'object' ? paletteCache[id] : null
    if (theme === 'auto' && palette && typeof palette === 'object') {
      for (const property of properties) {
        if (typeof palette[property] === 'string') root.style.setProperty(property, palette[property])
      }
    }

    const preview = images[id]
    if (preview) {
      const scriptUrl = document.currentScript?.src || document.baseURI
      const previewUrl = new URL(`images/backgrounds/${preview}`, scriptUrl).href
      // Match BackgroundRoot before the original image has decoded.
      const shade = !globalThis.CSS?.supports('color', 'light-dark(white, black)')
        ? 'rgb(209 212 202 / .18)'
        : darkThemes.has(theme)
          ? 'rgb(27 34 32 / .24)'
          : 'rgb(247 246 239 / .24)'
      root.style.backgroundImage = `radial-gradient(circle at 50% 20%, transparent 0 32%, ${shade} 100%), linear-gradient(to bottom, rgb(24 20 16 / .16), rgb(24 20 16 / .34)), url("${previewUrl}")`
      root.style.backgroundPosition = 'center'
      root.style.backgroundSize = 'cover'
      root.style.backgroundRepeat = 'no-repeat'
      root.style.backgroundAttachment = 'fixed'
    } else {
      root.style.backgroundImage = 'var(--paper-texture, none)'
    }
  } catch {
    document.documentElement.style.backgroundColor ||= `var(--background, ${themeColors.auto})`
  }
})()
