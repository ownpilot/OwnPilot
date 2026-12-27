/**
 * MCP Client Service
 *
 * Manages connections to external MCP servers.
 * Each server connection registers its tools into the shared ToolRegistry
 * with the `mcp.{serverName}.` namespace prefix.
 */

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { getEventSystem } from '@ownpilot/core/events';
import type { ToolDefinition, ToolExecutionResult, ToolExecutor } from '@ownpilot/core/tools';
import type { IMcpClientService } from '@ownpilot/core/services';
import { getMcpServersRepo, type McpServerRecord } from '../../db/repositories/mcp-servers.js';
import { getSharedToolRegistry } from '../tool/executor.js';
import { createSanitizedEnv } from '../binary-utils.js';
import { getLog } from '../log.js';

const log = getLog('McpClient');

// =============================================================================
// TYPES
// =============================================================================

interface McpToolInfo {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

interface McpConnection {
  client: Client;
  transport: Transport;
  tools: McpToolInfo[];
  serverName: string;
}

// =============================================================================
// SERVICE
// =============================================================================

class McpClientService implements IMcpClientService {
  private connections = new Map<string, McpConnection>();
  /**
   * Per-server connect generation. A connect() only commits while its generation
   * is still current; a newer connect() or a disconnect() bumps it, so a
   * superseded or cancelled handshake can never resurrect a connection.
   */
  private connectGeneration = new Map<string, number>();
  /** Transport of the in-flight connect() per server (closed when it is superseded). */
  private pendingConnects = new Map<string, { generation: number; transport?: Transport }>();

  /**
   * Connect to a configured MCP server and register its tools.
   */
  async connect(server: McpServerRecord): Promise<McpToolInfo[]> {
    const repo = getMcpServersRepo();

    // Disconnect if already connected
    if (this.connections.has(server.name)) {
      await this.disconnect(server.name);
    }

    // Claim the connect slot: cancels any other in-flight connect for this server.
    const generation = await this.cancelPendingConnect(server.name);
    this.pendingConnects.set(server.name, { generation });
    const assertCurrent = () => {
      if (this.connectGeneration.get(server.name) !== generation) {
        throw new Error(`Connection to MCP server "${server.displayName}" was cancelled`);
      }
    };

    await repo.updateStatus(server.id, 'connecting');

    let transport: ReturnType<typeof this.createTransport> | undefined;
    try {
      assertCurrent();

      // Create transport based on type
      transport = this.createTransport(server);
      this.pendingConnects.set(server.name, { generation, transport });

      // Create MCP client
      const client = new Client({ name: 'OwnPilot', version: '1.0.0' }, { capabilities: {} });

      // Connect
      await client.connect(transport);
      assertCurrent();

      // Handle post-connection transport/client errors gracefully
      // Without these, a dying MCP server causes unhandled rejections → process crash
      const handleTransportError = (err: unknown) => {
        log.warn(`MCP server "${server.displayName}" transport error — disconnecting`, {
          error: err instanceof Error ? err.message : String(err),
        });
        this.handleUnexpectedDisconnect(server.name, server.id).catch((e) =>
          log.debug('MCP disconnect handler error', { error: String(e) })
        );
      };

      // client.connect() installed the SDK Protocol's own onclose/onerror on the
      // transport (onclose rejects in-flight requests with "Connection closed").
      // Chain them instead of overwriting, or a pending callTool hangs until the
      // SDK request timeout when the server dies.
      const protocolOnError = transport.onerror;
      const protocolOnClose = transport.onclose;
      transport.onerror = (err: Error) => {
        protocolOnError?.(err);
        handleTransportError(err);
      };
      transport.onclose = () => {
        protocolOnClose?.();
        if (this.connections.has(server.name)) {
          log.warn(`MCP server "${server.displayName}" transport closed unexpectedly`);
          this.handleUnexpectedDisconnect(server.name, server.id).catch((e) =>
            log.debug('MCP disconnect handler error', { error: String(e) })
          );
        }
      };

      // List available tools
      const result = await client.listTools();
      assertCurrent();
      const mcpTools: McpToolInfo[] = (result.tools ?? []).map((t) => ({
        name: t.name,
        description: t.description,
        inputSchema: t.inputSchema as Record<string, unknown>,
      }));

      // Register tools in ToolRegistry
      this.registerToolsInRegistry(server, mcpTools);

      // Store connection
      this.pendingConnects.delete(server.name);
      this.connections.set(server.name, {
        client,
        transport,
        tools: mcpTools,
        serverName: server.name,
      });

      // Update DB status
      await repo.updateStatus(server.id, 'connected', undefined, mcpTools.length);

      // Emit connection event for observability
      getEventSystem().emit('mcp.server.connected', 'mcp-client', {
        serverName: server.name,
        toolCount: mcpTools.length,
        tools: mcpTools.map((t) => ({ name: t.name, description: t.description })),
      });

      log.info(`Connected to MCP server "${server.displayName}" — ${mcpTools.length} tools`);

      return mcpTools;
    } catch (err) {
      if (this.pendingConnects.get(server.name)?.generation === generation) {
        this.pendingConnects.delete(server.name);
      }
      // Clean up transport if connection was established but subsequent steps failed
      if (transport) {
        try {
          await transport.close?.();
        } catch {
          /* ignore cleanup error */
        }
      }
      if (this.connectGeneration.get(server.name) !== generation) {
        // Superseded by a newer connect()/disconnect(): it owns the DB status.
        log.info(`Connect to MCP server "${server.displayName}" cancelled`);
        throw new Error(`Connection to MCP server "${server.displayName}" was cancelled`);
      }
      const message = err instanceof Error ? err.message : String(err);
      await repo.updateStatus(server.id, 'error', message);
      log.error(`Failed to connect to MCP server "${server.displayName}":`, err);
      throw err;
    }
  }

