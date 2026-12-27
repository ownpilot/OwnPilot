import { expect, it } from 'vitest';
import { ToolRegistry, registerAllTools } from '@ownpilot/core/tools';
import { toolAliases } from './aliases.js';
import { registerGatewayTools } from './core-registration.js';

it('an alias leads from a name that no tool has to one that exists', () => {
  const registry = new ToolRegistry();
  registerAllTools(registry);
  registerGatewayTools(registry, 'default');
  const tools = new Set(
    registry.getAllTools().map((t) => t.definition.name.replace(/^core\./, ''))
  );
  expect(toolAliases().filter(([wrong, right]) => tools.has(wrong) || !tools.has(right))).toEqual(
    []
  );
});
