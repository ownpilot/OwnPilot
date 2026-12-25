/**
 * Loads .env from the current folder. Import this first: the gateway modules
 * read process.env while they load.
 */

import { config } from 'dotenv';

config({ quiet: true });
