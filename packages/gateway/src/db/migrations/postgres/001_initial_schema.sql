-- OwnPilot PostgreSQL Schema
-- Squashed migration: single file for Docker first-time init.
-- Generated from TypeScript schema modules (source of truth).
-- Do not edit manually — regenerate via: tsx scripts/generate-squashed-migration.ts

-- =====================================================
-- TABLES
-- =====================================================

-- Enable pgvector extension for vector similarity search
CREATE EXTENSION IF NOT EXISTS vector;

-- =====================================================
-- CORE TABLES
-- =====================================================

-- Conversations table (chat history)
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  title TEXT,
  agent_id TEXT,
  agent_name TEXT,
  provider TEXT,
  model TEXT,
  system_prompt TEXT,
  message_count INTEGER NOT NULL DEFAULT 0,
  is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  metadata JSONB DEFAULT '{}'
);

-- Messages table (chat messages)
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK(role IN ('system', 'user', 'assistant', 'tool')),
  content TEXT NOT NULL,
  provider TEXT,
  model TEXT,
  tool_calls JSONB,
  tool_call_id TEXT,
  trace TEXT,
  is_error BOOLEAN NOT NULL DEFAULT FALSE,
  input_tokens INTEGER,
  output_tokens INTEGER,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Request logs table (for debugging)
CREATE TABLE IF NOT EXISTS request_logs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  conversation_id TEXT,
  type TEXT NOT NULL CHECK(type IN ('chat', 'completion', 'embedding', 'tool', 'agent', 'other')),
  provider TEXT,
  model TEXT,
  endpoint TEXT,
  method TEXT NOT NULL DEFAULT 'POST',
  request_body JSONB,
  response_body JSONB,
  status_code INTEGER,
  input_tokens INTEGER,
  output_tokens INTEGER,
  total_tokens INTEGER,
  duration_ms INTEGER,
  error TEXT,
  error_stack TEXT,
  ip_address TEXT,
  user_agent TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Channels table
CREATE TABLE IF NOT EXISTS channels (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'disconnected',
  config JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  connected_at TIMESTAMP,
  last_activity_at TIMESTAMP
);

-- Channel messages (inbox)
CREATE TABLE IF NOT EXISTS channel_messages (
  id TEXT PRIMARY KEY,
  channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE CASCADE,
  external_id TEXT,
  direction TEXT NOT NULL CHECK(direction IN ('inbound', 'outbound')),
  sender_id TEXT,
  sender_name TEXT,
  content TEXT NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'text',
  attachments JSONB,
  reply_to_id TEXT,
  metadata JSONB DEFAULT '{}',
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Cost tracking table
CREATE TABLE IF NOT EXISTS costs (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  conversation_id TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  input_cost REAL NOT NULL DEFAULT 0,
  output_cost REAL NOT NULL DEFAULT 0,
  total_cost REAL NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Agent configs table
CREATE TABLE IF NOT EXISTS agents (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  system_prompt TEXT,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  config JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Settings table (key-value store)
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Idempotency keys for API-level duplicate request handling.
-- Prevents re-execution of retried requests (mobile network, webhook redelivery).
-- TTL-based expiry keeps the table bounded.
CREATE TABLE IF NOT EXISTS idempotency_keys (
  key          TEXT        PRIMARY KEY,
  result       JSONB       NOT NULL,
  created_at   TIMESTAMP   NOT NULL DEFAULT NOW(),
  expires_at   TIMESTAMP   NOT NULL
);

-- Persistent job queue for at-least-once execution (pg-boss backed).
-- Workers use FOR UPDATE SKIP LOCKED to claim jobs without contention.
CREATE TABLE IF NOT EXISTS jobs (
  id              TEXT        PRIMARY KEY,
  name            TEXT        NOT NULL,
  queue           TEXT        NOT NULL DEFAULT 'default',
  priority        INTEGER     NOT NULL DEFAULT 0,
  payload         JSONB       NOT NULL DEFAULT '{}',
  result          JSONB,
  status          TEXT        NOT NULL DEFAULT 'available'
                   CHECK(status IN ('available', 'active', 'completed', 'failed', 'cancelled')),
  run_after       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  started_at      TIMESTAMPTZ,
  completed_at    TIMESTAMPTZ,
  attempts        INTEGER     NOT NULL DEFAULT 0,
  max_attempts    INTEGER     NOT NULL DEFAULT 3,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT jobs_attempts_check CHECK (attempts <= max_attempts)
);

-- Dead-letter queue: jobs that exceeded max_attempts go here for audit/inspection.
CREATE TABLE IF NOT EXISTS job_history (
  id              TEXT        PRIMARY KEY,
  job_id          TEXT        NOT NULL,
  job_name        TEXT        NOT NULL,
  queue           TEXT        NOT NULL,
  payload         JSONB       NOT NULL,
  result          JSONB,
  status          TEXT        NOT NULL,
  attempt         INTEGER     NOT NULL,
  max_attempts    INTEGER     NOT NULL,
  failed_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  error           TEXT
);

-- Provider metrics for telemetry-based routing (gap 24.4).
-- Tracks latency, error rates, token usage, cost per provider/model.
CREATE TABLE IF NOT EXISTS provider_metrics (
  id                  TEXT        PRIMARY KEY,
  provider_id         TEXT        NOT NULL,
  model_id            TEXT        NOT NULL,
  recorded_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  latency_ms          REAL        NOT NULL,
  error               BOOLEAN     NOT NULL DEFAULT FALSE,
  error_type          TEXT,
  prompt_tokens       INTEGER,
  completion_tokens   INTEGER,
  cost_usd            REAL,
  workflow_id         TEXT,
  agent_id            TEXT,
  user_id             TEXT
);

-- =====================================================
-- PERSONAL DATA TABLES
-- =====================================================

-- Bookmarks table
CREATE TABLE IF NOT EXISTS bookmarks (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  url TEXT NOT NULL,
  title TEXT NOT NULL,
  description TEXT,
  favicon TEXT,
  category TEXT,
  tags JSONB DEFAULT '[]',
  is_favorite BOOLEAN NOT NULL DEFAULT FALSE,
  visit_count INTEGER NOT NULL DEFAULT 0,
  last_visited_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Notes table
CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  content_type TEXT NOT NULL DEFAULT 'markdown',
  category TEXT,
  tags JSONB DEFAULT '[]',
  is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
  is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  color TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Tasks table
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  title TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'in_progress', 'completed', 'cancelled')),
  priority TEXT NOT NULL DEFAULT 'normal' CHECK(priority IN ('low', 'normal', 'high', 'urgent')),
  due_date TIMESTAMP,
  due_time TEXT,
  reminder_at TIMESTAMP,
  category TEXT,
  tags JSONB DEFAULT '[]',
  parent_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
  project_id TEXT,
  recurrence TEXT,
  completed_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Calendar events table
CREATE TABLE IF NOT EXISTS calendar_events (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  title TEXT NOT NULL,
  description TEXT,
  location TEXT,
  start_time TIMESTAMP NOT NULL,
  end_time TIMESTAMP,
  all_day BOOLEAN NOT NULL DEFAULT FALSE,
  timezone TEXT DEFAULT 'UTC',
  recurrence TEXT,
  reminder_minutes INTEGER,
  category TEXT,
  tags JSONB DEFAULT '[]',
  color TEXT,
  external_id TEXT,
  external_source TEXT,
  attendees JSONB DEFAULT '[]',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Contacts table
CREATE TABLE IF NOT EXISTS contacts (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  nickname TEXT,
  email TEXT,
  phone TEXT,
  company TEXT,
  job_title TEXT,
  avatar TEXT,
  birthday TEXT,
  address TEXT,
  notes TEXT,
  relationship TEXT,
  tags JSONB DEFAULT '[]',
  is_favorite BOOLEAN NOT NULL DEFAULT FALSE,
  external_id TEXT,
  external_source TEXT,
  social_links JSONB DEFAULT '{}',
  custom_fields JSONB DEFAULT '{}',
  last_contacted_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Projects table (for grouping tasks)
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  description TEXT,
  color TEXT,
  icon TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'completed', 'archived')),
  due_date TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Reminders table (standalone reminders)
CREATE TABLE IF NOT EXISTS reminders (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  title TEXT NOT NULL,
  description TEXT,
  remind_at TIMESTAMP NOT NULL,
  recurrence TEXT,
  is_completed BOOLEAN NOT NULL DEFAULT FALSE,
  related_type TEXT,
  related_id TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Quick captures (inbox for quick thoughts/ideas)
CREATE TABLE IF NOT EXISTS captures (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  content TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'thought' CHECK(type IN ('idea', 'thought', 'todo', 'link', 'quote', 'snippet', 'question', 'other')),
  tags JSONB DEFAULT '[]',
  source TEXT,
  url TEXT,
  processed BOOLEAN NOT NULL DEFAULT FALSE,
  processed_as_type TEXT CHECK(processed_as_type IN ('note', 'task', 'bookmark', 'discarded') OR processed_as_type IS NULL),
  processed_as_id TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMP
);

-- =====================================================
-- PRODUCTIVITY PLUGIN TABLES
-- =====================================================

-- Pomodoro sessions
CREATE TABLE IF NOT EXISTS pomodoro_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  type TEXT NOT NULL CHECK(type IN ('work', 'short_break', 'long_break')),
  status TEXT NOT NULL DEFAULT 'running' CHECK(status IN ('running', 'completed', 'interrupted')),
  task_description TEXT,
  duration_minutes INTEGER NOT NULL,
  started_at TIMESTAMP NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMP,
  interrupted_at TIMESTAMP,
  interruption_reason TEXT
);

-- Pomodoro settings (per user)
CREATE TABLE IF NOT EXISTS pomodoro_settings (
  user_id TEXT PRIMARY KEY DEFAULT 'default',
  work_duration INTEGER NOT NULL DEFAULT 25,
  short_break_duration INTEGER NOT NULL DEFAULT 5,
  long_break_duration INTEGER NOT NULL DEFAULT 15,
  sessions_before_long_break INTEGER NOT NULL DEFAULT 4,
  auto_start_breaks BOOLEAN NOT NULL DEFAULT FALSE,
  auto_start_work BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Pomodoro daily stats (for streak tracking)
CREATE TABLE IF NOT EXISTS pomodoro_daily_stats (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  date TEXT NOT NULL,
  completed_sessions INTEGER NOT NULL DEFAULT 0,
  total_work_minutes INTEGER NOT NULL DEFAULT 0,
  total_break_minutes INTEGER NOT NULL DEFAULT 0,
  interruptions INTEGER NOT NULL DEFAULT 0,
  UNIQUE(user_id, date)
);

-- Habits
CREATE TABLE IF NOT EXISTS habits (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  description TEXT,
  frequency TEXT NOT NULL DEFAULT 'daily' CHECK(frequency IN ('daily', 'weekly', 'weekdays', 'custom')),
  target_days JSONB DEFAULT '[]',
  target_count INTEGER NOT NULL DEFAULT 1,
  unit TEXT,
  category TEXT,
  color TEXT,
  icon TEXT,
  reminder_time TEXT,
  is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  streak_current INTEGER NOT NULL DEFAULT 0,
  streak_longest INTEGER NOT NULL DEFAULT 0,
  total_completions INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Habit logs (daily completions)
CREATE TABLE IF NOT EXISTS habit_logs (
  id TEXT PRIMARY KEY,
  habit_id TEXT NOT NULL REFERENCES habits(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL DEFAULT 'default',
  date TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 1,
  notes TEXT,
  logged_at TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(habit_id, date)
);

-- =====================================================
-- AUTONOMOUS AI TABLES
-- =====================================================

-- Memories table (persistent memory for AI assistant)
CREATE TABLE IF NOT EXISTS memories (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  type TEXT NOT NULL CHECK(type IN ('fact', 'preference', 'conversation', 'event', 'skill')),
  content TEXT NOT NULL,
  content_hash TEXT,
  embedding vector(1536),
  embedding_model_id TEXT,
  source TEXT,
  source_id TEXT,
  importance REAL NOT NULL DEFAULT 0.5 CHECK(importance >= 0 AND importance <= 1),
  tags JSONB DEFAULT '[]',
  accessed_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  accessed_at TIMESTAMP,
  metadata JSONB DEFAULT '{}'
);

-- Goals table (long-term objectives)
CREATE TABLE IF NOT EXISTS goals (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  title TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'paused', 'completed', 'abandoned')),
  priority INTEGER NOT NULL DEFAULT 5 CHECK(priority >= 1 AND priority <= 10),
  parent_id TEXT REFERENCES goals(id) ON DELETE SET NULL,
  due_date TIMESTAMP,
  progress REAL NOT NULL DEFAULT 0 CHECK(progress >= 0 AND progress <= 100),
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMP,
  metadata JSONB DEFAULT '{}'
);

-- Goal steps table (actionable steps for goals)
CREATE TABLE IF NOT EXISTS goal_steps (
  id TEXT PRIMARY KEY,
  goal_id TEXT NOT NULL REFERENCES goals(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'in_progress', 'completed', 'blocked', 'skipped')),
  order_num INTEGER NOT NULL,
  dependencies JSONB DEFAULT '[]',
  result TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMP
);

-- Triggers table (proactive automation)
CREATE TABLE IF NOT EXISTS triggers (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  description TEXT,
  type TEXT NOT NULL CHECK(type IN ('schedule', 'event', 'condition', 'webhook')),
  config JSONB NOT NULL DEFAULT '{}',
  action JSONB NOT NULL DEFAULT '{}',
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  priority INTEGER NOT NULL DEFAULT 5 CHECK(priority >= 1 AND priority <= 10),
  last_fired TIMESTAMP,
  next_fire TIMESTAMP,
  fire_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Trigger history (execution log)
CREATE TABLE IF NOT EXISTS trigger_history (
  id TEXT PRIMARY KEY,
  trigger_id TEXT,
  trigger_name TEXT,
  fired_at TIMESTAMP NOT NULL DEFAULT NOW(),
  status TEXT NOT NULL CHECK(status IN ('success', 'failure', 'skipped')),
  result TEXT,
  error TEXT,
  duration_ms INTEGER
);

-- Plans table (autonomous plan execution)
CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  description TEXT,
  goal TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'running', 'paused', 'completed', 'failed', 'cancelled')),
  current_step INTEGER NOT NULL DEFAULT 0,
  total_steps INTEGER NOT NULL DEFAULT 0,
  progress REAL NOT NULL DEFAULT 0 CHECK(progress >= 0 AND progress <= 100),
  priority INTEGER NOT NULL DEFAULT 5 CHECK(priority >= 1 AND priority <= 10),
  source TEXT,
  source_id TEXT,
  trigger_id TEXT REFERENCES triggers(id) ON DELETE SET NULL,
  goal_id TEXT REFERENCES goals(id) ON DELETE SET NULL,
  autonomy_level INTEGER NOT NULL DEFAULT 1 CHECK(autonomy_level >= 0 AND autonomy_level <= 4),
  max_retries INTEGER NOT NULL DEFAULT 3,
  retry_count INTEGER NOT NULL DEFAULT 0,
  timeout_ms INTEGER,
  checkpoint TEXT,
  error TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  started_at TIMESTAMP,
  completed_at TIMESTAMP,
  metadata JSONB DEFAULT '{}'
);

