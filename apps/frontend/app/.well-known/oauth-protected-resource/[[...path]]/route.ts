import { json, notAllowed, preflight } from '../../../../lib/v5/http';
import { protectedResourceMetadata, publicOrigin } from '../../../../lib/v5/oauth';

/**
 * Served at /.well-known/oauth-protected-resource and its RFC 9728 path-suffix forms
 * /.well-known/oauth-protected-resource/mcp and, for the brain address (Brain v2.0), /mcp/brain (a trailing slash on
 * any); any other subpath is 404 (L19-9). Each form names its own resource.
 */
export async function GET(request: Request, context?: { params: Promise<{ path?: string[] }> }) {
  const path = (await context?.params)?.path;
  const at = (path ?? []).join('/');
  if (at !== '' && at !== 'mcp' && at !== 'mcp/brain') return json({ error: 'not_found' }, 404);
  return json(protectedResourceMetadata(publicOrigin(request), at === 'mcp/brain' ? 'brain' : 'grants'));
}
export const OPTIONS = preflight;
/** L19-1: every other method is 405 with Allow (HEAD is answered from GET). */
const refuse = () => notAllowed('GET, HEAD, OPTIONS', true);
export const POST = refuse;
export const PUT = refuse;
export const PATCH = refuse;
export const DELETE = refuse;
