import type { CliContext } from '@/cli/context.js';
import { UsageError } from '@/cli/errors.js';
import { getConfig, getLocalConfig } from '@/lib/config.js';
import { identityPublicKey, isIdentitySecret } from '@/lib/crypto.js';
import { migrateIdentity } from '@/services/identity.js';
import { fetchEnvironments } from '@/services/environments.js';
import { forgetVaultKey, keychainEnabled, recallVaultKey, rememberVaultKey } from '@/services/keychain.js';
import { registerDevice, unlockWithDevice } from '@/services/devices.js';
import { unlockPrivateKey, unlockWithVaultKey, vaultKeyFromPassword } from '@/services/session.js';
import { ask } from '@/ui/ask.js';
import { info } from '@/ui/messages.js';
import { pickEnvironment } from '@/ui/prompts.js';

export type LinkedProject = { projectId: string; projectName?: string };

export function linkedProject(): LinkedProject {
  const local = getLocalConfig();
  if (!local?.projectId) throw new UsageError('This folder is not linked to a project.', 'gitgone init');
  return { projectId: local.projectId, projectName: local.projectName };
}

async function askVaultPassword(ctx: CliContext) {
  if (!ctx.interactive) throw new UsageError('Your vault password is required.', 'set GITGONE_PASSWORD');
  return ask.password({ message: 'Vault password' });
}

export async function rememberVault(password: string) {
  if (getConfig().device?.protection) return;
  const vaultKey = vaultKeyFromPassword(password);
  if (vaultKey && (await rememberVaultKey(vaultKey))) {
    info('Vault unlocked and remembered in the system keychain.', 'gitgone logout forgets it');
  }
}

async function withDevice(privateKey: string) {
  if (getConfig().device || !keychainEnabled()) return privateKey;
  try {
    if (await registerDevice(privateKey)) info('This machine can now log in without a password.', 'gitgone device list');
  } catch {
    return privateKey;
  }
  return privateKey;
}

async function upToDate(privateKey: string, vaultKey: Buffer | null) {
  const ownKey = getConfig().publicKey;
  if (isIdentitySecret(privateKey) && ownKey && ownKey !== identityPublicKey(privateKey)) {
    throw new UsageError('Your keys come from a preview of GitGone 3 and cannot sign versions.', 'ask an administrator to run gitgone user reset <email>');
  }
  if (isIdentitySecret(privateKey)) return withDevice(privateKey);
  if (!vaultKey) throw new UsageError('Your account must be upgraded before using post-quantum keys.', 'gitgone login');
  const migrated = await migrateIdentity(privateKey, vaultKey);
  info('Your keys now use post-quantum encryption.');
  return withDevice(migrated);
}

export async function unlockVault(ctx: CliContext): Promise<string> {
  const remembered = await recallVaultKey();
  if (remembered) {
    let privateKey: string | undefined;
    try {
      privateKey = unlockWithVaultKey(remembered);
    } catch {
      await forgetVaultKey();
    }
    if (privateKey) return upToDate(privateKey, remembered);
  }
  const fromDevice = await unlockWithDevice();
  if (fromDevice) return fromDevice;
  const fromEnv = process.env.GITGONE_PASSWORD;
  const password = fromEnv ?? (await askVaultPassword(ctx));
  const privateKey = unlockPrivateKey(password);
  if (!fromEnv) await rememberVault(password);
  return upToDate(privateKey, vaultKeyFromPassword(password));
}

export const DEFAULT_ENVIRONMENT = 'development';

export async function resolveEnvironment(
  ctx: CliContext,
  projectId: string,
  flag: string | undefined,
  { allowNew = false } = {},
): Promise<{ name: string; isNew: boolean }> {
  const chosen = flag || getLocalConfig()?.environment;
  if (!chosen && ctx.interactive) {
    const picked = await pickEnvironment(projectId);
    if (!picked) throw new UsageError('No environment chosen.', 'pass --env <name>');
    return picked;
  }
  const name = chosen || DEFAULT_ENVIRONMENT;
  if (!allowNew) return { name, isNew: false };
  const environments = await fetchEnvironments(projectId);
  return { name, isNew: !environments.some((environment) => environment.name === name) };
}

export async function confirmDeletion(ctx: CliContext, kind: string, name: string, confirm?: string) {
  if (confirm !== undefined) {
    if (confirm !== name) throw new UsageError(`"${confirm}" is not the name of the ${kind}: nothing was deleted.`);
    return;
  }
  if (!ctx.interactive) throw new UsageError(`Deleting a ${kind} needs its name.`, `pass --confirm ${name}`);
  const typed = await ask.text({
    message: `Type "${name}" to delete it for good`,
    validate: (value) => (value === name ? undefined : `Type exactly "${name}"`),
  });
  if (typed !== name) throw new UsageError('Deletion cancelled.');
}

export const CONFIRM_ARG = {
  confirm: { type: 'string', description: 'Name to confirm the deletion without a prompt', valueHint: 'name' },
} as const;