-- Plan steps table (individual steps in a plan)
CREATE TABLE IF NOT EXISTS plan_steps (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  order_num INTEGER NOT NULL,
  type TEXT NOT NULL CHECK(type IN ('tool_call', 'llm_decision', 'user_input', 'condition', 'parallel', 'loop', 'sub_plan')),
  name TEXT NOT NULL,
  description TEXT,
  config JSONB NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'running', 'completed', 'failed', 'skipped', 'blocked', 'waiting')),
  dependencies JSONB DEFAULT '[]',
  result TEXT,
  error TEXT,
  retry_count INTEGER NOT NULL DEFAULT 0,
  max_retries INTEGER NOT NULL DEFAULT 3,
  timeout_ms INTEGER,
  started_at TIMESTAMP,
  completed_at TIMESTAMP,
  duration_ms INTEGER,
  on_success TEXT,
  on_failure TEXT,
  metadata JSONB DEFAULT '{}'
);

-- Plan execution history
CREATE TABLE IF NOT EXISTS plan_history (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL REFERENCES plans(id) ON DELETE CASCADE,
  step_id TEXT REFERENCES plan_steps(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL CHECK(event_type IN ('started', 'step_started', 'step_completed', 'step_failed', 'paused', 'resumed', 'completed', 'failed', 'cancelled', 'checkpoint')),
  details JSONB DEFAULT '{}',
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- =====================================================
-- HEARTBEATS TABLE (NL-to-cron periodic tasks)
-- =====================================================

CREATE TABLE IF NOT EXISTS heartbeats (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  schedule_text TEXT NOT NULL,
  cron TEXT NOT NULL,
  task_description TEXT NOT NULL,
  trigger_id TEXT REFERENCES triggers(id) ON DELETE SET NULL,
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  tags JSONB DEFAULT '[]',
  metadata JSONB DEFAULT '{}',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- =====================================================
-- EMBEDDING CACHE TABLE
-- =====================================================

CREATE TABLE IF NOT EXISTS embedding_cache (
  id TEXT PRIMARY KEY,
  content_hash TEXT NOT NULL,
  model_name TEXT NOT NULL DEFAULT 'text-embedding-3-small',
  embedding vector(1536) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  last_used_at TIMESTAMP NOT NULL DEFAULT NOW(),
  use_count INTEGER NOT NULL DEFAULT 1,
  UNIQUE(content_hash, model_name)
);

-- =====================================================
-- USER WORKSPACE ISOLATION TABLES
-- =====================================================

-- User workspaces (isolated environments per user)
CREATE TABLE IF NOT EXISTS user_workspaces (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'suspended', 'deleted')),
  storage_path TEXT NOT NULL,
  container_config JSONB NOT NULL DEFAULT '{}',
  container_id TEXT,
  container_status TEXT NOT NULL DEFAULT 'stopped' CHECK(container_status IN ('stopped', 'starting', 'running', 'stopping', 'error')),
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  last_activity_at TIMESTAMP
);

-- User containers (active Docker containers)
CREATE TABLE IF NOT EXISTS user_containers (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES user_workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  container_id TEXT NOT NULL UNIQUE,
  image TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'starting' CHECK(status IN ('stopped', 'starting', 'running', 'stopping', 'error')),
  memory_mb INTEGER NOT NULL DEFAULT 512,
  cpu_cores REAL NOT NULL DEFAULT 0.5,
  network_policy TEXT NOT NULL DEFAULT 'none',
  started_at TIMESTAMP NOT NULL DEFAULT NOW(),
  last_activity_at TIMESTAMP,
  stopped_at TIMESTAMP,
  memory_peak_mb INTEGER DEFAULT 0,
  cpu_time_ms INTEGER DEFAULT 0,
  network_bytes_in INTEGER DEFAULT 0,
  network_bytes_out INTEGER DEFAULT 0
);

-- Code executions history
CREATE TABLE IF NOT EXISTS code_executions (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES user_workspaces(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL,
  container_id TEXT,
  language TEXT NOT NULL CHECK(language IN ('python', 'javascript', 'shell')),
  code_hash TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'running', 'completed', 'failed', 'timeout', 'cancelled')),
  stdout TEXT,
  stderr TEXT,
  exit_code INTEGER,
  error TEXT,
  execution_time_ms INTEGER,
  memory_used_mb INTEGER,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  started_at TIMESTAMP,
  completed_at TIMESTAMP
);

-- Workspace audit log
CREATE TABLE IF NOT EXISTS workspace_audit (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  workspace_id TEXT,
  action TEXT NOT NULL CHECK(action IN ('create', 'read', 'write', 'delete', 'execute', 'start', 'stop')),
  resource_type TEXT NOT NULL CHECK(resource_type IN ('workspace', 'file', 'container', 'execution')),
  resource TEXT,
  success BOOLEAN NOT NULL DEFAULT TRUE,
  error TEXT,
  ip_address TEXT,
  user_agent TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- =====================================================
-- EXECUTION PERMISSIONS (granular code execution security)
-- =====================================================

CREATE TABLE IF NOT EXISTS execution_permissions (
  user_id TEXT PRIMARY KEY,
  enabled BOOLEAN NOT NULL DEFAULT FALSE,
  mode TEXT NOT NULL DEFAULT 'local' CHECK(mode IN ('local','docker','auto')),
  execute_javascript TEXT NOT NULL DEFAULT 'blocked' CHECK(execute_javascript IN ('blocked','prompt','allowed')),
  execute_python TEXT NOT NULL DEFAULT 'blocked' CHECK(execute_python IN ('blocked','prompt','allowed')),
  execute_shell TEXT NOT NULL DEFAULT 'blocked' CHECK(execute_shell IN ('blocked','prompt','allowed')),
  compile_code TEXT NOT NULL DEFAULT 'blocked' CHECK(compile_code IN ('blocked','prompt','allowed')),
  package_manager TEXT NOT NULL DEFAULT 'blocked' CHECK(package_manager IN ('blocked','prompt','allowed')),
  updated_at TIMESTAMP DEFAULT NOW()
);

-- =====================================================
-- AI MODELS MANAGEMENT TABLES
-- =====================================================

-- User model configurations (overrides for models.dev data)
CREATE TABLE IF NOT EXISTS user_model_configs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  display_name TEXT,
  capabilities JSONB NOT NULL DEFAULT '[]',
  pricing_input REAL,
  pricing_output REAL,
  context_window INTEGER,
  max_output INTEGER,
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  is_custom BOOLEAN NOT NULL DEFAULT FALSE,
  config JSONB DEFAULT '{}',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, provider_id, model_id)
);

