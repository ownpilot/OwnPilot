<!-- Written by packages/gateway/src/docs-reference.test.ts. Do not edit it: run `pnpm docs:reference`. -->

# Database

PostgreSQL 18 with the extension `vector` (pgvector). The gateway creates the tables, adds missing columns when it starts, and makes the default agents and service definitions; there is no command to run.

## For developers

- The tables come from `packages/gateway/src/db/schema/*.ts` only. Every statement there must be safe to run again (`IF NOT EXISTS`). The files in `db/migrations/postgres/` are not what the gateway runs.
- Access goes through the repositories in `packages/gateway/src/db/repositories/`, with `?` or `$1` as placeholders. Nothing else writes SQL.
- Secret settings are listed in `SECRET_KEYS` (`db/repositories/settings/index.ts`) and secret columns in `db/secret-columns.ts`. They are stored encrypted.
- `plans`, `plan_steps` and `plan_history` are from versions up to 0.9 and no longer used. Their plans were copied into workflows.

## Backup

`System → Database` in the web interface writes, restores and downloads backups. Set `ADMIN_API_KEY` in `.env` to a long random text, restart OwnPilot, and enter it there. An `ADMIN_KEY` from before works as well.

- A restore replaces everything, or changes nothing when it fails. Restart OwnPilot after it, and log in with the password that the backup has.
- It uses `pg_dump` and `psql`. The Docker image has them; without Docker, install the client tools of PostgreSQL 18. A restore needs a server of version 17 or newer.
- The JSON export on the same page is not a complete backup. The file names the tables that it leaves out.

API keys and logins in it are encrypted: keep `credentials/data-encryption.key` of the data directory, or your `OWNPILOT_ENCRYPTION_KEY`, together with it.

<a id="113-from-postgresql-16-to-18"></a>

## From PostgreSQL 16 to 18

The compose files of OwnPilot 0.9.0 and earlier run PostgreSQL 16. PostgreSQL 18 cannot read its data: the container stops with `Error: in 18+, these Docker images are configured…`, and changes nothing. Move the data once:

1. Find the volume of the database with `docker volume ls`. It is usually `ownpilot_postgres-data`, or `ownpilot_ownpilot-postgres-data` for `docker-compose.db.yml`.
2. Put the name into `.env`: `POSTGRES_UPGRADE_VOLUME=ownpilot_postgres-data`
3. Stop OwnPilot and the database: `docker compose --profile postgres stop`, or `docker compose -f docker-compose.db.yml stop`
4. Run `docker compose -f docker-compose.upgrade.yml up`. It ends with "The database is on PostgreSQL 18 now".
5. Start OwnPilot as always.

The volume needs room for a second copy of the data. When a step fails, the old data is unchanged, and you can run it again.

**To go back**, use the compose file of before; PostgreSQL 16 still finds its data as it was at the update. **To free the space** when all is well, take a backup and delete everything in the volume but the folder `18`:

```bash
docker compose exec postgres sh -c 'cd /var/lib/postgresql && find . -mindepth 1 -maxdepth 1 ! -name 18 -exec rm -r {} +'
```

# Tables

## autonomous

### `embedding_cache`

`id` TEXT, `content_hash` TEXT, `model_name` TEXT, `embedding` VECTOR(1536), `created_at` TIMESTAMP, `last_used_at` TIMESTAMP, `use_count` INTEGER

### `goal_steps`

`id` TEXT, `goal_id` TEXT, `title` TEXT, `description` TEXT, `status` TEXT, `order_num` INTEGER, `dependencies` JSONB, `result` TEXT, `created_at` TIMESTAMP, `completed_at` TIMESTAMP

### `goals`

`id` TEXT, `user_id` TEXT, `title` TEXT, `description` TEXT, `status` TEXT, `priority` INTEGER, `parent_id` TEXT, `due_date` TIMESTAMP, `progress` REAL, `created_at` TIMESTAMP, `updated_at` TIMESTAMP, `completed_at` TIMESTAMP, `metadata` JSONB

### `heartbeats`

`id` TEXT, `user_id` TEXT, `name` TEXT, `schedule_text` TEXT, `cron` TEXT, `task_description` TEXT, `trigger_id` TEXT, `enabled` BOOLEAN, `tags` JSONB, `metadata` JSONB, `created_at` TIMESTAMP, `updated_at` TIMESTAMP

### `memories`

`id` TEXT, `user_id` TEXT, `type` TEXT, `content` TEXT, `content_hash` TEXT, `embedding` VECTOR(1536), `embedding_model_id` TEXT, `source` TEXT, `source_id` TEXT, `importance` REAL, `tags` JSONB, `accessed_count` INTEGER, `created_at` TIMESTAMP, `updated_at` TIMESTAMP, `accessed_at` TIMESTAMP, `metadata` JSONB, `search_vector` TSVECTOR

