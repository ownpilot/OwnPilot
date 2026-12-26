/** The mail tools against a small IMAP server, with the real client. */

import { createServer, type Server, type Socket } from 'node:net';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { EMAIL_TOOLS, ToolRegistry, registerAllTools } from '@ownpilot/core/tools';

const h = vi.hoisted(() => ({
  config: {} as Record<string, Record<string, unknown>>,
  sendMail: vi.fn(async (_mail: Record<string, unknown>): Promise<object> => ({
    messageId: '<sent@test>',
  })),
  createTransport: vi.fn((_options: Record<string, unknown>) => ({ sendMail: h.sendMail })),
}));

vi.mock('nodemailer', () => ({ default: { createTransport: h.createTransport } }));
vi.mock('@ownpilot/core/services', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getConfigCenter: () => ({
    getFieldValue: (service: string, field: string) => h.config[service]?.[field],
  }),
}));

const { EMAIL_EXECUTORS, registerEmailOverrides } = await import('./email.js');
const { smtpEncryption } = await import('../../services/mail/smtp.js');

interface StoredMail {
  uid: number;
  flags: Set<string>;
  envelope: string;
  structure: string;
  /** By section, in upper case, as in BODY[2.MIME]. */
  sections: Record<string, Buffer>;
}

const q = (value: string | null) => (value === null ? 'NIL' : `"${value}"`);
const addr = (list: string[]) =>
  list.length === 0
    ? 'NIL'
    : `(${list.map((a) => `(NIL NIL "${a.split('@')[0]}" "${a.split('@')[1]}")`).join('')})`;

function mail(
  uid: number,
  options: {
    from?: string;
    subject?: string;
    to?: string[];
    cc?: string[];
    replyTo?: string[];
    flags?: string[];
    structure?: string;
    sections?: Record<string, string | Buffer>;
  } = {}
): StoredMail {
  const from = [options.from ?? `sender${uid}@test.com`];
  const text = `Body of mail ${uid}`;
  const structure =
    options.structure ??
    `("TEXT" "PLAIN" ("CHARSET" "utf-8") NIL NIL "7BIT" ${text.length} 1 NIL NIL NIL NIL)`;
  const sections = options.sections ?? {
    TEXT: text,
    HEADER: 'Content-Type: text/plain; charset=utf-8\r\n\r\n',
  };
  return {
    uid,
    flags: new Set(options.flags),
    structure,
    sections: Object.fromEntries(
      Object.entries(sections).map(([key, value]) => [key, Buffer.from(value as string)])
    ),
    envelope: `(${[
      `"Mon, ${String((uid % 27) + 1).padStart(2, '0')} Dec 2026 10:00:00 +0000"`,
      q(options.subject ?? `Subject ${uid}`),
      addr(from),
      addr(from),
      addr(options.replyTo ?? []),
      addr(options.to ?? ['me@test.com']),
      addr(options.cc ?? []),
      'NIL',
      'NIL',
      `"<mail${uid}@test>"`,
    ].join(' ')})`,
  };
}

/** Knows as much of RFC 3501 as the tools need. */
class ImapServer {
  folders = new Map<string, { flags: string; mails: StoredMail[] }>();
  commands: string[] = [];
  refuseMove = false;
  connections = new Set<Socket>();
  private readonly server: Server = createServer((socket) => this.serve(socket));

  async start(): Promise<number> {
    await new Promise<void>((done) => this.server.listen(0, '127.0.0.1', done));
    return (this.server.address() as { port: number }).port;
  }

  async stop(): Promise<void> {
    for (const socket of this.connections) socket.destroy();
    await new Promise((done) => this.server.close(done));
  }