  /**
   * Disconnect from a server and unregister its tools.
   */
  async disconnect(serverName: string): Promise<void> {
    const hadPending = this.pendingConnects.has(serverName);
    await this.cancelPendingConnect(serverName);

    const conn = this.connections.get(serverName);
    if (!conn) {
      if (hadPending) {
        const repo = getMcpServersRepo();
        const server = await repo.getByName(serverName);
        if (server) await repo.updateStatus(server.id, 'disconnected', undefined, 0);
      }
      return;
    }

    // Unregister tools
    const registry = getSharedToolRegistry();
    registry.unregisterMcpTools(serverName);

    // Close transport
    try {
      await conn.transport.close?.();
    } catch (err) {
      log.warn(`Error closing transport for "${serverName}":`, err);
    }

    this.connections.delete(serverName);

    // Emit disconnection event for observability
    getEventSystem().emit('mcp.server.disconnected', 'mcp-client', {
      serverName,
    });

    // Update DB status
    const repo = getMcpServersRepo();
    const server = await repo.getByName(serverName);
    if (server) {
      await repo.updateStatus(server.id, 'disconnected', undefined, 0);
    }

    log.info(`Disconnected from MCP server "${serverName}"`);
  }

  /**
   * Disconnect all servers (for graceful shutdown).
   */
  async disconnectAll(): Promise<void> {
    const names = Array.from(new Set([...this.connections.keys(), ...this.pendingConnects.keys()]));
    await Promise.allSettled(names.map((name) => this.disconnect(name)));
  }

  /**
   * Check if a server is connected.
   */
  isConnected(serverName: string): boolean {
    return this.connections.has(serverName);
  }

  /**
   * Get tools from a connected server.
   */
  getServerTools(serverName: string): McpToolInfo[] {
    return this.connections.get(serverName)?.tools ?? [];
  }

  /**
   * Call a tool on a connected MCP server.
   */
  async callTool(
    serverName: string,
    toolName: string,
    args: Record<string, unknown>
  ): Promise<unknown> {
    const conn = this.connections.get(serverName);
    if (!conn) {
      throw new Error(`MCP server "${serverName}" is not connected`);
    }

    const result = await conn.client.callTool({ name: toolName, arguments: args });

    // Extract text content from MCP result
    if (result && 'content' in result && Array.isArray(result.content)) {
      const texts = result.content
        .filter((c: { type: string }) => c.type === 'text')
        .map((c: { text: string }) => c.text);
      return texts.length === 1 ? texts[0] : texts.join('\n');
    }

    return result;
  }

  /**
   * Auto-connect all enabled servers with auto_connect=true.
   */
  async autoConnect(): Promise<void> {
    const repo = getMcpServersRepo();
    const servers = await repo.getEnabled();

    if (servers.length === 0) return;

    log.info(`Auto-connecting ${servers.length} MCP server(s)...`);

    const results = await Promise.allSettled(servers.map((server) => this.connect(server)));

    let connected = 0;
    let failed = 0;
    for (const r of results) {
      if (r.status === 'fulfilled') connected++;
      else failed++;
    }

    if (connected > 0) log.info(`MCP: ${connected} server(s) connected`);
    if (failed > 0) log.warn(`MCP: ${failed} server(s) failed to connect`);
  }

  /**
   * Get status summary of all servers.
   */
  getStatus(): Map<string, { connected: boolean; toolCount: number }> {
    const status = new Map<string, { connected: boolean; toolCount: number }>();
    for (const [name, conn] of this.connections) {
      status.set(name, { connected: true, toolCount: conn.tools.length });
    }
    return status;
  }

  // ===========================================================================
  // PRIVATE HELPERS
  // ===========================================================================