### `plan_history`

`id` TEXT, `plan_id` TEXT, `step_id` TEXT, `event_type` TEXT, `details` JSONB, `created_at` TIMESTAMP

### `plan_steps`

`id` TEXT, `plan_id` TEXT, `order_num` INTEGER, `type` TEXT, `name` TEXT, `description` TEXT, `config` JSONB, `status` TEXT, `dependencies` JSONB, `result` TEXT, `error` TEXT, `retry_count` INTEGER, `max_retries` INTEGER, `timeout_ms` INTEGER, `started_at` TIMESTAMP, `completed_at` TIMESTAMP, `duration_ms` INTEGER, `on_success` TEXT, `on_failure` TEXT, `metadata` JSONB

### `plans`

`id` TEXT, `user_id` TEXT, `name` TEXT, `description` TEXT, `goal` TEXT, `status` TEXT, `current_step` INTEGER, `total_steps` INTEGER, `progress` REAL, `priority` INTEGER, `source` TEXT, `source_id` TEXT, `trigger_id` TEXT, `goal_id` TEXT, `autonomy_level` INTEGER, `max_retries` INTEGER, `retry_count` INTEGER, `timeout_ms` INTEGER, `checkpoint` TEXT, `error` TEXT, `created_at` TIMESTAMP, `updated_at` TIMESTAMP, `started_at` TIMESTAMP, `completed_at` TIMESTAMP, `metadata` JSONB

### `trigger_history`

`id` TEXT, `trigger_id` TEXT, `trigger_name` TEXT, `fired_at` TIMESTAMP, `status` TEXT, `result` TEXT, `error` TEXT, `duration_ms` INTEGER

### `triggers`

`id` TEXT, `user_id` TEXT, `name` TEXT, `description` TEXT, `type` TEXT, `config` JSONB, `action` JSONB, `enabled` BOOLEAN, `priority` INTEGER, `last_fired` TIMESTAMP, `next_fire` TIMESTAMP, `fire_count` INTEGER, `created_at` TIMESTAMP, `updated_at` TIMESTAMP

## channels

### `channel_assets`

`id` TEXT, `channel_message_id` TEXT, `channel_plugin_id` TEXT, `platform` TEXT, `platform_chat_id` TEXT, `conversation_id` TEXT, `type` TEXT, `mime_type` TEXT, `filename` TEXT, `size` BIGINT, `storage_path` TEXT, `sha256` TEXT, `metadata` JSONB, `expires_at` TIMESTAMP, `created_at` TIMESTAMP

### `channel_sessions`

`id` TEXT, `channel_user_id` TEXT, `channel_plugin_id` TEXT, `platform_chat_id` TEXT, `conversation_id` TEXT, `is_active` BOOLEAN, `context` JSONB, `created_at` TIMESTAMP, `last_message_at` TIMESTAMP

### `channel_users`

`id` TEXT, `ownpilot_user_id` TEXT, `platform` TEXT, `platform_user_id` TEXT, `platform_username` TEXT, `display_name` TEXT, `avatar_url` TEXT, `is_verified` BOOLEAN, `verified_at` TIMESTAMP, `verification_method` TEXT, `is_blocked` BOOLEAN, `status` TEXT, `metadata` JSONB, `first_seen_at` TIMESTAMP, `last_seen_at` TIMESTAMP

### `channel_verification_tokens`

`id` TEXT, `ownpilot_user_id` TEXT, `token` TEXT, `platform` TEXT, `expires_at` TIMESTAMP, `is_used` BOOLEAN, `used_by_channel_user_id` TEXT, `created_at` TIMESTAMP, `used_at` TIMESTAMP

### `dm_pairing_requests`

`id` TEXT, `platform` TEXT, `platform_user_id` TEXT, `code` TEXT, `expires_at` TIMESTAMP, `created_at` TIMESTAMP, `used_at` TIMESTAMP

### `user_extension_removals`

`user_id` TEXT, `extension_id` TEXT, `source_path` TEXT, `removed_at` TIMESTAMP

### `user_extensions`

`id` TEXT, `user_id` TEXT, `name` TEXT, `version` TEXT, `description` TEXT, `category` TEXT, `format` TEXT, `icon` TEXT, `author_name` TEXT, `manifest` JSONB, `status` TEXT, `source_path` TEXT, `settings` JSONB, `granted_permissions` JSONB, `error_message` TEXT, `tool_count` INTEGER, `trigger_count` INTEGER, `installed_at` TIMESTAMP, `updated_at` TIMESTAMP

## claw

### `claw_audit_log`

`id` TEXT, `claw_id` TEXT, `cycle_number` INTEGER, `tool_name` TEXT, `tool_args` JSONB, `tool_result` TEXT, `success` BOOLEAN, `duration_ms` INTEGER, `category` TEXT, `executed_at` TIMESTAMPTZ

