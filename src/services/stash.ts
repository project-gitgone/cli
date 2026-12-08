import crypto from 'node:crypto';
import { getConfig, setConfig, type StashEntry } from '@/lib/config.js';
import {
  decryptProjectKey,
  decryptSnapshot,
  encryptProjectKeyForUser,
  encryptSnapshot,
  generateProjectKey,
} from '@/lib/crypto.js';

const scope = (entry: Pick<StashEntry, 'projectId' | 'environment'>) => ({
  projectId: entry.projectId,
  environment: `stash:${entry.environment}`,
});

export const folderStashes = (projectId: string) =>
  (getConfig().stashes ?? []).filter((entry) => entry.folder === process.cwd() && entry.projectId === projectId);

export function saveStash(projectId: string, environment: string, baseVersion: number | null, content: string) {
  const { publicKey } = getConfig();
  if (!publicKey) throw new Error('No key on this machine. Run "gitgone login" first.');
  const key = generateProjectKey();
  const encrypted = encryptSnapshot(content, key, { ...scope({ projectId, environment }), version: 0 });
  const entry: StashEntry = {
    id: crypto.randomUUID(),
    folder: process.cwd(),
    projectId,
    environment,
    baseVersion,
    createdAt: new Date().toISOString(),
    encryptedKey: encryptProjectKeyForUser(key, publicKey, scope({ projectId, environment })),
    data: { ciphertext: encrypted.ciphertext, iv: encrypted.iv, tag: encrypted.authTag, version: 0, cryptoVersion: 2 },
  };
  setConfig('stashes', [...(getConfig().stashes ?? []), entry]);
  return entry;
}

export const openStash = (entry: StashEntry, privateKey: string) =>
  decryptSnapshot(entry.data, decryptProjectKey(entry.encryptedKey, privateKey, scope(entry)), scope(entry));

export const dropStash = (id: string) =>
  setConfig(
    'stashes',
    (getConfig().stashes ?? []).filter((entry) => entry.id !== id),
  );

export const rewrapStashes = (privateKey: string, publicKey: string) =>
  (getConfig().stashes ?? []).map((entry) => ({
    ...entry,
    encryptedKey: encryptProjectKeyForUser(decryptProjectKey(entry.encryptedKey, privateKey, scope(entry)), publicKey, scope(entry)),
  }));
