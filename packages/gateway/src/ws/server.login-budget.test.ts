/**
 * The login budget of the WebSocket, with the real throttle and real handshakes:
 * failed logins use it up, connections of the owner do not.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { WebSocket } from 'ws';
import { WSGateway, resetAuthRateLimit, resetWsAuthConfig, setWsAuthConfig } from './server.js';

const KEY = 'the-key-of-the-owner';
const BUDGET = 10;

let httpServer: Server;
let gateway: WSGateway;
let clients: WebSocket[];

/** Opens a connection and says how it ended: 'open' or the HTTP status. */
function connect(key: string): Promise<string> {
  const { port } = httpServer.address() as AddressInfo;
  const client = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
    origin: 'http://localhost:4173',
    headers: { authorization: `Bearer ${key}` },
  });
  clients.push(client);
  return new Promise((resolve, reject) => {
    client.once('open', () => resolve('open'));
    client.once('unexpected-response', (_request, response) => {
      response.resume();
      resolve(String(response.statusCode));
    });
    client.once('error', reject);
  });
}

async function connectInTurn(key: string, times: number): Promise<string[]> {
  const results: string[] = [];
  for (let i = 0; i < times; i++) results.push(await connect(key));
  return results;
}

beforeEach(async () => {
  clients = [];
  resetAuthRateLimit();
  setWsAuthConfig({ type: 'api-key', apiKeys: [KEY] });
  httpServer = createServer();
  gateway = new WSGateway({ path: '/ws' });
  gateway.attachToServer(httpServer);
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
});

afterEach(async () => {
  for (const client of clients) {
    client.on('error', () => undefined);
    client.terminate();
  }
  await gateway.stop();
  resetWsAuthConfig();
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
});

describe('login budget of the WebSocket', () => {
  it('lets the owner connect more often than the budget', async () => {
    expect(await connectInTurn(KEY, BUDGET + 5)).toEqual(Array(BUDGET + 5).fill('open'));
  });

  it('refuses an address that used up its budget with wrong keys', async () => {
    expect(await connectInTurn('wrong', BUDGET)).toEqual(Array(BUDGET).fill('401'));
    expect(await connect('wrong')).toBe('429');
    expect(await connect(KEY)).toBe('429');
  });
});
