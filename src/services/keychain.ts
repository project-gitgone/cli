import { AsyncEntry } from '@napi-rs/keyring';
import { getConfig, getServerUrl } from '@/lib/config.js';

export type SecretStore = {
  get(account: string): Promise<string | undefined>;
  set(account: string, value: string): Promise<void>;
  delete(account: string): Promise<void>;
};

const SERVICE = 'gitgone';

const systemStore: SecretStore = {
  get: async (account) => (await new AsyncEntry(SERVICE, account).getPassword()) ?? undefined,
  set: (account, value) => new AsyncEntry(SERVICE, account).setPassword(value),
  delete: async (account) => {
    await new AsyncEntry(SERVICE, account).deletePassword();
  },
};

let store: SecretStore = systemStore;

export const setSecretStore = (next: SecretStore) => {
  store = next;
};

export const keychainEnabled = () => getConfig().keychain !== false;

const legacyAccountName = () => {
  const email = getConfig().userEmail;
  return email ? `${email}@${getServerUrl()}` : null;
};

const vaultAccount = () => {
  const { userEmail, kdfParams } = getConfig();
  return userEmail && kdfParams ? `${userEmail}#vault:${kdfParams.salt}` : null;
};

async function readBack(account: string, value: string) {
  await store.set(account, value);
  return (await store.get(account)) === value;
}

async function recallLegacyVaultKey(account: string) {
  const legacy = legacyAccountName();
  if (!legacy) return null;
  const value = await store.get(legacy);
  if (!value) return null;
  if (await readBack(account, value)) await store.delete(legacy).catch(() => undefined);
  return value;
}

export async function recallVaultKey(): Promise<Buffer | null> {
  const account = vaultAccount();
  if (!account || !keychainEnabled()) return null;
  try {
    const value = (await store.get(account)) ?? (await recallLegacyVaultKey(account));
    return value ? Buffer.from(value, 'base64') : null;
  } catch {
    return null;
  }
}

export async function rememberVaultKey(vaultKey: Buffer): Promise<boolean> {
  const account = vaultAccount();
  if (!account || !keychainEnabled()) return false;
  try {
    return await readBack(account, vaultKey.toString('base64'));
  } catch {
    return false;
  }
}

async function forget(account: string | null) {
  if (!account) return;
  try {
    await store.delete(account);
  } catch {
    return;
  }
}

export async function forgetVaultKey() {
  await forget(vaultAccount());
  await forget(legacyAccountName());
}

const deviceAccount = (userId = getConfig().device?.userId) => (userId ? `device:${userId}` : null);

export async function recallDeviceSecrets(): Promise<string | null> {
  const account = deviceAccount();
  if (!account || !keychainEnabled()) return null;
  try {
    return (await store.get(account)) ?? null;
  } catch {
    return null;
  }
}

export async function rememberDeviceSecrets(userId: string, value: string): Promise<boolean> {
  const account = deviceAccount(userId);
  if (!account || !keychainEnabled()) return false;
  try {
    return await readBack(account, value);
  } catch {
    return false;
  }
}

export async function forgetDeviceSecrets() {
  await forget(deviceAccount());
}