### `claw_history`

`id` TEXT, `claw_id` TEXT, `cycle_number` INTEGER, `entry_type` TEXT, `success` BOOLEAN, `tool_calls` JSONB, `output_message` TEXT, `tokens_used` JSONB, `cost_usd` NUMERIC(10,6), `duration_ms` INTEGER, `error` TEXT, `executed_at` TIMESTAMPTZ

### `claw_sessions`

`claw_id` TEXT, `state` TEXT, `cycles_completed` INTEGER, `total_tool_calls` INTEGER, `total_cost_usd` NUMERIC(10,6), `last_cycle_at` TIMESTAMPTZ, `last_cycle_duration_ms` INTEGER, `last_cycle_error` TEXT, `started_at` TIMESTAMPTZ, `stopped_at` TIMESTAMPTZ, `persistent_context` JSONB, `inbox` JSONB, `artifacts` JSONB, `pending_escalation` JSONB

### `claws`

`id` TEXT, `user_id` TEXT, `name` TEXT, `mission` TEXT, `mode` TEXT, `allowed_tools` JSONB, `limits` JSONB, `interval_ms` INTEGER, `event_filters` JSONB, `auto_start` BOOLEAN, `stop_condition` TEXT, `provider` TEXT, `model` TEXT, `workspace_id` TEXT, `soul_id` TEXT, `parent_claw_id` TEXT, `depth` INTEGER, `sandbox` TEXT, `coding_agent_provider` TEXT, `skills` JSONB, `preset` TEXT, `mission_contract` JSONB, `autonomy_policy` JSONB, `learn_skills` BOOLEAN, `created_by` TEXT, `created_at` TIMESTAMPTZ, `updated_at` TIMESTAMPTZ

## coding-agents

### `artifact_versions`

`id` TEXT, `artifact_id` TEXT, `version` INTEGER, `content` TEXT, `data_bindings` JSONB, `created_at` TIMESTAMPTZ

### `artifacts`

`id` TEXT, `conversation_id` TEXT, `user_id` TEXT, `type` VARCHAR(20), `title` VARCHAR(200), `content` TEXT, `data_bindings` JSONB, `pinned` BOOLEAN, `dashboard_position` INTEGER, `dashboard_size` VARCHAR(10), `version` INTEGER, `tags` TEXT[], `created_at` TIMESTAMPTZ, `updated_at` TIMESTAMPTZ

### `canvas_elements`

`id` TEXT, `user_id` TEXT, `canvas_id` TEXT, `type` TEXT, `content` TEXT, `x` DOUBLE, `y` DOUBLE, `w` DOUBLE, `h` DOUBLE, `z` INTEGER, `style` TEXT, `created_at` TIMESTAMP, `updated_at` TIMESTAMP

### `cli_providers`

`id` TEXT, `user_id` TEXT, `name` TEXT, `display_name` TEXT, `description` TEXT, `binary_path` TEXT, `category` TEXT, `icon` TEXT, `color` TEXT, `auth_method` TEXT, `config_service_name` TEXT, `api_key_env_var` TEXT, `default_args` JSONB, `prompt_template` TEXT, `output_format` TEXT, `default_timeout_ms` INTEGER, `max_timeout_ms` INTEGER, `is_active` BOOLEAN, `created_at` TIMESTAMP, `updated_at` TIMESTAMP

### `cli_tool_policies`

`id` TEXT, `user_id` TEXT, `tool_name` TEXT, `policy` TEXT, `created_at` TIMESTAMP, `updated_at` TIMESTAMP

### `coding_agent_permissions`

`id` TEXT, `user_id` TEXT, `provider_ref` TEXT, `io_format` TEXT, `fs_access` TEXT, `allowed_dirs` JSONB, `network_access` BOOLEAN, `shell_access` BOOLEAN, `git_access` BOOLEAN, `autonomy` TEXT, `max_file_changes` INTEGER, `created_at` TIMESTAMP, `updated_at` TIMESTAMP

### `coding_agent_results`

`id` TEXT, `user_id` TEXT, `session_id` TEXT, `provider` TEXT, `prompt` TEXT, `cwd` TEXT, `model` TEXT, `success` BOOLEAN, `output` TEXT, `exit_code` INTEGER, `error` TEXT, `duration_ms` INTEGER, `cost_usd` REAL, `mode` TEXT, `created_at` TIMESTAMP

### `coding_agent_skill_attachments`

`id` TEXT, `user_id` TEXT, `provider_ref` TEXT, `type` TEXT, `extension_id` TEXT, `label` TEXT, `instructions` TEXT, `priority` INTEGER, `active` BOOLEAN, `created_at` TIMESTAMP, `updated_at` TIMESTAMP

### `coding_agent_subscriptions`

