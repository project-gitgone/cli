import crypto from 'node:crypto';
import { ml_kem768_x25519 as xwing } from '@noble/post-quantum/hybrid.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';

const VAULT_ALGO = 'aes-256-gcm';
const SECRET_ALGO = 'aes-256-gcm';
const PBKDF2_ITERATIONS = 100000;
const PBKDF2_KEYLEN = 32;
const PBKDF2_DIGEST = 'sha256';

export type KeyPair = {
  publicKey: string;
  privateKey: string;
};

const IDENTITY_PUBLIC_PREFIX = 'gg3:';
const IDENTITY_SECRET_PREFIX = 'gg3sk:';
const WRAP_PREFIX = 'v3';
const WRAP_INFO = 'gitgone/v3/keyring';
const CONTINUITY_INFO = 'gitgone/v3/continuity';

const SIGNING_INFO = 'gitgone/v3/signing';
const VERSION_INFO = 'gitgone/v3/version';
const KEM_PUBLIC_LENGTH = 1216;
const SIGNING_PUBLIC_LENGTH = 1952;

const signingKeys = (seed: Uint8Array) =>
  ml_dsa65.keygen(new Uint8Array(crypto.hkdfSync('sha256', seed, Buffer.alloc(0), SIGNING_INFO, 32)));

const identityPublicBytes = (seed: Uint8Array) =>
  Buffer.concat([xwing.keygen(seed).publicKey, signingKeys(seed).publicKey]);

export const generateKeyPair = (): KeyPair => {
  const seed = new Uint8Array(crypto.randomBytes(32));
  return {
    publicKey: IDENTITY_PUBLIC_PREFIX + identityPublicBytes(seed).toString('base64url'),
    privateKey: IDENTITY_SECRET_PREFIX + Buffer.from(seed).toString('base64url'),
  };
};

const decodedLength = (key: string) => Buffer.from(key.slice(IDENTITY_PUBLIC_PREFIX.length), 'base64url').length;

export const isIdentityPublicKey = (key: string | null | undefined) =>
  !!key?.startsWith(IDENTITY_PUBLIC_PREFIX) && decodedLength(key) === KEM_PUBLIC_LENGTH + SIGNING_PUBLIC_LENGTH;

export const isIdentitySecret = (key: string) => key.startsWith(IDENTITY_SECRET_PREFIX);

const identityBytes = (key: string, prefix: string) => {
  if (!key.startsWith(prefix)) throw new Error('This key is not a post-quantum key. Update the GitGone CLI and log in again.');
  return new Uint8Array(Buffer.from(key.slice(prefix.length), 'base64url'));
};

const publicPart = (publicKey: string, start: number, length: number) => {
  if (!isIdentityPublicKey(publicKey)) throw new Error('This public key comes from a preview of GitGone 3: an administrator must reset its owner with "gitgone user reset".');
  return identityBytes(publicKey, IDENTITY_PUBLIC_PREFIX).subarray(start, start + length);
};

const kemPublicKey = (publicKey: string) => publicPart(publicKey, 0, KEM_PUBLIC_LENGTH);

export const identityPublicKey = (identitySecret: string) =>
  IDENTITY_PUBLIC_PREFIX + identityPublicBytes(identityBytes(identitySecret, IDENTITY_SECRET_PREFIX)).toString('base64url');

export type VersionContext = { projectId: string; environment: string; version: number };
export type VersionSigner = { id: string; email: string };

const versionMessage = ({ projectId, environment, version }: VersionContext, signer: VersionSigner, content: string) =>
  new Uint8Array(Buffer.from(`${VERSION_INFO}\0${projectId}\0${environment}\0${version}\0${signer.id}\0${signer.email}\0${content}`));

export const signVersion = (identitySecret: string, context: VersionContext, signer: VersionSigner, content: string) =>
  Buffer.from(
    ml_dsa65.sign(versionMessage(context, signer, content), signingKeys(identityBytes(identitySecret, IDENTITY_SECRET_PREFIX)).secretKey),
  ).toString('base64url');

export const verifyVersion = (
  publicKey: string,
  context: VersionContext,
  signer: VersionSigner,
  content: string,
  signature: string,
) => {
  try {
    return ml_dsa65.verify(
      new Uint8Array(Buffer.from(signature, 'base64url')),
      versionMessage(context, signer, content),
      publicPart(publicKey, KEM_PUBLIC_LENGTH, SIGNING_PUBLIC_LENGTH),
    );
  } catch {
    return false;
  }
};