  private serve(socket: Socket): void {
    this.connections.add(socket);
    socket.on('close', () => this.connections.delete(socket));
    socket.on('error', () => undefined);
    let selected = 'INBOX';
    let buffered = '';
    socket.write('* OK ready\r\n');
    socket.on('data', (data) => {
      buffered += data.toString('utf8');
      let end;
      while ((end = buffered.indexOf('\r\n')) >= 0) {
        const line = buffered.slice(0, end);
        buffered = buffered.slice(end + 2);
        const [, tag, command] = /^(\S+) (.*)$/.exec(line)!;
        this.commands.push(command!);
        const select = /^(?:SELECT|EXAMINE) "?([^"]+?)"?$/i.exec(command!);
        if (select) selected = select[1]!;
        for (const part of this.answer(command!, selected)) socket.write(part);
        const failed = this.refuseMove && /^UID MOVE/i.test(command!);
        socket.write(`${tag} ${failed ? 'NO refused' : 'OK done'}\r\n`);
        if (/^LOGOUT/i.test(command!)) socket.end();
      }
    });
  }

  private *answer(command: string, selected: string): Generator<string | Buffer> {
    const box = this.folders.get(selected)!;
    const pick = (range: string, byUid: boolean) =>
      box.mails.filter((stored, index) => {
        const number = byUid ? stored.uid : index + 1;
        return range.split(',').some((part) => {
          const [low, high = low] = part.split(':');
          return number >= Number(low) && (high === '*' || number <= Number(high));
        });
      });

    if (/^CAPABILITY|^LOGIN/i.test(command)) {
      yield '* CAPABILITY IMAP4rev1 UIDPLUS MOVE SPECIAL-USE\r\n';
    } else if (/^LIST "" ""/i.test(command)) {
      yield '* LIST (\\Noselect) "/" ""\r\n';
    } else if (/^LIST/i.test(command)) {
      for (const [name, { flags }] of this.folders) yield `* LIST (${flags}) "/" "${name}"\r\n`;
    } else if (/^(SELECT|EXAMINE)/i.test(command)) {
      yield `* ${box.mails.length} EXISTS\r\n* OK [UIDVALIDITY 1] ok\r\n* OK [UIDNEXT 9999] ok\r\n`;
    } else if (/^UID SEARCH/i.test(command)) {
      const from = /FROM "?([^" ]+)"?/i.exec(command)?.[1];
      const found = box.mails.filter(
        (stored) =>
          (!from || stored.envelope.includes(`"${from}"`)) &&
          (!/UNSEEN/i.test(command) || !stored.flags.has('\\Seen'))
      );
      yield `* SEARCH ${found.map((stored) => stored.uid).join(' ')}\r\n`;
    } else if (/^UID STORE/i.test(command)) {
      const [, range, flag] = /^UID STORE (\S+) \+FLAGS(?:\.SILENT)? \((\S+)\)/i.exec(command)!;
      for (const stored of pick(range!, true)) stored.flags.add(flag!);
    } else if (/^UID EXPUNGE/i.test(command)) {
      box.mails = box.mails.filter((stored) => !stored.flags.has('\\Deleted'));
    } else if (/^UID MOVE/i.test(command) && !this.refuseMove) {
      const [, range, target] = /^UID MOVE (\S+) "?([^"]+)"?$/i.exec(command)!;
      const moved = pick(range!, true);
      box.mails = box.mails.filter((stored) => !moved.includes(stored));
      this.folders.get(target!)!.mails.push(...moved);
    } else if (/^(UID )?FETCH/i.test(command)) {
      const [, uid, range, items] = /^(UID )?FETCH (\S+) (.*)$/i.exec(command)!;
      for (const stored of pick(range!, uid !== undefined)) {
        yield `* ${box.mails.indexOf(stored) + 1} FETCH (UID ${stored.uid} FLAGS (${[...stored.flags].join(' ')})`;
        if (/ENVELOPE/i.test(items!)) yield ` ENVELOPE ${stored.envelope}`;
        if (/BODYSTRUCTURE/i.test(items!)) yield ` BODYSTRUCTURE ${stored.structure}`;
        for (const [, section, start, length] of items!.matchAll(
          /BODY\.PEEK\[([^\]]*)\](?:<(\d+)\.(\d+)>)?/gi
        )) {
          const key = section!.toUpperCase().startsWith('HEADER.FIELDS')
            ? 'HEADER.FIELDS'
            : section!.toUpperCase();
          const all = stored.sections[key] ?? Buffer.alloc(0);
          const part = start ? all.subarray(Number(start), Number(start) + Number(length)) : all;
          yield ` BODY[${section}]${start ? `<${start}>` : ''} {${part.length}}\r\n`;
          yield part;
        }
        yield ')\r\n';
      }
    }
  }
}

