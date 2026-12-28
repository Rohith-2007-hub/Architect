/** Log in, create an account, and reset a password. */
import { api, showError, toast } from './kit.js';
import { onSubmit, say } from './forms.js';
import './gateHouse.js';

const form = document.querySelector('[data-form]');
const query = new URLSearchParams(location.search);
const next = query.get('next') || '';

const NOTICES = {
  'signed-out': ['Please log in again to continue.'],
  verified: ['Your email is verified. Log in to continue.'],
  'link-expired': ['That link has expired or was already used. Try again.', true],
  'other-browser': ['Open the reset link in the same browser you asked from. You can ask for a new one here.', true],
  'google-off': ['Google login is not available right now. Use your email instead.', true],
  'password-saved': ['Your new password is saved.'],
};
const notice = NOTICES[query.get('notice')];
if (notice) say(form, ...notice);

if (next) {
  for (const a of document.querySelectorAll('[data-keep-next]')) a.search = new URLSearchParams({ next });
}

const google = document.querySelector('[data-google]');
if (google) {
  api('/api/auth/options')
    .then((r) => {
      google.hidden = !r.google;
      if (next) google.querySelector('a').search = new URLSearchParams({ next });
    })
    .catch(() => {});
}

function showSent(email) {
  const after = document.querySelector('[data-after]');
  document.querySelector('[data-before]').hidden = true;
  after.querySelector('[data-sent-to]').textContent = email;
  after.hidden = false;
  after.focus();
}

const resend = (email) => api('/api/auth/resend', { method: 'POST', body: { email } });

const RUN = {
  async login(v) {
    const r = await api('/api/auth/login', { method: 'POST', body: { email: v.email, password: v.password, remember: v.remember === 'on', next } });
    location.assign(r.next);
  },
  async register(v) {
    const r = await api('/api/auth/register', { method: 'POST', body: v });
    if (r.signedIn) location.assign('/dashboard');
    else showSent(v.email.trim());
  },
  async forgot(v) {
    await api('/api/auth/forgot', { method: 'POST', body: { email: v.email } });
    showSent(v.email.trim());
  },
  async reset(v) {
    await api('/api/auth/reset', { method: 'POST', body: { password: v.password } });
    location.assign('/dashboard?notice=password-saved');
  },
};
onSubmit(form, RUN[form.dataset.form]);

// Logging in before verifying: offer the email again right where the message is.
form.addEventListener('failed', (e) => {
  if (e.detail.code !== 'NOT_VERIFIED') return;
  const email = form.elements.email.value.trim();
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'link-btn';
  b.textContent = 'Send the email again';
  b.addEventListener('click', async () => {
    try {
      await resend(email);
      say(form, 'We sent it again. Open the link in this browser.');
    } catch (err) {
      showError(err);
    }
  });
  form.querySelector('[data-say]').append(' ', b);
});

document.querySelector('[data-resend]')?.addEventListener('click', async (e) => {
  const b = e.currentTarget;
  b.disabled = true;
  try {
    await resend(form.elements.email.value.trim());
    toast('Email sent again.');
    setTimeout(() => (b.disabled = false), 60000);
  } catch (err) {
    showError(err);
    b.disabled = false;
  }
});
