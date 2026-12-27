// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '../test-harness';

vi.stubGlobal('__APP_VERSION__', '1.2.3');
const { AboutPage } = await import('./AboutPage');

describe('AboutPage', () => {
  afterEach(cleanup);

  it('shows the version and what OwnPilot is', () => {
    const text = render(<AboutPage />).textContent;
    expect(text).toContain('v1.2.3');
    expect(text).toContain('automate workflows with triggers');
  });
});
