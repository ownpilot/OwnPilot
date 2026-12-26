/**
 * What happens before the model is called: open the conversation, complete its
 * system prompt and save the message of the user. The caller holds the lane of
 * the agent.
 */

import { DEFAULT_EXECUTION_PERMISSIONS, type ExecutionPermissions } from '@ownpilot/core/tools';
import { LOCAL_OWNER_ID } from '../../config/defaults.js';
import { executionPermissionsRepo } from '../../db/repositories/execution-permissions.js';
import { ChatRepository } from '../../db/repositories/index.js';
import type { ChatRequest } from '../../types/index.js';
import { boundedMapSet, boundedSetAdd } from '../../utils/bounded.js';
import { truncate } from '../../utils/common.js';
import { getOrCreateSessionWorkspacePath } from '../../workspace/file-workspace.js';
import { wsGateway } from '../../ws/server.js';
import { restoreHistory } from '../agent/restore-history.js';
import { getWorkspaceContext, type getAgent } from '../agent/service.js';
import { toAttachmentMeta } from '../conversation-service.js';
import { addDocuments, withoutDocuments } from '../documents.js';
import { getLog } from '../log.js';
import { buildExecutionSystemPrompt, buildToolCatalog } from './prompt.js';
import { execPermHash, lastExecPermHash, promptInitializedConversations } from './state.js';

const log = getLog('Chat');

export type ChatAgent = NonNullable<Awaited<ReturnType<typeof getAgent>>>;
export type ChatBody = ChatRequest & { provider?: string; model?: string; workspaceId?: string };

/**
 * The body to run the turn with: its message holds the text of the files. Null when
 * the conversation cannot be opened; then the turn must not run.
 */
export async function prepareTurn(
  agent: ChatAgent,
  body: ChatBody,
  use: { provider: string; model: string }
): Promise<ChatBody | null> {
  // Without this check the turn would run in the conversation of the turn before.
  if (body.conversationId && !(await openConversation(agent, body.conversationId))) return null;
  const workspaceDir = await completeSystemPrompt(agent, body);
  if (body.maxToolCalls !== undefined) agent.setMaxToolCalls(body.maxToolCalls); // 0 = no limit
  const turn = workspaceDir
    ? { ...body, message: await addDocuments(body.message, body.attachments, workspaceDir) }
    : body;
  await saveUserMessage(agent, turn, use);
  return turn;
}

/** Take back what the turn set on the shared agent. */
export function clearTurnOverrides(agent: ChatAgent): void {
  agent.setRequestApproval(undefined);
  agent.setExecutionPermissions(undefined);
  agent.setMaxToolCalls(undefined);
}

async function openConversation(agent: ChatAgent, conversationId: string): Promise<boolean> {
  // Read before switching: a conversation without a stored prompt gets this one.
  const agentPrompt = agent.getConversation().systemPrompt;
  if (agent.loadConversation(conversationId)) return true;

  const memory = agent.getMemory();
  const stored = await new ChatRepository(LOCAL_OWNER_ID).getConversationWithMessages(
    conversationId
  );
  if (stored) {
    memory.createWithId(conversationId, stored.conversation.systemPrompt || agentPrompt, {
      restoredFromDb: true,
      restoredAt: new Date().toISOString(),
    });
    // The prompt of this agent does not have the sections added below yet, even
    // if the agent that held the conversation before did.
    promptInitializedConversations.delete(conversationId);
    restoreHistory(memory, conversationId, stored.messages);
  } else {
    // The client makes the ID of a new conversation and sends it with the first message.
    memory.createWithId(conversationId, agentPrompt, {
      source: conversationId.startsWith('sidebar-') ? 'sidebar-chat' : 'client-generated',
      createdAt: new Date().toISOString(),
    });
  }
  return Boolean(agent.loadConversation(conversationId));
}

/**
 * The sections are added with the first message and then left alone: providers
 * cache a conversation by its prefix. Changed permissions must reach the model.
 * Returns the folder of the workspace.
 */