describe('mail tools', () => {
  const server = new ImapServer();
  let port: number;
  let workspace: string;
  let tools: ToolRegistry;

  const inbox = () => server.folders.get('INBOX')!.mails;
  const run = async (name: string, args: Record<string, unknown> = {}, signal?: AbortSignal) => {
    const { content, isError } = await tools
      .get(name)!
      .executor(args, { workspaceDir: workspace, signal } as never);
    return { ...(content as Record<string, any>), isError };
  };

  beforeAll(async () => {
    port = await server.start();
  });
  afterAll(() => server.stop());

  beforeEach(async () => {
    vi.clearAllMocks();
    server.commands = [];
    server.refuseMove = false;
    // The UIDs are not the positions, as in every mailbox where a mail was deleted.
    server.folders = new Map([
      ['INBOX', { flags: '', mails: [mail(3), mail(5, { flags: ['\\Seen'] }), mail(9)] }],
      ['Gonderilmis', { flags: '\\Sent', mails: [] }],
      ['Silinen', { flags: '\\Trash', mails: [] }],
    ]);
    h.config = {
      imap: { host: '127.0.0.1', port, user: 'me@test.com', pass: 'x', tls: false },
      smtp: { host: 'smtp.test.com', port: 587, user: 'me@test.com', pass: 'x' },
    };
    workspace = await mkdtemp(join(tmpdir(), 'mail-tools-'));
    tools = new ToolRegistry();
    registerAllTools(tools);
    registerEmailOverrides(tools);
  });
  afterEach(() => rm(workspace, { recursive: true, force: true }));

  it('has an executor for each tool that the model sees', () => {
    expect(Object.keys(EMAIL_EXECUTORS).sort()).toEqual(
      EMAIL_TOOLS.map((tool) => tool.definition.name).sort()
    );
  });

  it('explains what to set up', async () => {
    h.config = {};
    expect((await run('list_emails')).error).toMatch(/IMAP not configured/);
    expect((await run('reply_email', { id: '3', body: 'b' })).error).toMatch(/SMTP not configured/);
  });

  it('takes the password from an entry of the earlier form', async () => {
    h.config.imap = { ...h.config.imap, pass: undefined, password: 'x' };
    expect((await run('list_emails')).isError).toBe(false);
  });

  describe('list and search', () => {
    it('lists the newest mails first', async () => {
      const result = await run('list_emails', { limit: 2 });
      expect(result).toMatchObject({ folder: 'INBOX', total: 3 });
      expect(result.emails.map((m: { id: string }) => m.id)).toEqual(['9', '5']);
      expect(result.emails[1]).toMatchObject({
        from: 'sender5@test.com',
        subject: 'Subject 5',
        isRead: true,
        hasAttachments: false,
      });
    });

    it('returns the mails that match, not those at the same position', async () => {
      const result = await run('list_emails', { from: 'sender5' });
      expect(result.total).toBe(1);
      expect(result.emails.map((m: { id: string }) => m.id)).toEqual(['5']);
      expect((await run('list_emails', { unreadOnly: true })).emails).toHaveLength(2);
    });

    it('answers for an empty folder and names the folders for a wrong one', async () => {
      expect(await run('list_emails', { folder: 'sent' })).toMatchObject({ total: 0, emails: [] });
      expect((await run('list_emails', { folder: 'nope' })).error).toMatch(
        /Folders: INBOX, .*Silinen/
      );
    });

    it('refuses a date that is none', async () => {
      expect((await run('list_emails', { since: 'yesterday-ish' })).error).toMatch(/since is not/);
    });

    it('finds the mails with attachments', async () => {
      inbox().push(withPdf(12));
      const result = await run('search_emails', { query: 'x', hasAttachment: true });
      expect(result.total).toBe(1);
      expect(result.emails[0]).toMatchObject({ id: '12', hasAttachments: true });
    });
  });

  describe('read_email', () => {
    it('reads the mail with that id and marks it as read', async () => {
      const result = await run('read_email', { id: '3' });
      expect(result).toMatchObject({
        id: '3',
        from: 'sender3@test.com',
        body: 'Body of mail 3',
        isRead: true,
      });
      expect(inbox()[0]!.flags.has('\\Seen')).toBe(true);
      expect(inbox()[2]!.flags.has('\\Seen')).toBe(false);
    });

    it('leaves it unread when asked to', async () => {
      expect((await run('read_email', { id: 9, markAsRead: false })).isRead).toBe(false);
      expect(inbox()[2]!.flags.size).toBe(0);
    });

    it('decodes the charset and the transfer encoding', async () => {
      inbox().push(
        mail(20, {
          structure:
            '("TEXT" "PLAIN" ("CHARSET" "iso-8859-9") NIL NIL "QUOTED-PRINTABLE" 20 1 NIL NIL NIL NIL)',
          sections: {
            TEXT: '=DEi=FEli g=FCn=FC =\r\n=F0=FD',
            HEADER:
              'Content-Type: text/plain; charset=iso-8859-9\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n',
          },
        })
      );
      expect((await run('read_email', { id: '20' })).body).toBe('Şişli günü ğı');
    });

    it('turns a mail that is only HTML into text', async () => {
      inbox().push(
        mail(21, {
          structure: '("TEXT" "HTML" ("CHARSET" "utf-8") NIL NIL "7BIT" 40 1 NIL NIL NIL NIL)',
          sections: {
            TEXT: '<style>p{color:red}</style><p>Fish &amp; chips</p>',
            HEADER: 'Content-Type: text/html; charset=utf-8\r\n\r\n',
          },
        })
      );
      expect((await run('read_email', { id: '21' })).body).toBe('Fish & chips');
    });

    it('names the attachments, and saves them only when asked to', async () => {
      inbox().push(withPdf(12));
      const named = await run('read_email', { id: '12' });
      expect(named.body).toBe('See the file');
      expect(named.attachments).toEqual([
        { filename: '../../invoice.pdf', type: 'application/pdf' },
      ]);
      expect(await readdir(workspace)).toEqual([]);

      const [saved] = (await run('read_email', { id: '12', downloadAttachments: true }))
        .attachments;
      expect(saved.path).toBe(
        join(workspace, 'email_attachments', 'INBOX-12', '1-.._.._invoice.pdf')
      );
      expect(await readFile(saved.path, 'utf8')).toBe('%PDF-data');
    });

    it.each([['<mail3@test>'], [''], [undefined], ['1:*'], ['0']])(
      'refuses the id %s',
      async (id) => {
        expect((await run('read_email', { id })).error).toMatch(/must be the number/);
        expect(server.commands.filter((c) => c.includes('FETCH'))).toEqual([]);
      }
    );

    it('says so when there is no such mail', async () => {
      expect((await run('read_email', { id: '4' })).error).toBe('No mail with the id 4 in INBOX');
    });
  });

  describe('delete_email', () => {
    it('moves the mail to the trash, whatever its name', async () => {
      expect(await run('delete_email', { id: '5' })).toMatchObject({
        action: 'moved_to_trash',
        movedTo: 'Silinen',
      });
      expect(inbox().map((m) => m.uid)).toEqual([3, 9]);
      expect(server.folders.get('Silinen')!.mails.map((m) => m.uid)).toEqual([5]);
    });

    it('reports a move that the server refused', async () => {
      server.refuseMove = true;
      expect(await run('delete_email', { id: '5' })).toMatchObject({ isError: true });
      expect(inbox()).toHaveLength(3);
    });

    it('does not claim a move without a trash folder', async () => {
      server.folders.delete('Silinen');
      expect((await run('delete_email', { id: '5' })).error).toMatch(/no trash folder/);
    });

    it('deletes for good only when asked to', async () => {
      expect((await run('delete_email', { id: '5', permanent: true })).action).toBe(
        'permanently_deleted'
      );
      expect(inbox().map((m) => m.uid)).toEqual([3, 9]);
      expect(server.folders.get('Silinen')!.mails).toEqual([]);
    });
  });

  describe('reply_email', () => {
    it('answers the sender of that mail, in its conversation', async () => {
      inbox()[1]!.sections['HEADER.FIELDS'] = Buffer.from(
        'References: <a@test>\r\n <b@test>\r\n\r\n'
      );
      const result = await run('reply_email', { id: '5', body: 'Thanks' });
      expect(result.to).toEqual(['sender5@test.com']);
      expect(h.sendMail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: ['sender5@test.com'],
          cc: [],
          subject: 'Re: Subject 5',
          text: 'Thanks',
          inReplyTo: '<mail5@test>',
          references: '<a@test> <b@test> <mail5@test>',
        })
      );
    });

    it('uses Reply-To, and leaves the owner out of an answer to all', async () => {
      h.config.smtp!.from = 'My Name <ME@test.com>';
      inbox().push(
        mail(30, {
          subject: 'RE: Plan',
          replyTo: ['list@test.com'],
          to: ['me@test.com', 'ann@test.com'],
          cc: ['bob@test.com', 'list@test.com'],
        })
      );
      expect(await run('reply_email', { id: '30', body: 'ok', replyAll: true })).toMatchObject({
        to: ['list@test.com'],
        cc: ['ann@test.com', 'bob@test.com'],
        subject: 'RE: Plan',
      });
    });

    it('answers a mail that the owner sent to its recipients', async () => {
      server.folders.set('INBOX', {
        flags: '',
        mails: [mail(1, { from: 'me@test.com', to: ['ann@test.com'] })],
      });
      expect((await run('reply_email', { id: '1', body: 'ok' })).to).toEqual(['ann@test.com']);
    });
  });

  describe('send_email', () => {
    const letter = { to: ['a@test.com'], subject: 's', body: 'b' };

    it('sends text or HTML with the settings of the owner', async () => {
      h.config.smtp!.from = 'Me <me@test.com>';
      await writeFile(join(workspace, 'note.txt'), 'mine');
      const result = await run('send_email', {
        ...letter,
        to: 'a@test.com',
        subject: 'Hi\r\nBcc: x@test.com',
        html: true,
        priority: 'high',
        attachments: ['note.txt'],
      });
      expect(result).toMatchObject({ isError: false, messageId: '<sent@test>' });
      expect(h.sendMail.mock.calls[0]![0]).toMatchObject({
        from: 'Me <me@test.com>',
        to: ['a@test.com'],
        subject: 'Hi Bcc: x@test.com',
        html: 'b',
        priority: 'high',
        attachments: [{ filename: 'note.txt', path: join(workspace, 'note.txt') }],
      });
    });

    it.each([
      [{ to: [] }, /At least one recipient/],
      [{ to: ['nobody'] }, /Invalid email address/],
      [{ to: ['a@test.com,b@test.com'] }, /Invalid email address/],
      [{ cc: ['a@test.com\r\nBcc: x@test.com'] }, /Invalid email address/],
      [{ replyTo: 'x' }, /Invalid email address/],
      [{ attachments: ['missing.txt'] }, /not found/],
      [{ attachments: [resolve(homedir(), 'ownpilot-outside.txt')] }, /not allowed/],
    ])('refuses %j', async (args, message) => {
      const result = await run('send_email', { ...letter, ...args });
      expect(result.error).toMatch(message);
      expect(h.sendMail).not.toHaveBeenCalled();
    });

    it('names the addresses that the server refused', async () => {
      h.sendMail.mockResolvedValueOnce({ messageId: '<x@test>', rejected: ['b@test.com'] });
      expect(
        await run('send_email', { ...letter, to: ['a@test.com', 'b@test.com'] })
      ).toMatchObject({ isError: false, notSentTo: ['b@test.com'] });
    });

    it('asks for an address when the user name is none', async () => {
      h.config.smtp!.user = 'apikey';
      h.config.smtp!.from = '';
      expect((await run('send_email', letter)).error).toMatch(/"apikey" is not an email address/);
    });

    it('reports what the server said', async () => {
      h.sendMail.mockRejectedValueOnce(new Error('535 bad password'));
      expect(await run('send_email', letter)).toMatchObject({
        isError: true,
        error: '535 bad password',
      });
    });

    it.each([
      [
        { port: 587, encrypted: true },
        { secure: false, requireTLS: true },
      ],
      [
        { port: 465, encrypted: true },
        { secure: true, requireTLS: false },
      ],
      [
        { port: 465, encrypted: false },
        { secure: true, requireTLS: false },
      ],
      [
        { port: 2465, encrypted: true },
        { secure: true, requireTLS: false },
      ],
      [
        { port: 1025, encrypted: false },
        { secure: false, requireTLS: false },
      ],
    ])('encrypts %j', (config, expected) => {
      expect(smtpEncryption(config)).toEqual(expected);
    });
  });

  it('ends the connection on success, on an error and when the turn is cancelled', async () => {
    await run('list_emails');
    await run('list_emails', { folder: 'nope' });
    const cancelled = new AbortController();
    cancelled.abort(new Error('stopped'));
    expect((await run('list_emails', {}, cancelled.signal)).error).toBe('stopped');
    await vi.waitFor(() => expect(server.connections.size).toBe(0), 10_000);
  });
});

function withPdf(uid: number): StoredMail {
  const pdf = Buffer.from('%PDF-data').toString('base64');
  return mail(uid, {
    structure:
      '(("TEXT" "PLAIN" ("CHARSET" "utf-8") NIL NIL "7BIT" 12 1 NIL NIL NIL NIL)' +
      `("APPLICATION" "PDF" ("NAME" "../../invoice.pdf") NIL NIL "BASE64" ${pdf.length} NIL ` +
      '("ATTACHMENT" ("FILENAME" "../../invoice.pdf")) NIL NIL) "MIXED" ("BOUNDARY" "x") NIL NIL NIL)',
    sections: {
      '1': 'See the file',
      '1.MIME': 'Content-Type: text/plain; charset=utf-8\r\n\r\n',
      '2': pdf,
      '2.MIME': 'Content-Type: application/pdf\r\nContent-Transfer-Encoding: base64\r\n\r\n',
    },
  });
}