-- Custom providers (aggregators like fal.ai, together.ai, etc.)
CREATE TABLE IF NOT EXISTS custom_providers (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  provider_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  api_base_url TEXT,
  api_key_setting TEXT,
  provider_type TEXT NOT NULL DEFAULT 'openai_compatible' CHECK(provider_type IN ('openai_compatible', 'custom')),
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  config JSONB DEFAULT '{}',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, provider_id)
);

-- User provider configs (overrides for built-in providers - survives models.dev sync)
CREATE TABLE IF NOT EXISTS user_provider_configs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  provider_id TEXT NOT NULL,
  base_url TEXT,
  provider_type TEXT,
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  api_key_env TEXT,
  notes TEXT,
  config JSONB DEFAULT '{}',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, provider_id)
);

-- Custom Data table (for AI-created dynamic tools)
CREATE TABLE IF NOT EXISTS custom_data (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  key TEXT NOT NULL,
  value JSONB NOT NULL,
  metadata JSONB DEFAULT '{}',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, key)
);

-- Custom Tools table (LLM-defined tools)
CREATE TABLE IF NOT EXISTS custom_tools (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  parameters JSONB NOT NULL DEFAULT '{}',
  code TEXT NOT NULL,
  category TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'disabled', 'pending_approval', 'rejected')),
  permissions JSONB NOT NULL DEFAULT '[]',
  requires_approval BOOLEAN NOT NULL DEFAULT FALSE,
  created_by TEXT NOT NULL DEFAULT 'user' CHECK(created_by IN ('user', 'llm')),
  version INTEGER NOT NULL DEFAULT 1,
  metadata JSONB DEFAULT '{}',
  usage_count INTEGER NOT NULL DEFAULT 0,
  last_used_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, name)
);

-- =====================================================
-- CUSTOM DATA TABLES (AI-managed dynamic schemas)
-- =====================================================

-- Custom table schemas (metadata about AI-created tables)
CREATE TABLE IF NOT EXISTS custom_table_schemas (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  description TEXT,
  columns JSONB NOT NULL DEFAULT '[]',
  owner_plugin_id TEXT,
  is_protected BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Custom data records (data stored in AI-created tables)
CREATE TABLE IF NOT EXISTS custom_data_records (
  id TEXT PRIMARY KEY,
  table_id TEXT NOT NULL REFERENCES custom_table_schemas(id) ON DELETE CASCADE,
  data JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- =====================================================
-- OAUTH INTEGRATIONS
-- =====================================================

-- OAuth integrations (Gmail, Google Calendar, Google Drive, etc.)
CREATE TABLE IF NOT EXISTS oauth_integrations (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  provider TEXT NOT NULL,
  service TEXT NOT NULL,
  access_token_encrypted TEXT NOT NULL,
  refresh_token_encrypted TEXT,
  token_iv TEXT NOT NULL,
  expires_at TIMESTAMP,
  scopes JSONB NOT NULL DEFAULT '[]',
  email TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'expired', 'revoked', 'error')),
  last_sync_at TIMESTAMP,
  error_message TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, provider, service)
);

-- =============================================================================
-- Config Center tables (replaces api_services)
-- =============================================================================
CREATE TABLE IF NOT EXISTS config_services (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general',
  description TEXT,
  docs_url TEXT,
  config_schema JSONB NOT NULL DEFAULT '[]',
  multi_entry BOOLEAN NOT NULL DEFAULT FALSE,
  required_by JSONB DEFAULT '[]',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_config_services_name ON config_services(name);
CREATE INDEX IF NOT EXISTS idx_config_services_category ON config_services(category);
CREATE INDEX IF NOT EXISTS idx_config_services_active ON config_services(is_active);

CREATE TABLE IF NOT EXISTS config_entries (
  id TEXT PRIMARY KEY,
  service_name TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT 'Default',
  data JSONB NOT NULL DEFAULT '{}',
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_config_entries_service ON config_entries(service_name);
CREATE INDEX IF NOT EXISTS idx_config_entries_active ON config_entries(is_active);
CREATE UNIQUE INDEX IF NOT EXISTS idx_config_entries_default
  ON config_entries(service_name) WHERE is_default = TRUE;

-- =====================================================
-- PLUGIN STATE PERSISTENCE
-- =====================================================
CREATE TABLE IF NOT EXISTS plugins (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT '1.0.0',
  status TEXT NOT NULL DEFAULT 'enabled'
    CHECK(status IN ('enabled', 'disabled', 'error')),
  settings JSONB NOT NULL DEFAULT '{}',
  granted_permissions JSONB NOT NULL DEFAULT '[]',
  error_message TEXT,
  installed_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- =====================================================
-- LOCAL AI PROVIDERS
-- =====================================================

CREATE TABLE IF NOT EXISTS local_providers (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  provider_type TEXT NOT NULL CHECK(provider_type IN ('lmstudio', 'ollama', 'localai', 'vllm', 'custom')),
  base_url TEXT NOT NULL,
  api_key TEXT,
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  is_default BOOLEAN NOT NULL DEFAULT FALSE,
  discovery_endpoint TEXT,
  last_discovered_at TIMESTAMP,
  metadata JSONB DEFAULT '{}',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS local_models (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  local_provider_id TEXT NOT NULL REFERENCES local_providers(id) ON DELETE CASCADE,
  model_id TEXT NOT NULL,
  display_name TEXT NOT NULL,
  capabilities JSONB NOT NULL DEFAULT '["chat", "streaming"]',
  context_window INTEGER DEFAULT 32768,
  max_output INTEGER DEFAULT 4096,
  is_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  metadata JSONB DEFAULT '{}',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, local_provider_id, model_id)
);

-- Workflows (visual DAG tool pipelines)
CREATE TABLE IF NOT EXISTS workflows (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  description TEXT,
  nodes JSONB NOT NULL DEFAULT '[]',
  edges JSONB NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'inactive' CHECK(status IN ('active', 'inactive')),
  variables JSONB NOT NULL DEFAULT '{}',
  input_schema JSONB NOT NULL DEFAULT '[]',
  last_run TIMESTAMP,
  run_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Workflow version snapshots (auto-created on save)
CREATE TABLE IF NOT EXISTS workflow_versions (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL REFERENCES workflows(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  nodes JSONB NOT NULL DEFAULT '[]',
  edges JSONB NOT NULL DEFAULT '[]',
  variables JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(workflow_id, version)
);

-- Workflow execution logs (per-run history)
CREATE TABLE IF NOT EXISTS workflow_logs (
  id TEXT PRIMARY KEY,
  workflow_id TEXT REFERENCES workflows(id) ON DELETE SET NULL,
  workflow_name TEXT,
  status TEXT NOT NULL CHECK(status IN ('running', 'completed', 'failed', 'cancelled', 'awaiting_approval')),
  node_results JSONB NOT NULL DEFAULT '{}',
  error TEXT,
  duration_ms INTEGER,
  started_at TIMESTAMP NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMP,
  run_options JSONB
);

-- Values workflows keep between runs (Data Store node)
CREATE TABLE IF NOT EXISTS workflow_data_store (
  namespace TEXT NOT NULL,
  key TEXT NOT NULL,
  value JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (namespace, key)
);

-- Workflow approval gates (pause/resume for human approval)
CREATE TABLE IF NOT EXISTS workflow_approvals (
  id TEXT PRIMARY KEY,
  workflow_log_id TEXT NOT NULL,
  workflow_id TEXT NOT NULL,
  node_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'approved', 'rejected')),
  context JSONB NOT NULL DEFAULT '{}',
  message TEXT,
  decided_at TIMESTAMP,
  expires_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Autonomy Engine pulse log
CREATE TABLE IF NOT EXISTS autonomy_log (
  id            TEXT PRIMARY KEY,
  user_id       TEXT NOT NULL,
  pulsed_at     TIMESTAMP NOT NULL DEFAULT NOW(),
  duration_ms   INTEGER,
  signals_found INTEGER NOT NULL DEFAULT 0,
  llm_called    BOOLEAN NOT NULL DEFAULT FALSE,
  actions_count INTEGER NOT NULL DEFAULT 0,
  actions       JSONB NOT NULL DEFAULT '[]',
  report_msg    TEXT,
  error         TEXT,
  manual        BOOLEAN NOT NULL DEFAULT FALSE,
  signal_ids    JSONB NOT NULL DEFAULT '[]',
  urgency_score REAL NOT NULL DEFAULT 0
);

-- MCP Servers (external MCP server connections)
CREATE TABLE IF NOT EXISTS mcp_servers (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  display_name TEXT NOT NULL,
  transport TEXT NOT NULL DEFAULT 'stdio'
    CHECK(transport IN ('stdio', 'sse', 'streamable-http')),
  command TEXT,
  args JSONB DEFAULT '[]',
  env JSONB DEFAULT '{}',
  url TEXT,
  headers JSONB DEFAULT '{}',
  enabled BOOLEAN NOT NULL DEFAULT TRUE,
  auto_connect BOOLEAN NOT NULL DEFAULT TRUE,
  status TEXT NOT NULL DEFAULT 'disconnected'
    CHECK(status IN ('connected', 'disconnected', 'error', 'connecting')),
  error_message TEXT,
  tool_count INTEGER NOT NULL DEFAULT 0,
  metadata JSONB DEFAULT '{}',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, name)
);

-- =====================================================
-- CODING AGENT TABLES
-- =====================================================

-- Coding agent results (persisted task outcomes)
CREATE TABLE IF NOT EXISTS coding_agent_results (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  session_id TEXT,
  provider TEXT NOT NULL,
  prompt TEXT NOT NULL,
  cwd TEXT,
  model TEXT,
  success BOOLEAN NOT NULL DEFAULT FALSE,
  output TEXT NOT NULL DEFAULT '',
  exit_code INTEGER,
  error TEXT,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL,
  mode TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- CLI providers (user-registered CLI tools as coding agent providers)
CREATE TABLE IF NOT EXISTS cli_providers (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  display_name TEXT NOT NULL,
  description TEXT,
  binary_path TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general',
  icon TEXT,
  color TEXT,
  auth_method TEXT NOT NULL DEFAULT 'none'
    CHECK(auth_method IN ('none', 'config_center', 'env_var')),
  config_service_name TEXT,
  api_key_env_var TEXT,
  default_args JSONB NOT NULL DEFAULT '[]',
  prompt_template TEXT,
  output_format TEXT DEFAULT 'text'
    CHECK(output_format IN ('text', 'json', 'stream-json')),
  default_timeout_ms INTEGER NOT NULL DEFAULT 300000,
  max_timeout_ms INTEGER NOT NULL DEFAULT 1800000,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, name)
);

-- CLI tool policies (per-user, per-tool execution policies)
CREATE TABLE IF NOT EXISTS cli_tool_policies (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  tool_name TEXT NOT NULL,
  policy TEXT NOT NULL DEFAULT 'prompt'
    CHECK(policy IN ('allowed', 'prompt', 'blocked')),
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, tool_name)
);

-- Coding agent per-provider permission profiles
CREATE TABLE IF NOT EXISTS coding_agent_permissions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  provider_ref TEXT NOT NULL,
  io_format TEXT NOT NULL DEFAULT 'text'
    CHECK(io_format IN ('text', 'json', 'stream-json')),
  fs_access TEXT NOT NULL DEFAULT 'read-write'
    CHECK(fs_access IN ('none', 'read-only', 'read-write', 'full')),
  allowed_dirs JSONB NOT NULL DEFAULT '[]',
  network_access BOOLEAN NOT NULL DEFAULT TRUE,
  shell_access BOOLEAN NOT NULL DEFAULT TRUE,
  git_access BOOLEAN NOT NULL DEFAULT TRUE,
  autonomy TEXT NOT NULL DEFAULT 'semi-auto'
    CHECK(autonomy IN ('supervised', 'semi-auto', 'full-auto')),
  max_file_changes INTEGER NOT NULL DEFAULT 50,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, provider_ref)
);

