// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { ChatGptLogin } from './ChatGptLogin';
import { providerAuthApi } from '../../api/endpoints/providerAuth';
vi.mock('../../api/endpoints/providerAuth', () => ({ providerAuthApi: { chatGpt: vi.fn() } }));

it.each(['Continue with ChatGPT', 'Use device code'])(
  'shows %s, polls and signs out',
  async (label) => {
    vi.useFakeTimers();
    const el = document.createElement('div');
    document.body.appendChild(el);
    const root = createRoot(el);
    try {
      const device = label.startsWith('Use');
      const login = vi
        .mocked(providerAuthApi.chatGpt)
        .mockReset()
        .mockResolvedValueOnce({
          status: 'pending',
          url: 'https://auth.openai.com/login',
          userCode: device ? 'example' : undefined,
        })
        .mockResolvedValueOnce({ status: 'connected' })
        .mockResolvedValueOnce({ status: 'disconnected' });
      await act(async () => root.render(<ChatGptLogin />));
      const click = async (text: string) =>
        act(async () => {
          Array.from(el.querySelectorAll('button'))
            .find((b) => b.textContent === text)
            ?.click();
        });
      await click(label);
      expect(login).toHaveBeenCalledWith(device ? 'chatgptDeviceCode' : 'chatgpt');
      expect(el.querySelector('a')?.href).toBe('https://auth.openai.com/login');
      if (device) expect(el.querySelector('code')?.textContent).toBe('example');
      await act(async () => {
        await vi.advanceTimersByTimeAsync(3000);
      });
      expect(el.textContent).toContain('Connected.');
      await click('Sign out of ChatGPT');
      expect(el.textContent).toContain('Not connected.');
    } finally {
      await act(async () => root.unmount());
      el.remove();
      vi.useRealTimers();
    }
  }
);
