/** The names that the chat page stored when it loaded the providers. */
const KEY = 'ownpilot-provider-names';

/** The name of a provider. A local one has an id that says nothing to a person. */
export function providerName(id: string): string {
  try {
    const names = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, unknown>;
    const name = Object.hasOwn(names, id) ? names[id] : undefined;
    return typeof name === 'string' && name ? name : id;
  } catch {
    return id;
  }
}
