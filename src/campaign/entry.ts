import { loginFormat, loginPasswordMinimum, newPasswordMinimum, normalizeLogin, passwordMaximum, validPassword } from './auth';
import { campaignUrl, CampaignRequestError } from './client';
import { moduleIcon } from '../ui/icons';

type Field = 'login' | 'password' | 'confirmPassword';
type AuthMode = 'sign-in' | 'register' | 'credentials';

export function authForm(mode: AuthMode): string {
  const signup = mode !== 'sign-in';
  const action = mode === 'sign-in' ? 'Войти' : mode === 'register' ? 'Зарегистрироваться' : 'Настроить вход';
  const field = (name: Field, label: string, attrs: string, hint = '') => {
    const id = `campaign-${mode}-${name}`;
    return `<div class="auth-field">
      <label for="${id}">${label}</label>
      <input id="${id}" name="${name}" required ${attrs} aria-describedby="${id}-error${hint ? ' ' + id + '-hint' : ''}">
      <span class="auth-error" id="${id}-error" role="status" hidden></span>
      ${hint ? `<small id="${id}-hint">${hint}</small>` : ''}
    </div>`;
  };
  return `<form id="campaign-${mode}" class="campaign-form auth-form" novalidate>
    ${field('login', 'Логин', 'autocomplete="username" autocapitalize="none" spellcheck="false" autocorrect="off" enterkeyhint="next"',
      `Например, master-01. ${loginFormat}`)}
    ${field('password', 'Пароль', `type="password" autocomplete="${signup ? 'new' : 'current'}-password" enterkeyhint="${signup ? 'next' : 'go'}"`,
      signup ? `От ${newPasswordMinimum} до ${passwordMaximum} символов. Дефисы разрешены.` : '')}
    ${signup ? field('confirmPassword', 'Повтори пароль', 'type="password" autocomplete="new-password" enterkeyhint="go"') : ''}
    <span class="auth-error" data-auth-failure role="status" tabindex="-1" hidden></span>
    <button type="submit" class="btn btn--primary">${action}</button>
  </form>`;
}

function setError(input: HTMLInputElement, text: string): void {
  const error = input.form!.querySelector<HTMLElement>(`#${input.id}-error`)!;
  error.textContent = text;
  error.hidden = !text;
  if (text) input.setAttribute('aria-invalid', 'true');
  else input.removeAttribute('aria-invalid');
}

function validationError(input: HTMLInputElement): string {
  const form = input.form!;
  const signup = form.id !== 'campaign-sign-in';
  const value = input.value;
  if (input.name === 'login') {
    if (!value.trim()) return 'Введите логин.';
    if (value.normalize('NFKC').includes('@')) return 'Введите игровой логин без @. Адрес почты не подходит.';
    if (!normalizeLogin(value)) return 'Проверьте длину и символы логина. Начните с буквы или цифры.';
  } else if (input.name === 'password') {
    if (!value) return 'Введите пароль.';
    const minimum = signup ? newPasswordMinimum : loginPasswordMinimum;
    if (!validPassword(value) || value.length < minimum) return `Пароль должен содержать от ${minimum} до ${passwordMaximum} символов.`;
  } else if (input.name === 'confirmPassword') {
    if (!value) return 'Повторите пароль.';
    if (value !== form.querySelector<HTMLInputElement>('[name=password]')!.value) return 'Пароли не совпадают.';
  }
  return '';
}

export function bindAuthValidation(root: HTMLElement): void {
  root.addEventListener('input', event => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.form?.matches('.auth-form')) return;
    input.form.querySelector<HTMLElement>('[data-auth-failure]')!.hidden = true;
    if (input.hasAttribute('aria-invalid') || input.name === 'login' && input.value.includes('@')) {
      setError(input, validationError(input));
    }
    if (input.name === 'password' || input.name === 'confirmPassword') {
      const confirm = input.form.querySelector<HTMLInputElement>('[name=confirmPassword]');
      if (confirm?.value) setError(confirm, validationError(confirm));
    }
  });
}

function focusError(input: HTMLInputElement): void {
  input.focus({ preventScroll: true });
  input.parentElement!.scrollIntoView({ block: 'center', behavior: 'instant' });
}

export function validateAuth(form: HTMLFormElement): boolean {
  form.querySelector<HTMLElement>('[data-auth-failure]')!.hidden = true;
  const inputs = form.querySelectorAll('input');
  for (const input of inputs) setError(input, validationError(input));
  const first = form.querySelector<HTMLInputElement>('[aria-invalid=true]');
  if (first) focusError(first);
  return !first;
}

export function showAuthFailure(form: HTMLFormElement, error: unknown): void {
  if (error instanceof CampaignRequestError && error.status === 409 && form.id !== 'campaign-sign-in') {
    const login = form.querySelector<HTMLInputElement>('[name=login]')!;
    setError(login, error.message);
    focusError(login);
    return;
  }
  const notice = form.querySelector<HTMLElement>('[data-auth-failure]')!;
  if (error instanceof CampaignRequestError && error.status === 401 && form.id === 'campaign-sign-in') {
    notice.textContent = 'Неверный логин или пароль.';
  } else {
    notice.textContent = error instanceof CampaignRequestError && error.status < 500
      ? error.message : 'Нет связи с сервером кампании. Попробуйте ещё раз или выберите локальный режим.';
  }
  notice.hidden = false;
  notice.focus();
}

export function localModes(): string {
  return `<nav class="campaign-modes" aria-label="Игра без аккаунта">
    <h2>Без аккаунта</h2>
    <a href="${campaignUrl('map', 'training')}" aria-labelledby="entry-lesson">
      ${moduleIcon('conveyor')}<span><strong id="entry-lesson">Обучение кампании</strong><small>Соберите линию и доставьте первый заказ</small></span>
    </a>
    <a href="${campaignUrl('map', 'solo')}" aria-labelledby="entry-solo">
      ${moduleIcon('generator')}<span><strong id="entry-solo">Одиночная кампания</strong><small>Управляйте фракцией в игре против ИИ</small></span>
    </a>
    <a href="${campaignUrl('workshop')}" aria-labelledby="entry-workshop">
      ${moduleIcon('processor')}<span><strong id="entry-workshop">Локальная мастерская</strong><small>Стройте свободно в 3D или AR</small></span>
    </a>
  </nav>`;
}
