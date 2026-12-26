export type AnnotationDraft = {
  id: string
  body: string
  signature: string
  nickname: string
  person: string
  requestId?: string
}

type SavedDraft = AnnotationDraft & { savedAt: number }

const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i
function parseDraft(raw: string | null): SavedDraft | undefined {
  if (!raw) return
  try {
    const item = JSON.parse(raw)
    if (
      typeof item?.id === 'string' &&
      uuid.test(item.id) &&
      typeof item.body === 'string' &&
      typeof item.nickname === 'string' &&
      typeof item.person === 'string' &&
      (!item.person || uuid.test(item.person)) &&
      ['anonymous', 'nickname', 'person'].includes(item.signature) &&
      (item.requestId === undefined ||
        (typeof item.requestId === 'string' && uuid.test(item.requestId))) &&
      Number.isSafeInteger(item.savedAt) &&
      item.savedAt > 0 &&
      item.savedAt <= 8640000000000000
    )
      return item
  } catch {
    // Never hydrate a damaged storage entry.
  }
}

async function storageKey(token: string) {
  try {
    const bytes = new TextEncoder().encode(`classRecord:annotationDraft:v1:${token}`)
    const hash = await crypto.subtle.digest('SHA-256', bytes)
    return `classRecord:annotationDraft:v1:${btoa(String.fromCharCode(...new Uint8Array(hash)))}`
  } catch {
    return null
  }
}

export function annotationDraftStore(token: string, full: boolean) {
  let memory: string | null = null
  const key = full || !token ? null : storageKey(token)
  const read = (name: string | null) => (name ? localStorage.getItem(name) : memory)
  const remove = (name: string | null) => {
    if (name) localStorage.removeItem(name)
    memory = null
  }
  return {
    async revoke() {
      try {
        remove(await key)
      } catch {
        /* Storage may be blocked. */
      }
    },
    async open() {
      const name = await key
      let previous: string | null = null
      try {
        previous = read(name)
      } catch {
        // Keep the editor usable when the browser refuses storage.
      }
      return {
        initial: parseDraft(previous),
        save(draft: AnnotationDraft | null) {
          if (!name && !full) return false
          try {
            // An independently edited copy in another tab must not be overwritten.
            if (previous !== read(name)) return false
            if (!draft) {
              remove(name)
              previous = null
            } else {
              const next = JSON.stringify({
                id: draft.id,
                body: draft.body,
                signature: draft.signature,
                requestId: draft.requestId,
                nickname: draft.signature === 'nickname' ? draft.nickname : '',
                person: draft.signature === 'person' ? draft.person : '',
                savedAt: Date.now(),
              })
              if (name) localStorage.setItem(name, next)
              else memory = next
              previous = next
            }
            return true
          } catch {
            return false
          }
        },
      }
    },
  }
}
