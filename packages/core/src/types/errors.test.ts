import { describe, it, expect } from 'vitest';
import {
  ValidationError,
  NotFoundError,
  TimeoutError,
  InternalError,
  PluginError,
} from './errors.js';

// ---------------------------------------------------------------------------
// ValidationError
// ---------------------------------------------------------------------------
describe('ValidationError', () => {
  it('has correct code and statusCode', () => {
    const e = new ValidationError('bad input');
    expect(e.code).toBe('VALIDATION_ERROR');
    expect(e.statusCode).toBe(400);
    expect(e.message).toBe('bad input');
    expect(e.name).toBe('ValidationError');
  });

  it('stores field and errors', () => {
    const e = new ValidationError('invalid', {
      field: 'email',
      errors: [{ path: ['email'], message: 'invalid format' }],
    });
    expect(e.field).toBe('email');
    expect(e.errors).toHaveLength(1);
    expect(e.errors![0]!.message).toBe('invalid format');
  });

  it('toJSON includes field and errors', () => {
    const e = new ValidationError('bad', { field: 'name' });
    const json = e.toJSON();
    expect(json.field).toBe('name');
    expect(json.code).toBe('VALIDATION_ERROR');
  });

  it('stores cause', () => {
    const cause = new Error('root');
    const e = new ValidationError('bad', { cause });
    expect(e.cause).toBe(cause);
  });
});

// ---------------------------------------------------------------------------
// NotFoundError
// ---------------------------------------------------------------------------
describe('NotFoundError', () => {
  it('has correct code and statusCode', () => {
    const e = new NotFoundError('User', '123');
    expect(e.code).toBe('NOT_FOUND');
    expect(e.statusCode).toBe(404);
    expect(e.message).toBe('User not found: 123');
  });

  it('stores resource and id', () => {
    const e = new NotFoundError('Task', 'abc');
    expect(e.resource).toBe('Task');
    expect(e.id).toBe('abc');
  });

  it('toJSON includes resource and id', () => {
    const e = new NotFoundError('Task', 'abc');
    const json = e.toJSON();
    expect(json.resource).toBe('Task');
    expect(json.id).toBe('abc');
  });
});

// ---------------------------------------------------------------------------
// TimeoutError
// ---------------------------------------------------------------------------
describe('TimeoutError', () => {
  it('has correct code and statusCode', () => {
    const e = new TimeoutError('fetch', 5000);
    expect(e.code).toBe('TIMEOUT');
    expect(e.statusCode).toBe(408);
    expect(e.message).toBe('Operation timed out after 5000ms: fetch');
  });

  it('stores operation and timeoutMs', () => {
    const e = new TimeoutError('db query', 3000);
    expect(e.operation).toBe('db query');
    expect(e.timeoutMs).toBe(3000);
  });

  it('toJSON includes operation and timeoutMs', () => {
    const json = new TimeoutError('op', 1000).toJSON();
    expect(json.operation).toBe('op');
    expect(json.timeoutMs).toBe(1000);
  });
});

// ---------------------------------------------------------------------------
// InternalError
// ---------------------------------------------------------------------------
describe('InternalError', () => {
  it('has correct code and statusCode', () => {
    const e = new InternalError();
    expect(e.code).toBe('INTERNAL_ERROR');
    expect(e.statusCode).toBe(500);
    expect(e.message).toBe('An internal error occurred');
  });

  it('accepts custom message', () => {
    const e = new InternalError('crash');
    expect(e.message).toBe('crash');
  });
});

// ---------------------------------------------------------------------------
// PluginError
// ---------------------------------------------------------------------------
describe('PluginError', () => {
  it('has correct code and statusCode', () => {
    const e = new PluginError('my-plugin', 'crashed');
    expect(e.code).toBe('PLUGIN_ERROR');
    expect(e.statusCode).toBe(500);
    expect(e.message).toBe('Plugin my-plugin error: crashed');
  });

  it('stores pluginId', () => {
    const e = new PluginError('p1', 'err');
    expect(e.pluginId).toBe('p1');
  });

  it('toJSON includes pluginId', () => {
    const json = new PluginError('p2', 'err').toJSON();
    expect(json.pluginId).toBe('p2');
  });
});

// ---------------------------------------------------------------------------
// toJSON common fields
// ---------------------------------------------------------------------------
describe('toJSON common fields', () => {
  it('includes name, code, message, statusCode, timestamp, stack', () => {
    const e = new ValidationError('test');
    const json = e.toJSON();
    expect(json.name).toBe('ValidationError');
    expect(json.code).toBe('VALIDATION_ERROR');
    expect(json.message).toBe('test');
    expect(json.statusCode).toBe(400);
    expect(typeof json.timestamp).toBe('string');
    expect(typeof json.stack).toBe('string');
  });
});
