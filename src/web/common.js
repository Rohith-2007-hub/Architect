/** Runs on every page: the phone menu, the signed-in person's name and picture, and logging out. */
import { api, showError } from './kit.js';

const menu = document.querySelector('.menu-btn');
menu?.addEventListener('click', () => {
  const open = menu.getAttribute('aria-expanded') !== 'true';
  menu.setAttribute('aria-expanded', String(open));
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && menu?.getAttribute('aria-expanded') === 'true') {
    menu.setAttribute('aria-expanded', 'false');
    menu.focus();
  }
});
// The account options close like any menu: with Escape, or a press anywhere else.
const mine = document.querySelector('.me');
document.addEventListener('click', (e) => {
  if (mine?.open && !mine.contains(e.target)) mine.open = false;
});
mine?.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || !mine.open) return;
  mine.open = false;
  mine.querySelector('summary').focus();
  e.stopPropagation();
});
document.getElementById('siteNav')?.addEventListener('click', (e) => {
  if (e.target.closest('a')) menu?.setAttribute('aria-expanded', 'false');
});

export function paintFace(el, account) {
  el.textContent = account.avatarUrl ? '' : (account.fullName || account.email || '?').trim().charAt(0).toUpperCase();
  el.style.backgroundImage = account.avatarUrl ? `url("${account.avatarUrl}")` : '';
}

export function paintMe(account) {
  for (const el of document.querySelectorAll('[data-face]')) paintFace(el, account);
  for (const el of document.querySelectorAll('[data-me-name]')) el.textContent = account.fullName.split(' ')[0] || 'Account';
}

/** Shared by every page that shows the signed-in person, so it is fetched once. */
export const me = document.querySelector('[data-logout]') ? api('/api/account').then((r) => r.account) : null;
me?.then(paintMe, showError);

for (const b of document.querySelectorAll('[data-logout]')) {
  b.addEventListener('click', async () => {
    try {
      await api('/api/auth/logout', { method: 'POST', body: {} });
      location.assign('/');
    } catch (err) {
      showError(err);
    }
  });
}

// A page brought back by the Back button after logging out must not show old private content.
window.addEventListener('pageshow', (e) => {
  if (e.persisted && document.querySelector('[data-logout]')) location.reload();
});