  /**
   * Invalidate any in-flight connect() for this server (bumping its generation)
   * and close that handshake's transport. Returns the new generation.
   */
  private async cancelPendingConnect(serverName: string): Promise<number> {
    const generation = (this.connectGeneration.get(serverName) ?? 0) + 1;
    this.connectGeneration.set(serverName, generation);
    const pending = this.pendingConnects.get(serverName);
    if (pending) {
      this.pendingConnects.delete(serverName);
      try {
        await pending.transport?.close?.();
      } catch {
        /* the cancelled connect() cleans up on its own */
      }
    }
    return generation;
  }

  /**
   * Handle unexpected disconnection from an MCP server without crashing the process.
   */
  private async handleUnexpectedDisconnect(serverName: string, serverId: string): Promise<void> {
    const conn = this.connections.get(serverName);
    if (!conn) return;

    // Unregister tools
    const registry = getSharedToolRegistry();
    registry.unregisterMcpTools(serverName);
    this.connections.delete(serverName);

    // Best-effort transport cleanup
    try {
      await conn.transport.close?.();
    } catch {
      /* already broken */
    }

    // Update DB status
    try {
      const repo = getMcpServersRepo();
      await repo.updateStatus(serverId, 'error', 'Transport closed unexpectedly');
    } catch {
      /* DB update is best-effort */
    }

    getEventSystem().emit('mcp.server.disconnected', 'mcp-client', {
      serverName,
      reason: 'transport_error',
    });

    log.info(`Cleaned up MCP server "${serverName}" after unexpected disconnect`);
  }

  private createTransport(server: McpServerRecord): Transport {
    switch (server.transport) {
      case 'stdio': {
        if (!server.command) {
          throw new Error('stdio transport requires a command');
        }

        const stdio = new StdioClientTransport({
          command: server.command,
          args: server.args,
          // A server is a program of somebody else: it gets the keys of its own
          // settings, and not those of the gateway.
          env: { ...createSanitizedEnv('mcp'), ...server.env },
          stderr: 'pipe',
        });
        // With stderr: 'pipe' the SDK buffers the child's stderr in a PassThrough
        // that nothing else reads; once it and the OS pipe fill up, a server that
        // logs to stderr (the MCP convention) blocks and stops answering. Drain it.
        stdio.stderr?.on('data', (chunk: Buffer | string) => {
          log.debug(`MCP server "${server.name}" stderr`, {
            output: String(chunk).slice(0, 2000),
          });
        });
        return stdio;
      }
      case 'sse': {
        if (!server.url) {
          throw new Error('SSE transport requires a URL');
        }
        return new SSEClientTransport(new URL(server.url), {
          requestInit: {
            headers: server.headers,
          },
        });
      }
      case 'streamable-http': {
        if (!server.url) {
          throw new Error('Streamable HTTP transport requires a URL');
        }
        return new StreamableHTTPClientTransport(new URL(server.url), {
          requestInit: {
            headers: server.headers,
          },
        });
      }
      default:
        throw new Error(`Unsupported transport: ${server.transport}`);
    }
  }

  /**
   * Re-read server metadata from DB and re-register tools with updated settings.
   */
  async refreshToolRegistration(serverName: string): Promise<void> {
    const conn = this.connections.get(serverName);
    if (!conn) return;
    const repo = getMcpServersRepo();
    const server = await repo.getByName(serverName);
    if (!server) return;
    this.registerToolsInRegistry(server, conn.tools);
  }

  private registerToolsInRegistry(server: McpServerRecord, mcpTools: McpToolInfo[]): void {
    const registry = getSharedToolRegistry();
    const toolsMap = new Map<string, { definition: ToolDefinition; executor: ToolExecutor }>();
    const serverName = server.name;

    // Read per-tool settings from server metadata
    const toolSettings = (server.metadata?.toolSettings ?? {}) as Record<
      string,
      { workflowUsable?: boolean }
    >;

    for (const tool of mcpTools) {
      const overrides = toolSettings[tool.name];
      const definition: ToolDefinition = {
        name: tool.name,
        description: tool.description ?? `Tool from MCP server "${serverName}"`,
        parameters: (tool.inputSchema as ToolDefinition['parameters']) ?? {
          type: 'object' as const,
          properties: {},
        },
        category: 'MCP',
        tags: ['mcp', serverName],
        workflowUsable:
          overrides?.workflowUsable !== undefined ? overrides.workflowUsable : undefined,
      };

      const executor = async (args: Record<string, unknown>): Promise<ToolExecutionResult> => {
        try {
          const result = await this.callTool(serverName, tool.name, args);
          let content: string;
          if (typeof result === 'string') {
            content = result;
          } else {
            try {
              content = JSON.stringify(result, null, 2);
            } catch {
              content = String(result);
            }
          }
          return { content };
        } catch (err) {
          return {
            content: `MCP tool error: ${err instanceof Error ? err.message : String(err)}`,
            isError: true,
          };
        }
      };

      toolsMap.set(tool.name, { definition, executor });
    }

    registry.registerMcpTools(serverName, toolsMap);
  }
}

// =============================================================================
// SINGLETON
// =============================================================================

export const mcpClientService = new McpClientService();
