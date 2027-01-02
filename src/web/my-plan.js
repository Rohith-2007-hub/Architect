/** The one plan of this account. Plans kept from before there was only one are listed under it. */
import { goToLogin } from './kit.js';
import { drawCards, drawEmpty, drawFailed, drawWaiting, keepLoaded, listen } from './planCards.js';

const box = document.getElementById('plan');
const older = document.getElementById('older');
let plans = [];

const reload = keepLoaded({
  waiting: () => drawWaiting(box),
  failed: (err, retry) => (err.status === 401 ? goToLogin() : drawFailed(box, err, retry)),
  done(list) {
    plans = list;
    box.setAttribute('aria-busy', 'false');
    if (list.length) drawCards(box, list.slice(0, 1));
    else drawEmpty(box);
    older.hidden = list.length < 2;
    drawCards(document.getElementById('olderList'), list.slice(1));
  },
});
for (const root of [box, older]) listen(root, () => plans, reload);
