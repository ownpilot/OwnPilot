/**
 * Identities of agents (souls). The tables of crews, agent messages and heartbeats, and the
 * columns heartbeat, relationships, boot_sequence and workspace_id, are from before claws did
 * this work. Nothing writes them any more; db/seeds/copy-heartbeats.ts reads the heartbeats once.
 */

export const SOULS_TABLES_SQL = `
-- =====================================================
-- AGENT SOULS & AUTONOMOUS CREWS
-- =====================================================

-- Agent Souls — persistent identity injected into prompts
CREATE TABLE IF NOT EXISTS agent_souls (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id TEXT NOT NULL,
  identity JSONB NOT NULL,
  purpose JSONB NOT NULL,
  autonomy JSONB NOT NULL,
  heartbeat JSONB NOT NULL,
  relationships JSONB DEFAULT '{}',
  evolution JSONB NOT NULL,
  boot_sequence JSONB DEFAULT '{}',
  provider JSONB DEFAULT NULL,
  skill_access JSONB DEFAULT NULL,
  workspace_id TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE(agent_id)
);

-- Soul Version History — snapshots for rollback
CREATE TABLE IF NOT EXISTS agent_soul_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  soul_id UUID NOT NULL REFERENCES agent_souls(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  snapshot JSONB NOT NULL,
  change_reason TEXT,
  changed_by VARCHAR(50),
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Skill Usage — track when agents use/learn from skills
CREATE TABLE IF NOT EXISTS skill_usage (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id TEXT NOT NULL,
  skill_id TEXT NOT NULL,
  skill_name TEXT NOT NULL,
  usage_type VARCHAR(20) NOT NULL CHECK(usage_type IN ('learned', 'referenced', 'executed', 'adapted')),
  content TEXT,
  metadata JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

-- Agent Messages — inter-agent communication
CREATE TABLE IF NOT EXISTS agent_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  from_agent_id TEXT,
  to_agent_id TEXT,
  type VARCHAR(30) NOT NULL,
  subject VARCHAR(200),
  content TEXT NOT NULL,
  attachments JSONB DEFAULT '[]',
  priority VARCHAR(10) DEFAULT 'normal',
  thread_id UUID,
  requires_response BOOLEAN DEFAULT false,
  deadline TIMESTAMPTZ,
  status VARCHAR(20) DEFAULT 'sent',
  crew_id TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  read_at TIMESTAMPTZ
);

-- Crews — groups of collaborating agents
CREATE TABLE IF NOT EXISTS agent_crews (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name VARCHAR(100) NOT NULL,
  description TEXT,
  template_id VARCHAR(50),
  coordination_pattern VARCHAR(20),
  status VARCHAR(20) DEFAULT 'active',
  workspace_id TEXT,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- Crew Membership — which agents belong to which crew
CREATE TABLE IF NOT EXISTS agent_crew_members (
  crew_id UUID NOT NULL REFERENCES agent_crews(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,
  role VARCHAR(50) DEFAULT 'member',
  joined_at TIMESTAMPTZ DEFAULT NOW(),
  PRIMARY KEY (crew_id, agent_id)
);

-- Crew shared memory + task queue (crew memory/task tools, crew routes).
-- Previously only in archive/019_claw_crew_enhancements.sql, so fresh
-- installs never had them.
CREATE TABLE IF NOT EXISTS crew_shared_memory (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  crew_id UUID NOT NULL REFERENCES agent_crews(id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,
  category VARCHAR(50) NOT NULL DEFAULT 'general',
  title VARCHAR(200) NOT NULL,
  content TEXT NOT NULL,
  metadata JSONB DEFAULT '{}',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS crew_task_queue (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  crew_id UUID NOT NULL REFERENCES agent_crews(id) ON DELETE CASCADE,
  created_by TEXT NOT NULL,
  claimed_by TEXT,
  task_name VARCHAR(200) NOT NULL,
  description TEXT NOT NULL,
  context TEXT,
  expected_output TEXT,
  priority VARCHAR(10) DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  status VARCHAR(20) DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'completed', 'failed')),
  result TEXT,
  deadline TIMESTAMPTZ,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  claimed_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ
);

-- Heartbeat Log — audit trail for every heartbeat cycle
CREATE TABLE IF NOT EXISTS heartbeat_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id TEXT NOT NULL,
  soul_version INTEGER,
  tasks_run JSONB DEFAULT '[]',
  tasks_skipped JSONB DEFAULT '[]',
  tasks_failed JSONB DEFAULT '[]',
  duration_ms INTEGER,
  token_usage JSONB DEFAULT '{"input":0,"output":0}',
  cost DECIMAL(10, 6) DEFAULT 0,
  tool_calls JSONB DEFAULT '[]',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

`;

