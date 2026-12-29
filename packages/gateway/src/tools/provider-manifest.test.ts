import { describe, expect, it } from 'vitest';
import { getBaseName, isCallToolHardBlocked, ToolRegistry } from '@ownpilot/core/tools';
import { CLAW_MANAGEMENT_TOOLS, CLAW_TOOLS, INTERACTIVE_TOOLS } from './index.js';
import { registerAllGatewayProviders } from './provider-manifest.js';
import { registerGatewayTools } from './registry/core-registration.js';

function namesOf(register: (tools: ToolRegistry, userId: string) => void): Set<string> {
  const tools = new ToolRegistry();
  register(tools, 'default');
  return new Set(tools.getAllTools().map(({ definition }) => getBaseName(definition.name)));
}

describe('the tools of triggers and workflows', () => {
  it('are those of a chat, except what needs a running claw or somebody who looks', () => {
    const shared = namesOf(registerAllGatewayProviders);
    const missing = [...namesOf(registerGatewayTools)].filter((name) => !shared.has(name));
    expect(missing.sort()).toEqual(
      [...CLAW_TOOLS, ...INTERACTIVE_TOOLS].map(({ name }) => name).sort()
    );
  });

  it('start a claw, which the code of a custom tool cannot', () => {
    expect(namesOf(registerAllGatewayProviders)).toContain('start_claw');
    const open = CLAW_MANAGEMENT_TOOLS.map(({ name }) => name).filter(
      (name) => !isCallToolHardBlocked(name)
    );
    expect(open.sort()).toEqual([
      'get_claw_doctor',
      'get_claw_history',
      'get_claw_status',
      'list_claws',
    ]);
  });
});
