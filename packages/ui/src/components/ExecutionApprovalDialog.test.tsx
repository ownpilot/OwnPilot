// @vitest-environment happy-dom

import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, hasText, render } from '../test-harness';
import { ExecutionApprovalDialog } from './ExecutionApprovalDialog';

const approval = {
  approvalId: 'a',
  category: 'core.send_email',
  description: 'It needs your approval.',
  code: 'core.send_email {"to":"a@b.c"}',
};
const press = (key: string) =>
  act(() => void window.dispatchEvent(new KeyboardEvent('keydown', { key })));

describe('ExecutionApprovalDialog', () => {
  afterEach(cleanup);

  it('shows what will run, and approves only with the button', () => {
    const onResolve = vi.fn();
    const root = render(<ExecutionApprovalDialog approval={approval} onResolve={onResolve} />);
    expect(hasText(root, 'core.send_email')).toBe(true);
    expect(hasText(root, 'a@b.c')).toBe(true);

    press('Enter');
    expect(onResolve).not.toHaveBeenCalled();
    const button = [...root.querySelectorAll('button')].find((b) => b.textContent === 'Approve')!;
    act(() => button.click());
    expect(onResolve).toHaveBeenLastCalledWith(true);
    press('Escape');
    expect(onResolve).toHaveBeenLastCalledWith(false);
  });
});