-- Coding agent skill attachments (skills/instructions per provider)
CREATE TABLE IF NOT EXISTS coding_agent_skill_attachments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  provider_ref TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'extension'
    CHECK(type IN ('extension', 'inline')),
  extension_id TEXT,
  label TEXT,
  instructions TEXT,
  priority INTEGER NOT NULL DEFAULT 0,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- Coding agent subscription/budget tracking
CREATE TABLE IF NOT EXISTS coding_agent_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  provider_ref TEXT NOT NULL,
  tier TEXT,
  monthly_budget_usd REAL NOT NULL DEFAULT 0,
  current_spend_usd REAL NOT NULL DEFAULT 0,
  max_concurrent_sessions INTEGER NOT NULL DEFAULT 3,
  reset_at TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, provider_ref)
);

-- Orchestration runs: multi-step CLI tool orchestration
CREATE TABLE IF NOT EXISTS orchestration_runs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  goal TEXT NOT NULL,
  provider TEXT NOT NULL,
  cwd TEXT NOT NULL,
  model TEXT,
  status TEXT NOT NULL DEFAULT 'planning' CHECK(status IN ('planning', 'running', 'waiting_user', 'paused', 'completed', 'failed', 'cancelled')),
  steps JSONB NOT NULL DEFAULT '[]',
  current_step INTEGER NOT NULL DEFAULT 0,
  max_steps INTEGER NOT NULL DEFAULT 10,
  auto_mode BOOLEAN NOT NULL DEFAULT FALSE,
  enable_analysis BOOLEAN NOT NULL DEFAULT TRUE,
  skill_ids JSONB NOT NULL DEFAULT '[]',
  permissions JSONB,
  total_duration_ms INTEGER,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMP
);

-- ARTIFACTS: AI-generated interactive content with data bindings
CREATE TABLE IF NOT EXISTS artifacts (
  id TEXT PRIMARY KEY,
  conversation_id TEXT,
  user_id TEXT NOT NULL DEFAULT 'default',
  type VARCHAR(20) NOT NULL CHECK (type IN ('html', 'svg', 'markdown', 'form', 'chart', 'react')),
  title VARCHAR(200) NOT NULL,
  content TEXT NOT NULL,
  data_bindings JSONB NOT NULL DEFAULT '[]',
  pinned BOOLEAN NOT NULL DEFAULT false,
  dashboard_position INTEGER,
  dashboard_size VARCHAR(10) NOT NULL DEFAULT 'medium' CHECK (dashboard_size IN ('small', 'medium', 'large', 'full')),
  version INTEGER NOT NULL DEFAULT 1,
  tags TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ARTIFACT_VERSIONS: Version history for artifact content
CREATE TABLE IF NOT EXISTS artifact_versions (
  id TEXT PRIMARY KEY,
  artifact_id TEXT NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  content TEXT NOT NULL,
  data_bindings JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- CANVAS_ELEMENTS: Live Canvas — agent-driven spatial visual workspace
CREATE TABLE IF NOT EXISTS canvas_elements (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  canvas_id TEXT NOT NULL DEFAULT 'main',
  type TEXT NOT NULL,
  content TEXT NOT NULL DEFAULT '',
  x DOUBLE PRECISION NOT NULL DEFAULT 0,
  y DOUBLE PRECISION NOT NULL DEFAULT 0,
  w DOUBLE PRECISION NOT NULL DEFAULT 200,
  h DOUBLE PRECISION NOT NULL DEFAULT 120,
  z INTEGER NOT NULL DEFAULT 0,
  style TEXT,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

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

-- =====================================================
-- CHANNEL IDENTITY & AUTH TABLES
-- =====================================================

-- Channel users: maps platform identities to OwnPilot user IDs
CREATE TABLE IF NOT EXISTS channel_users (
  id TEXT PRIMARY KEY,
  ownpilot_user_id TEXT NOT NULL DEFAULT 'default',
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  platform_username TEXT,
  display_name TEXT,
  avatar_url TEXT,
  is_verified BOOLEAN NOT NULL DEFAULT FALSE,
  verified_at TIMESTAMP,
  verification_method TEXT,
  is_blocked BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'active',
  metadata JSONB DEFAULT '{}',
  first_seen_at TIMESTAMP NOT NULL DEFAULT NOW(),
  last_seen_at TIMESTAMP NOT NULL DEFAULT NOW(),
  UNIQUE(platform, platform_user_id)
);

-- Channel sessions: per-channel conversation state
CREATE TABLE IF NOT EXISTS channel_sessions (
  id TEXT PRIMARY KEY,
  channel_user_id TEXT NOT NULL REFERENCES channel_users(id) ON DELETE CASCADE,
  channel_plugin_id TEXT NOT NULL,
  platform_chat_id TEXT NOT NULL,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  context JSONB DEFAULT '{}',
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  last_message_at TIMESTAMP,
  UNIQUE(channel_user_id, channel_plugin_id, platform_chat_id)
);

-- Channel verification tokens (PIN/token auth flow)
CREATE TABLE IF NOT EXISTS channel_verification_tokens (
  id TEXT PRIMARY KEY,
  ownpilot_user_id TEXT NOT NULL DEFAULT 'default',
  token TEXT NOT NULL UNIQUE,
  platform TEXT,
  expires_at TIMESTAMP NOT NULL,
  is_used BOOLEAN NOT NULL DEFAULT FALSE,
  used_by_channel_user_id TEXT REFERENCES channel_users(id),
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  used_at TIMESTAMP
);

-- Pending one-time codes for approving unknown direct-message senders
CREATE TABLE IF NOT EXISTS dm_pairing_requests (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  platform_user_id TEXT NOT NULL,
  code TEXT NOT NULL,
  expires_at TIMESTAMP NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW(),
  used_at TIMESTAMP,
  UNIQUE(platform, platform_user_id, code)
);

-- Temporary stored channel attachments for later processing
CREATE TABLE IF NOT EXISTS channel_assets (
  id TEXT PRIMARY KEY,
  channel_message_id TEXT NOT NULL,
  channel_plugin_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  platform_chat_id TEXT NOT NULL,
  conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
  type TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  filename TEXT,
  size BIGINT,
  storage_path TEXT,
  sha256 TEXT,
  metadata JSONB NOT NULL DEFAULT '{}',
  expires_at TIMESTAMP NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT NOW()
);

-- =====================================================
-- CLAW TABLES (unified autonomous agent runtime)
-- =====================================================

-- Claw configurations
CREATE TABLE IF NOT EXISTS claws (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  mission TEXT NOT NULL,
  -- Valid modes: 'continuous' | 'interval' | 'event' | 'single-shot'.
  -- Earlier revisions defaulted to 'cyclic' which is not a valid ClawMode;
  -- migration 023_claw_fixes.sql repairs the default and any legacy rows.
  mode TEXT NOT NULL DEFAULT 'continuous',
  allowed_tools JSONB DEFAULT '[]',
  limits JSONB NOT NULL DEFAULT '{}',
  interval_ms INTEGER,
  event_filters JSONB DEFAULT '[]',
  auto_start BOOLEAN NOT NULL DEFAULT FALSE,
  stop_condition TEXT,
  provider TEXT,
  model TEXT,
  workspace_id TEXT,
  soul_id TEXT,
  parent_claw_id TEXT REFERENCES claws(id) ON DELETE SET NULL,
  depth INTEGER NOT NULL DEFAULT 0,
  sandbox TEXT NOT NULL DEFAULT 'auto',
  coding_agent_provider TEXT,
  skills JSONB DEFAULT '[]',
  preset TEXT,
  mission_contract JSONB DEFAULT '{}',
  autonomy_policy JSONB DEFAULT '{}',
  learn_skills BOOLEAN NOT NULL DEFAULT TRUE,
  created_by TEXT NOT NULL DEFAULT 'user',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Claw runtime sessions (1:1 with active claw)
CREATE TABLE IF NOT EXISTS claw_sessions (
  claw_id TEXT PRIMARY KEY REFERENCES claws(id) ON DELETE CASCADE,
  state TEXT NOT NULL DEFAULT 'starting',
  cycles_completed INTEGER NOT NULL DEFAULT 0,
  total_tool_calls INTEGER NOT NULL DEFAULT 0,
  total_cost_usd NUMERIC(10,6) NOT NULL DEFAULT 0,
  last_cycle_at TIMESTAMPTZ,
  last_cycle_duration_ms INTEGER,
  last_cycle_error TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  stopped_at TIMESTAMPTZ,
  persistent_context JSONB DEFAULT '{}',
  inbox JSONB DEFAULT '[]',
  artifacts JSONB DEFAULT '[]',
  pending_escalation JSONB
);

-- Claw execution history
CREATE TABLE IF NOT EXISTS claw_history (
  id TEXT PRIMARY KEY,
  claw_id TEXT NOT NULL REFERENCES claws(id) ON DELETE CASCADE,
  cycle_number INTEGER NOT NULL,
  entry_type TEXT NOT NULL DEFAULT 'cycle',
  success BOOLEAN NOT NULL DEFAULT FALSE,
  tool_calls JSONB DEFAULT '[]',
  output_message TEXT DEFAULT '',
  tokens_used JSONB,
  cost_usd NUMERIC(10,6),
  duration_ms INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  executed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Claw audit log (per-tool-call tracking, used by /claws/:id/audit endpoint)
CREATE TABLE IF NOT EXISTS claw_audit_log (
  id TEXT PRIMARY KEY,
  claw_id TEXT NOT NULL REFERENCES claws(id) ON DELETE CASCADE,
  cycle_number INTEGER NOT NULL,
  tool_name TEXT NOT NULL,
  tool_args JSONB DEFAULT '{}',
  tool_result TEXT DEFAULT '',
  success BOOLEAN NOT NULL DEFAULT TRUE,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  category TEXT NOT NULL DEFAULT 'tool',
  executed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- =====================================================
-- UI SESSION TABLES
-- =====================================================

CREATE TABLE IF NOT EXISTS ui_sessions (
  token_hash TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'ui',
  user_id TEXT NOT NULL DEFAULT 'default',
  created_at TIMESTAMP DEFAULT NOW(),
  expires_at TIMESTAMP NOT NULL,
  metadata JSONB DEFAULT '{}'
);

-- =====================================================
-- MIGRATIONS (ALTER TABLE / idempotent schema changes)
-- =====================================================

-- =====================================================
-- CONVERSATIONS TABLE MIGRATIONS
-- =====================================================

-- Conversations: ensure 'agent_name' column exists
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'conversations' AND column_name = 'agent_name') THEN
    ALTER TABLE conversations ADD COLUMN agent_name TEXT;
  END IF;
END $$;

-- =====================================================
-- REQUEST LOGS TABLE MIGRATIONS
-- =====================================================

-- Request logs: ensure all required columns exist
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'request_logs' AND column_name = 'error_stack') THEN
    ALTER TABLE request_logs ADD COLUMN error_stack TEXT;
  END IF;
END $$;

-- =====================================================
-- MESSAGES: Add attachments column
-- =====================================================

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'messages' AND column_name = 'attachments') THEN
    ALTER TABLE messages ADD COLUMN attachments JSONB;
  END IF;
END $$;

-- =====================================================
-- CHANNEL_MESSAGES: Add conversation_id for unified chat
-- =====================================================

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'channel_messages' AND column_name = 'conversation_id') THEN
    ALTER TABLE channel_messages ADD COLUMN conversation_id TEXT;
  END IF;
END $$;

-- Backfill conversation_id from channel_sessions
UPDATE channel_messages cm SET conversation_id = cs.conversation_id
FROM channel_sessions cs
WHERE cm.channel_id = cs.channel_plugin_id
  AND cm.conversation_id IS NULL
  AND cs.conversation_id IS NOT NULL;

-- =====================================================
-- UCP (Universal Channel Protocol) MIGRATIONS
-- =====================================================

-- CHANNEL_MESSAGES: Add UCP thread ID and rich content columns
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'channel_messages' AND column_name = 'ucp_thread_id') THEN
    ALTER TABLE channel_messages ADD COLUMN ucp_thread_id TEXT;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'channel_messages' AND column_name = 'ucp_content') THEN
    ALTER TABLE channel_messages ADD COLUMN ucp_content JSONB;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_channel_messages_ucp_thread
  ON channel_messages(ucp_thread_id)
  WHERE ucp_thread_id IS NOT NULL;

