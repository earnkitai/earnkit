import { mcpRoute } from '../../../lib/v5/mcp-http';

/** Brain v2.0: Chief's MCP address. It lists day and report only, for a caller with brain on. The handler is lib/v5/mcp-http.ts. */
const route = mcpRoute('brain');
export const GET = route.GET;
export const POST = route.POST;
export const DELETE = route.DELETE;
export const OPTIONS = route.OPTIONS;
export const PUT = route.PUT;
export const PATCH = route.PATCH;