async function completeSystemPrompt(agent: ChatAgent, body: ChatBody): Promise<string | undefined> {
  let workspaceDir: string | undefined;
  const conversationId = agent.getConversation().id;
  const isNew = !promptInitializedConversations.has(conversationId);

  try {
    // Only the path: the full session workspace walks the whole folder.
    const path = getOrCreateSessionWorkspacePath(
      body.workspaceId || body.conversationId || conversationId,
      body.agentId
    );
    agent.setWorkspaceDir(path);
    workspaceDir = path;
    if (isNew) {
      setPromptSection(
        agent,
        'File Operations',
        `\n\n## File Operations\nWorkspace: \`${getWorkspaceContext(path).workspaceDir}\`. Use relative paths for new files.`
      );
    }
  } catch (err) {
    log.warn('Failed to create session workspace:', err);
  }

  let permissions: ExecutionPermissions = { ...DEFAULT_EXECUTION_PERMISSIONS };
  try {
    permissions = await executionPermissionsRepo.get(LOCAL_OWNER_ID);
  } catch (err) {
    log.warn('[ExecSecurity] Failed to load permissions, using all-blocked defaults:', err);
  }
  agent.setExecutionPermissions(permissions);
  const hash = execPermHash(permissions);
  if (isNew || hash !== lastExecPermHash.get(LOCAL_OWNER_ID)) {
    boundedMapSet(lastExecPermHash, LOCAL_OWNER_ID, hash, 200);
    setPromptSection(agent, 'Code Execution', buildExecutionSystemPrompt(permissions));
  }

  if (!isNew) return workspaceDir;
  if (body.includeToolList) await addToolCatalog(agent);
  boundedSetAdd(promptInitializedConversations, conversationId, 1000);
  return workspaceDir;
}

/** Replace the `## heading` section of the system prompt, or append it. */
function setPromptSection(agent: ChatAgent, heading: string, section: string): void {
  const prompt = agent.getConversation().systemPrompt || '';
  if (prompt.includes(section)) return;
  const old = new RegExp(`\\n\\n## ${heading}[\\s\\S]*?(?=\\n\\n## [^#]|$)`, 'g');
  agent.updateSystemPrompt(prompt.replace(old, '') + section);
}

async function addToolCatalog(agent: ChatAgent): Promise<void> {
  try {
    const catalog = await buildToolCatalog(agent.getAllToolDefinitions());
    const prompt = agent.getConversation().systemPrompt || '';
    if (!catalog || /## (?:Active Custom Tools|Custom Data Tables)/.test(prompt)) return;
    agent.updateSystemPrompt(prompt + catalog);
  } catch (err) {
    log.warn('Failed to build tool catalog:', err);
  }
}

/**
 * Save the message before the model answers: the conversation is in the list at
 * once, and the message survives a failed answer. Saving the answer finds both.
 */
async function saveUserMessage(
  agent: ChatAgent,
  body: ChatBody,
  use: { provider: string; model: string }
): Promise<void> {
  try {
    const chatRepo = new ChatRepository(LOCAL_OWNER_ID);
    const conversation = await chatRepo.getOrCreateConversation(
      body.conversationId || agent.getConversation().id,
      {
        title: truncate(withoutDocuments(body.message)),
        agentId: body.agentId,
        agentName: body.agentId ? undefined : 'Chat',
        ...use,
      }
    );
    const attachments = toAttachmentMeta(body.attachments);
    await chatRepo.addMessage({
      conversationId: conversation.id,
      role: 'user',
      content: body.message,
      ...use,
      ...(attachments?.length && { attachments }),
    });
    wsGateway.broadcast('chat:history:updated', {
      conversationId: conversation.id,
      title: conversation.title,
      source: 'web',
      messageCount: 1,
    });
  } catch (err) {
    log.warn('Early conversation persist failed (non-fatal):', err);
  }
}
