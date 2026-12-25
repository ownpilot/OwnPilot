/**
 * One turn at a time per agent.
 *
 * Chats share cached agents, and a turn changes the agent it runs on: the loaded
 * conversation, the approval callback, the execution permissions, the direct
 * tools. Without a lane a second message either fails with "Agent is already
 * processing a request" or switches the conversation under a reply in progress.
 */
const tails = new WeakMap<object, Promise<void>>();

/**
 * Wait for the turns that are ahead on `agent`, in order of arrival. The caller
 * holds the lane until it calls the returned function, also when its turn fails.
 */
export async function acquireAgentLane(agent: object): Promise<() => void> {
  const previous = tails.get(agent) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  tails.set(
    agent,
    previous.then(() => current)
  );
  await previous;
  return release;
}
