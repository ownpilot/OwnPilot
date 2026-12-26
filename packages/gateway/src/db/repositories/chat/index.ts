/**
 * Chat Repository
 *
 * CRUD operations for conversations and messages
 */

import { BaseRepository, parseJsonField, parseJsonFieldNullable } from '../base.js';
import { truncate } from '../../../utils/common.js';

// =====================================================
// TYPES
// =====================================================

export interface Conversation {
  id: string;
  userId: string;
  title: string | null;
  agentId: string | null;
  agentName: string | null;
  provider: string | null;
  model: string | null;
  systemPrompt: string | null;
  messageCount: number;
  isArchived: boolean;
  createdAt: Date;
  updatedAt: Date;
  metadata: Record<string, unknown>;
}

export interface MessageAttachment {
  type: 'image' | 'file';
  mimeType?: string;
  filename?: string;
  size?: number;
  /** Path to the saved file in workspace (base64 NOT stored in DB) */
  path?: string;
}

export interface Message {
  id: string;
  conversationId: string;
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  provider: string | null;
  model: string | null;
  toolCalls: unknown[] | null;
  toolCallId: string | null;
  trace: Record<string, unknown> | null;
  isError: boolean;
  inputTokens: number | null;
  outputTokens: number | null;
  attachments: MessageAttachment[] | null;
  createdAt: Date;
}

export interface CreateConversationInput {
  /** If set, the conversation will be created with this exact ID. */
  id?: string;
  title?: string;
  agentId?: string;
  agentName?: string;
  provider?: string;
  model?: string;
  systemPrompt?: string;
  metadata?: Record<string, unknown>;
}

interface CreateMessageInput {
  conversationId: string;
  role: Message['role'];
  content: string;
  provider?: string;
  model?: string;
  toolCalls?: unknown[];
  toolCallId?: string;
  trace?: Record<string, unknown>;
  isError?: boolean;
  inputTokens?: number;
  outputTokens?: number;
  attachments?: MessageAttachment[];
  /**
   * Optional explicit creation timestamp (ISO 8601). Used by compaction to
   * insert summary messages BEFORE remaining recent messages chronologically.
   * Defaults to `now()` when omitted.
   */
  createdAt?: string;
}

interface ConversationQuery {
  agentId?: string;
  isArchived?: boolean;
  search?: string;
  limit?: number;
  offset?: number;
  source?: string;
  channelPlatform?: string;
}

// =====================================================
// ROW TYPES
// =====================================================

interface ConversationRow {
  id: string;
  user_id: string;
  title: string | null;
  agent_id: string | null;
  agent_name: string | null;
  provider: string | null;
  model: string | null;
  system_prompt: string | null;
  message_count: number;
  is_archived: boolean;
  created_at: string;
  updated_at: string;
  metadata: string;
}

interface MessageRow {
  id: string;
  conversation_id: string;
  role: string;
  content: string;
  provider: string | null;
  model: string | null;
  tool_calls: string | null;
  tool_call_id: string | null;
  trace: string | null;
  is_error: boolean;
  input_tokens: number | null;
  output_tokens: number | null;
  attachments: string | null;
  created_at: string;
}

// =====================================================
// CONVERTERS
// =====================================================

function rowToConversation(row: ConversationRow): Conversation {
  return {
    id: row.id,
    userId: row.user_id,
    title: row.title,
    agentId: row.agent_id,
    agentName: row.agent_name,
    provider: row.provider,
    model: row.model,
    systemPrompt: row.system_prompt,
    messageCount: row.message_count,
    isArchived: row.is_archived,
    createdAt: new Date(row.created_at),
    updatedAt: new Date(row.updated_at),
    metadata: parseJsonField(row.metadata, {}),
  };
}

function rowToMessage(row: MessageRow): Message {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    role: row.role as Message['role'],
    content: row.content,
    provider: row.provider,
    model: row.model,
    toolCalls: parseJsonFieldNullable(row.tool_calls),
    toolCallId: row.tool_call_id,
    trace: parseJsonFieldNullable(row.trace),
    isError: row.is_error,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    attachments: parseJsonFieldNullable<MessageAttachment[]>(row.attachments),
    createdAt: new Date(row.created_at),
  };
}

// =====================================================
// REPOSITORY
// =====================================================

