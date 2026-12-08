import dotenv from 'dotenv';
import { api } from '@/api/client.js';
import { defineGitgoneCommand, ENV_ARG } from '@/cli/command.js';
import { UsageError } from '@/cli/errors.js';
import { getServerUrl } from '@/lib/config.js';
import { decryptShare, encryptShare } from '@/lib/crypto.js';
import { formatValue } from '@/services/env-content.js';
import { fetchEnvironmentKey } from '@/services/keyring.js';
import { readLatest } from '@/services/snapshots.js';
import { ask } from '@/ui/ask.js';
import { info } from '@/ui/messages.js';
import { writeLine } from '@/ui/output.js';
import type { CliContext } from '@/cli/context.js';
import { linkedProject, resolveEnvironment, unlockVault } from '@/commands/shared.js';

const MAX_HOURS = 7 * 24;

export function parseExpiry(value: string) {
  const match = value.trim().match(/^(\d+)\s*([hd])$/i);
  const hours = match ? Number(match[1]) * (match[2].toLowerCase() === 'd' ? 24 : 1) : NaN;
  if (!Number.isInteger(hours) || hours < 1 || hours > MAX_HOURS) {
    throw new UsageError(`Invalid expiry "${value}".`, 'use 1h to 7d, e.g. --expires 24h');
  }
  return hours;
}

async function readStdin() {
  if (process.stdin.isTTY) throw new UsageError('Nothing to read on stdin.', 'echo "value" | gitgone share create --stdin');
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

async function sharedVariables(ctx: CliContext, names: string[], wanted: string | undefined) {
  const { projectId } = linkedProject();
  const { name: environment } = await resolveEnvironment(ctx, projectId, wanted);
  const key = await fetchEnvironmentKey(projectId, environment, await unlockVault(ctx));
  const latest = await readLatest(projectId, environment, key);
  if (!latest) throw new UsageError(`"${environment}" has no secrets yet.`);
  const values = dotenv.parse(latest.content);
  let chosen = names;
  if (chosen.length === 0) {
    if (!ctx.interactive) throw new UsageError('No variable given.', 'gitgone share create NAME [NAME...]');
    chosen = await ask.multiselect({
      message: `Variables of "${environment}" to share`,
      options: Object.keys(values).map((name) => ({ label: name, value: name })),
      required: true,
    });
  }
  const missing = chosen.filter((name) => !(name in values));
  if (missing.length > 0) throw new UsageError(`Not in "${environment}": ${missing.join(', ')}.`, 'gitgone pull to see the variables');
  return chosen.map((name) => `${name}=${formatValue(values[name])}`).join('\n');
}

const create = defineGitgoneCommand({
  meta: {
    name: 'create',
    description: 'Create a link that reveals secrets once, to someone without a GitGone account',
    examples: [
      'gitgone share create STRIPE_KEY -e production',
      'gitgone share create DATABASE_URL --expires 1h',
      'echo "temporary password" | gitgone share create --stdin',
    ],
  },
  args: {
    ...ENV_ARG,
    expires: { type: 'string', description: 'Time before the link expires, from 1h to 7d', valueHint: 'duration', default: '24h' },
    stdin: { type: 'boolean', description: 'Share the text read on stdin instead of variables' },
  },
  run: async ({ args, ctx }) => {
    const hours = parseExpiry(args.expires);
    const names = args._.map(String);
    const text = args.stdin ? await readStdin() : await sharedVariables(ctx, names, args.env);
    if (!text.trim()) throw new UsageError('Nothing to share.');
    const { payload, key } = encryptShare(text);
    const share = await api<{ id: string; expiresAt: string }>('/api/shares', {
      method: 'POST',
      body: { payload, expiresInHours: hours },
    });
    const link = `${getServerUrl().replace(/\/$/, '')}/s/${share.id}#${key}`;
    writeLine(link);
    info(`The link opens once, then the secret is deleted. It expires in ${args.expires}.`, 'gitgone share open <link>');
    return { link, expiresAt: share.expiresAt };
  },
});

function parseLink(link: string) {
  try {
    const url = new URL(link);
    const id = url.pathname.split('/').pop();
    const key = url.hash.slice(1);
    if (!url.pathname.startsWith('/s/') || !id || !key) throw new Error('incomplete');
    return { origin: url.origin, id, key };
  } catch {
    throw new UsageError('This is not a complete GitGone share link.', 'copy the whole link, including the part after #');
  }
}

const open = defineGitgoneCommand({
  meta: {
    name: 'open',
    description: 'Reveal the secret of a one-time link in the terminal (the link then stops working)',
    examples: ['gitgone share open "https://gitgone.example.com/s/abc#key"'],
  },
  args: { link: { type: 'positional', required: true, description: 'Share link' } },
  run: async ({ args }) => {
    const { origin, id, key } = parseLink(args.link);
    const response = await fetch(`${origin}/api/shares/${encodeURIComponent(id)}/open`, { method: 'POST' });
    if (!response.ok) throw new UsageError('This link was already opened, or it expired.', 'ask the sender for a new one');
    const { payload } = (await response.json()) as { payload: string };
    let text: string;
    try {
      text = decryptShare(payload, key);
    } catch {
      throw new UsageError('This secret could not be decrypted: the link is incomplete or was changed.');
    }
    writeLine(text);
    return { content: text };
  },
});

export const shareCommand = defineGitgoneCommand({
  meta: { name: 'share', description: 'Share secrets once with a link, outside GitGone', group: 'Secrets' },
  subCommands: { create, open },
});
