/** Profile, picture, password and account settings. */
import { me, paintMe } from './common.js';
import { api, ask, showError, toast } from './kit.js';
import { onSubmit } from './forms.js';

const profileForm = document.getElementById('profileForm');
const passwordForm = document.getElementById('passwordForm');
const picture = document.getElementById('picture');
const dropPicture = document.getElementById('dropPicture');
let account = null;

function show(next) {
  account = next;
  paintMe(account);
  document.getElementById('idName').textContent = account.fullName || 'Your profile';
  document.getElementById('idEmail').textContent = account.email;
  dropPicture.hidden = !account.avatarUrl;
}

me.then((a) => {
  show(a);
  profileForm.elements.fullName.value = a.fullName;
  profileForm.elements.email.value = a.email;
  passwordForm.hidden = !a.hasPassword;
  document.getElementById('noPassword').hidden = a.hasPassword;
  if (a.memberSince) {
    document.getElementById('since').textContent = `Account opened on ${new Date(a.memberSince).toLocaleDateString('en-IN', { day: 'numeric', month: 'long', year: 'numeric' })}.`;
  }
}).catch(() => {});

onSubmit(profileForm, async (v) => {
  const r = await api('/api/account', { method: 'PATCH', body: { fullName: v.fullName } });
  show({ ...account, fullName: r.fullName });
  toast('Changes saved.');
});

onSubmit(passwordForm, async (v) => {
  await api('/api/account/password', { method: 'POST', body: { currentPassword: v.currentPassword, newPassword: v.newPassword } });
  passwordForm.reset();
  toast('Password changed. Other devices are logged out.');
});

/** Cut to a small square here, which also drops the photo's hidden details such as its location. */
async function shrink(file) {
  const img = await createImageBitmap(file).catch(() => null);
  if (!img) throw new Error('That picture could not be opened. Choose a JPG, PNG or WebP.');
  const side = Math.min(img.width, img.height);
  const canvas = Object.assign(document.createElement('canvas'), { width: 384, height: 384 });
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, 384, 384);
  ctx.drawImage(img, (img.width - side) / 2, (img.height - side) / 2, side, side, 0, 0, 384, 384);
  return new Promise((done) => canvas.toBlob(done, 'image/jpeg', 0.88));
}

picture.addEventListener('change', async () => {
  const file = picture.files[0];
  picture.value = '';
  if (!file) return;
  try {
    const r = await api('/api/account/avatar', { method: 'PUT', body: await shrink(file) });
    show({ ...account, avatarUrl: r.avatarUrl });
    toast('Picture saved.');
  } catch (err) {
    showError(err);
  }
});

dropPicture.addEventListener('click', async () => {
  try {
    await api('/api/account/avatar', { method: 'DELETE', body: {} });
    show({ ...account, avatarUrl: null });
    toast('Picture removed.');
  } catch (err) {
    showError(err);
  }
});

document.getElementById('deleteAccount').addEventListener('click', async () => {
  const done = await ask({
    title: 'Delete your account?',
    text: 'Your profile, projects, plans and 3D houses will be deleted for good. Type your email address to confirm.',
    confirm: 'Delete my account',
    danger: true,
    field: { label: 'Email', max: 254, empty: 'Type your email address.' },
    run: (value) => api('/api/account', { method: 'DELETE', body: { confirmEmail: value } }),
  });
  if (done) location.assign('/');
});

/** The side list follows the page. */
const links = [...document.querySelectorAll('.setup-nav a')];
const parts = links.map((a) => document.querySelector(a.hash));
function mark() {
  const atEnd = innerHeight + scrollY >= document.documentElement.scrollHeight - 4;
  let on = parts.findLastIndex((el) => el.getBoundingClientRect().top < innerHeight * 0.4);
  if (atEnd && scrollY > 0) on = links.length - 1;
  links.forEach((a, i) => (i === Math.max(0, on) ? a.setAttribute('aria-current', 'true') : a.removeAttribute('aria-current')));
}
addEventListener('scroll', mark, { passive: true });
mark();
