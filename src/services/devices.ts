import os from 'node:os';
import { api, ApiError } from '@/api/client.js';
import type { AuthResult } from '@/api/types.js';
import { deleteConfig, getConfig, setConfig } from '@/lib/config.js';
import {
  generateDeviceAuthKey,
  generateKeyPair,
  isIdentityPublicKey,
  openWithHardwareSecret,
  pairingSafetyCode,
  sealWithHardwareSecret,
  signDeviceLogin,
  unwrapIdentity,
  wrapIdentity,
} from '@/lib/crypto.js';
import { enrollSecurityKey, SecurityKeyError, securityKeySecret, type SecurityKeyCredential } from '@/services/fido2.js';
import { warn } from '@/ui/messages.js';
import { forgetDeviceSecrets, forgetVaultKey, keychainEnabled, recallDeviceSecrets, rememberDeviceSecrets } from '@/services/keychain.js';
import { fetchMe, saveSession } from '@/services/session.js';

type DeviceSecrets = { authKey: string; kemKey: string };
type DeviceLogin = AuthResult & { encryptedIdentity: string };

export type Device = { id: string; name: string; createdAt: string; lastUsedAt: string | null; current: boolean };

const POLL_MS = 2000;
const PAIRING_MS = 10 * 60 * 1000;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const newDeviceKeys = () => {
  const auth = generateDeviceAuthKey();
  const kem = generateKeyPair();
  return {
    secrets: { authKey: auth.privateKey, kemKey: kem.privateKey } satisfies DeviceSecrets,
    authPublicKey: auth.publicKey,
    kemPublicKey: kem.publicKey,
  };
};

export const deviceName = () => os.hostname() || 'this machine';

type ProtectedSecrets = SecurityKeyCredential & { protection: 'fido2'; sealed: string };

let unsealed: { deviceId: string; secrets: DeviceSecrets } | null = null;

async function readSecrets(deviceId: string, userId: string, raw: string): Promise<DeviceSecrets> {
  const stored = JSON.parse(raw) as DeviceSecrets | ProtectedSecrets;
  if (!('protection' in stored)) return stored;
  if (unsealed?.deviceId === deviceId) return unsealed.secrets;
  const secret = await securityKeySecret(stored);
  const secrets = JSON.parse(openWithHardwareSecret(stored.sealed, secret, Buffer.from(stored.salt, 'base64'), userId)) as DeviceSecrets;
  unsealed = { deviceId, secrets };
  return secrets;
}

async function storedDevice() {
  const device = getConfig().device;
  const raw = device && (await recallDeviceSecrets());
  return device && raw ? { ...device, secrets: await readSecrets(device.id, device.userId, raw) } : null;
}

async function unlockedDevice() {
  try {
    return await storedDevice();
  } catch (error) {
    if (!(error instanceof SecurityKeyError)) throw error;
    warn(error.message, 'your password still works');
    return null;
  }
}

const requireStoredDevice = async () => {
  const device = await storedDevice();
  if (!device) throw new Error('This machine is not registered yet: unlock your vault once with "gitgone pull" or "gitgone login".');
  return device;
};

export async function protectDevice() {
  const device = await requireStoredDevice();
  if (device.protection) return false;
  const enrolled = await enrollSecurityKey(getConfig().userEmail ?? device.userId);
  const secret = await securityKeySecret(enrolled, enrolled.path);
  const record: ProtectedSecrets = {
    protection: 'fido2',
    credentialId: enrolled.credentialId,
    salt: enrolled.salt,
    sealed: sealWithHardwareSecret(JSON.stringify(device.secrets), secret, Buffer.from(enrolled.salt, 'base64'), device.userId),
  };
  if (!(await rememberDeviceSecrets(device.userId, JSON.stringify(record)))) {
    throw new Error('Could not save the keys of this machine in the system keychain.');
  }
  setConfig('device', { id: device.id, userId: device.userId, protection: 'fido2' });
  await forgetVaultKey();
  return true;
}

export async function unprotectDevice() {
  const device = await requireStoredDevice();
  if (!device.protection) return false;
  if (!(await rememberDeviceSecrets(device.userId, JSON.stringify(device.secrets)))) {
    throw new Error('Could not save the keys of this machine in the system keychain.');
  }
  setConfig('device', { id: device.id, userId: device.userId });
  return true;
}

export async function forgetDevice({ revoke = false } = {}) {
  const device = getConfig().device;
  if (revoke && device) {
    await api(`/api/devices/${device.id}`, { method: 'DELETE' }).catch(() => undefined);
  }
  await forgetDeviceSecrets();
  deleteConfig('device');
}

const isRevoked = (error: unknown) =>
  error instanceof ApiError && (error.status === 401 || error.status === 404);

