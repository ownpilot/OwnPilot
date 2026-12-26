/**
 * Look a command up on the PATH without starting a process. `where` takes
 * about 0.4 s on Windows, and a synchronous call stops the whole gateway.
 */

import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';

/** The full path of an executable, or null. Takes a command name or an absolute path. */
export function findBinary(binary: string): string | null {
  const names = executableNames(binary);
  if (isAbsolute(binary)) return names.find(isExecutable) ?? null;
  if (/[\\/]/.test(binary)) return null;

  for (const entry of (process.env.PATH ?? '').split(delimiter)) {
    const dir = entry.replace(/^"|"$/g, '');
    // A relative entry would depend on the current directory.
    if (!isAbsolute(dir)) continue;
    const found = names.map((name) => join(dir, name)).find(isExecutable);
    if (found) return found;
  }
  return null;
}

/** Windows runs `claude.cmd` for `claude`; the extensions are in PATHEXT. */
function executableNames(binary: string): string[] {
  if (process.platform !== 'win32') return [binary];
  const extensions = (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const hasExtension = extensions.some((ext) => binary.toUpperCase().endsWith(ext.toUpperCase()));
  return hasExtension ? [binary] : extensions.map((ext) => binary + ext);
}

function isExecutable(path: string): boolean {
  try {
    if (!statSync(path).isFile()) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