`id` TEXT, `user_id` TEXT, `provider_ref` TEXT, `tier` TEXT, `monthly_budget_usd` REAL, `current_spend_usd` REAL, `max_concurrent_sessions` INTEGER, `reset_at` TIMESTAMP, `created_at` TIMESTAMP, `updated_at` TIMESTAMP

### `orchestration_runs`

`id` TEXT, `user_id` TEXT, `goal` TEXT, `provider` TEXT, `cwd` TEXT, `model` TEXT, `status` TEXT, `steps` JSONB, `current_step` INTEGER, `max_steps` INTEGER, `auto_mode` BOOLEAN, `enable_analysis` BOOLEAN, `skill_ids` JSONB, `permissions` JSONB, `total_duration_ms` INTEGER, `created_at` TIMESTAMP, `updated_at` TIMESTAMP, `completed_at` TIMESTAMP

## core

### `agents`

`id` TEXT, `name` TEXT, `system_prompt` TEXT, `provider` TEXT, `model` TEXT, `config` JSONB, `created_at` TIMESTAMP, `updated_at` TIMESTAMP

### `channel_bridges`

`id` TEXT, `source_channel_id` TEXT, `target_channel_id` TEXT, `direction` TEXT, `filter_pattern` TEXT, `enabled` BOOLEAN, `created_at` TIMESTAMPTZ, `updated_at` TIMESTAMPTZ

### `channel_messages`

`id` TEXT, `channel_id` TEXT, `external_id` TEXT, `direction` TEXT, `sender_id` TEXT, `sender_name` TEXT, `content` TEXT, `content_type` TEXT, `attachments` JSONB, `reply_to_id` TEXT, `metadata` JSONB, `created_at` TIMESTAMP, `conversation_id` TEXT, `ucp_thread_id` TEXT, `ucp_content` JSONB

### `channels`

`id` TEXT, `type` TEXT, `name` TEXT, `status` TEXT, `config` JSONB, `created_at` TIMESTAMP, `connected_at` TIMESTAMP, `last_activity_at` TIMESTAMP

### `conversations`

`id` TEXT, `user_id` TEXT, `title` TEXT, `agent_id` TEXT, `agent_name` TEXT, `provider` TEXT, `model` TEXT, `system_prompt` TEXT, `message_count` INTEGER, `is_archived` BOOLEAN, `created_at` TIMESTAMP, `updated_at` TIMESTAMP, `metadata` JSONB

### `costs`

`id` TEXT, `provider` TEXT, `model` TEXT, `conversation_id` TEXT, `input_tokens` INTEGER, `output_tokens` INTEGER, `total_tokens` INTEGER, `input_cost` REAL, `output_cost` REAL, `total_cost` REAL, `created_at` TIMESTAMP

### `idempotency_keys`

`key` TEXT, `result` JSONB, `created_at` TIMESTAMP, `expires_at` TIMESTAMP

### `job_history`

`id` TEXT, `job_id` TEXT, `job_name` TEXT, `queue` TEXT, `payload` JSONB, `result` JSONB, `status` TEXT, `attempt` INTEGER, `max_attempts` INTEGER, `failed_at` TIMESTAMPTZ, `error` TEXT

### `jobs`

`id` TEXT, `name` TEXT, `queue` TEXT, `priority` INTEGER, `payload` JSONB, `result` JSONB, `status` TEXT, `run_after` TIMESTAMPTZ, `started_at` TIMESTAMPTZ, `completed_at` TIMESTAMPTZ, `attempts` INTEGER, `max_attempts` INTEGER, `created_at` TIMESTAMPTZ, `updated_at` TIMESTAMPTZ

### `messages`

`id` TEXT, `conversation_id` TEXT, `role` TEXT, `content` TEXT, `provider` TEXT, `model` TEXT, `tool_calls` JSONB, `tool_call_id` TEXT, `trace` TEXT, `is_error` BOOLEAN, `input_tokens` INTEGER, `output_tokens` INTEGER, `created_at` TIMESTAMP, `attachments` JSONB

### `provider_metrics`

`id` TEXT, `provider_id` TEXT, `model_id` TEXT, `recorded_at` TIMESTAMPTZ, `latency_ms` REAL, `error` BOOLEAN, `error_type` TEXT, `prompt_tokens` INTEGER, `completion_tokens` INTEGER, `cost_usd` REAL, `workflow_id` TEXT, `agent_id` TEXT, `user_id` TEXT

### `request_logs`

`id` TEXT, `user_id` TEXT, `conversation_id` TEXT, `type` TEXT, `provider` TEXT, `model` TEXT, `endpoint` TEXT, `method` TEXT, `request_body` JSONB, `response_body` JSONB, `status_code` INTEGER, `input_tokens` INTEGER, `output_tokens` INTEGER, `total_tokens` INTEGER, `duration_ms` INTEGER, `error` TEXT, `error_stack` TEXT, `ip_address` TEXT, `user_agent` TEXT, `created_at` TIMESTAMP

