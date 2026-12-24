import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MODELS_MIGRATIONS_SQL } from './models.js';
import { MIGRATIONS_SQL } from './index.js';

const SQL_001 = readFileSync(
  fileURLToPath(new URL('../migrations/postgres/001_initial_schema.sql', import.meta.url)),
  'utf-8'
);

// Regression (F960): the provider billing columns lived only in
// archive/024_provider_billing.sql, which nothing runs. Fresh installs had no
// billing_type, so every custom_providers INSERT/UPDATE in ModelConfigsRepository
// (create custom provider, configure aggregator, toggle built-in) failed.
const BILLING_COLUMNS = [
  `custom_providers ADD COLUMN IF NOT EXISTS billing_type TEXT NOT NULL DEFAULT 'pay-per-use'`,
  'custom_providers ADD COLUMN IF NOT EXISTS subscription_cost_usd REAL',
  'custom_providers ADD COLUMN IF NOT EXISTS subscription_plan TEXT',
  'custom_providers ADD COLUMN IF NOT EXISTS billing_notes TEXT',
  `user_provider_configs ADD COLUMN IF NOT EXISTS billing_type TEXT NOT NULL DEFAULT 'pay-per-use'`,
  'user_provider_configs ADD COLUMN IF NOT EXISTS subscription_cost_usd REAL',
  'user_provider_configs ADD COLUMN IF NOT EXISTS subscription_plan TEXT',
];

describe('models schema: provider billing columns', () => {
  it.each(BILLING_COLUMNS)('boot migrations add "%s"', (stmt) => {
    expect(MODELS_MIGRATIONS_SQL).toContain(`ALTER TABLE ${stmt};`);
    expect(MIGRATIONS_SQL).toContain(`ALTER TABLE ${stmt};`);
  });

  it.each(BILLING_COLUMNS)('001_initial_schema.sql adds "%s"', (stmt) => {
    expect(SQL_001).toContain(`ALTER TABLE ${stmt};`);
  });

  it('does not replay the 024 data rewrite (would override user billing choices each boot)', () => {
    expect(MODELS_MIGRATIONS_SQL).not.toMatch(/UPDATE\s+(custom_providers|user_provider_configs)/);
  });
});
