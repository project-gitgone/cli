import { api, ApiError } from '@/api/client.js';
import type { Recipient, StoredSnapshot } from '@/api/types.js';
import { getConfig } from '@/lib/config.js';
import {
  decryptProjectKey,
  decryptSnapshot,
  encryptProjectKeyForUser,
  encryptSnapshot,
  generateProjectKey,
  type KeyContext,
} from '@/lib/crypto.js';
import { trustRecipient, type TrustDecision } from '@/services/trust.js';

export type Keyring = { projectId: string; base: string; environment?: string };

export const projectKeyring = (projectId: string): Keyring => ({ projectId, base: `/api/keys/${projectId}` });

export const environmentKeyring = (projectId: string, environment: string): Keyring => ({
  projectId,
  environment,
  base: `/api/projects/${projectId}/environments/${encodeURIComponent(environment)}/key`,
});

export type Key = {
  projectKey: string;
  keyVersion: number;
  scope: 'project' | 'environment';
  canSeparate: boolean;
};

type KeyResponse = { encryptedKey: string; keyVersion?: number; scope?: 'project' | 'environment'; canSeparate?: boolean };

type Rotation = { keyVersion: number; revokedTokens: number };

type Progress = (step: string) => void;

const keyContext = ({ projectId, environment }: Keyring, scope: Key['scope']): KeyContext => ({
  projectId,
  environment: scope === 'environment' ? environment : undefined,
});

const isUninitialized = (error: unknown) => error instanceof ApiError && error.code === 'KEY_NOT_INITIALIZED';

export async function setupProjectKey(projectId: string, publicKey = getConfig().publicKey) {
  if (!publicKey) throw new Error('No key on this machine. Run "gitgone login" first.');
  const encryptedKey = encryptProjectKeyForUser(generateProjectKey(), publicKey, { projectId });
  await api(`/api/keys/${projectId}/setup`, { method: 'POST', body: { encryptedKey } });
}

async function readKey(keyring: Keyring) {
  try {
    return await api<KeyResponse>(keyring.base);
  } catch (error) {
    if (!isUninitialized(error)) throw error;
    await setupProjectKey(keyring.projectId);
    return api<KeyResponse>(keyring.base);
  }
}

export const fetchKey = async (keyring: Keyring, privateKey: string): Promise<Key> => {
  const data = await readKey(keyring);
  return {
    projectKey: decryptProjectKey(data.encryptedKey, privateKey, keyContext(keyring, data.scope ?? 'project')),
    keyVersion: data.keyVersion ?? 1,
    scope: data.scope ?? 'project',
    canSeparate: !!data.canSeparate,
  };
};

export const fetchEnvironmentKey = (projectId: string, environment: string, privateKey: string) =>
  fetchKey(environmentKeyring(projectId, environment), privateKey);

export const fetchPendingRecipients = ({ base }: Keyring) => api<Recipient[]>(`${base}/pending`);

const fetchRecipients = ({ base }: Keyring) => api<Recipient[]>(`${base}/recipients`);

async function wrapFor(
  key: string,
  context: KeyContext,
  recipients: Recipient[],
  trust: TrustDecision,
  onProgress?: Progress,
) {
  const myPublicKey = getConfig().publicKey;
  for (const user of recipients) {
    if (myPublicKey && user.publicKey === myPublicKey) continue;
    onProgress?.(`Checking ${user.email}'s key...`);
    if (!(await trustRecipient(user, trust))) throw new Error(`Cancelled: ${user.email}'s key was not trusted.`);
  }
  return recipients.map((user) => ({ userId: user.id, encryptedKey: encryptProjectKeyForUser(key, user.publicKey, context) }));
}

const postRotation = ({ base }: Keyring, body: unknown) => api<Rotation>(`${base}/rotate`, { method: 'POST', body });

export async function initializeEnvironmentKey(projectId: string, environment: string, trust: TrustDecision): Promise<Key> {
  const keyring = environmentKeyring(projectId, environment);
  const projectKey = generateProjectKey();
  const result = await postRotation(keyring, {
    expectedKeyVersion: 0,
    keys: await wrapFor(projectKey, keyContext(keyring, 'environment'), await fetchRecipients(keyring), trust),
    snapshots: [],
  });
  return { projectKey, keyVersion: result.keyVersion, scope: 'environment', canSeparate: false };
}

export async function rotateKeyring(keyring: Keyring, privateKey: string, trust: TrustDecision, onProgress?: Progress) {
  const { projectId, base } = keyring;
  const { projectKey: oldKey } = await fetchKey(keyring, privateKey);

  onProgress?.('Fetching secrets history...');
  const exported = await api<{ keyVersion: number; snapshots: (StoredSnapshot & { environment: string })[] }>(
    `${base}/snapshots`,
  );
  const newKey = generateProjectKey();
  const scope = keyring.environment === undefined ? 'project' : 'environment';
  const keys = await wrapFor(newKey, keyContext(keyring, scope), await fetchRecipients(keyring), trust, onProgress);

  onProgress?.('Re-encrypting secrets history...');
  const snapshots = exported.snapshots.map((snapshot) => {
    const content = decryptSnapshot(snapshot, oldKey, { projectId, environment: snapshot.environment });
    const encrypted = encryptSnapshot(content, newKey, {
      projectId,
      environment: snapshot.environment,
      version: snapshot.version,
    });
    return { id: snapshot.id, ...encrypted };
  });

  onProgress?.('Uploading new key...');
  return postRotation(keyring, { expectedKeyVersion: exported.keyVersion, keys, snapshots });
}

export async function shareKeyring(keyring: Keyring, privateKey: string, pending: Recipient[], trust: TrustDecision) {
  const { projectKey, keyVersion, scope } = await fetchKey(keyring, privateKey);
  let shared = 0;
  for (const user of pending) {
    if (!(await trustRecipient(user, trust))) continue;
    await api(`${keyring.base}/share`, {
      method: 'POST',
      body: { targetUserId: user.id, encryptedKey: encryptProjectKeyForUser(projectKey, user.publicKey, keyContext(keyring, scope)),
        keyVersion,
      },
    });
    shared++;
  }
  return shared;
}
