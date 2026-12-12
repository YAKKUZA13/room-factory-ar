export const newPasswordMinimum = 15;
export const passwordMaximum = 128;
export const campaignSetupRequired = 'campaign-setup-required';

// Existing accounts can predate the current registration minimum.
export const loginPasswordMinimum = 10;
export const loginFormat = 'От 3 до 32 символов. Начните с буквы или цифры. Допустимы точка, дефис и подчёркивание.';

export function normalizeLogin(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const login = value.normalize('NFKC').trim().toLowerCase();
  return /^[\p{L}\p{N}][\p{L}\p{N}._-]{2,31}$/u.test(login) ? login : undefined;
}

export function validPassword(value: unknown): value is string {
  return typeof value === 'string' && value.length >= loginPasswordMinimum && value.length <= passwordMaximum;
}
