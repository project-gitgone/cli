import { defineGitgoneCommand } from '@/cli/command.js';
import { UsageError } from '@/cli/errors.js';
import { pairingSafetyCode } from '@/lib/crypto.js';
import {
  approvePairing,
  fetchDevices,
  openPairing,
  protectDevice,
  unprotectDevice,
  renameDevice,
  revokeDevice,
  waitForClaim,
} from '@/services/devices.js';
import { ask } from '@/ui/ask.js';
import { info, success, warn } from '@/ui/messages.js';
import { writeLine } from '@/ui/output.js';
import { spinner } from '@/ui/spinner.js';
import { table } from '@/ui/table.js';
import { colors } from '@/ui/theme.js';
import { unlockVault } from '@/commands/shared.js';

const date = (value: string | null) => (value ? new Date(value).toLocaleString() : 'never');

const list = defineGitgoneCommand({
  meta: { name: 'list', description: 'List the machines that can log in to your account without a password' },
  run: async () => {
    const devices = await fetchDevices();
    if (devices.length === 0) info('No machine yet: unlocking your vault registers this one.');
    else
      writeLine(
        table(
          devices.map((device) => ({
            name: device.current ? `${device.name} ${colors.brand('(this session)')}` : device.name,
            added: date(device.createdAt),
            'last login': date(device.lastUsedAt),
            id: device.id,
          })),
        ),
      );
    return devices;
  },
});

const rename = defineGitgoneCommand({
  meta: { name: 'rename', description: 'Rename a machine', examples: ['gitgone device rename dev_abc "Work laptop"'] },
  args: {
    id: { type: 'positional', required: true, description: 'Machine id (gitgone device list)' },
    name: { type: 'positional', required: true, description: 'New name' },
  },
  run: async ({ args }) => {
    const device = await renameDevice(args.id, args.name);
    success(`Machine renamed to "${device.name}"`);
    return device;
  },
});

const revoke = defineGitgoneCommand({
  meta: {
    name: 'revoke',
    description: 'Stop a machine from logging in and end its sessions',
    examples: ['gitgone device revoke dev_abc'],
  },
  args: { id: { type: 'positional', required: true, description: 'Machine id (gitgone device list)' } },
  run: async ({ args }) => {
    const known = (await fetchDevices()).find((device) => device.id === args.id);
    if (!known) throw new UsageError(`Unknown machine "${args.id}".`, 'gitgone device list');
    if (!(await ask.confirm({ message: `Revoke "${known.name}"?`, initial: false }))) return { revoked: false };
    await revokeDevice(args.id);
    success(`"${known.name}" can no longer log in.`);
    return { revoked: true };
  },
});

const protect = defineGitgoneCommand({
  meta: {
    name: 'protect',
    description: 'Require a FIDO2 security key (YubiKey, SoloKey, Titan...) to use the keys of this machine',
    examples: ['gitgone device protect'],
  },
  run: async ({ ctx }) => {
    if (!ctx.interactive) throw new UsageError('Protecting this machine needs a terminal to touch the security key.');
    if (!(await protectDevice())) {
      info('This machine is already protected by a security key.', 'gitgone device unprotect');
      return { protected: true };
    }
    success('The keys of this machine now need your security key: touch it when GitGone asks.');
    info('The vault key is no longer remembered in the system keychain. Your password still works without the security key.');
    return { protected: true };
  },
});

const unprotect = defineGitgoneCommand({
  meta: { name: 'unprotect', description: 'Stop requiring the security key on this machine' },
  run: async ({ ctx }) => {
    if (!ctx.interactive) throw new UsageError('This needs a terminal to touch the security key.');
    if (!(await unprotectDevice())) {
      info('This machine is not protected by a security key.', 'gitgone device protect');
      return { protected: false };
    }
    success('The keys of this machine no longer need the security key.');
    return { protected: false };
  },
});

const pair = defineGitgoneCommand({
  meta: {
    name: 'pair',
    description: 'Add another machine to your account without typing your password there',
    examples: ['gitgone device pair'],
  },
  run: async ({ ctx }) => {
    if (!ctx.interactive) throw new UsageError('Pairing needs a terminal to compare the codes.');
    const identity = await unlockVault(ctx);
    const pairing = await openPairing();
    writeLine(`On the new machine, run:\n\n  gitgone login --pair ${pairing.code}\n\nThe code is valid for 10 minutes.`);
    const waiting = spinner('Waiting for the new machine...');
    let claim: Awaited<ReturnType<typeof waitForClaim>>;
    try {
      claim = await waitForClaim(pairing.id);
    } finally {
      waiting.stop();
    }
    const safetyCode = pairingSafetyCode(pairing.code, claim.authPublicKey, claim.kemPublicKey);
    writeLine(`"${claim.deviceName}" wants to join. Its screen must show:\n\n  ${safetyCode}\n`);
    if (!(await ask.confirm({ message: 'Does the new machine show exactly this code?', initial: false }))) {
      warn('Pairing cancelled: nothing was shared.');
      return { paired: false };
    }
    await approvePairing(pairing.id, identity, claim.kemPublicKey);
    success(`"${claim.deviceName}" is paired.`);
    return { paired: true, name: claim.deviceName };
  },
});

export const deviceCommand = defineGitgoneCommand({
  meta: { name: 'device', description: 'Manage the machines that log in without a password', group: 'Account' },
  subCommands: { list, rename, revoke, pair, protect, unprotect },
});
