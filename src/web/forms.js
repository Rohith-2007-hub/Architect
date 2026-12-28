/** Form behaviour shared by the login pages and the profile page. */
import { goToLogin } from './kit.js';

for (const b of document.querySelectorAll('[data-peek]')) {
  b.addEventListener('click', () => {
    const input = document.getElementById(b.dataset.peek);
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    b.textContent = show ? 'Hide' : 'Show';
    b.setAttribute('aria-pressed', String(show));
  });
}

/** The password rules tick themselves off while the password is typed. */
const RULES = { length: (v) => v.length >= 8, letter: (v) => /\p{L}/u.test(v), number: (v) => /\d/.test(v) };
for (const list of document.querySelectorAll('[data-rules]')) {
  const input = document.getElementById(list.dataset.rules);
  const check = () => {
    for (const li of list.children) li.classList.toggle('is-met', RULES[li.dataset.rule](input.value));
  };
  input.addEventListener('input', check);
  input.form.addEventListener('reset', () => setTimeout(check));
}

export function say(form, text, bad = false) {
  const el = form.querySelector('[data-say]');
  el.textContent = text;
  el.classList.toggle('is-bad', bad);
  el.hidden = !text;
}

export function setFieldError(input, text) {
  const field = input.closest('.field');
  let el = field.querySelector('.err');
  if (!text) {
    el?.remove();
    input.removeAttribute('aria-invalid');
    return;
  }
  if (!el) {
    el = document.createElement('span');
    el.className = 'err';
    el.id = `${input.id}Err`;
    field.append(el);
  }
  el.textContent = text;
  input.setAttribute('aria-invalid', 'true');
  input.setAttribute('aria-errormessage', el.id);
}

/** The same rules the server applies, checked early so nobody waits to hear about a typing slip. */
function problemWith(input, form) {
  const v = input.value;
  if (!v.trim()) {
    return { email: 'Enter your email address.', fullName: 'Enter your name.', confirmPassword: 'Type the password again.' }[input.name] || 'Enter your password.';
  }
  if (input.type === 'email' && !/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(v.trim())) return 'Enter a valid email address, like name@example.com.';
  if (input.autocomplete === 'new-password' && input.name !== 'confirmPassword') {
    if (v.length < 8) return 'Use at least 8 characters.';
    if (!/\p{L}/u.test(v) || !/\d/.test(v)) return 'Use at least one letter and one number.';
  }
  if (input.name === 'confirmPassword' && v !== (form.elements.newPassword || form.elements.password).value) return 'The two passwords do not match.';
  return '';
}

export function onSubmit(form, run) {
  const inputs = [...form.querySelectorAll('.field input:not([readonly])')];
  const go = form.querySelector('[type=submit]');
  for (const i of inputs) i.addEventListener('input', () => setFieldError(i, ''));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (go.getAttribute('aria-busy') === 'true') return;
    say(form, '');
    let first = null;
    for (const i of inputs) {
      const text = problemWith(i, form);
      setFieldError(i, text);
      if (text) first ||= i;
    }
    if (first) {
      first.focus();
      return;
    }
    go.setAttribute('aria-busy', 'true');
    try {
      await run(Object.fromEntries(new FormData(form)));
    } catch (err) {
      const input = err.field && form.elements[err.field];
      if (input) {
        setFieldError(input, err.message);
        input.focus();
      } else if (err.status === 401 && err.code === 'SIGN_IN') goToLogin();
      else say(form, err.message, true);
      err.shown = true;
      form.dispatchEvent(new CustomEvent('failed', { detail: err }));
    } finally {
      go.removeAttribute('aria-busy');
    }
  });
}