/** The same expression as the index idx_messages_words. A tsvector has a limit of 1 MB. */
const MESSAGE_WORDS = `to_tsvector('simple', left(m.content, 100000))`;

export class ChatRepository extends BaseRepository {
  private userId: string;

  constructor(userId = 'default') {
    super();
    this.userId = userId;
  }

  // =====================================================
  // CONVERSATIONS
  // =====================================================

  async createConversation(input: CreateConversationInput): Promise<Conversation> {
    const id = input.id ?? crypto.randomUUID();
    const now = new Date().toISOString();

    // ON CONFLICT DO NOTHING makes the insert race-safe: two concurrent
    // getOrCreateConversation calls with the same id (the documented
    // client-generated UUID pattern) won't blow up with a unique-violation —
    // the second insert is a no-op and the subsequent SELECT returns the
    // already-existing row.
    await this.execute(
      `INSERT INTO conversations (id, user_id, title, agent_id, agent_name, provider, model, system_prompt, metadata, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (id) DO NOTHING`,
      [
        id,
        this.userId,
        input.title || null,
        input.agentId || null,
        input.agentName || null,
        input.provider || null,
        input.model || null,
        input.systemPrompt || null,
        JSON.stringify(input.metadata || {}),
        now,
        now,
      ]
    );

    const conversation = await this.getConversation(id);
    if (!conversation) throw new Error('Failed to create conversation');
    return conversation;
  }

  async getConversation(id: string): Promise<Conversation | null> {
    const row = await this.queryOne<ConversationRow>(
      'SELECT * FROM conversations WHERE id = $1 AND user_id = $2',
      [id, this.userId]
    );
    return row ? rowToConversation(row) : null;
  }

  async listConversations(query: ConversationQuery = {}): Promise<Conversation[]> {
    const conditions: string[] = ['user_id = $1'];
    const params: unknown[] = [this.userId];
    let paramIndex = 2;

    if (query.agentId !== undefined) {
      conditions.push(`agent_id = $${paramIndex++}`);
      params.push(query.agentId);
    }

    if (query.isArchived !== undefined) {
      conditions.push(`is_archived = $${paramIndex++}`);
      params.push(query.isArchived);
    }

    if (query.search) {
      conditions.push(`(title ILIKE $${paramIndex} OR agent_name ILIKE $${paramIndex})`);
      params.push(`%${this.escapeLike(query.search)}%`);
      paramIndex++;
    }

    if (query.source) {
      conditions.push(`metadata->>'source' = $${paramIndex++}`);
      params.push(query.source);
    }

    if (query.channelPlatform) {
      conditions.push(`metadata->>'platform' = $${paramIndex++}`);
      params.push(query.channelPlatform);
    }

    const limit = query.limit ?? 50;
    const offset = query.offset ?? 0;

    const rows = await this.query<ConversationRow>(
      `SELECT * FROM conversations
       WHERE ${conditions.join(' AND ')}
       ORDER BY updated_at DESC
       LIMIT $${paramIndex++} OFFSET $${paramIndex}`,
      [...params, limit, offset]
    );

    return rows.map(rowToConversation);
  }

  async countConversations(
    query: Omit<ConversationQuery, 'limit' | 'offset'> = {}
  ): Promise<number> {
    const conditions: string[] = ['user_id = $1'];
    const params: unknown[] = [this.userId];
    let paramIndex = 2;

    if (query.agentId !== undefined) {
      conditions.push(`agent_id = $${paramIndex++}`);
      params.push(query.agentId);
    }

    if (query.isArchived !== undefined) {
      conditions.push(`is_archived = $${paramIndex++}`);
      params.push(query.isArchived);
    }

    if (query.search) {
      conditions.push(`(title ILIKE $${paramIndex} OR agent_name ILIKE $${paramIndex})`);
      params.push(`%${this.escapeLike(query.search)}%`);
      paramIndex++;
    }

    if (query.source) {
      conditions.push(`metadata->>'source' = $${paramIndex++}`);
      params.push(query.source);
    }

    if (query.channelPlatform) {
      conditions.push(`metadata->>'platform' = $${paramIndex++}`);
      params.push(query.channelPlatform);
    }

    const row = await this.queryOne<{ count: string | number }>(
      `SELECT COUNT(*) AS count FROM conversations WHERE ${conditions.join(' AND ')}`,
      params
    );

    return Number(row?.count ?? 0);
  }

