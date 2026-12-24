export const ACCESS_KEY = 'classRecord:inviteAccess'
export const LAST_VISIT_KEY = 'classRecord:lastVisitAt'
export const REDIRECT_KEY = 'classRecordRedirectTarget'

export function getStoredAccessToken() {
  try {
    const value = JSON.parse(localStorage.getItem(ACCESS_KEY) || '{}') as { token?: unknown }
    return typeof value.token === 'string' ? value.token : ''
  } catch {
    return ''
  }
}

// Only the existing grant's start time identifies this tab's preference.
// Neither the preference nor the timestamp confers access.
const MODE_KEY = 'classRecord:fullRequested'
export function requestedFullMode() {
  try {
    const since = sessionStorage.getItem(MODE_KEY)
    return Boolean(
      since && since === JSON.parse(localStorage.getItem(ACCESS_KEY) || '{}').authorizedAt,
    )
  } catch {
    return false
  }
}

export function rememberFullMode(enabled: boolean) {
  try {
    if (!enabled) sessionStorage.removeItem(MODE_KEY)
    else {
      const { authorizedAt } = JSON.parse(localStorage.getItem(ACCESS_KEY) || '{}')
      if (authorizedAt) sessionStorage.setItem(MODE_KEY, authorizedAt)
    }
  } catch {
    // The current document still works without session storage.
  }
}
