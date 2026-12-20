// During a cross-document history traversal WebKit can reject new requests
// before pagehide. Resume on restoration or cancellation, never on a timer.
export let pendingPageReturn: Promise<void> | undefined
if (typeof window !== 'undefined') {
  window.navigation?.addEventListener('navigate', ({ destination, navigationType, signal }) => {
    if (
      destination.sameDocument ||
      navigationType !== 'traverse' ||
      signal.aborted ||
      pendingPageReturn
    )
      return
    pendingPageReturn = new Promise<void>((resolve) => {
      function resume() {
        signal.removeEventListener('abort', resume)
        window.removeEventListener('pageshow', resume)
        pendingPageReturn = undefined
        resolve()
      }
      signal.addEventListener('abort', resume)
      window.addEventListener('pageshow', resume)
    })
  })
}
