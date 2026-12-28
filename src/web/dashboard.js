import { me } from './common.js';
import { goToLogin, toast } from './kit.js';
import { drawCards, drawEmpty, drawFailed, drawWaiting, keepLoaded, listen, listenNew } from './projectCards.js';

const recent = document.getElementById('recent');
const SHOWN = 4;
let projects = [];

if (new URLSearchParams(location.search).get('notice') === 'password-saved') {
  toast('Your new password is saved.');
  history.replaceState(null, '', '/dashboard');
}

me.then((a) => {
  if (a.fullName) document.getElementById('hello').textContent = `Welcome, ${a.fullName.split(' ')[0]}`;
}).catch(() => {});

const reload = keepLoaded({
  waiting: () => drawWaiting(recent),
  failed: (err, retry) => (err.status === 401 ? goToLogin() : drawFailed(recent, err, retry)),
  done(list) {
    projects = list;
    recent.setAttribute('aria-busy', 'false');
    const all = document.getElementById('allLink');
    all.hidden = list.length <= SHOWN;
    all.textContent = `See all ${list.length}`;
    if (list.length) drawCards(recent, list.slice(0, SHOWN));
    else drawEmpty(recent);
  },
});
listen(recent, () => projects, reload);
listenNew();

/** The same live model as the homepage, building itself beside the start button. */
async function showHouse() {
  const host = document.getElementById('beginHouse');
  const phone = matchMedia('(max-width: 860px)');
  const { createHouse } = await import('./house3d.js');
  const place = () => ({ shift: phone.matches ? 0 : 0.46 });
  const house = await createHouse(host, {
    goal: { dusk: 0.35, az: 0.78, el: 0.4, dist: 41, y: 2.4, ...place() },
    start: { t: 0, el: 1, dusk: 0 },
  });
  house.pace = 4;
  phone.addEventListener('change', () => house.set(place()));
  host.classList.add('is-ready');
}
showHouse().catch((err) => console.warn('3D is not available here.', err));
