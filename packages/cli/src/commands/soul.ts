/**
 * Agent soul (identity) CLI commands
 *
 * These commands interact with the gateway REST API.
 */

import { apiFetch } from './gateway-client.js';

/** Thin wrapper over the shared gateway client preserving the local call shape. */
async function api(path: string, method = 'GET', body?: unknown): Promise<unknown> {
  const options: RequestInit = { method };
  if (body !== undefined) options.body = JSON.stringify(body);
  return apiFetch<unknown>(path, options);
}

// ─── Soul commands ──────────────────────────────────────────────────────

export async function soulList(): Promise<void> {
  const data = (await api('/souls')) as {
    items: Array<{
      agentId: string;
      identity: { name: string; emoji?: string };
      autonomy: { level: number };
      evolution: { version: number };
    }>;
    total: number;
  };
  console.log(`\nAgent Souls (${data.total}):`);
  console.log('─'.repeat(70));
  if (data.items.length === 0) {
    console.log('  No souls configured.\n');
    return;
  }
  for (const s of data.items) {
    const emoji = s.identity.emoji || '🤖';
    console.log(`  ${emoji} ${s.identity.name}  (${s.agentId})`);
    console.log(`     Autonomy: ${s.autonomy.level}  |  v${s.evolution.version}`);
  }
  console.log();
}

export async function soulGet(agentId: string): Promise<void> {
  if (!agentId) {
    console.error('Usage: ownpilot soul get <agentId>');
    return;
  }
  const soul = (await api(`/souls/${agentId}`)) as Record<string, unknown>;
  console.log(JSON.stringify(soul, null, 2));
}

export async function soulDelete(agentId: string): Promise<void> {
  if (!agentId) {
    console.error('Usage: ownpilot soul delete <agentId>');
    return;
  }
  await api(`/souls/${agentId}`, 'DELETE');
  console.log(`Soul for agent ${agentId} deleted.`);
}

export async function soulFeedback(agentId: string, type: string, content: string): Promise<void> {
  if (!agentId || !type || !content) {
    console.error('Usage: ownpilot soul feedback <agentId> <type> <content>');
    console.error('  Types: praise, correction, directive, personality_tweak');
    return;
  }
  await api(`/souls/${agentId}/feedback`, 'POST', { type, content });
  console.log(`Feedback (${type}) applied to ${agentId}.`);
}

export async function soulVersions(agentId: string): Promise<void> {
  if (!agentId) {
    console.error('Usage: ownpilot soul versions <agentId>');
    return;
  }
  const versions = (await api(`/souls/${agentId}/versions`)) as Array<{
    version: number;
    changelog: string;
    createdAt: string;
  }>;
  console.log(`\nVersions for ${agentId}:`);
  console.log('─'.repeat(50));
  if (versions.length === 0) {
    console.log('  No versions.\n');
    return;
  }
  for (const v of versions) {
    console.log(
      `  v${v.version}  ${new Date(v.createdAt).toLocaleDateString()}  ${v.changelog || ''}`
    );
  }
  console.log();
}
