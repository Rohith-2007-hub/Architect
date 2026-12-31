/** "Share on WhatsApp": a link that shows the plan, on paper and in 3D, to whoever gets it. */
import { packPlan } from '../web/shareLink.js';
import { plotSize, toast } from '../web/kit.js';

/** `getPlan` gives { input, option } and may take a moment, or throw an Error with a message to show. */
export function sharePlan({ about, getPlan }) {
  const box = document.createElement('dialog');
  box.className = 'box share-box';
  box.setAttribute('aria-labelledby', 'shareTitle');
  box.innerHTML = `<h2 id="shareTitle">Share this plan</h2>
    <p>Anyone with the link can see the plan and walk through the house in 3D. They cannot change it, and it does not show your name.</p>
    <label class="box-field">Link<input readonly value="Making the link…"></label>
    <p class="box-note" hidden>The website is running only on this computer now, so the link opens only here. It will work for others once the website is online.</p>
    <p class="box-error" role="alert" hidden></p>
    <div class="box-actions"><button class="btn btn-quiet" type="button" data-close>Close</button><button class="btn btn-quiet" type="button" data-copy disabled>Copy link</button><a class="btn btn-main" target="_blank" rel="noopener noreferrer" aria-disabled="true">Send on WhatsApp</a></div>`;
  const link = box.querySelector('input');
  const send = box.querySelector('a');
  const copy = box.querySelector('[data-copy]');
  box.querySelector('[data-close]').addEventListener('click', () => box.close());
  box.addEventListener('close', () => box.remove());
  send.addEventListener('click', () => { if (send.href) box.close(); });
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(link.value);
      toast('Link copied.');
      box.close();
    } catch {
      link.select(); // the person can copy it with the keyboard or a long press
    }
  });
  document.body.append(box);
  box.showModal();

  Promise.resolve().then(getPlan).then(packPlan).then((code) => {
    link.value = `${location.origin}/view#${code}`;
    send.href = `https://wa.me/?text=${encodeURIComponent(`Have a look at this house plan (${about}). You can open it in 3D: ${link.value}`)}`;
    send.removeAttribute('aria-disabled');
    copy.disabled = false;
    box.querySelector('.box-note').hidden = !['localhost', '127.0.0.1'].includes(location.hostname);
    send.focus();
  }).catch((err) => {
    link.closest('label').hidden = true;
    const error = box.querySelector('.box-error');
    error.textContent = err.isForPeople ? err.message : 'The link could not be made in this browser. Please try another one.';
    error.hidden = false;
  });
}

export const forPeople = (message) => Object.assign(new Error(message), { isForPeople: true });

export const aboutPlan = (i, plot) => `${plotSize(plot)} plot, ${i.facing} facing${i.bhk ? `, ${i.bhk} BHK` : ''}`;