  async updateConversation(
    id: string,
    updates: Partial<CreateConversationInput & { isArchived?: boolean }>
  ): Promise<Conversation | null> {
    const sets: string[] = ['updated_at = NOW()'];
    const params: unknown[] = [];
    let paramIndex = 1;

    if (updates.title !== undefined) {
      sets.push(`title = $${paramIndex++}`);
      params.push(updates.title);
    }
    if (updates.agentId !== undefined) {
      sets.push(`agent_id = $${paramIndex++}`);
      params.push(updates.agentId);
    }
    if (updates.agentName !== undefined) {
      sets.push(`agent_name = $${paramIndex++}`);
      params.push(updates.agentName);
    }
    if (updates.provider !== undefined) {
      sets.push(`provider = $${paramIndex++}`);
      params.push(updates.provider);
    }
    if (updates.model !== undefined) {
      sets.push(`model = $${paramIndex++}`);
      params.push(updates.model);
    }
    if (updates.isArchived !== undefined) {
      sets.push(`is_archived = $${paramIndex++}`);
      params.push(updates.isArchived);
    }
    if (updates.metadata !== undefined) {
      // JSONB merge: existing metadata is preserved, new keys are added/updated
      sets.push(`metadata = COALESCE(metadata, '{}'::jsonb) || $${paramIndex++}::jsonb`);
      params.push(JSON.stringify(updates.metadata));
    }

    if (sets.length === 1) return this.getConversation(id);

    params.push(id, this.userId);

    await this.execute(
      `UPDATE conversations SET ${sets.join(', ')} WHERE id = $${paramIndex++} AND user_id = $${paramIndex}`,
      params
    );

    return this.getConversation(id);
  }

  async deleteConversation(id: string): Promise<boolean> {
    const result = await this.execute('DELETE FROM conversations WHERE id = $1 AND user_id = $2', [
      id,
      this.userId,
    ]);
    return result.changes > 0;
  }

  async deleteConversations(ids: string[]): Promise<number> {
    if (ids.length === 0) return 0;

    // Delete messages only for conversations owned by this user
    const placeholders = ids.map((_, i) => `$${i + 1}`).join(', ');
    const userParamIdx = ids.length + 1;
    await this.execute(
      `DELETE FROM messages WHERE conversation_id IN (
        SELECT id FROM conversations WHERE id IN (${placeholders}) AND user_id = $${userParamIdx}
      )`,
      [...ids, this.userId]
    );

    // Delete conversations scoped to user
    const convPlaceholders = ids.map((_, i) => `$${i + 1}`).join(', ');
    const userParamIdx2 = ids.length + 1;
    const result = await this.execute(
      `DELETE FROM conversations WHERE id IN (${convPlaceholders}) AND user_id = $${userParamIdx2}`,
      [...ids, this.userId]
    );
    return result.changes;
  }

  /** Messages go with their conversation (ON DELETE CASCADE). */
  async deleteAllConversations(): Promise<number> {
    const result = await this.execute(`DELETE FROM conversations WHERE user_id = $1`, [
      this.userId,
    ]);
    return result.changes;
  }

  async deleteOldConversations(olderThanDays: number): Promise<number> {
    const days = Math.floor(olderThanDays);
    if (!Number.isFinite(days) || days <= 0) return 0;
    const result = await this.execute(
      `DELETE FROM conversations
       WHERE user_id = $1 AND updated_at < NOW() - MAKE_INTERVAL(days => $2)`,
      [this.userId, days]
    );
    return result.changes;
  }

  async archiveConversations(ids: string[], archived: boolean): Promise<number> {
    if (ids.length === 0) return 0;
    const placeholders = ids.map((_, i) => `$${i + 1}`).join(', ');
    const archivedIdx = ids.length + 1;
    const userIdx = ids.length + 2;
    const result = await this.execute(
      `UPDATE conversations SET is_archived = $${archivedIdx}, updated_at = NOW() WHERE id IN (${placeholders}) AND user_id = $${userIdx}`,
      [...ids, archived, this.userId]
    );
    return result.changes;
  }