export type KeyContext = { projectId: string; environment?: string };

const wrapAad = ({ projectId, environment = '' }: KeyContext) =>
  Buffer.from(`${WRAP_INFO}\0${projectId}\0${environment}`);

const wrapCipherKey = (sharedSecret: Uint8Array, kemCiphertext: Uint8Array) =>
  Buffer.from(crypto.hkdfSync('sha256', sharedSecret, kemCiphertext, WRAP_INFO, 32));

export const encryptProjectKeyForUser = (projectKey: string, recipientPublicKey: string, context: KeyContext) => {
  const { cipherText, sharedSecret } = xwing.encapsulate(kemPublicKey(recipientPublicKey));
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(SECRET_ALGO, wrapCipherKey(sharedSecret, cipherText), iv);
  cipher.setAAD(wrapAad(context));
  const sealed = Buffer.concat([cipher.update(projectKey, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return [WRAP_PREFIX, Buffer.from(cipherText), iv, sealed].map((part) =>
    typeof part === 'string' ? part : part.toString('base64url'),
  ).join('.');
};

const decryptLegacyProjectKey = (encrypted: string, privateKeyPem: string) =>
  crypto
    .privateDecrypt(
      { key: privateKeyPem, padding: crypto.constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' },
      Buffer.from(encrypted, 'base64'),
    )
    .toString('utf8');

export const decryptProjectKey = (encrypted: string, privateKey: string, context: KeyContext) => {
  const parts = encrypted.split('.');
  if (parts[0] !== WRAP_PREFIX) return decryptLegacyProjectKey(encrypted, privateKey);
  if (parts.length !== 4) throw new Error('Invalid key format');
  const [kemCiphertext, iv, sealed] = parts.slice(1).map((part) => Buffer.from(part, 'base64url'));
  const sharedSecret = xwing.decapsulate(new Uint8Array(kemCiphertext), identityBytes(privateKey, IDENTITY_SECRET_PREFIX));
  const decipher = crypto.createDecipheriv(SECRET_ALGO, wrapCipherKey(sharedSecret, kemCiphertext), iv);
  decipher.setAAD(wrapAad(context));
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]).toString('utf8');
};

const continuityMessage = (userId: string, publicKey: string) =>
  Buffer.from(`${CONTINUITY_INFO}\0${userId}\0${publicKey}`);

export const signContinuity = (legacyPrivateKeyPem: string, userId: string, publicKey: string) =>
  crypto
    .sign('sha256', continuityMessage(userId, publicKey), {
      key: legacyPrivateKeyPem,
      padding: crypto.constants.RSA_PKCS1_PSS_PADDING,
    })
    .toString('base64');

export const verifyContinuity = (legacyPublicKeyPem: string, userId: string, publicKey: string, signature: string) => {
  try {
    return crypto.verify(
      'sha256',
      continuityMessage(userId, publicKey),
      { key: legacyPublicKeyPem, padding: crypto.constants.RSA_PKCS1_PSS_PADDING },
      Buffer.from(signature, 'base64'),
    );
  } catch {
    return false;
  }
};

const deriveKeyFromPassphrase = (passphrase: string, salt: string): Buffer => {
  return crypto.pbkdf2Sync(passphrase, salt, PBKDF2_ITERATIONS, PBKDF2_KEYLEN, PBKDF2_DIGEST);
};

export const encryptVault = (privateKey: string, passphrase: string) => {
  const salt = crypto.randomBytes(16).toString('hex');
  const key = deriveKeyFromPassphrase(passphrase, salt);
  const iv = crypto.randomBytes(12);

  const cipher = crypto.createCipheriv(VAULT_ALGO, key, iv);
  let encrypted = cipher.update(privateKey, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');

  return {
    encryptedPrivateKey: `${iv.toString('hex')}:${authTag}:${encrypted}`,
    salt,
    algo: VAULT_ALGO,
  };
};

export const decryptVault = (encryptedBundle: string, passphrase: string, salt: string) => {
  const [ivHex, authTagHex, encryptedHex] = encryptedBundle.split(':');
  if (!ivHex || !authTagHex || !encryptedHex) throw new Error('Invalid vault format');

  const key = deriveKeyFromPassphrase(passphrase, salt);
  const decipher = crypto.createDecipheriv(VAULT_ALGO, key, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(authTagHex, 'hex'));

  let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
  decrypted += decipher.final('utf8');

  return decrypted;
};

export const generateProjectKey = () => crypto.randomBytes(32).toString('base64url');

export const publicKeyFingerprint = (publicKey: string) => {
  const bytes = publicKey.startsWith(IDENTITY_PUBLIC_PREFIX)
    ? identityBytes(publicKey, IDENTITY_PUBLIC_PREFIX)
    : crypto.createPublicKey(publicKey).export({ type: 'spki', format: 'der' });
  const hex = crypto.createHash('sha256').update(bytes).digest('hex').toUpperCase();
  return hex.match(/.{4}/g)!.join(' ');
};

export const encryptSecret = (text: string, projectKey: string) => {
  const key = crypto.createHash('sha256').update(projectKey).digest();

  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(SECRET_ALGO, key, iv);

  let encrypted = cipher.update(text, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');

  return {
    ciphertext: encrypted,
    iv: iv.toString('hex'),
    authTag: authTag,
  };
};

export type KdfParams = {
  algo: 'scrypt';
  salt: string;
  N: number;
  r: number;
  p: number;
};

const ACCOUNT_AUTH_INFO = 'gitgone/v2/auth';
const ACCOUNT_VAULT_INFO = 'gitgone/v2/vault';
const VAULT_V2_AAD = Buffer.from('gitgone/v2/vault');
const MIN_KDF = { N: 2 ** 17, r: 8, p: 1, saltBytes: 16 };
const MAX_KDF = { N: 2 ** 20, r: 16, p: 4 };

export const createKdfParams = (): KdfParams => ({
  algo: 'scrypt',
  salt: crypto.randomBytes(MIN_KDF.saltBytes).toString('base64'),
  N: MIN_KDF.N,
  r: MIN_KDF.r,
  p: MIN_KDF.p,
});

export const assertKdfParams = (kdf: KdfParams) => {
  const isInt = (value: unknown) => Number.isInteger(value);
  if (
    !kdf ||
    kdf.algo !== 'scrypt' ||
    !isInt(kdf.N) || kdf.N < MIN_KDF.N || kdf.N > MAX_KDF.N ||
    !isInt(kdf.r) || kdf.r < MIN_KDF.r || kdf.r > MAX_KDF.r ||
    !isInt(kdf.p) || kdf.p < MIN_KDF.p || kdf.p > MAX_KDF.p ||
    Buffer.from(kdf.salt ?? '', 'base64').length < MIN_KDF.saltBytes
  ) {
    throw new Error('The server sent unsafe key derivation parameters. Aborting.');
  }
};

export const deriveAccountKeys = (password: string, kdf: KdfParams) => {
  assertKdfParams(kdf);
  const masterKey = crypto.scryptSync(
    password.normalize('NFKC'),
    Buffer.from(kdf.salt, 'base64'),
    32,
    { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: 256 * kdf.N * kdf.r },
  );
  const derive = (info: string) =>
    Buffer.from(crypto.hkdfSync('sha256', masterKey, Buffer.alloc(0), info, 32));

  return {
    authKey: derive(ACCOUNT_AUTH_INFO).toString('base64url'),
    vaultKey: derive(ACCOUNT_VAULT_INFO),
  };
};

export const encryptVaultV2 = (privateKey: string, vaultKey: Buffer) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(VAULT_ALGO, vaultKey, iv);
  cipher.setAAD(VAULT_V2_AAD);

  let encrypted = cipher.update(privateKey, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');

  return `${iv.toString('hex')}:${authTag}:${encrypted}`;
};

export const decryptVaultV2 = (encryptedBundle: string, vaultKey: Buffer) => {
  const [ivHex, authTagHex, encryptedHex] = encryptedBundle.split(':');
  if (!ivHex || !authTagHex || !encryptedHex) throw new Error('Invalid vault format');

  const decipher = crypto.createDecipheriv(VAULT_ALGO, vaultKey, Buffer.from(ivHex, 'hex'));
  decipher.setAAD(VAULT_V2_AAD);
  decipher.setAuthTag(Buffer.from(authTagHex, 'hex'));

  let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
  decrypted += decipher.final('utf8');

  return decrypted;
};

const TOKEN_AUTH_INFO = 'gitgone/v2/token-auth';
const TOKEN_ENC_INFO = 'gitgone/v2/token-enc';
const TOKEN_WRAP_AAD = Buffer.from('gitgone/v2/token-project-key');

export const generateTokenSecret = () => crypto.randomBytes(32).toString('base64url');

export const deriveTokenKeys = (tokenSecret: string) => {
  const ikm = Buffer.from(tokenSecret, 'base64url');
  const derive = (info: string) =>
    Buffer.from(crypto.hkdfSync('sha256', ikm, Buffer.alloc(0), info, 32));

  return {
    authVerifier: derive(TOKEN_AUTH_INFO).toString('base64url'),
    encryptionKey: derive(TOKEN_ENC_INFO),
  };
};

export const encryptWithTokenV2 = (text: string, tokenSecret: string) => {
  const { encryptionKey } = deriveTokenKeys(tokenSecret);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(SECRET_ALGO, encryptionKey, iv);
  cipher.setAAD(TOKEN_WRAP_AAD);

  let encrypted = cipher.update(text, 'utf8', 'hex');
  encrypted += cipher.final('hex');
  const authTag = cipher.getAuthTag().toString('hex');

  return `${iv.toString('hex')}:${authTag}:${encrypted}`;
};

export const decryptWithTokenV2 = (bundle: string, tokenSecret: string) => {
  const [ivHex, authTagHex, encryptedHex] = bundle.split(':');
  if (!ivHex || !authTagHex || !encryptedHex) throw new Error('Invalid token key format');
  const decipher = crypto.createDecipheriv(SECRET_ALGO, deriveTokenKeys(tokenSecret).encryptionKey, Buffer.from(ivHex, 'hex'));
  decipher.setAAD(TOKEN_WRAP_AAD);
  decipher.setAuthTag(Buffer.from(authTagHex, 'hex'));
  return decipher.update(encryptedHex, 'hex', 'utf8') + decipher.final('utf8');
};

export const decryptSecret = (ciphertext: string, iv: string, authTag: string, projectKey: string) => {
  const key = crypto.createHash('sha256').update(projectKey).digest();

  const decipher = crypto.createDecipheriv(SECRET_ALGO, key, Buffer.from(iv, 'hex'));
  decipher.setAuthTag(Buffer.from(authTag, 'hex'));

  let decrypted = decipher.update(ciphertext, 'hex', 'utf8');
  decrypted += decipher.final('utf8');

  return decrypted;
};

export type SnapshotContext = { projectId: string; environment: string; version: number };

export type EncryptedSnapshot = {
  ciphertext: string;
  iv: string;
  tag: string;
  version: number;
  cryptoVersion?: number;
};

const SNAPSHOT_INFO = 'gitgone/v2/snapshot';

const snapshotKey = (projectKey: string) =>
  Buffer.from(crypto.hkdfSync('sha256', Buffer.from(projectKey, 'utf8'), Buffer.alloc(0), SNAPSHOT_INFO, 32));

const snapshotAad = ({ projectId, environment, version }: SnapshotContext) =>
  Buffer.from(`${SNAPSHOT_INFO}|${projectId}|${environment}|${version}`);

export const encryptSnapshot = (text: string, projectKey: string, context: SnapshotContext) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(SECRET_ALGO, snapshotKey(projectKey), iv);
  cipher.setAAD(snapshotAad(context));

  let encrypted = cipher.update(text, 'utf8', 'hex');
  encrypted += cipher.final('hex');

  return {
    ciphertext: encrypted,
    iv: iv.toString('hex'),
    authTag: cipher.getAuthTag().toString('hex'),
  };
};

export const decryptSnapshot = (
  snapshot: EncryptedSnapshot,
  projectKey: string,
  expected: { projectId: string; environment: string },
) => {
  if (snapshot.cryptoVersion !== 2 && snapshot.cryptoVersion !== 3) {
    return decryptSecret(snapshot.ciphertext, snapshot.iv, snapshot.tag, projectKey);
  }

  const decipher = crypto.createDecipheriv(SECRET_ALGO, snapshotKey(projectKey), Buffer.from(snapshot.iv, 'hex'));
  decipher.setAAD(snapshotAad({ ...expected, version: snapshot.version }));
  decipher.setAuthTag(Buffer.from(snapshot.tag, 'hex'));

  let decrypted = decipher.update(snapshot.ciphertext, 'hex', 'utf8');
  decrypted += decipher.final('utf8');

  return decrypted;
};

export const generateDeviceAuthKey = () =>
  crypto.generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });

export const signDeviceLogin = (authPrivateKey: string, deviceId: string, nonce: string) =>
  crypto.sign(null, Buffer.from(`gitgone/v3/login\0${deviceId}\0${nonce}`), authPrivateKey).toString('base64');

const identityContext = (userId: string): KeyContext => ({ projectId: `identity:${userId}` });

export const wrapIdentity = (identitySecret: string, devicePublicKey: string, userId: string) =>
  encryptProjectKeyForUser(identitySecret, devicePublicKey, identityContext(userId));

export const unwrapIdentity = (wrapped: string, deviceSecret: string, userId: string) =>
  decryptProjectKey(wrapped, deviceSecret, identityContext(userId));

export const pairingSafetyCode = (code: string, authPublicKey: string, kemPublicKey: string) =>
  crypto
    .createHash('sha256')
    .update(`gitgone/v3/pairing\0${code.toUpperCase().replace(/[^A-Z0-9]/g, '')}\0${authPublicKey}\0${kemPublicKey}`)
    .digest('hex')
    .slice(0, 16)
    .toUpperCase()
    .match(/.{4}/g)!
    .join(' ');

const SHARE_AAD = Buffer.from('gitgone/share/v1');

export const encryptShare = (text: string) => {
  const key = crypto.randomBytes(32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(SECRET_ALGO, key, iv);
  cipher.setAAD(SHARE_AAD);
  const sealed = Buffer.concat([cipher.update(text, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return { payload: `v1.${iv.toString('base64url')}.${sealed.toString('base64url')}`, key: key.toString('base64url') };
};

export const decryptShare = (payload: string, key: string) => {
  const [version, iv, sealed] = payload.split('.');
  if (version !== 'v1' || !iv || !sealed) throw new Error('Invalid shared secret format');
  const bytes = Buffer.from(sealed, 'base64url');
  const decipher = crypto.createDecipheriv(SECRET_ALGO, Buffer.from(key, 'base64url'), Buffer.from(iv, 'base64url'));
  decipher.setAAD(SHARE_AAD);
  decipher.setAuthTag(bytes.subarray(bytes.length - 16));
  return Buffer.concat([decipher.update(bytes.subarray(0, bytes.length - 16)), decipher.final()]).toString('utf8');
};

export const generateSecretValue = () => crypto.randomBytes(32).toString('base64url');

const HARDWARE_SEAL_INFO = 'gitgone/v3/device-seal';

const hardwareSealKey = (hardwareSecret: Buffer, salt: Buffer) =>
  Buffer.from(crypto.hkdfSync('sha256', hardwareSecret, salt, HARDWARE_SEAL_INFO, 32));

const hardwareSealAad = (userId: string) => Buffer.from(`${HARDWARE_SEAL_INFO}\0${userId}`);

export const sealWithHardwareSecret = (text: string, hardwareSecret: Buffer, salt: Buffer, userId: string) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv(SECRET_ALGO, hardwareSealKey(hardwareSecret, salt), iv);
  cipher.setAAD(hardwareSealAad(userId));
  const sealed = Buffer.concat([cipher.update(text, 'utf8'), cipher.final(), cipher.getAuthTag()]);
  return `${iv.toString('base64url')}.${sealed.toString('base64url')}`;
};

export const openWithHardwareSecret = (bundle: string, hardwareSecret: Buffer, salt: Buffer, userId: string) => {
  const [iv, sealed] = bundle.split('.').map((part) => Buffer.from(part, 'base64url'));
  const decipher = crypto.createDecipheriv(SECRET_ALGO, hardwareSealKey(hardwareSecret, salt), iv);
  decipher.setAAD(hardwareSealAad(userId));
  decipher.setAuthTag(sealed.subarray(sealed.length - 16));
  return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - 16)), decipher.final()]).toString('utf8');
};