-- CHANNEL_BRIDGES: Cross-channel message bridging
CREATE TABLE IF NOT EXISTS channel_bridges (
  id TEXT PRIMARY KEY,
  source_channel_id TEXT NOT NULL,
  target_channel_id TEXT NOT NULL,
  direction TEXT NOT NULL DEFAULT 'both'
    CHECK (direction IN ('source_to_target', 'target_to_source', 'both')),
  filter_pattern TEXT,
  enabled BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_channel_bridges_source
  ON channel_bridges(source_channel_id)
  WHERE enabled = true;

CREATE INDEX IF NOT EXISTS idx_channel_bridges_target
  ON channel_bridges(target_channel_id)
  WHERE enabled = true;

-- =====================================================
-- DROP FK constraints on logging/tracking tables
-- (logs should never fail due to FK violations)
-- =====================================================
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_name = 'request_logs_conversation_id_fkey'
      AND table_name = 'request_logs'
  ) THEN
    ALTER TABLE request_logs DROP CONSTRAINT request_logs_conversation_id_fkey;
  END IF;
END $$;

DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_name = 'costs_conversation_id_fkey'
      AND table_name = 'costs'
  ) THEN
    ALTER TABLE costs DROP CONSTRAINT costs_conversation_id_fkey;
  END IF;
END $$;

-- System settings: gateway-level key-value store.
-- Used for pairing key and per-platform owner identity.
CREATE TABLE IF NOT EXISTS system_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);





-- Triggers table: ensure 'enabled' column exists
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'triggers' AND column_name = 'enabled') THEN
    ALTER TABLE triggers ADD COLUMN enabled BOOLEAN NOT NULL DEFAULT TRUE;
  END IF;
END $$;

-- =====================================================
-- TRIGGER HISTORY: Add trigger_name, make trigger_id nullable
-- =====================================================

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'trigger_history' AND column_name = 'trigger_name') THEN
    ALTER TABLE trigger_history ADD COLUMN trigger_name TEXT;
  END IF;
END $$;

-- Make trigger_id nullable (drop NOT NULL) for history preservation
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'trigger_history' AND column_name = 'trigger_id' AND is_nullable = 'NO'
  ) THEN
    ALTER TABLE trigger_history ALTER COLUMN trigger_id DROP NOT NULL;
  END IF;
END $$;

-- =====================================================
-- MEMORIES TABLE: Full-Text Search (tsvector)
-- =====================================================

-- Add search_vector column for PostgreSQL full-text search
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'memories' AND column_name = 'search_vector'
  ) THEN
    ALTER TABLE memories ADD COLUMN search_vector tsvector;
  END IF;
END $$;

-- Backfill search_vector for existing rows
UPDATE memories SET search_vector = to_tsvector('english', content)
WHERE search_vector IS NULL;

-- Auto-update trigger: keeps search_vector in sync with content
CREATE OR REPLACE FUNCTION memories_search_vector_trigger() RETURNS trigger AS $$
BEGIN
  NEW.search_vector := to_tsvector('english', COALESCE(NEW.content, ''));
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_memories_search_vector ON memories;
CREATE TRIGGER trg_memories_search_vector
  BEFORE INSERT OR UPDATE OF content ON memories
  FOR EACH ROW EXECUTE FUNCTION memories_search_vector_trigger();

--- MEMORIES: Add content_hash column for deduplication
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'memories' AND column_name = 'content_hash') THEN
    ALTER TABLE memories ADD COLUMN content_hash TEXT;
  END IF;
END $$;

-- =====================================================
-- PGVECTOR: Migrate embedding column from BYTEA to vector
-- =====================================================

-- Enable pgvector extension (idempotent)
CREATE EXTENSION IF NOT EXISTS vector;

-- Migrate embedding column type from BYTEA to vector(1536)
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'memories'
      AND column_name = 'embedding'
      AND data_type = 'bytea'
  ) THEN
    ALTER TABLE memories DROP COLUMN embedding;
    ALTER TABLE memories ADD COLUMN embedding vector(1536);
  END IF;
END $$;

-- Add vector column if it does not exist at all
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'memories'
      AND column_name = 'embedding'
  ) THEN
    ALTER TABLE memories ADD COLUMN embedding vector(1536);
  END IF;
END $$;

-- Memories: add embedding_model_id for multi-model embedding support
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'memories'
      AND column_name = 'embedding_model_id'
  ) THEN
    ALTER TABLE memories ADD COLUMN embedding_model_id TEXT;
  END IF;
END $$;

-- =====================================================
-- EXECUTION PERMISSIONS: Add enabled/mode columns
-- =====================================================

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'execution_permissions' AND column_name = 'enabled') THEN
    ALTER TABLE execution_permissions ADD COLUMN enabled BOOLEAN NOT NULL DEFAULT FALSE;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'execution_permissions' AND column_name = 'mode') THEN
    ALTER TABLE execution_permissions ADD COLUMN mode TEXT NOT NULL DEFAULT 'local';
  END IF;
END $$;

-- =====================================================
-- MODEL & PROVIDER CONFIG MIGRATIONS
-- =====================================================

-- User model configs: ensure 'is_enabled' column exists
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'user_model_configs' AND column_name = 'is_enabled') THEN
    ALTER TABLE user_model_configs ADD COLUMN is_enabled BOOLEAN NOT NULL DEFAULT TRUE;
  END IF;
END $$;

-- Custom providers: ensure 'is_enabled' column exists
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_providers' AND column_name = 'is_enabled') THEN
    ALTER TABLE custom_providers ADD COLUMN is_enabled BOOLEAN NOT NULL DEFAULT TRUE;
  END IF;
END $$;

-- User provider configs: ensure 'is_enabled' column exists
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'user_provider_configs' AND column_name = 'is_enabled') THEN
    ALTER TABLE user_provider_configs ADD COLUMN is_enabled BOOLEAN NOT NULL DEFAULT TRUE;
  END IF;
END $$;

-- Provider billing columns (mirrors db/schema/models.ts; same definitions as archive/024)
ALTER TABLE custom_providers ADD COLUMN IF NOT EXISTS billing_type TEXT NOT NULL DEFAULT 'pay-per-use';
ALTER TABLE custom_providers ADD COLUMN IF NOT EXISTS subscription_cost_usd REAL;
ALTER TABLE custom_providers ADD COLUMN IF NOT EXISTS subscription_plan TEXT;
ALTER TABLE custom_providers ADD COLUMN IF NOT EXISTS billing_notes TEXT;
ALTER TABLE user_provider_configs ADD COLUMN IF NOT EXISTS billing_type TEXT NOT NULL DEFAULT 'pay-per-use';
ALTER TABLE user_provider_configs ADD COLUMN IF NOT EXISTS subscription_cost_usd REAL;
ALTER TABLE user_provider_configs ADD COLUMN IF NOT EXISTS subscription_plan TEXT;

-- =====================================================
-- CUSTOM TOOLS TABLE MIGRATIONS
-- Handles both old schema (implementation, enabled) and new schema (code, status)
-- =====================================================

-- Custom tools: Add 'code' column (new name for 'implementation')
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_tools' AND column_name = 'code') THEN
    -- Check if old 'implementation' column exists to migrate data
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_tools' AND column_name = 'implementation') THEN
      ALTER TABLE custom_tools ADD COLUMN code TEXT;
      UPDATE custom_tools SET code = implementation;
      ALTER TABLE custom_tools ALTER COLUMN code SET NOT NULL;
    ELSE
      ALTER TABLE custom_tools ADD COLUMN code TEXT NOT NULL DEFAULT '';
    END IF;
  END IF;