### `settings`

`key` TEXT, `value` TEXT, `updated_at` TIMESTAMP

### `system_settings`

`key` TEXT, `value` TEXT, `updated_at` TIMESTAMPTZ

### `usage_records`

`id` TEXT, `user_id` TEXT, `provider` TEXT, `model` TEXT, `input_tokens` INTEGER, `output_tokens` INTEGER, `cost` DECIMAL(10, 6), `latency_ms` DECIMAL(10, 2), `request_type` TEXT, `error` TEXT, `session_id` TEXT, `timestamp` TIMESTAMPTZ

## edge

### `edge_commands`

`id` TEXT, `device_id` TEXT, `user_id` TEXT, `command_type` VARCHAR(50), `payload` JSONB, `status` VARCHAR(20), `result` JSONB, `created_at` TIMESTAMPTZ, `completed_at` TIMESTAMPTZ

### `edge_devices`

`id` TEXT, `user_id` TEXT, `name` VARCHAR(200), `type` VARCHAR(20), `protocol` VARCHAR(20), `sensors` JSONB, `actuators` JSONB, `status` VARCHAR(10), `last_seen` TIMESTAMPTZ, `firmware_version` TEXT, `metadata` JSONB, `created_at` TIMESTAMPTZ, `updated_at` TIMESTAMPTZ

### `edge_telemetry`

`id` TEXT, `device_id` TEXT, `sensor_id` TEXT, `value` JSONB, `recorded_at` TIMESTAMPTZ

## models

### `config_entries`

`id` TEXT, `service_name` TEXT, `label` TEXT, `data` JSONB, `is_default` BOOLEAN, `is_active` BOOLEAN, `created_at` TIMESTAMP, `updated_at` TIMESTAMP

### `config_services`

`id` TEXT, `name` TEXT, `display_name` TEXT, `category` TEXT, `description` TEXT, `docs_url` TEXT, `config_schema` JSONB, `multi_entry` BOOLEAN, `required_by` JSONB, `is_active` BOOLEAN, `created_at` TIMESTAMP, `updated_at` TIMESTAMP

### `custom_data`

`id` TEXT, `user_id` TEXT, `key` TEXT, `value` JSONB, `metadata` JSONB, `created_at` TIMESTAMP, `updated_at` TIMESTAMP

### `custom_data_records`

`id` TEXT, `table_id` TEXT, `data` JSONB, `created_at` TIMESTAMP, `updated_at` TIMESTAMP

### `custom_providers`

`id` TEXT, `user_id` TEXT, `provider_id` TEXT, `display_name` TEXT, `api_base_url` TEXT, `api_key_setting` TEXT, `provider_type` TEXT, `is_enabled` BOOLEAN, `config` JSONB, `created_at` TIMESTAMP, `updated_at` TIMESTAMP, `billing_type` TEXT, `subscription_cost_usd` REAL, `subscription_plan` TEXT, `billing_notes` TEXT

### `custom_table_schemas`

`id` TEXT, `name` TEXT, `display_name` TEXT, `description` TEXT, `columns` JSONB, `owner_plugin_id` TEXT, `is_protected` BOOLEAN, `created_at` TIMESTAMP, `updated_at` TIMESTAMP

### `custom_tools`

`id` TEXT, `user_id` TEXT, `name` TEXT, `description` TEXT, `parameters` JSONB, `code` TEXT, `category` TEXT, `status` TEXT, `permissions` JSONB, `requires_approval` BOOLEAN, `created_by` TEXT, `version` INTEGER, `metadata` JSONB, `usage_count` INTEGER, `last_used_at` TIMESTAMP, `created_at` TIMESTAMP, `updated_at` TIMESTAMP, `required_api_keys` JSONB

### `local_models`

`id` TEXT, `user_id` TEXT, `local_provider_id` TEXT, `model_id` TEXT, `display_name` TEXT, `capabilities` JSONB, `context_window` INTEGER, `max_output` INTEGER, `is_enabled` BOOLEAN, `metadata` JSONB, `created_at` TIMESTAMP, `updated_at` TIMESTAMP

### `local_providers`

`id` TEXT, `user_id` TEXT, `name` TEXT, `provider_type` TEXT, `base_url` TEXT, `api_key` TEXT, `is_enabled` BOOLEAN, `is_default` BOOLEAN, `discovery_endpoint` TEXT, `last_discovered_at` TIMESTAMP, `metadata` JSONB, `created_at` TIMESTAMP, `updated_at` TIMESTAMP

### `oauth_integrations`

`id` TEXT, `user_id` TEXT, `provider` TEXT, `service` TEXT, `access_token_encrypted` TEXT, `refresh_token_encrypted` TEXT, `token_iv` TEXT, `expires_at` TIMESTAMP, `scopes` JSONB, `email` TEXT, `status` TEXT, `last_sync_at` TIMESTAMP, `error_message` TEXT, `created_at` TIMESTAMP, `updated_at` TIMESTAMP

