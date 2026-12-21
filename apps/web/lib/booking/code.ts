import { randomBytes } from 'node:crypto'

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567'

/** 10 random base32 characters (50 bits), for /b/<code> and go links. 256 % 32 = 0, so no bias. */
export function newCode(): string {
  const bytes = randomBytes(10)
  let out = ''
  for (const b of bytes) out += BASE32[b & 31]
  return out
}

/** A random 256-bit escrow salt, one per booking. Store it as salt.toString() (decimal). */
export function newSalt(): bigint {
  return BigInt('0x' + randomBytes(32).toString('hex'))
}
