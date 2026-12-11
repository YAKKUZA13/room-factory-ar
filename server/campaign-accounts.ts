import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';

export interface CampaignAccount {
  id: string;
  login: string;
  salt: string;
  hash: string;
}

export interface CampaignSession {
  id: string;
  expiresAt: number;
}

const sessionLifetime = 30 * 24 * 60 * 60 * 1000;

export function normalizeLogin(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const login = value.normalize('NFKC').trim().toLowerCase();
  return /^[\p{L}\p{N}][\p{L}\p{N}._-]{2,31}$/u.test(login) ? login : undefined;
}

export function validPassword(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 10 && value.length <= 128;
}

function hashPassword(password: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, Buffer.from(salt, 'base64url'), 32, { N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export async function makeAccount(id: string, login: string, password: string): Promise<CampaignAccount> {
  const salt = randomBytes(24).toString('base64url');
  const hash = (await hashPassword(password, salt)).toString('base64url');
  return { id, login, salt, hash };
}

const dummySalt = randomBytes(24).toString('base64url');
const dummyHash = randomBytes(32);

export async function checkPassword(account: CampaignAccount | undefined, password: string): Promise<boolean> {
  const actual = await hashPassword(password, account?.salt ?? dummySalt);
  const expected = account ? Buffer.from(account.hash, 'base64url') : dummyHash;
  return expected.length === actual.length && timingSafeEqual(expected, actual) && !!account;
}

export function newSession(id: string, now: number): [key: string, session: CampaignSession] {
  return [randomBytes(32).toString('base64url'), { id, expiresAt: now + sessionLifetime }];
}