export const SOULS_MIGRATIONS_SQL = `
--- AGENT_SOULS: Add provider column for storing primary/fallback provider config
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'agent_souls' AND column_name = 'provider') THEN
    ALTER TABLE agent_souls ADD COLUMN provider JSONB DEFAULT NULL;
  END IF;
END $$;

--- Create index for provider queries
CREATE INDEX IF NOT EXISTS idx_agent_souls_provider ON agent_souls USING GIN (provider);

--- AGENT_SOULS: Add skill_access column for storing agent skill permissions
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'agent_souls' AND column_name = 'skill_access') THEN
    ALTER TABLE agent_souls ADD COLUMN skill_access JSONB DEFAULT NULL;
  END IF;
END $$;

--- Create index for skill_access queries
CREATE INDEX IF NOT EXISTS idx_agent_souls_skill_access ON agent_souls USING GIN (skill_access);

--- HEARTBEAT_LOG: Add tool_calls column for per-cycle tool-call audit trail.
--- Operators use this to debug which tools a soul invoked during a heartbeat.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'heartbeat_log' AND column_name = 'tool_calls') THEN
    ALTER TABLE heartbeat_log ADD COLUMN tool_calls JSONB DEFAULT '[]';
  END IF;
END $$;
`;

export const SOULS_INDEXES_SQL = `
-- Agent soul indexes
CREATE INDEX IF NOT EXISTS idx_agent_souls_agent ON agent_souls(agent_id);
CREATE INDEX IF NOT EXISTS idx_soul_versions_soul ON agent_soul_versions(soul_id, version DESC);

-- Skill usage indexes
CREATE INDEX IF NOT EXISTS idx_skill_usage_agent ON skill_usage(agent_id);
CREATE INDEX IF NOT EXISTS idx_skill_usage_skill ON skill_usage(skill_id);
CREATE INDEX IF NOT EXISTS idx_skill_usage_type ON skill_usage(usage_type);
CREATE INDEX IF NOT EXISTS idx_skill_usage_created ON skill_usage(created_at);

-- Agent message indexes
CREATE INDEX IF NOT EXISTS idx_agent_messages_to ON agent_messages(to_agent_id, status);
CREATE INDEX IF NOT EXISTS idx_agent_messages_thread ON agent_messages(thread_id);
CREATE INDEX IF NOT EXISTS idx_agent_messages_crew ON agent_messages(crew_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_agent_messages_from ON agent_messages(from_agent_id, created_at DESC);

-- Heartbeat log indexes
CREATE INDEX IF NOT EXISTS idx_heartbeat_log_agent ON heartbeat_log(agent_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_heartbeat_log_cost ON heartbeat_log(agent_id, created_at) WHERE cost > 0;
CREATE INDEX IF NOT EXISTS idx_crew_memory_crew ON crew_shared_memory(crew_id, category, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_crew_tasks_crew ON crew_task_queue(crew_id, status, priority);
CREATE INDEX IF NOT EXISTS idx_crew_tasks_claimed ON crew_task_queue(claimed_by, status);
`;
