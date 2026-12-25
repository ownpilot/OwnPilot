/**
 * Branded types prevent mixing IDs of different entities at compile time
 * e.g., you can't pass a SessionId where a UserId is expected
 */

declare const brand: unique symbol;

/**
 * Brand a type with a unique identifier
 */
export type Brand<T, B extends string> = T & { readonly [brand]: B };

// ============================================
// Pre-defined branded types
// ============================================

export type PluginId = Brand<string, 'PluginId'>;
export type AuditEventId = Brand<string, 'AuditEventId'>;
export type ToolId = Brand<string, 'ToolId'>;

// ============================================
// Validation patterns
// ============================================

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PLUGIN_ID_PATTERN = /^[a-z0-9][a-z0-9-]*[a-z0-9]$|^[a-z0-9]$/;

// ============================================
// Constructors with validation
// ============================================

/**
 * Create a PluginId from a string (lowercase alphanumeric with hyphens)
 */
export function createPluginId(id: string): PluginId {
  if (!PLUGIN_ID_PATTERN.test(id) || id.length > 50) {
    throw new Error(`Invalid PluginId format: ${id}`);
  }
  return id as PluginId;
}

/**
 * Create an AuditEventId from a string (UUIDv7 format)
 */
export function createAuditEventId(id: string): AuditEventId {
  if (!UUID_PATTERN.test(id)) {
    throw new Error(`Invalid AuditEventId format: ${id}`);
  }
  return id as AuditEventId;
}

/**
 * Create a ToolId from a string
 */
export function createToolId(id: string): ToolId {
  if (!id || id.length === 0 || id.length > 100) {
    throw new Error('ToolId must be 1-100 characters');
  }
  return id as ToolId;
}

// ============================================
// Unsafe constructors (skip validation)
// Use only when you're certain the value is valid
// ============================================

export function unsafeToolId(id: string): ToolId {
  return id as ToolId;
}
