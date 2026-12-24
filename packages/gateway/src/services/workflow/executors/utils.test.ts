/**
 * safeVmEval — security + functionality regression tests.
 *
 * Covers RCE-001/RCE-003: the expression evaluator must not let user-supplied
 * expressions escape the VM via the host Function constructor reached through an
 * injected (host-realm) context value's prototype chain.
 */

import { describe, it, expect } from 'vitest';
import { safeVmEval } from './utils.js';

describe('safeVmEval — sandbox escape resistance', () => {
  it('blocks constructor-walk escape via an injected context object (split-string)', () => {
    // `data` is an attacker-influenced upstream node output. Before the fix this
    // reached the host `process` (host-realm object → host Function).
    const expr = `data['constructo'+'r']['constructo'+'r']('return process')()`;
    expect(() => safeVmEval(expr, { data: { x: 1 } }, 2000)).toThrow();
  });

  it('blocks direct constructor-walk escape', () => {
    const expr = `data.constructor.constructor('return process')()`;
    expect(() => safeVmEval(expr, { data: { x: 1 } }, 2000)).toThrow();
  });

  it('does not expose host process even if the escape were to run', () => {
    // Sanity: the bound `data` must be a plain context-realm object, so reaching
    // a Function constructor that actually compiles code is impossible.
    let leaked: unknown;
    try {
      leaked = safeVmEval(
        `(() => { try { return data['constructo'+'r']['constructo'+'r']('return process')().pid; } catch (e) { return 'blocked'; } })()`,
        { data: {} },
        2000
      );
    } catch {
      leaked = 'threw';
    }
    expect(leaked === 'blocked' || leaked === 'threw').toBe(true);
  });
});

describe('safeVmEval — functionality preserved', () => {
  it('evaluates a simple arithmetic expression', () => {
    expect(safeVmEval('data.x + 1', { data: { x: 5 } }, 2000)).toBe(6);
  });

  it('reads workflow variables', () => {
    expect(safeVmEval('variables.y * 10', { variables: { y: 4 } }, 2000)).toBe(40);
  });

  it('returns object literals', () => {
    expect(
      safeVmEval('({ sum: data.x + variables.y })', { data: { x: 1 }, variables: { y: 2 } }, 2000)
    ).toEqual({ sum: 3 });
  });

  it('rejects expressions over the length limit', () => {
    expect(() => safeVmEval('1'.repeat(10_001), {}, 2000)).toThrow(/maximum length/);
  });
});

describe('safeVmEval — evaluation bounds', () => {
  it('runs promise reactions inside the timed evaluation', () => {
    // Regression: with the default microtask mode a reaction the expression
    // scheduled ran later on the HOST queue, outside the timeout — a
    // `.then(() => { while (true) {} })` froze the gateway main thread.
    const ran = safeVmEval(
      '(() => { let ran = false; Promise.resolve().then(() => { ran = true; }); return () => ran; })()',
      {},
      1000
    ) as () => boolean;
    expect(ran()).toBe(true);
    expect(() =>
      safeVmEval('Promise.resolve().then(() => { while (true) {} }), 1', {}, 200)
    ).toThrow(/timed out/);
  });

  it('normalizes node-supplied timeouts that vm would reject', () => {
    // Regression: the documented timeoutMs 0 ("none") and fractions reached
    // vm raw and failed with ERR_OUT_OF_RANGE.
    expect(safeVmEval('1 + 1', {}, 0)).toBe(2);
    // A fraction vm rejects raw; floored to a realistic budget (a 2ms budget can expire under load).
    expect(safeVmEval('1 + 1', {}, 1500.5)).toBe(2);
    expect(safeVmEval('1 + 1', {}, Number.NaN)).toBe(2);
  });
});
