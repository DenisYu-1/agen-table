/**
 * What a host sees of the `mcp` tools. Apart from what makes them: the published types must not lead into the
 * server's own files.
 */
import type { Tier } from '@agentable/shared';
import type { z } from 'zod';

export type McpLevel = 'browse' | 'read' | 'write' | 'destructive';

/** Where one call comes from. */
export interface McpScope {
  /** The folder of the Project the caller works in: its Project connections are reached, and no other Project's. */
  project?: string;
  /** Aborted, the call is given up, and what it runs in the database is stopped. */
  signal?: AbortSignal;
}

export interface McpTool {
  name: string;
  description: string;
  level: McpLevel;
  /**
   * The Level one call needs, where its arguments decide it; `level` is then the least it is. Fails where that
   * cannot be told: the call must then not be run.
   */
  levelFor?(args: Record<string, unknown>, scope: McpScope): Promise<McpLevel>;
  /** A zod shape: the fields of the arguments. */
  inputSchema: z.ZodRawShape;
  run(args: Record<string, unknown>, scope: McpScope): Promise<unknown>;
}

export interface McpConnectionInfo {
  tier: Tier;
  readOnly: boolean;
}

export interface McpTools {
  tools: readonly McpTool[];
  /** The Connection a call's arguments are about; none for a tool that is about no single one. */
  connectionOf(args: Record<string, unknown>): string | undefined;
  /** Undefined for a Connection that is neither Personal nor one of the scope's Project. */
  connectionInfo(id: string, scope: McpScope): Promise<McpConnectionInfo | undefined>;
}
