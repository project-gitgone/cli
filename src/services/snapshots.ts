import { api, ApiError, isNotFound } from '@/api/client.js';
import type { HistoryEntry, StoredSnapshot } from '@/api/types.js';
import { getConfig, setConfig } from '@/lib/config.js';
import { decryptSnapshot, encryptSnapshot, type EncryptedSnapshot } from '@/lib/crypto.js';
import type { Key } from '@/services/keyring.js';
import { openVersion, sealVersion, SIGNED_CRYPTO_VERSION, type SignatureCheck } from '@/services/signatures.js';
import { askToTrustSigner } from '@/ui/trust.js';
import { warn } from '@/ui/messages.js';

const query = (projectId: string, environment: string) =>
  new URLSearchParams({ projectId, env: environment }).toString();

export const assertFreshVersion = (projectId: string, environment: string, version: number) => {
  const key = `${projectId}:${environment}`;
  const seen = getConfig().seenVersions ?? {};
  if (seen[key] !== undefined && version < seen[key]) {
    throw new Error(
      `The server returned v${version} but v${seen[key]} was already seen for "${environment}". Refusing to continue: this may be a rollback attack.`,
    );
  }
  setConfig('seenVersions', { ...seen, [key]: Math.max(version, seen[key] ?? 0) });
};

const signerTrust: SignatureCheck = { trust: askToTrustSigner };

export async function readVersion(
  snapshot: EncryptedSnapshot,
  projectKey: string,
  projectId: string,
  environment: string,
  check: SignatureCheck = signerTrust,
) {
  const raw = decryptSnapshot(snapshot, projectKey, { projectId, environment });
  return openVersion(raw, snapshot.cryptoVersion, { projectId, environment, version: snapshot.version }, check);
}

export async function decryptLatest(snapshot: EncryptedSnapshot, projectKey: string, projectId: string, environment: string) {
  const { content, signer } = await readVersion(snapshot, projectKey, projectId, environment);
  assertFreshVersion(projectId, environment, snapshot.version);
  if (!signer) warn(`v${snapshot.version} of "${environment}" is not signed: its author cannot be verified.`, 'the next gitgone push signs it');
  return content;
}

export const fetchHistory = (projectId: string, environment: string) =>
  api<HistoryEntry[]>(`/api/secrets/history?${query(projectId, environment)}`);

export async function fetchLatest(projectId: string, environment: string, mode?: 'memory') {
  try {
    return await api<StoredSnapshot | null>(
      `/api/secrets/latest?${query(projectId, environment)}${mode ? `&mode=${mode}` : ''}`,
    );
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

export const fetchVersion = (snapshotId: string, mode?: 'memory') =>
  api<StoredSnapshot>(`/api/secrets/version/${snapshotId}${mode ? `?mode=${mode}` : ''}`);

async function latestVersion(projectId: string, environment: string) {
  try {
    return (await fetchHistory(projectId, environment))[0]?.version ?? 0;
  } catch (error) {
    if (isNotFound(error)) return 0;
    throw error;
  }
}

export async function pushSnapshot(
  projectId: string,
  environment: string,
  content: string,
  key: Pick<Key, 'projectKey' | 'keyVersion'> & { scope?: Key['scope'] },
  privateKey: string,
  options: { rollbackOf?: string } = {},
) {
  const version = (await latestVersion(projectId, environment)) + 1;
  const sealed = await sealVersion(content, { projectId, environment, version }, privateKey);
  const encryptedData = encryptSnapshot(sealed, key.projectKey, { projectId, environment, version });

  const snapshot = await api<{ id: string; version: number }>('/api/secrets', {
    method: 'POST',
    body: {
      projectId,
      environment,
      cryptoVersion: SIGNED_CRYPTO_VERSION,
      version,
      keyScope: key.scope ?? 'project',
      ...(options.rollbackOf ? { rollbackOf: options.rollbackOf } : {}),
      keyVersion: key.keyVersion,
      encryptedData,
    },
  });

  assertFreshVersion(projectId, environment, snapshot.version);
  return snapshot;
}

const isMemoryOnly = (error: unknown) => error instanceof ApiError && error.code === 'MEMORY_ONLY';

export async function inMemoryIfRequired<T>(read: (mode?: 'memory') => Promise<T>) {
  try {
    return { value: await read(), memoryOnly: false };
  } catch (error) {
    if (!isMemoryOnly(error)) throw error;
    return { value: await read('memory'), memoryOnly: true };
  }
}

export async function readLatest(projectId: string, environment: string, key: Pick<Key, 'projectKey'>) {
  const snapshot = await fetchLatest(projectId, environment, 'memory');
  if (!snapshot) return null;
  return { version: snapshot.version, content: await decryptLatest(snapshot, key.projectKey, projectId, environment) };
}
