// The Model Context Protocol's messages: JSON-RPC 2.0 requests for a list of
// tools and to call one, and their answers.
import { messageOf } from './errors';

/** A call's arguments, as an assistant wrote them: anything. */
export type Args = Record<string, unknown>;

/** What a tool answers; a failure (`isError`) says what was wrong. */
export interface ToolResult {
  content: ({ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string })[];
  isError?: boolean;
}

/** One tool as the protocol describes it, and what it does. */
export interface Tool {
  name: string;
  title: string;
  description: string;
  /** The JSON Schema of its arguments, which nobody checks them against: `run` does. */
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, boolean>;
  /** Whether it is offered now (default: always). */
  enabled?: () => boolean;
  /** Runs it; what it throws goes back as a failure. */
  run(args: Args): ToolResult | Promise<ToolResult>;
}

/** What the server says of itself. */
export interface Server {
  info: { name: string; title: string; version: string };
  /** How to use the tools, for the assistant. */
  instructions: string;
  tools: Tool[];
  /** Hears the client's name when it introduces itself. */
  met(client: string): void;
  /** What a call of a tool that is not offered now gets to read. */
  off(tool: Tool): string;
}

/** An answer: `value` as JSON. */
export const json = (value: unknown): ToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 1) }] });

/** An answer that says what was wrong. */
export const failure = (text: string): ToolResult => ({ content: [{ type: 'text', text }], isError: true });

/** The versions of the protocol spoken here, the newest first. */
const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

/** JSON-RPC's codes for a method and for parameters that do not exist. */
const [METHOD_NOT_FOUND, INVALID_PARAMS] = [-32601, -32602];

/** Whether `tool` is offered now. */
const offered = (tool: Tool) => tool.enabled?.() ?? true;

/** The answer of `server` to one JSON-RPC message, whatever it holds; null for a notification and for what is no request, which get none. */
export async function answer(server: Server, message: unknown): Promise<object | null> {
  const { id, method, params } = (message ?? {}) as { id?: unknown; method?: unknown; params?: unknown };
  if (typeof method !== 'string') return null;
  const outcome = await outcomeOf(server, method, (params ?? {}) as Args);
  return id === undefined ? null : { jsonrpc: '2.0', id, ...outcome };
}

/** What `method` comes to: a result or JSON-RPC's error. */
async function outcomeOf(server: Server, method: string, params: Args): Promise<{ result: unknown } | { error: { code: number; message: string } }> {
  switch (method) {
    case 'initialize': {
      const client = params.clientInfo as { name?: string; title?: string } | undefined;
      const name = client?.title || client?.name;
      if (name) server.met(String(name));
      const asked = PROTOCOL_VERSIONS.find((version) => version === params.protocolVersion);
      return { result: { protocolVersion: asked ?? PROTOCOL_VERSIONS[0], capabilities: { tools: { listChanged: false } }, serverInfo: server.info, instructions: server.instructions } };
    }
    case 'ping':
      return { result: {} };
    case 'tools/list':
      return { result: { tools: server.tools.filter(offered).map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations })) } };
    case 'tools/call': {
      const tool = server.tools.find((t) => t.name === params.name);
      if (!tool) return { error: { code: INVALID_PARAMS, message: `Unknown tool: ${String(params.name)}` } };
      if (!offered(tool)) return { result: failure(server.off(tool)) };
      try {
        return { result: await tool.run((params.arguments ?? {}) as Args) };
      } catch (err) {
        return { result: failure(messageOf(err)) };
      }
    }
    default:
      return method.startsWith('notifications/') ? { result: null } : { error: { code: METHOD_NOT_FOUND, message: `Method not found: ${method}` } };
  }
}
