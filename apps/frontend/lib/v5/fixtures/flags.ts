/**
 * Tests: runs `fn` with one flag taken out of EARNKIT_FLAGS and puts the variable back after, so a test that pins a
 * flag-off behaviour holds in `pnpm test:flags-on` too (fixtures/flags-on.ts turns every shipping flag on).
 */
export async function withoutFlag<T>(flag: string, fn: () => T | Promise<T>): Promise<T> {
  const saved = process.env.EARNKIT_FLAGS;
  process.env.EARNKIT_FLAGS = (saved ?? '').split(',').filter((f) => f.trim().toLowerCase() !== flag).join(',');
  try {
    return await fn();
  } finally {
    if (saved === undefined) delete process.env.EARNKIT_FLAGS;
    else process.env.EARNKIT_FLAGS = saved;
  }
}
