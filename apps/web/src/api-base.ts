export function normalizeApiBase(value = '/api') {
  if (!/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*\/?$/.test(value)) {
    throw new Error(
      'VITE_API_BASE_URL must be a same-origin path such as /api.',
    )
  }
  return value.replace(/\/$/, '')
}
