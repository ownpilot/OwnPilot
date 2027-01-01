/** A channel cannot connect before its settings are there. The owner can fix this, so it is a 400. */
export class ChannelNotConfiguredError extends Error {
  override name = 'ChannelNotConfiguredError';
}

/** Throws with the names of the settings that are empty. `settings` maps a readable name to its value. */
export function requireSettings(channel: string, settings: Record<string, unknown>): void {
  const missing = Object.keys(settings).filter((name) => !String(settings[name] ?? '').trim());
  if (missing.length === 0) return;
  throw new ChannelNotConfiguredError(
    `${channel} is not set up yet. Missing: ${missing.join(', ')}.`
  );
}