END $$;

-- Custom tools: Add 'category' column
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_tools' AND column_name = 'category') THEN
    ALTER TABLE custom_tools ADD COLUMN category TEXT;
  END IF;
END $$;

-- Custom tools: Add 'status' column (new name for 'enabled')
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_tools' AND column_name = 'status') THEN
    ALTER TABLE custom_tools ADD COLUMN status TEXT NOT NULL DEFAULT 'active';
    -- Migrate from 'enabled' column if it exists
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_tools' AND column_name = 'enabled') THEN
      UPDATE custom_tools SET status = CASE WHEN enabled = TRUE THEN 'active' ELSE 'disabled' END;
    END IF;
  END IF;
END $$;

-- Custom tools: Add 'permissions' column
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_tools' AND column_name = 'permissions') THEN
    ALTER TABLE custom_tools ADD COLUMN permissions JSONB NOT NULL DEFAULT '[]';
  END IF;
END $$;

-- Custom tools: Add 'requires_approval' column
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_tools' AND column_name = 'requires_approval') THEN
    ALTER TABLE custom_tools ADD COLUMN requires_approval BOOLEAN NOT NULL DEFAULT FALSE;
  END IF;
END $$;

-- Custom tools: Add 'created_by' column
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_tools' AND column_name = 'created_by') THEN
    ALTER TABLE custom_tools ADD COLUMN created_by TEXT NOT NULL DEFAULT 'user';
    -- Migrate from 'source' column if it exists
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_tools' AND column_name = 'source') THEN
      UPDATE custom_tools SET created_by = COALESCE(source, 'user');
    END IF;
  END IF;
END $$;

-- Custom tools: Add 'version' column
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_tools' AND column_name = 'version') THEN
    ALTER TABLE custom_tools ADD COLUMN version INTEGER NOT NULL DEFAULT 1;
  END IF;
END $$;

-- Custom tools: Add 'metadata' column
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_tools' AND column_name = 'metadata') THEN
    ALTER TABLE custom_tools ADD COLUMN metadata JSONB DEFAULT '{}';
  END IF;
END $$;

-- Custom tools: Add 'usage_count' column
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_tools' AND column_name = 'usage_count') THEN
    ALTER TABLE custom_tools ADD COLUMN usage_count INTEGER NOT NULL DEFAULT 0;
  END IF;
END $$;

-- Custom tools: Add 'last_used_at' column
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_tools' AND column_name = 'last_used_at') THEN
    ALTER TABLE custom_tools ADD COLUMN last_used_at TIMESTAMP;
  END IF;
END $$;

-- =====================================================
-- API CENTER: DEMAND-DRIVEN DEPENDENCIES
-- =====================================================

-- Custom tools: Add 'required_api_keys' column
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_tools' AND column_name = 'required_api_keys') THEN
    ALTER TABLE custom_tools ADD COLUMN required_api_keys JSONB DEFAULT '[]';
  END IF;
END $$;

-- API services: Add 'required_by' column (only if api_services still exists before migration)
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'api_services') THEN
    IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'api_services' AND column_name = 'required_by') THEN
      ALTER TABLE api_services ADD COLUMN required_by JSONB DEFAULT '[]';
    END IF;
  END IF;
END $$;

-- Migrate data from api_services to config_services (if api_services exists)
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'api_services') THEN
    -- Migrate service definitions
    INSERT INTO config_services (id, name, display_name, category, description, docs_url, config_schema, multi_entry, required_by, is_active, created_at, updated_at)
    SELECT
      id, name, display_name, category, description, docs_url,
      jsonb_build_array(
        jsonb_build_object('name', 'api_key', 'label', 'API Key', 'type', 'secret', 'required', false, 'envVar', COALESCE(env_var_name, ''), 'order', 0),
        jsonb_build_object('name', 'base_url', 'label', 'Base URL', 'type', 'url', 'required', false, 'order', 1)
      ),
      false,
      COALESCE(required_by, '[]'::jsonb),
      is_active,
      created_at,
      updated_at
    FROM api_services
    ON CONFLICT(name) DO NOTHING;

    -- Migrate entries (api_key + base_url + extra_config values)
    INSERT INTO config_entries (id, service_name, label, data, is_default, is_active, created_at, updated_at)
    SELECT
      gen_random_uuid()::text,
      name,
      'Default',
      jsonb_strip_nulls(jsonb_build_object('api_key', api_key, 'base_url', base_url) || COALESCE(extra_config, '{}'::jsonb)),
      true,
      is_active,
      created_at,
      updated_at
    FROM api_services
    WHERE api_key IS NOT NULL OR base_url IS NOT NULL OR (extra_config IS NOT NULL AND extra_config != '{}'::jsonb)
    ON CONFLICT DO NOTHING;

    -- Drop old table
    DROP TABLE api_services;
  END IF;
END $$;

-- =====================================================
-- CUSTOM TABLE SCHEMAS: Plugin ownership
-- =====================================================
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_table_schemas' AND column_name = 'owner_plugin_id') THEN
    ALTER TABLE custom_table_schemas ADD COLUMN owner_plugin_id TEXT;
  END IF;
END $$;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'custom_table_schemas' AND column_name = 'is_protected') THEN
    ALTER TABLE custom_table_schemas ADD COLUMN is_protected BOOLEAN NOT NULL DEFAULT FALSE;
  END IF;
END $$;

-- =====================================================
-- WORKFLOWS: Add input_schema column
-- =====================================================

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'workflows' AND column_name = 'input_schema') THEN
    ALTER TABLE workflows ADD COLUMN input_schema JSONB NOT NULL DEFAULT '[]';
  END IF;
END $$;

--- ORCHESTRATION RUNS: Add enable_analysis column
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'orchestration_runs' AND column_name = 'enable_analysis') THEN
    ALTER TABLE orchestration_runs ADD COLUMN enable_analysis BOOLEAN NOT NULL DEFAULT TRUE;
  END IF;
END $$;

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

-- =====================================================
-- MIGRATION: Add status column to channel_users (missing from initial schema, GH#108)
-- =====================================================

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'channel_users' AND column_name = 'status') THEN
    ALTER TABLE channel_users ADD COLUMN status TEXT NOT NULL DEFAULT 'active';
  END IF;
END $$;

-- Resolve any historical active-code collisions before enforcing uniqueness.
-- Keep the newest request claimable and invalidate older ambiguous requests.
WITH duplicate_pairing_codes AS (
  SELECT
    id,
    ROW_NUMBER() OVER (
      PARTITION BY platform, code
      ORDER BY created_at DESC, id DESC
    ) AS duplicate_rank
  FROM dm_pairing_requests
  WHERE used_at IS NULL
)
UPDATE dm_pairing_requests AS request
SET used_at = NOW()
FROM duplicate_pairing_codes AS duplicate
WHERE request.id = duplicate.id
  AND duplicate.duplicate_rank > 1;

-- =====================================================
-- MIGRATION: Rename skill_packages -> user_extensions (MUST run BEFORE CREATE TABLE)
-- =====================================================

DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'skill_packages')
     AND NOT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'user_extensions') THEN
    ALTER TABLE skill_packages RENAME TO user_extensions;
  END IF;
END $$;

-- Add format column to user_extensions (for AgentSkills.io support)
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'user_extensions')
     AND NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name = 'user_extensions' AND column_name = 'format') THEN
    ALTER TABLE user_extensions ADD COLUMN format TEXT NOT NULL DEFAULT 'ownpilot';
  END IF;
END $$;

-- Drop old indexes if they exist (new ones are created below via CREATE INDEX IF NOT EXISTS)
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'idx_skill_packages_user') THEN
    DROP INDEX idx_skill_packages_user;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_indexes WHERE indexname = 'idx_skill_packages_status') THEN
    DROP INDEX idx_skill_packages_status;
  END IF;
END $$;

-- Now create the table (only if neither old nor new table existed — fresh install)
CREATE TABLE IF NOT EXISTS user_extensions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL DEFAULT 'default',
  name TEXT NOT NULL,
  version TEXT NOT NULL DEFAULT '1.0.0',
  description TEXT,
  category TEXT DEFAULT 'other',
  format TEXT NOT NULL DEFAULT 'ownpilot'
    CHECK(format IN ('ownpilot', 'agentskills')),
  icon TEXT,
  author_name TEXT,
  manifest JSONB NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'enabled'
    CHECK(status IN ('enabled', 'disabled', 'error')),
  source_path TEXT,
  settings JSONB NOT NULL DEFAULT '{}',
  error_message TEXT,
  tool_count INTEGER NOT NULL DEFAULT 0,
  trigger_count INTEGER NOT NULL DEFAULT 0,
  installed_at TIMESTAMP NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMP NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_extension_removals (
  user_id TEXT NOT NULL,
  extension_id TEXT NOT NULL,
  source_path TEXT,
  removed_at TIMESTAMP NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, extension_id)
);

-- Backfill columns added after the initial schema landed.
ALTER TABLE claws ADD COLUMN IF NOT EXISTS event_filters JSONB DEFAULT '[]';
ALTER TABLE claws ADD COLUMN IF NOT EXISTS preset TEXT;
ALTER TABLE claws ADD COLUMN IF NOT EXISTS mission_contract JSONB DEFAULT '{}';
ALTER TABLE claws ADD COLUMN IF NOT EXISTS autonomy_policy JSONB DEFAULT '{}';
ALTER TABLE claws ADD COLUMN IF NOT EXISTS learn_skills BOOLEAN NOT NULL DEFAULT TRUE;

-- Repair the legacy 'cyclic' mode default (matches migration 023_claw_fixes.sql).
ALTER TABLE claws ALTER COLUMN mode SET DEFAULT 'continuous';
UPDATE claws SET mode = 'continuous' WHERE mode = 'cyclic';

-- claw_audit_log lives in CLAW_TABLES_SQL above; this CREATE IF NOT EXISTS is
-- kept for upgrade paths from versions where the table was first introduced
-- via the migration block.
CREATE TABLE IF NOT EXISTS claw_audit_log (
  id TEXT PRIMARY KEY,
  claw_id TEXT NOT NULL REFERENCES claws(id) ON DELETE CASCADE,
  cycle_number INTEGER NOT NULL,
  tool_name TEXT NOT NULL,
  tool_args JSONB DEFAULT '{}',
  tool_result TEXT DEFAULT '',
  success BOOLEAN NOT NULL DEFAULT TRUE,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  category TEXT NOT NULL DEFAULT 'tool',
  executed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);



-- =====================================================
-- INDEXES
-- =====================================================

