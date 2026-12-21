// No imports: Playwright's config and e2e helpers load this file directly.
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * True only for a database on this machine named earnkit_test or earnkit_test_<suffix> (a private copy per
 * worktree). The host is checked, not just the name: a remote database never passes.
 */
export function isTestDb(url: string | null | undefined = process.env.DATABASE_URL): boolean {
  if (!url) return false
  try {
    const u = new URL(url)
    return LOCAL_HOSTS.has(u.hostname) && /^\/earnkit_test(_[a-z0-9]+)?$/.test(u.pathname)
  } catch {
    return false
  }
}