export async function registerDevice(identitySecret: string) {
  const { user } = await fetchMe();
  if (!isIdentityPublicKey(user.publicKey) || !keychainEnabled()) return false;
  const { secrets, authPublicKey, kemPublicKey } = newDeviceKeys();
  if (!(await rememberDeviceSecrets(user.id, JSON.stringify(secrets)))) return false;
  const device = await api<{ id: string }>('/api/devices', {
    method: 'POST',
    body: { name: deviceName(), authPublicKey, encryptedIdentity: wrapIdentity(identitySecret, kemPublicKey, user.id) },
  });
  setConfig('device', { id: device.id, userId: user.id });
  return true;
}

export async function unlockWithDevice(): Promise<string | null> {
  const device = await unlockedDevice();
  if (!device) return null;
  try {
    const { encryptedIdentity } = await api<{ encryptedIdentity: string }>(`/api/devices/${device.id}/identity`);
    return unwrapIdentity(encryptedIdentity, device.secrets.kemKey, device.userId);
  } catch (error) {
    if (isRevoked(error)) await forgetDevice();
    return null;
  }
}

async function signIn(deviceId: string, secrets: DeviceSecrets) {
  const { nonce } = await api<{ nonce: string }>('/api/auth/device/challenge', {
    method: 'POST',
    body: { deviceId },
    requireAuth: false,
  });
  return api<DeviceLogin>('/api/auth/device/login', {
    method: 'POST',
    body: { deviceId, nonce, signature: signDeviceLogin(secrets.authKey, deviceId, nonce) },
    requireAuth: false,
  });
}

export async function loginWithDevice(): Promise<AuthResult | null> {
  const device = await unlockedDevice();
  if (!device) return null;
  try {
    const result = await signIn(device.id, device.secrets);
    unwrapIdentity(result.encryptedIdentity, device.secrets.kemKey, device.userId);
    saveSession(result);
    return result;
  } catch (error) {
    if (isRevoked(error)) await forgetDevice();
    return null;
  }
}

export const fetchDevices = () => api<Device[]>('/api/devices');

export const renameDevice = (id: string, name: string) =>
  api<Device>(`/api/devices/${id}`, { method: 'PATCH', body: { name } });

export async function revokeDevice(id: string) {
  await api(`/api/devices/${id}`, { method: 'DELETE' });
  if (getConfig().device?.id === id) await forgetDevice();
}

type Pairing = { status: string; deviceName: string | null; authPublicKey: string | null; kemPublicKey: string | null };

export const openPairing = () => api<{ id: string; code: string }>('/api/devices/pairings', { method: 'POST' });

export async function waitForClaim(id: string) {
  const deadline = Date.now() + PAIRING_MS;
  while (Date.now() < deadline) {
    const pairing = await api<Pairing>(`/api/devices/pairings/${id}`);
    if (pairing.status === 'claimed') return pairing as Pairing & { deviceName: string; authPublicKey: string; kemPublicKey: string };
    await wait(POLL_MS);
  }
  throw new Error('The pairing code expired. Run "gitgone device pair" again.');
}

export async function approvePairing(id: string, identitySecret: string, kemPublicKey: string) {
  const { user } = await fetchMe();
  await api(`/api/devices/pairings/${id}/approve`, {
    method: 'POST',
    body: { wrappedIdentity: wrapIdentity(identitySecret, kemPublicKey, user.id) },
  });
}

type Collected = { status: 'waiting' } | { status: 'approved'; deviceId: string; userId: string; wrappedIdentity: string };

export async function claimPairing(code: string) {
  if (!keychainEnabled()) throw new Error('Pairing needs the system keychain. Run "gitgone config set keychain on" first.');
  const keys = newDeviceKeys();
  const claim = await api<{ id: string; secret: string }>('/api/devices/pairings/claim', {
    method: 'POST',
    body: { code, name: deviceName(), authPublicKey: keys.authPublicKey, kemPublicKey: keys.kemPublicKey },
    requireAuth: false,
  });
  return { ...claim, keys, safetyCode: pairingSafetyCode(code, keys.authPublicKey, keys.kemPublicKey) };
}

export async function completePairing(claim: Awaited<ReturnType<typeof claimPairing>>) {
  const deadline = Date.now() + PAIRING_MS;
  while (Date.now() < deadline) {
    const result = await api<Collected>(`/api/devices/pairings/${claim.id}/collect`, {
      method: 'POST',
      body: { secret: claim.secret },
      requireAuth: false,
    });
    if (result.status === 'approved') {
      unwrapIdentity(result.wrappedIdentity, claim.keys.secrets.kemKey, result.userId);
      const login = await signIn(result.deviceId, claim.keys.secrets);
      saveSession(login);
      setConfig('device', { id: result.deviceId, userId: result.userId });
      if (!(await rememberDeviceSecrets(result.userId, JSON.stringify(claim.keys.secrets)))) {
        await forgetDevice({ revoke: true });
        throw new Error('Could not save the keys of this machine in the system keychain.');
      }
      return login;
    }
    await wait(POLL_MS);
  }
  throw new Error('The pairing code expired. Run "gitgone device pair" again on the other machine.');
}