-- Core indexes
CREATE INDEX IF NOT EXISTS idx_conversations_user ON conversations(user_id);
CREATE INDEX IF NOT EXISTS idx_conversations_updated ON conversations(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_conversations_archived ON conversations(is_archived);
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id);
CREATE INDEX IF NOT EXISTS idx_messages_created ON messages(created_at);
CREATE INDEX IF NOT EXISTS idx_messages_conv_created ON messages(conversation_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_role ON messages(role);
CREATE INDEX IF NOT EXISTS idx_messages_words ON messages USING GIN (to_tsvector('simple', left(content, 100000)));
CREATE INDEX IF NOT EXISTS idx_request_logs_user ON request_logs(user_id);
CREATE INDEX IF NOT EXISTS idx_request_logs_conversation ON request_logs(conversation_id);
CREATE INDEX IF NOT EXISTS idx_request_logs_type ON request_logs(type);
CREATE INDEX IF NOT EXISTS idx_request_logs_created ON request_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_request_logs_error ON request_logs(error);
CREATE INDEX IF NOT EXISTS idx_channel_messages_channel ON channel_messages(channel_id);
CREATE INDEX IF NOT EXISTS idx_channel_messages_created ON channel_messages(created_at);
CREATE INDEX IF NOT EXISTS idx_channel_messages_conversation ON channel_messages(conversation_id);
CREATE INDEX IF NOT EXISTS idx_costs_provider ON costs(provider);
CREATE INDEX IF NOT EXISTS idx_costs_created ON costs(created_at);
CREATE INDEX IF NOT EXISTS idx_costs_conversation ON costs(conversation_id);

-- Idempotency keys index (for TTL-based cleanup queries)
CREATE INDEX IF NOT EXISTS idx_idempotency_expires_at ON idempotency_keys(expires_at);

-- Job queue indexes (priority-aware job claiming via FOR UPDATE SKIP LOCKED)
CREATE INDEX IF NOT EXISTS idx_jobs_priority_status_run_after ON jobs(priority DESC, status, run_after) WHERE status = 'available';
CREATE INDEX IF NOT EXISTS idx_jobs_name_queue ON jobs(name, queue);
CREATE INDEX IF NOT EXISTS idx_job_history_job_id ON job_history(job_id);
CREATE INDEX IF NOT EXISTS idx_job_history_failed_at ON job_history(failed_at);

-- Provider metrics indexes (telemetry-based routing)
CREATE INDEX IF NOT EXISTS idx_provider_metrics_provider_model ON provider_metrics(provider_id, model_id);
CREATE INDEX IF NOT EXISTS idx_provider_metrics_recorded_at ON provider_metrics(recorded_at DESC);

-- Personal data indexes
CREATE INDEX IF NOT EXISTS idx_bookmarks_user ON bookmarks(user_id);
CREATE INDEX IF NOT EXISTS idx_bookmarks_category ON bookmarks(category);
CREATE INDEX IF NOT EXISTS idx_notes_user ON notes(user_id);
CREATE INDEX IF NOT EXISTS idx_notes_category ON notes(category);
CREATE INDEX IF NOT EXISTS idx_tasks_user ON tasks(user_id);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);
CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks(due_date);
CREATE INDEX IF NOT EXISTS idx_tasks_project ON tasks(project_id);
CREATE INDEX IF NOT EXISTS idx_calendar_user ON calendar_events(user_id);
CREATE INDEX IF NOT EXISTS idx_calendar_start ON calendar_events(start_time);
CREATE INDEX IF NOT EXISTS idx_contacts_user ON contacts(user_id);
CREATE INDEX IF NOT EXISTS idx_contacts_name ON contacts(name);
CREATE INDEX IF NOT EXISTS idx_projects_user ON projects(user_id);
CREATE INDEX IF NOT EXISTS idx_reminders_user ON reminders(user_id);
CREATE INDEX IF NOT EXISTS idx_reminders_time ON reminders(remind_at);
CREATE INDEX IF NOT EXISTS idx_captures_user ON captures(user_id);
CREATE INDEX IF NOT EXISTS idx_captures_processed ON captures(processed);
CREATE INDEX IF NOT EXISTS idx_captures_type ON captures(type);
CREATE INDEX IF NOT EXISTS idx_captures_created ON captures(created_at DESC);

-- Composite indexes for high-frequency multi-column queries
CREATE INDEX IF NOT EXISTS idx_tasks_user_status ON tasks(user_id, status);

