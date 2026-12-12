import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

export interface CampaignAccount {
  id: string;
  login: string;
  salt: string;
  hash: string;
  kdf?: 'scrypt-v2';
  trainingCompletedAt?: number;
}

export interface CampaignSession {
  id: string;
  expiresAt: number;
}

const sessionLifetime = 30 * 24 * 60 * 60 * 1000;

function hashPassword(password: string, salt: string, legacy = false): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, Buffer.from(salt, 'base64url'), 32, { N: 32_768, r: 8, p: legacy ? 1 : 3, maxmem: 64 * 1024 * 1024 }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export async function makeAccount(id: string, login: string, password: string): Promise<CampaignAccount> {
  const salt = randomBytes(24).toString('base64url');
  const hash = (await hashPassword(password, salt)).toString('base64url');
  return { id, login, salt, hash, kdf: 'scrypt-v2' };
}

const dummySalt = randomBytes(24).toString('base64url');
const dummyHash = randomBytes(32);

export async function checkPassword(account: CampaignAccount | undefined, password: string): Promise<boolean> {
  const actual = await hashPassword(password, account?.salt ?? dummySalt, !!account && !account.kdf);
  const expected = account ? Buffer.from(account.hash, 'base64url') : dummyHash;
  return expected.length === actual.length && timingSafeEqual(expected, actual) && !!account;
}

export function newSession(id: string, now: number): [key: string, session: CampaignSession] {
  return [randomBytes(32).toString('base64url'), { id, expiresAt: now + sessionLifetime }];
}