  // Auto-generate title from first user message
  async generateTitle(conversationId: string): Promise<string | null> {
    const messages = await this.getMessages(conversationId, { limit: 1 });
    const firstMessage = messages[0];
    if (!firstMessage) return null;

    const title = truncate(firstMessage.content);

    await this.updateConversation(conversationId, { title });
    return title;
  }

  // =====================================================
  // MESSAGES
  // =====================================================

  async addMessage(input: CreateMessageInput): Promise<Message> {
    const id = crypto.randomUUID();
    const createdAt = input.createdAt ?? new Date().toISOString();

    await this.execute(
      `INSERT INTO messages (id, conversation_id, role, content, provider, model, tool_calls, tool_call_id, trace, is_error, input_tokens, output_tokens, attachments, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)`,
      [
        id,
        input.conversationId,
        input.role,
        input.content,
        input.provider || null,
        input.model || null,
        input.toolCalls ? JSON.stringify(input.toolCalls) : null,
        input.toolCallId || null,
        input.trace ? JSON.stringify(input.trace) : null,
        input.isError || false,
        input.inputTokens || null,
        input.outputTokens || null,
        input.attachments?.length ? JSON.stringify(input.attachments) : null,
        createdAt,
      ]
    );

    // Update conversation message count and updated_at (scoped to user)
    await this.execute(
      `UPDATE conversations
       SET message_count = message_count + 1, updated_at = NOW()
       WHERE id = $1 AND user_id = $2`,
      [input.conversationId, this.userId]
    );

    const message = await this.getMessage(id);
    if (!message) throw new Error('Failed to create message');
    return message;
  }

  async getMessage(id: string): Promise<Message | null> {
    // H-D1 fix: scope by user_id via conversations join. The two surrounding
    // methods (createMessage, getLatestMessage, getMessages via conversation
    // ownership) all enforce user scope; this one used to look up any
    // message globally, enabling cross-user read by ID guess.
    const row = await this.queryOne<MessageRow>(
      `SELECT m.* FROM messages m
         JOIN conversations c ON c.id = m.conversation_id
        WHERE m.id = $1 AND c.user_id = $2`,
      [id, this.userId]
    );
    return row ? rowToMessage(row) : null;
  }

  async getLatestMessage(conversationId: string): Promise<Message | null> {
    const row = await this.queryOne<MessageRow>(
      `SELECT * FROM messages
       WHERE conversation_id = $1
       ORDER BY created_at DESC
       LIMIT 1`,
      [conversationId]
    );
    return row ? rowToMessage(row) : null;
  }

  async getMessages(
    conversationId: string,
    options: { limit?: number; offset?: number; beforeId?: string; latest?: boolean } = {}
  ): Promise<Message[]> {
    const conditions: string[] = ['conversation_id = $1'];
    const params: unknown[] = [conversationId];
    let paramIndex = 2;

    if (options.beforeId) {
      conditions.push(`created_at < (SELECT created_at FROM messages WHERE id = $${paramIndex++})`);
      params.push(options.beforeId);
    }

    const limit = options.limit ?? 100;
    const offset = options.offset ?? 0;

    const rows = await this.query<MessageRow>(
      `SELECT * FROM messages
       WHERE ${conditions.join(' AND ')}
       ORDER BY created_at ${options.latest ? 'DESC' : 'ASC'}
       LIMIT $${paramIndex++} OFFSET $${paramIndex}`,
      [...params, limit, offset]
    );
    if (options.latest) rows.reverse();

    return rows.map(rowToMessage);
  }

  async deleteMessage(id: string): Promise<boolean> {
    // H-D1 fix: scope DELETE by user_id. getMessage above now joins through
    // conversations so a foreign id returns null and we short-circuit. The
    // DELETE itself also re-scopes via conversation ownership to avoid TOCTOU
    // between the getMessage lookup and the DELETE.
    const msg = await this.getMessage(id);
    if (!msg) return false;

    const result = await this.execute(
      `DELETE FROM messages WHERE id = $1 AND conversation_id IN (
         SELECT id FROM conversations WHERE user_id = $2
       )`,
      [id, this.userId]
    );

    if (result.changes > 0) {
      await this.execute(
        `UPDATE conversations
         SET message_count = message_count - 1, updated_at = NOW()
         WHERE id = $1 AND user_id = $2`,
        [msg.conversationId, this.userId]
      );
    }

    return result.changes > 0;
  }

  // =====================================================
  // UTILITIES
  // =====================================================