-- Pomodoro indexes
CREATE INDEX IF NOT EXISTS idx_pomodoro_sessions_user ON pomodoro_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_pomodoro_sessions_status ON pomodoro_sessions(status);
CREATE INDEX IF NOT EXISTS idx_pomodoro_sessions_started ON pomodoro_sessions(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_pomodoro_daily_user_date ON pomodoro_daily_stats(user_id, date);

-- Habits indexes
CREATE INDEX IF NOT EXISTS idx_habits_user ON habits(user_id);
CREATE INDEX IF NOT EXISTS idx_habits_archived ON habits(is_archived);
CREATE INDEX IF NOT EXISTS idx_habits_category ON habits(category);
CREATE INDEX IF NOT EXISTS idx_habit_logs_habit ON habit_logs(habit_id);
CREATE INDEX IF NOT EXISTS idx_habit_logs_date ON habit_logs(date);
CREATE INDEX IF NOT EXISTS idx_habit_logs_user_date ON habit_logs(user_id, date);

-- Composite indexes
CREATE INDEX IF NOT EXISTS idx_pomodoro_sessions_user_status ON pomodoro_sessions(user_id, status);
CREATE INDEX IF NOT EXISTS idx_habit_logs_habit_date ON habit_logs(habit_id, date);

-- Autonomous AI indexes
CREATE INDEX IF NOT EXISTS idx_memories_user ON memories(user_id);
CREATE INDEX IF NOT EXISTS idx_memories_type ON memories(type);
CREATE INDEX IF NOT EXISTS idx_memories_importance ON memories(importance DESC);
CREATE INDEX IF NOT EXISTS idx_memories_created ON memories(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_memories_accessed ON memories(accessed_at DESC);
CREATE INDEX IF NOT EXISTS idx_memories_content_hash ON memories(content_hash) WHERE content_hash IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_memories_embedding_model ON memories(embedding_model_id) WHERE embedding_model_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_goals_user ON goals(user_id);
CREATE INDEX IF NOT EXISTS idx_goals_status ON goals(status);
CREATE INDEX IF NOT EXISTS idx_goals_priority ON goals(priority DESC);
CREATE INDEX IF NOT EXISTS idx_goals_parent ON goals(parent_id);
CREATE INDEX IF NOT EXISTS idx_goal_steps_goal ON goal_steps(goal_id);
CREATE INDEX IF NOT EXISTS idx_goal_steps_status ON goal_steps(status);

-- Trigger indexes
CREATE INDEX IF NOT EXISTS idx_triggers_user ON triggers(user_id);
CREATE INDEX IF NOT EXISTS idx_triggers_type ON triggers(type);
CREATE INDEX IF NOT EXISTS idx_triggers_enabled ON triggers(enabled);
CREATE INDEX IF NOT EXISTS idx_triggers_next_fire ON triggers(next_fire);
CREATE INDEX IF NOT EXISTS idx_trigger_history_trigger ON trigger_history(trigger_id);
CREATE INDEX IF NOT EXISTS idx_trigger_history_fired ON trigger_history(fired_at DESC);
CREATE INDEX IF NOT EXISTS idx_trigger_history_status ON trigger_history(status);

-- Plan indexes
CREATE INDEX IF NOT EXISTS idx_plans_user ON plans(user_id);
CREATE INDEX IF NOT EXISTS idx_plans_status ON plans(status);
CREATE INDEX IF NOT EXISTS idx_plans_priority ON plans(priority DESC);
CREATE INDEX IF NOT EXISTS idx_plans_goal ON plans(goal_id);
CREATE INDEX IF NOT EXISTS idx_plans_trigger ON plans(trigger_id);
CREATE INDEX IF NOT EXISTS idx_plan_steps_plan ON plan_steps(plan_id);
CREATE INDEX IF NOT EXISTS idx_plan_steps_status ON plan_steps(status);
CREATE INDEX IF NOT EXISTS idx_plan_steps_order ON plan_steps(plan_id, order_num);
CREATE INDEX IF NOT EXISTS idx_plan_history_plan ON plan_history(plan_id);
CREATE INDEX IF NOT EXISTS idx_plan_history_created ON plan_history(created_at DESC);

-- Heartbeat indexes
CREATE INDEX IF NOT EXISTS idx_heartbeats_user ON heartbeats(user_id);
CREATE INDEX IF NOT EXISTS idx_heartbeats_enabled ON heartbeats(enabled);
CREATE INDEX IF NOT EXISTS idx_heartbeats_trigger ON heartbeats(trigger_id);

-- Embedding cache indexes
CREATE INDEX IF NOT EXISTS idx_embedding_cache_hash ON embedding_cache(content_hash, model_name);
CREATE INDEX IF NOT EXISTS idx_embedding_cache_last_used ON embedding_cache(last_used_at);

-- Full-text search GIN index on memories
CREATE INDEX IF NOT EXISTS idx_memories_search_vector ON memories USING GIN (search_vector);

-- pgvector: HNSW index for cosine similarity search on memories
DO $$ BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.columns
    WHERE table_name = 'memories'
      AND column_name = 'embedding'
      AND udt_name = 'vector'
  ) THEN
    IF NOT EXISTS (
      SELECT 1 FROM pg_indexes
      WHERE tablename = 'memories'
        AND indexname = 'idx_memories_embedding_hnsw'
    ) THEN
      CREATE INDEX idx_memories_embedding_hnsw
        ON memories USING hnsw (embedding vector_cosine_ops)
        WITH (m = 16, ef_construction = 64);
    END IF;
  END IF;
END $$;

-- Composite indexes for high-frequency multi-column queries
CREATE INDEX IF NOT EXISTS idx_goals_user_status ON goals(user_id, status);
CREATE INDEX IF NOT EXISTS idx_plans_user_status ON plans(user_id, status);

-- Workspace indexes
CREATE INDEX IF NOT EXISTS idx_user_workspaces_user ON user_workspaces(user_id);
CREATE INDEX IF NOT EXISTS idx_user_workspaces_status ON user_workspaces(status);
CREATE INDEX IF NOT EXISTS idx_user_containers_workspace ON user_containers(workspace_id);
CREATE INDEX IF NOT EXISTS idx_user_containers_user ON user_containers(user_id);
CREATE INDEX IF NOT EXISTS idx_user_containers_status ON user_containers(status);
CREATE INDEX IF NOT EXISTS idx_code_executions_workspace ON code_executions(workspace_id);
CREATE INDEX IF NOT EXISTS idx_code_executions_user ON code_executions(user_id);
CREATE INDEX IF NOT EXISTS idx_code_executions_status ON code_executions(status);
CREATE INDEX IF NOT EXISTS idx_workspace_audit_user ON workspace_audit(user_id);
CREATE INDEX IF NOT EXISTS idx_workspace_audit_workspace ON workspace_audit(workspace_id);
CREATE INDEX IF NOT EXISTS idx_workspace_audit_created ON workspace_audit(created_at DESC);

-- OAuth indexes
CREATE INDEX IF NOT EXISTS idx_oauth_integrations_user ON oauth_integrations(user_id);
CREATE INDEX IF NOT EXISTS idx_oauth_integrations_provider ON oauth_integrations(user_id, provider);
CREATE INDEX IF NOT EXISTS idx_oauth_integrations_service ON oauth_integrations(user_id, provider, service);
CREATE INDEX IF NOT EXISTS idx_oauth_integrations_status ON oauth_integrations(status);

-- AI Models management indexes
CREATE INDEX IF NOT EXISTS idx_user_model_configs_user ON user_model_configs(user_id);
CREATE INDEX IF NOT EXISTS idx_user_model_configs_provider ON user_model_configs(user_id, provider_id);
CREATE INDEX IF NOT EXISTS idx_user_model_configs_enabled ON user_model_configs(is_enabled);
CREATE INDEX IF NOT EXISTS idx_custom_providers_user ON custom_providers(user_id);
CREATE INDEX IF NOT EXISTS idx_custom_providers_enabled ON custom_providers(is_enabled);
CREATE INDEX IF NOT EXISTS idx_user_provider_configs_user ON user_provider_configs(user_id);
CREATE INDEX IF NOT EXISTS idx_user_provider_configs_provider ON user_provider_configs(user_id, provider_id);
CREATE INDEX IF NOT EXISTS idx_user_provider_configs_enabled ON user_provider_configs(is_enabled);

-- Custom data indexes
CREATE INDEX IF NOT EXISTS idx_custom_data_user ON custom_data(user_id);
CREATE INDEX IF NOT EXISTS idx_custom_data_key ON custom_data(user_id, key);

-- Custom tools indexes
CREATE INDEX IF NOT EXISTS idx_custom_tools_user ON custom_tools(user_id);
CREATE INDEX IF NOT EXISTS idx_custom_tools_name ON custom_tools(user_id, name);
CREATE INDEX IF NOT EXISTS idx_custom_tools_status ON custom_tools(status);
CREATE INDEX IF NOT EXISTS idx_custom_tools_created_by ON custom_tools(created_by);
CREATE INDEX IF NOT EXISTS idx_custom_tools_category ON custom_tools(category);

-- Custom table schemas indexes
CREATE INDEX IF NOT EXISTS idx_custom_table_schemas_name ON custom_table_schemas(name);
CREATE INDEX IF NOT EXISTS idx_custom_table_schemas_owner ON custom_table_schemas(owner_plugin_id);
CREATE INDEX IF NOT EXISTS idx_custom_table_schemas_protected ON custom_table_schemas(is_protected);
CREATE INDEX IF NOT EXISTS idx_custom_data_records_table ON custom_data_records(table_id);

-- Local AI Providers indexes
CREATE INDEX IF NOT EXISTS idx_local_providers_user ON local_providers(user_id);
CREATE INDEX IF NOT EXISTS idx_local_providers_enabled ON local_providers(is_enabled);
CREATE INDEX IF NOT EXISTS idx_local_providers_default ON local_providers(is_default);
CREATE INDEX IF NOT EXISTS idx_local_models_provider ON local_models(local_provider_id);
CREATE INDEX IF NOT EXISTS idx_local_models_enabled ON local_models(is_enabled);

-- Workflow indexes
CREATE INDEX IF NOT EXISTS idx_workflows_user ON workflows(user_id);
CREATE INDEX IF NOT EXISTS idx_workflows_status ON workflows(status);
CREATE INDEX IF NOT EXISTS idx_workflows_created ON workflows(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_workflow_logs_workflow ON workflow_logs(workflow_id);
CREATE INDEX IF NOT EXISTS idx_workflow_logs_status ON workflow_logs(status);
CREATE INDEX IF NOT EXISTS idx_workflow_logs_started ON workflow_logs(started_at DESC);
CREATE INDEX IF NOT EXISTS idx_workflow_versions_workflow ON workflow_versions(workflow_id);
CREATE INDEX IF NOT EXISTS idx_workflow_versions_created ON workflow_versions(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_workflow_approvals_user ON workflow_approvals(user_id);
CREATE INDEX IF NOT EXISTS idx_workflow_approvals_status ON workflow_approvals(status);
CREATE INDEX IF NOT EXISTS idx_workflow_approvals_log ON workflow_approvals(workflow_log_id);

-- MCP server indexes
CREATE INDEX IF NOT EXISTS idx_mcp_servers_user ON mcp_servers(user_id);
CREATE INDEX IF NOT EXISTS idx_mcp_servers_enabled ON mcp_servers(enabled);

-- Autonomy log indexes
CREATE INDEX IF NOT EXISTS idx_autonomy_log_user ON autonomy_log(user_id);
CREATE INDEX IF NOT EXISTS idx_autonomy_log_time ON autonomy_log(pulsed_at DESC);

-- Coding agent results indexes
CREATE INDEX IF NOT EXISTS idx_coding_agent_results_user ON coding_agent_results(user_id);
CREATE INDEX IF NOT EXISTS idx_coding_agent_results_session ON coding_agent_results(session_id);
CREATE INDEX IF NOT EXISTS idx_coding_agent_results_created ON coding_agent_results(created_at DESC);

-- CLI providers indexes
CREATE INDEX IF NOT EXISTS idx_cli_providers_user ON cli_providers(user_id);
CREATE INDEX IF NOT EXISTS idx_cli_providers_active ON cli_providers(is_active);
CREATE INDEX IF NOT EXISTS idx_cli_providers_user_name ON cli_providers(user_id, name);

-- CLI tool policies indexes
CREATE INDEX IF NOT EXISTS idx_cli_tool_policies_user ON cli_tool_policies(user_id);
CREATE INDEX IF NOT EXISTS idx_cli_tool_policies_user_tool ON cli_tool_policies(user_id, tool_name);

-- Coding agent permissions indexes
CREATE INDEX IF NOT EXISTS idx_coding_agent_perms_user ON coding_agent_permissions(user_id);
CREATE INDEX IF NOT EXISTS idx_coding_agent_perms_provider ON coding_agent_permissions(user_id, provider_ref);

-- Coding agent skill attachments indexes
CREATE INDEX IF NOT EXISTS idx_coding_agent_skills_user ON coding_agent_skill_attachments(user_id);
CREATE INDEX IF NOT EXISTS idx_coding_agent_skills_provider ON coding_agent_skill_attachments(user_id, provider_ref);

-- Coding agent subscriptions indexes
CREATE INDEX IF NOT EXISTS idx_coding_agent_subs_user ON coding_agent_subscriptions(user_id);
CREATE INDEX IF NOT EXISTS idx_coding_agent_subs_provider ON coding_agent_subscriptions(user_id, provider_ref);

-- Orchestration runs indexes
CREATE INDEX IF NOT EXISTS idx_orchestration_runs_user ON orchestration_runs(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orchestration_runs_status ON orchestration_runs(user_id, status);

-- Canvas elements index
CREATE INDEX IF NOT EXISTS idx_canvas_elements_user_canvas ON canvas_elements(user_id, canvas_id, z);

-- Artifact indexes
CREATE INDEX IF NOT EXISTS idx_artifacts_user ON artifacts(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_artifacts_conversation ON artifacts(conversation_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_artifacts_pinned ON artifacts(user_id, pinned) WHERE pinned = true;
CREATE INDEX IF NOT EXISTS idx_artifact_versions_artifact ON artifact_versions(artifact_id, version DESC);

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

-- Channel identity & auth indexes
CREATE INDEX IF NOT EXISTS idx_channel_users_ownpilot ON channel_users(ownpilot_user_id);
CREATE INDEX IF NOT EXISTS idx_channel_users_platform ON channel_users(platform, platform_user_id);
CREATE INDEX IF NOT EXISTS idx_channel_users_verified ON channel_users(is_verified);
CREATE INDEX IF NOT EXISTS idx_channel_sessions_user ON channel_sessions(channel_user_id);
CREATE INDEX IF NOT EXISTS idx_channel_sessions_plugin ON channel_sessions(channel_plugin_id);
CREATE INDEX IF NOT EXISTS idx_channel_sessions_conversation ON channel_sessions(conversation_id);
CREATE INDEX IF NOT EXISTS idx_channel_verification_token ON channel_verification_tokens(token);
CREATE INDEX IF NOT EXISTS idx_channel_verification_user ON channel_verification_tokens(ownpilot_user_id);
CREATE INDEX IF NOT EXISTS idx_channel_verification_expires ON channel_verification_tokens(expires_at);
CREATE INDEX IF NOT EXISTS idx_dm_pairing_code ON dm_pairing_requests(code, platform);
CREATE UNIQUE INDEX IF NOT EXISTS idx_dm_pairing_active_code
  ON dm_pairing_requests(platform, code)
  WHERE used_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_dm_pairing_pending
  ON dm_pairing_requests(platform, platform_user_id, created_at DESC)
  WHERE used_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_channel_assets_message ON channel_assets(channel_message_id);
CREATE INDEX IF NOT EXISTS idx_channel_assets_conversation ON channel_assets(conversation_id);
CREATE INDEX IF NOT EXISTS idx_channel_assets_expires ON channel_assets(expires_at);

-- Extension indexes
CREATE INDEX IF NOT EXISTS idx_user_extensions_user ON user_extensions(user_id);
CREATE INDEX IF NOT EXISTS idx_user_extensions_status ON user_extensions(status);
CREATE INDEX IF NOT EXISTS idx_user_extension_removals_source
  ON user_extension_removals(user_id, source_path)
  WHERE source_path IS NOT NULL;

-- Claw indexes
CREATE INDEX IF NOT EXISTS idx_claws_user_id ON claws(user_id);
CREATE INDEX IF NOT EXISTS idx_claws_parent ON claws(parent_claw_id);
CREATE INDEX IF NOT EXISTS idx_claw_history_claw ON claw_history(claw_id, executed_at DESC);
CREATE INDEX IF NOT EXISTS idx_claw_audit_claw ON claw_audit_log(claw_id, executed_at DESC);
CREATE INDEX IF NOT EXISTS idx_claw_sessions_state ON claw_sessions(state);

CREATE INDEX IF NOT EXISTS idx_ui_sessions_expires_at ON ui_sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_ui_sessions_kind ON ui_sessions(kind);
