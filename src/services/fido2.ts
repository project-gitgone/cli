import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { info } from '@/ui/messages.js';

const RELYING_PARTY = 'gitgone-cli';

export class SecurityKeyError extends Error {}

export type SecurityKeyCredential = { credentialId: string; salt: string };

const random = () => crypto.randomBytes(32).toString('base64');

function run(command: string, args: string[], input: string[]) {
  return new Promise<string[]>((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'ignore'] });
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    child.on('error', (error: NodeJS.ErrnoException) =>
      reject(
        new SecurityKeyError(
          error.code === 'ENOENT'
            ? 'The FIDO2 tools are not installed: install libfido2 (package fido2-tools or libfido2).'
            : 'Could not talk to the security key.',
        ),
      ),
    );
    child.on('close', (code) => {
      if (code === 0) resolve(output.split(/\r?\n/).filter((line) => line.length > 0));
      else reject(new SecurityKeyError('The security key did not answer: was it touched in time?'));
    });
    child.stdin.end(`${input.join('\n')}\n`);
  });
}

async function authenticators() {
  const lines = await run('fido2-token', ['-L'], []);
  const paths = lines.map((line) => {
    const end = line.indexOf(': vendor=');
    return end === -1 ? line.split(': ')[0] : line.slice(0, end);
  });
  if (paths.length === 0) throw new SecurityKeyError('No security key found: plug it in and retry.');
  return paths;
}

export async function enrollSecurityKey(userName: string): Promise<SecurityKeyCredential & { path: string }> {
  const [path] = await authenticators();
  info('Touch your security key to register it.');
  const created = await run('fido2-cred', ['-M', '-h', path], [random(), RELYING_PARTY, userName, random()]);
  const credentialId = created[4];
  if (!credentialId) throw new SecurityKeyError('The security key does not support the hmac-secret extension.');
  return { credentialId, salt: crypto.randomBytes(32).toString('base64'), path };
}

const assertion = async (path: string, { credentialId, salt }: SecurityKeyCredential) => {
  const lines = await run('fido2-assert', ['-G', '-h', '-t', 'up=true', path], [random(), RELYING_PARTY, credentialId, salt]);
  const secret = Buffer.from(lines.at(-1) ?? '', 'base64');
  if (secret.length < 32) throw new SecurityKeyError('The security key did not return its secret.');
  return secret;
};

export async function securityKeySecret(credential: SecurityKeyCredential, path?: string): Promise<Buffer> {
  info('Touch your security key to unlock this machine.');
  const candidates = path ? [path] : await authenticators();
  for (const candidate of candidates) {
    try {
      return await assertion(candidate, credential);
    } catch {
      continue;
    }
  }
  throw new SecurityKeyError('The security key of this machine did not answer: plug it in, touch it, and retry.');
}
