import type { Recipient } from '@/api/types.js';
import { getConfig, setConfig } from '@/lib/config.js';
import { identityPublicKey, signVersion, verifyVersion, type VersionContext, type VersionSigner } from '@/lib/crypto.js';
import { fetchMe } from '@/services/session.js';
import { trustRecipient, type TrustDecision } from '@/services/trust.js';

export const SIGNED_CRYPTO_VERSION = 3;

type Envelope = { content: string; signer: VersionSigner & { publicKey: string }; signature: string };

export type SignatureCheck = { trust: TrustDecision } | { trust: 'signature-only' };

export class VersionSignatureError extends Error {}

const versionKey = ({ projectId, environment }: VersionContext) => `${projectId}:${environment}`;

async function currentSigner(): Promise<VersionSigner> {
  const { userId, userEmail } = getConfig();
  if (userId && userEmail) return { id: userId, email: userEmail };
  const { user } = await fetchMe();
  setConfig('userId', user.id);
  return { id: user.id, email: user.email };
}

export async function sealVersion(content: string, context: VersionContext, privateKey: string) {
  const signer = { ...(await currentSigner()), publicKey: identityPublicKey(privateKey) };
  const signature = signVersion(privateKey, context, signer, content);
  return JSON.stringify({ content, signer, signature } satisfies Envelope);
}

const parseEnvelope = (raw: string): Envelope | null => {
  try {
    const value = JSON.parse(raw);
    const { content, signer, signature } = value ?? {};
    const valid =
      typeof content === 'string' &&
      typeof signature === 'string' &&
      typeof signer?.id === 'string' &&
      typeof signer?.email === 'string' &&
      typeof signer?.publicKey === 'string';
    return valid ? value : null;
  } catch {
    return null;
  }
};

const rememberSigned = (context: VersionContext) => {
  const signed = getConfig().signedVersions ?? {};
  const key = versionKey(context);
  setConfig('signedVersions', { ...signed, [key]: Math.max(context.version, signed[key] ?? 0) });
};

function acceptUnsigned(context: VersionContext) {
  const lastSigned = getConfig().signedVersions?.[versionKey(context)];
  if (lastSigned !== undefined && context.version > lastSigned) {
    throw new VersionSignatureError(
      `v${context.version} of "${context.environment}" is not signed, although v${lastSigned} was. Refusing to use it: it may have been forged.`,
    );
  }
}

async function trustSigner(signer: Envelope['signer'], check: SignatureCheck) {
  if (check.trust === 'signature-only') return;
  if (signer.publicKey === getConfig().publicKey) return;
  const recipient: Recipient = { id: signer.id, email: signer.email, publicKey: signer.publicKey };
  let trusted: boolean;
  try {
    trusted = await trustRecipient(recipient, check.trust);
  } catch (error) {
    throw new VersionSignatureError(error instanceof Error ? error.message : String(error));
  }
  if (!trusted) throw new VersionSignatureError(`The key that signed this version of ${signer.email} is not trusted.`);
}

export async function openVersion(raw: string, cryptoVersion: number | undefined, context: VersionContext, check: SignatureCheck) {
  if (cryptoVersion !== SIGNED_CRYPTO_VERSION) {
    acceptUnsigned(context);
    return { content: raw, signer: null };
  }
  const envelope = parseEnvelope(raw);
  if (!envelope || !verifyVersion(envelope.signer.publicKey, context, envelope.signer, envelope.content, envelope.signature)) {
    throw new VersionSignatureError(
      `The signature of v${context.version} of "${context.environment}" is invalid. Refusing to use it: it may have been forged.`,
    );
  }
  await trustSigner(envelope.signer, check);
  rememberSigned(context);
  return { content: envelope.content, signer: { id: envelope.signer.id, email: envelope.signer.email } };
}
