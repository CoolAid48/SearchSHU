export const savedKey = 'SearchSHU:saved'

export function readSaved() {
  try {
    const values: unknown = JSON.parse(localStorage.getItem(savedKey) || '[]')
    if (Array.isArray(values)) return new Set<string>(values.filter(x => typeof x === 'string'))
  } catch { /* Private browsing may disable storage. */ }
  return new Set<string>()
}
