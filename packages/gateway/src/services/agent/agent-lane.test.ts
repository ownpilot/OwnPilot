import { describe, expect, it } from 'vitest';
import { acquireAgentLane } from './agent-lane.js';

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('acquireAgentLane', () => {
  it('runs the turns of one agent one at a time, in order of arrival', async () => {
    const agent = {};
    const log: string[] = [];
    const turn = async (name: string) => {
      const release = await acquireAgentLane(agent);
      log.push(`${name} starts`);
      await settle();
      log.push(`${name} ends`);
      release();
    };

    await Promise.all([turn('a'), turn('b'), turn('c')]);

    expect(log).toEqual(['a starts', 'a ends', 'b starts', 'b ends', 'c starts', 'c ends']);
  });

  it('does not make different agents wait for each other', async () => {
    await acquireAgentLane({});
    const release = await acquireAgentLane({});
    expect(release).toBeTypeOf('function');
  });
});
