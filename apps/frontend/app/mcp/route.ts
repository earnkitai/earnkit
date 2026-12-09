import { mcpRoute } from '../../lib/v5/mcp-http';

/** The MCP address of the grant tools. The handler is lib/v5/mcp-http.ts. */
const route = mcpRoute('grants');
export const GET = route.GET;
export const POST = route.POST;
export const DELETE = route.DELETE;
export const OPTIONS = route.OPTIONS;
export const PUT = route.PUT;
export const PATCH = route.PATCH;
