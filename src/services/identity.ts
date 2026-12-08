import { api } from '@/api/client.js';
import type { AuthUser } from '@/api/types.js';
import { setConfig } from '@/lib/config.js';
import {
  decryptProjectKey,
  decryptVaultV2,
  encryptProjectKeyForUser,
  encryptVaultV2,
  generateKeyPair,
  isIdentityPublicKey,
  signContinuity,
  type KeyContext,
} from '@/lib/crypto.js';
import { fetchMe, saveUser } from '@/services/session.js';
import { rewrapStashes } from '@/services/stash.js';

type HeldKeys = {
  projectKeys: { projectId: string; encryptedKey: string }[];
  environmentKeys: { environmentId: string; projectId: string; environment: string; encryptedKey: string }[];
};

type Vault = { encryptedPrivateKey: string };

const rewrap = (encryptedKey: string, legacyPrivateKey: string, publicKey: string, context: KeyContext) =>
  encryptProjectKeyForUser(decryptProjectKey(encryptedKey, legacyPrivateKey, context), publicKey, context);

async function adoptMigratedIdentity(legacyPrivateKey: string, publicKey: string, vaultKey: Buffer) {
  const { encryptedPrivateKey } = await api<Vault>('/api/keys/vault');
  const privateKey = decryptVaultV2(encryptedPrivateKey, vaultKey);
  setConfig('stashes', rewrapStashes(legacyPrivateKey, publicKey));
  setConfig('publicKey', publicKey);
  setConfig('encryptedPrivateKey', encryptedPrivateKey);
  return privateKey;
}

export async function migrateIdentity(legacyPrivateKey: string, vaultKey: Buffer): Promise<string> {
  const { user } = await fetchMe();
  if (isIdentityPublicKey(user.publicKey)) return adoptMigratedIdentity(legacyPrivateKey, user.publicKey!, vaultKey);

  const { publicKey, privateKey } = generateKeyPair();
  const held = await api<HeldKeys>('/api/keys/mine');
  const stashes = rewrapStashes(legacyPrivateKey, publicKey);
  const result = await api<{ user: AuthUser }>('/api/keys/migrate', {
    method: 'POST',
    body: {
      publicKey,
      encryptedPrivateKey: encryptVaultV2(privateKey, vaultKey),
      continuity: signContinuity(legacyPrivateKey, user.id, publicKey),
      projectKeys: held.projectKeys.map(({ projectId, encryptedKey }) => ({
        projectId,
        encryptedKey: rewrap(encryptedKey, legacyPrivateKey, publicKey, { projectId }),
      })),
      environmentKeys: held.environmentKeys.map(({ environmentId, projectId, environment, encryptedKey }) => ({
        environmentId,
        encryptedKey: rewrap(encryptedKey, legacyPrivateKey, publicKey, { projectId, environment }),
      })),
    },
  });
  saveUser(result.user);
  setConfig('stashes', stashes);
  return privateKey;
}
