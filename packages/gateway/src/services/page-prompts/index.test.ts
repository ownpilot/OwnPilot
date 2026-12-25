/**
 * Page copilot prompts — drift guards against the canonical sources.
 */

import { describe, it, expect } from 'vitest';
import { MAX_CLAW_DEPTH } from '@ownpilot/core/services/claw';
import { getPageCopilotPrompt } from './index.js';
import { WORKFLOW_NODE_TYPES } from '../workflow/node-types.js';
import { MAX_CONCURRENT_CLAWS } from '../claw/manager/constants.js';

describe('getPageCopilotPrompt', () => {
  it('sidebar workflow section documents every whitelisted node type', () => {
    // Regression: the section claimed "Node Types (24)" but listed 23 —
    // schemaValidator was missing, so sidebar chat never suggested it.
    const sidebar = getPageCopilotPrompt('workflow', undefined, false);
    const documented = [...sidebar.matchAll(/^- \*\*(\w+)\*\* —/gm)].map((m) => m[1]);
    const expected = [...WORKFLOW_NODE_TYPES].map((t) => t.replace(/Node$/, ''));

    expect([...documented].sort()).toEqual([...expected].sort());
    expect(sidebar).toContain(`**Node Types (${expected.length})**`);
  });

  it('claw section quotes the real runtime limits', () => {
    const section = getPageCopilotPrompt('claw');

    expect(section).toContain(`MAX_CONCURRENT_CLAWS=${MAX_CONCURRENT_CLAWS}`);
    expect(section).toContain(`MAX_CLAW_DEPTH=${MAX_CLAW_DEPTH}`);
  });

  it('returns an empty section for unknown page types', () => {
    expect(getPageCopilotPrompt('nope')).toBe('');
  });
});