### `plugins`

`id` TEXT, `name` TEXT, `version` TEXT, `status` TEXT, `settings` JSONB, `granted_permissions` JSONB, `error_message` TEXT, `installed_at` TIMESTAMP, `updated_at` TIMESTAMP

### `user_model_configs`

`id` TEXT, `user_id` TEXT, `provider_id` TEXT, `model_id` TEXT, `display_name` TEXT, `capabilities` JSONB, `pricing_input` REAL, `pricing_output` REAL, `context_window` INTEGER, `max_output` INTEGER, `is_enabled` BOOLEAN, `is_custom` BOOLEAN, `config` JSONB, `created_at` TIMESTAMP, `updated_at` TIMESTAMP

### `user_provider_configs`

`id` TEXT, `user_id` TEXT, `provider_id` TEXT, `base_url` TEXT, `provider_type` TEXT, `is_enabled` BOOLEAN, `api_key_env` TEXT, `notes` TEXT, `config` JSONB, `created_at` TIMESTAMP, `updated_at` TIMESTAMP, `billing_type` TEXT, `subscription_cost_usd` REAL, `subscription_plan` TEXT

## personal-data

### `bookmarks`

`id` TEXT, `user_id` TEXT, `url` TEXT, `title` TEXT, `description` TEXT, `favicon` TEXT, `category` TEXT, `tags` JSONB, `is_favorite` BOOLEAN, `visit_count` INTEGER, `last_visited_at` TIMESTAMP, `created_at` TIMESTAMP, `updated_at` TIMESTAMP

### `calendar_events`

`id` TEXT, `user_id` TEXT, `title` TEXT, `description` TEXT, `location` TEXT, `start_time` TIMESTAMP, `end_time` TIMESTAMP, `all_day` BOOLEAN, `timezone` TEXT, `recurrence` TEXT, `reminder_minutes` INTEGER, `category` TEXT, `tags` JSONB, `color` TEXT, `external_id` TEXT, `external_source` TEXT, `attendees` JSONB, `created_at` TIMESTAMP, `updated_at` TIMESTAMP

### `captures`

`id` TEXT, `user_id` TEXT, `content` TEXT, `type` TEXT, `tags` JSONB, `source` TEXT, `url` TEXT, `processed` BOOLEAN, `processed_as_type` TEXT, `processed_as_id` TEXT, `created_at` TIMESTAMP, `processed_at` TIMESTAMP

### `contacts`

`id` TEXT, `user_id` TEXT, `name` TEXT, `nickname` TEXT, `email` TEXT, `phone` TEXT, `company` TEXT, `job_title` TEXT, `avatar` TEXT, `birthday` TEXT, `address` TEXT, `notes` TEXT, `relationship` TEXT, `tags` JSONB, `is_favorite` BOOLEAN, `external_id` TEXT, `external_source` TEXT, `social_links` JSONB, `custom_fields` JSONB, `last_contacted_at` TIMESTAMP, `created_at` TIMESTAMP, `updated_at` TIMESTAMP

### `expenses`

`id` TEXT, `user_id` TEXT, `date` TEXT, `amount` DECIMAL(12, 2), `currency` TEXT, `category` TEXT, `description` TEXT, `payment_method` TEXT, `tags` JSONB, `source` TEXT, `receipt_image` TEXT, `notes` TEXT, `created_at` TIMESTAMPTZ, `updated_at` TIMESTAMPTZ

### `notes`

`id` TEXT, `user_id` TEXT, `title` TEXT, `content` TEXT, `content_type` TEXT, `category` TEXT, `tags` JSONB, `is_pinned` BOOLEAN, `is_archived` BOOLEAN, `color` TEXT, `created_at` TIMESTAMP, `updated_at` TIMESTAMP

### `projects`

`id` TEXT, `user_id` TEXT, `name` TEXT, `description` TEXT, `color` TEXT, `icon` TEXT, `status` TEXT, `due_date` TIMESTAMP, `created_at` TIMESTAMP, `updated_at` TIMESTAMP

### `reminders`

`id` TEXT, `user_id` TEXT, `title` TEXT, `description` TEXT, `remind_at` TIMESTAMP, `recurrence` TEXT, `is_completed` BOOLEAN, `related_type` TEXT, `related_id` TEXT, `created_at` TIMESTAMP, `updated_at` TIMESTAMP

### `tasks`

`id` TEXT, `user_id` TEXT, `title` TEXT, `description` TEXT, `status` TEXT, `priority` TEXT, `due_date` TIMESTAMP, `due_time` TEXT, `reminder_at` TIMESTAMP, `category` TEXT, `tags` JSONB, `parent_id` TEXT, `project_id` TEXT, `recurrence` TEXT, `completed_at` TIMESTAMP, `created_at` TIMESTAMP, `updated_at` TIMESTAMP

