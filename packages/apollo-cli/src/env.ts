/**
 * The environment variable's value, unmodified, or undefined when it is unset
 * or blank (empty or whitespace-only).
 */
export function envUnlessBlank(name: string): string | undefined {
  const value = process.env[name]
  return value?.trim() ? value : undefined
}
