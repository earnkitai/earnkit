import { domainToASCII } from 'node:url'

/** Anything a mail header could read as a name, a comment or a second address; also spaces and control or invisible characters. */
const NOT_PLAIN = /[\s\p{C}<>,;:"`()[\]{}\\\u2018-\u201F]/u
const DOMAIN = /^([a-z0-9_]([a-z0-9_-]*[a-z0-9_])?\.)+[a-z]([a-z0-9-]*[a-z0-9])$/

/**
 * One plain address and nothing else, as it is stored, counted and sent to: the part before the @ as typed, the domain in
 * lowercase ASCII ("ana@bücher.de" is "ana@xn--bcher-kva.de"). Null for anything else, also for lookalike letters that turn into
 * others (NFKC). Checked where an address is typed, and again right before sending to it.
 */
export function plainEmail(input: string): string | null {
  const s = typeof input === 'string' ? input.trim() : ''
  if (NOT_PLAIN.test(s) || s.normalize('NFKC') !== s) return null
  const [name, host, more] = s.split('@')
  // domainToASCII reads its input like a URL: "a.com/x" would lose its end and "%61" would be decoded.
  if (!name || !host || more !== undefined || /[/?#%]/.test(host)) return null
  const domain = domainToASCII(host)
  const out = `${name}@${domain}`
  return DOMAIN.test(domain) && out.length <= 254 ? out : null
}
