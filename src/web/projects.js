import { goToLogin } from './kit.js';
import { drawCards, drawEmpty, drawFailed, drawWaiting, keepLoaded, listen, listenNew } from './projectCards.js';

const list = document.getElementById('list');
const search = document.getElementById('search');
let projects = [];

function draw() {
  // Searching a handful of cards is slower than looking at them.
  search.hidden = projects.length < 7 && !search.value;
  if (!projects.length) {
    drawEmpty(list);
    return;
  }
  const words = search.value.trim().toLowerCase();
  const found = projects.filter((p) => p.name.toLowerCase().includes(words));
  if (found.length) drawCards(list, found);
  else list.innerHTML = '<div class="empty"><h3>Nothing matches</h3><p>Try another name.</p></div>';
}

const reload = keepLoaded({
  waiting: () => drawWaiting(list, 8),
  failed: (err, retry) => (err.status === 401 ? goToLogin() : drawFailed(list, err, retry)),
  done(found) {
    projects = found;
    list.setAttribute('aria-busy', 'false');
    draw();
  },
});
search.addEventListener('input', draw);
listen(list, () => projects, reload);
listenNew();
