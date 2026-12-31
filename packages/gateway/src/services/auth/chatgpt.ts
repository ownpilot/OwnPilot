import { object, openCodex } from './chatgpt-rpc.js';
import { settingsRepo } from '../../db/repositories/index.js';

export const CHATGPT_CONNECTED = 'chatgpt_connected';
type Login = 'chatgpt' | 'chatgptDeviceCode';
type Client = ReturnType<typeof openCodex>;
let active: { client: Client; id: string } | undefined;
let changing = false;

export async function checkAccount(client: Client) {
  const account = await client.request('account/read', { refreshToken: false });
  return object(account.account).type === 'chatgpt';
}

/** Single-owner gateway. Codex stores the grant in a separate CODEX_HOME, never in settings. */
export async function chatGptAction(action: Login | 'status' | 'logout' | 'cancel') {
  if (changing) throw new Error('ChatGPT sign-in in progress');
  if (action === 'status' && active) return { status: 'pending' };
  changing = true;
  try {
    if (active) {
      const previous = active;
      active = undefined;
      const timeout = setTimeout(previous.client.close, 5000);
      try {
        await previous.client.request('account/login/cancel', { loginId: previous.id });
      } finally {
        clearTimeout(timeout);
        previous.client.close();
      }
    }
    if (action === 'cancel') return { status: 'cancelled' };
    const client = openCodex(
      (method, params) => {
        if (
          method === 'account/login/completed' &&
          active?.client === client &&
          active.id === params.loginId
        )
          client.close();
      },
      () => {
        clearTimeout(timer);
        if (active?.client === client) active = undefined;
      }
    );
    let timer = setTimeout(client.close, 20000);
    try {
      await client.initialize();
      if (action === 'logout') {
        await client.request('account/logout');
        await settingsRepo.set(CHATGPT_CONNECTED, false);
        (await import('../provider/chatgpt-models.js')).resetChatGptModels();
        return { status: 'disconnected' };
      }
      if (action === 'status') {
        const connected = await checkAccount(client);
        await settingsRepo.set(CHATGPT_CONNECTED, connected);
        if (!connected) (await import('../provider/chatgpt-models.js')).resetChatGptModels();
        return { status: connected ? 'connected' : 'disconnected' };
      }
      (await import('../provider/chatgpt-models.js')).resetChatGptModels();
      const result = await client.request('account/login/start', { type: action });
      const device = action === 'chatgptDeviceCode';
      const url = device ? result.verificationUrl : result.authUrl;
      const userCode = device ? result.userCode : undefined;
      if (
        typeof result.loginId !== 'string' ||
        !result.loginId ||
        typeof url !== 'string' ||
        (device && (typeof userCode !== 'string' || !userCode))
      )
        throw new Error('Invalid sign-in response');
      const target = new URL(url);
      if (
        !['https://auth.openai.com', 'https://chatgpt.com'].includes(target.origin) ||
        target.username ||
        target.password
      )
        throw new Error('Invalid sign-in destination');
      active = { client, id: result.loginId };
      clearTimeout(timer);
      timer = setTimeout(client.close, 15 * 60 * 1000);
      return { status: 'pending', url: target.href, userCode };
    } finally {
      if (active?.client !== client) client.close();
    }
  } finally {
    changing = false;
  }
}