## productivity

### `habit_logs`

`id` TEXT, `habit_id` TEXT, `user_id` TEXT, `date` TEXT, `count` INTEGER, `notes` TEXT, `logged_at` TIMESTAMP

### `habits`

`id` TEXT, `user_id` TEXT, `name` TEXT, `description` TEXT, `frequency` TEXT, `target_days` JSONB, `target_count` INTEGER, `unit` TEXT, `category` TEXT, `color` TEXT, `icon` TEXT, `reminder_time` TEXT, `is_archived` BOOLEAN, `streak_current` INTEGER, `streak_longest` INTEGER, `total_completions` INTEGER, `created_at` TIMESTAMP, `updated_at` TIMESTAMP

### `pomodoro_daily_stats`

`id` TEXT, `user_id` TEXT, `date` TEXT, `completed_sessions` INTEGER, `total_work_minutes` INTEGER, `total_break_minutes` INTEGER, `interruptions` INTEGER

### `pomodoro_sessions`

`id` TEXT, `user_id` TEXT, `type` TEXT, `status` TEXT, `task_description` TEXT, `duration_minutes` INTEGER, `started_at` TIMESTAMP, `completed_at` TIMESTAMP, `interrupted_at` TIMESTAMP, `interruption_reason` TEXT

### `pomodoro_settings`

`user_id` TEXT, `work_duration` INTEGER, `short_break_duration` INTEGER, `long_break_duration` INTEGER, `sessions_before_long_break` INTEGER, `auto_start_breaks` BOOLEAN, `auto_start_work` BOOLEAN, `updated_at` TIMESTAMP

## souls

### `agent_crew_members`

`crew_id` UUID, `agent_id` TEXT, `role` VARCHAR(50), `joined_at` TIMESTAMPTZ

### `agent_crews`

`id` UUID, `name` VARCHAR(100), `description` TEXT, `template_id` VARCHAR(50), `coordination_pattern` VARCHAR(20), `status` VARCHAR(20), `workspace_id` TEXT, `created_at` TIMESTAMPTZ, `updated_at` TIMESTAMPTZ

### `agent_messages`

`id` UUID, `from_agent_id` TEXT, `to_agent_id` TEXT, `type` VARCHAR(30), `subject` VARCHAR(200), `content` TEXT, `attachments` JSONB, `priority` VARCHAR(10), `thread_id` UUID, `requires_response` BOOLEAN, `deadline` TIMESTAMPTZ, `status` VARCHAR(20), `crew_id` TEXT, `created_at` TIMESTAMPTZ, `read_at` TIMESTAMPTZ

### `agent_soul_versions`

`id` UUID, `soul_id` UUID, `version` INTEGER, `snapshot` JSONB, `change_reason` TEXT, `changed_by` VARCHAR(50), `created_at` TIMESTAMPTZ

### `agent_souls`

`id` UUID, `agent_id` TEXT, `identity` JSONB, `purpose` JSONB, `autonomy` JSONB, `heartbeat` JSONB, `relationships` JSONB, `evolution` JSONB, `boot_sequence` JSONB, `provider` JSONB, `skill_access` JSONB, `workspace_id` TEXT, `created_at` TIMESTAMPTZ, `updated_at` TIMESTAMPTZ

### `crew_shared_memory`

`id` UUID, `crew_id` UUID, `agent_id` TEXT, `category` VARCHAR(50), `title` VARCHAR(200), `content` TEXT, `metadata` JSONB, `created_at` TIMESTAMPTZ, `updated_at` TIMESTAMPTZ

### `crew_task_queue`

`id` UUID, `crew_id` UUID, `created_by` TEXT, `claimed_by` TEXT, `task_name` VARCHAR(200), `description` TEXT, `context` TEXT, `expected_output` TEXT, `priority` VARCHAR(10), `status` VARCHAR(20), `result` TEXT, `deadline` TIMESTAMPTZ, `created_at` TIMESTAMPTZ, `claimed_at` TIMESTAMPTZ, `completed_at` TIMESTAMPTZ

### `heartbeat_log`

`id` UUID, `agent_id` TEXT, `soul_version` INTEGER, `tasks_run` JSONB, `tasks_skipped` JSONB, `tasks_failed` JSONB, `duration_ms` INTEGER, `token_usage` JSONB, `cost` DECIMAL(10, 6), `tool_calls` JSONB, `created_at` TIMESTAMPTZ

### `skill_usage`

`id` UUID, `agent_id` TEXT, `skill_id` TEXT, `skill_name` TEXT, `usage_type` VARCHAR(20), `content` TEXT, `metadata` JSONB, `created_at` TIMESTAMPTZ

