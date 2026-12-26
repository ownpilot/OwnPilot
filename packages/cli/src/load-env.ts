/**
 * Loads .env from the current folder. Import this first: the gateway modules
 * read process.env while they load.
 */

import { config } from 'dotenv';

config({ quiet: true });

// The same as in the gateway: no program from the current directory (Windows).
process.env.NoDefaultCurrentDirectoryInExePath = '1';
