// @vitest-environment happy-dom
import { beforeEach, expect, it } from 'vitest';
import { providerName } from './provider-name';

beforeEach(() => localStorage.clear());

it('gives the stored name, and the id when there is none', () => {
  expect(providerName('c453d8e9')).toBe('c453d8e9');
  localStorage.setItem('ownpilot-provider-names', '{"c453d8e9":"My Ollama"}');
  expect(providerName('c453d8e9')).toBe('My Ollama');
  expect(providerName('toString')).toBe('toString');
  localStorage.setItem('ownpilot-provider-names', 'not json');
  expect(providerName('c453d8e9')).toBe('c453d8e9');
});