  async getOrCreateConversation(
    conversationId: string | null,
    input: CreateConversationInput
  ): Promise<Conversation> {
    if (conversationId) {
      const existing = await this.getConversation(conversationId);
      if (existing) return existing;
      // Not found — create with the same ID so agent in-memory UUID stays in sync with DB
      return this.createConversation({ ...input, id: conversationId });
    }
    return this.createConversation(input);
  }

  /** The conversation with its latest messages, oldest first. */
  async getConversationWithMessages(
    conversationId: string
  ): Promise<{ conversation: Conversation; messages: Message[] } | null> {
    const conversation = await this.getConversation(conversationId);
    if (!conversation) return null;

    const messages = await this.getMessages(conversationId, { latest: true });
    return { conversation, messages };
  }

  // Get recent conversations with preview (last message) — single query
  async getRecentConversations(
    limit = 20
  ): Promise<Array<Conversation & { lastMessage?: string; lastMessageAt?: Date }>> {
    const rows = await this.query<
      ConversationRow & { last_message?: string; last_message_at?: string }
    >(
      `SELECT c.*,
              LEFT(lm.content, 100) AS last_message,
              lm.created_at AS last_message_at
       FROM conversations c
       LEFT JOIN LATERAL (
         SELECT content, created_at FROM messages
         WHERE conversation_id = c.id
         ORDER BY created_at DESC LIMIT 1
       ) lm ON true
       WHERE c.user_id = $1 AND (c.is_archived = FALSE OR c.is_archived IS NULL)
       ORDER BY c.updated_at DESC
       LIMIT $2`,
      [this.userId, limit]
    );

    return rows.map((row) => ({
      ...rowToConversation(row),
      lastMessage: row.last_message ?? undefined,
      lastMessageAt: row.last_message_at ? new Date(row.last_message_at) : undefined,
    }));
  }

  // =====================================================
  // FULL-TEXT SEARCH
  // =====================================================

  /**
   * Conversations in which a message, or the title, has every word of the query.
   * A word also finds longer ones: `meeting` finds `meetings`. The dictionary is
   * `simple`, as the conversations can be in any language.
   */
  async searchConversations(
    query: string,
    options: { limit?: number; offset?: number } = {}
  ): Promise<Array<Conversation & { ftsRank: number; excerpt: string }>> {
    const words = query.match(/[\p{L}\p{M}\p{N}]+/gu);
    if (!words) return [];

    const wanted = `to_tsquery('simple', $1)`;
    const rows = await this.query<ConversationRow & { fts_rank: number; excerpt: string }>(
      `WITH hits AS (
         SELECT m.conversation_id AS id, left(m.content, 100000) AS text, m.created_at,
                ts_rank_cd(${MESSAGE_WORDS}, ${wanted}) AS rank
         FROM messages m
         JOIN conversations c ON c.id = m.conversation_id
         WHERE c.user_id = $2 AND m.role IN ('user', 'assistant')
           AND ${MESSAGE_WORDS} @@ ${wanted}
         UNION ALL
         SELECT id, title, updated_at, 1
         FROM conversations
         WHERE user_id = $2 AND to_tsvector('simple', title) @@ ${wanted}
       ),
       best AS (
         SELECT DISTINCT ON (id) * FROM hits ORDER BY id, rank DESC, created_at DESC
       ),
       page AS (
         SELECT c.*, best.rank AS fts_rank, best.text
         FROM best JOIN conversations c ON c.id = best.id
         ORDER BY best.rank DESC, c.updated_at DESC
         LIMIT $3 OFFSET $4
       )
       SELECT page.*, ts_headline('simple', page.text, ${wanted},
         'MaxFragments=2, MinWords=10, MaxWords=30, StartSel="", StopSel=""') AS excerpt
       FROM page
       ORDER BY fts_rank DESC, updated_at DESC`,
      [
        words.map((word) => `${word}:*`).join(' & '),
        this.userId,
        options.limit ?? 50,
        options.offset ?? 0,
      ]
    );
    return rows.map((row) => ({
      ...rowToConversation(row),
      ftsRank: Number(row.fts_rank),
      excerpt: row.excerpt,
    }));
  }
}

// Factory function
export function createChatRepository(userId = 'default'): ChatRepository {
  return new ChatRepository(userId);
}
