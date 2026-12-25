import { describe, it, expect } from 'vitest';
import { createPluginId, createAuditEventId, createToolId, unsafeToolId } from './branded.js';

describe('Branded Types', () => {
  describe('createPluginId', () => {
    it('creates valid PluginId', () => {
      expect(createPluginId('my-plugin')).toBe('my-plugin');
    });
    it('allows single character', () => {
      expect(createPluginId('a')).toBe('a');
    });
    it('throws for uppercase', () => {
      expect(() => createPluginId('My-Plugin')).toThrow('Invalid PluginId format');
    });
    it('throws for starting with hyphen', () => {
      expect(() => createPluginId('-plugin')).toThrow('Invalid PluginId format');
    });
    it('throws for ending with hyphen', () => {
      expect(() => createPluginId('plugin-')).toThrow('Invalid PluginId format');
    });
    it('throws for too long id', () => {
      expect(() => createPluginId('a'.repeat(51))).toThrow('Invalid PluginId format');
    });
    it('allows exactly 50 characters', () => {
      const id = 'a'.repeat(50);
      expect(createPluginId(id)).toBe(id);
    });
    it('allows numeric only', () => {
      expect(createPluginId('123')).toBe('123');
    });
    it('throws for empty string', () => {
      expect(() => createPluginId('')).toThrow('Invalid PluginId format');
    });
  });

  describe('createAuditEventId', () => {
    it('creates valid AuditEventId from UUID', () => {
      expect(createAuditEventId('01903e4c-7a8b-7c9d-8e0f-123456789abc')).toBe(
        '01903e4c-7a8b-7c9d-8e0f-123456789abc'
      );
    });
    it('throws for invalid format', () => {
      expect(() => createAuditEventId('not-uuid')).toThrow('Invalid AuditEventId format');
    });
  });

  describe('createToolId', () => {
    it('creates valid ToolId', () => {
      expect(createToolId('web_fetch')).toBe('web_fetch');
    });
    it('throws for empty string', () => {
      expect(() => createToolId('')).toThrow('ToolId must be 1-100 characters');
    });
    it('throws for too long', () => {
      expect(() => createToolId('a'.repeat(101))).toThrow('ToolId must be 1-100 characters');
    });
    it('accepts exactly 100 characters', () => {
      const id = 'a'.repeat(100);
      expect(createToolId(id)).toBe(id);
    });
    it('accepts single character', () => {
      expect(createToolId('x')).toBe('x');
    });
  });

  describe('unsafe constructors', () => {
    it('unsafeToolId skips validation', () => {
      expect(unsafeToolId('')).toBe('');
    });
  });
});