## ui-sessions

### `ui_sessions`

`token_hash` TEXT, `kind` TEXT, `user_id` TEXT, `created_at` TIMESTAMP, `expires_at` TIMESTAMP, `metadata` JSONB

## workflows

### `autonomy_log`

`id` TEXT, `user_id` TEXT, `pulsed_at` TIMESTAMP, `duration_ms` INTEGER, `signals_found` INTEGER, `llm_called` BOOLEAN, `actions_count` INTEGER, `actions` JSONB, `report_msg` TEXT, `error` TEXT, `manual` BOOLEAN, `signal_ids` JSONB, `urgency_score` REAL

### `browser_workflows`

`id` TEXT, `user_id` TEXT, `name` TEXT, `description` TEXT, `steps` JSONB, `parameters` JSONB, `trigger_id` TEXT, `last_executed_at` TIMESTAMPTZ, `execution_count` INTEGER, `created_at` TIMESTAMPTZ, `updated_at` TIMESTAMPTZ

### `mcp_servers`

`id` TEXT, `user_id` TEXT, `name` TEXT, `display_name` TEXT, `transport` TEXT, `command` TEXT, `args` JSONB, `env` JSONB, `url` TEXT, `headers` JSONB, `enabled` BOOLEAN, `auto_connect` BOOLEAN, `status` TEXT, `error_message` TEXT, `tool_count` INTEGER, `metadata` JSONB, `created_at` TIMESTAMP, `updated_at` TIMESTAMP

### `workflow_approvals`

`id` TEXT, `workflow_log_id` TEXT, `workflow_id` TEXT, `node_id` TEXT, `user_id` TEXT, `status` TEXT, `context` JSONB, `message` TEXT, `decided_at` TIMESTAMP, `expires_at` TIMESTAMP, `created_at` TIMESTAMP

### `workflow_data_store`

`namespace` TEXT, `key` TEXT, `value` JSONB, `created_at` TIMESTAMPTZ, `updated_at` TIMESTAMPTZ

### `workflow_logs`

`id` TEXT, `workflow_id` TEXT, `workflow_name` TEXT, `status` TEXT, `node_results` JSONB, `error` TEXT, `duration_ms` INTEGER, `started_at` TIMESTAMP, `completed_at` TIMESTAMP, `run_options` JSONB

### `workflow_versions`

`id` TEXT, `workflow_id` TEXT, `version` INTEGER, `nodes` JSONB, `edges` JSONB, `variables` JSONB, `created_at` TIMESTAMP

### `workflows`

`id` TEXT, `user_id` TEXT, `name` TEXT, `description` TEXT, `nodes` JSONB, `edges` JSONB, `status` TEXT, `variables` JSONB, `input_schema` JSONB, `last_run` TIMESTAMP, `run_count` INTEGER, `created_at` TIMESTAMP, `updated_at` TIMESTAMP

## workspaces

### `code_executions`

`id` TEXT, `workspace_id` TEXT, `user_id` TEXT, `container_id` TEXT, `language` TEXT, `code_hash` TEXT, `status` TEXT, `stdout` TEXT, `stderr` TEXT, `exit_code` INTEGER, `error` TEXT, `execution_time_ms` INTEGER, `memory_used_mb` INTEGER, `created_at` TIMESTAMP, `started_at` TIMESTAMP, `completed_at` TIMESTAMP

### `execution_permissions`

`user_id` TEXT, `enabled` BOOLEAN, `mode` TEXT, `execute_javascript` TEXT, `execute_python` TEXT, `execute_shell` TEXT, `compile_code` TEXT, `package_manager` TEXT, `updated_at` TIMESTAMP

### `user_containers`

`id` TEXT, `workspace_id` TEXT, `user_id` TEXT, `container_id` TEXT, `image` TEXT, `status` TEXT, `memory_mb` INTEGER, `cpu_cores` REAL, `network_policy` TEXT, `started_at` TIMESTAMP, `last_activity_at` TIMESTAMP, `stopped_at` TIMESTAMP, `memory_peak_mb` INTEGER, `cpu_time_ms` INTEGER, `network_bytes_in` INTEGER, `network_bytes_out` INTEGER

### `user_workspaces`

`id` TEXT, `user_id` TEXT, `name` TEXT, `description` TEXT, `status` TEXT, `storage_path` TEXT, `container_config` JSONB, `container_id` TEXT, `container_status` TEXT, `created_at` TIMESTAMP, `updated_at` TIMESTAMP, `last_activity_at` TIMESTAMP

### `workspace_audit`

`id` TEXT, `user_id` TEXT, `workspace_id` TEXT, `action` TEXT, `resource_type` TEXT, `resource` TEXT, `success` BOOLEAN, `error` TEXT, `ip_address` TEXT, `user_agent` TEXT, `created_at` TIMESTAMP
