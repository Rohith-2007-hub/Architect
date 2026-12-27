/** The words beside the construction animation: a list of stages and a caption. */

import { STAGES } from './constructionTimeline.js';

export class ConstructionPanel {
  constructor(overlay, { onSkip }) {
    this.overlay = overlay;
    const list = document.createElement('div');
    list.className = 'v3d-build-steps';
    list.innerHTML = `<h4 class="v3d-section-title">Building your house</h4>
      <ol>${STAGES.map((s) => `<li data-stage="${s.id}">${s.title}</li>`).join('')}</ol>`;
    overlay.querySelector('#v3dSidebar').prepend(list);

    const caption = document.createElement('div');
    caption.className = 'v3d-build-caption';
    caption.innerHTML = `
      <div class="v3d-build-words" role="status" aria-live="polite"><strong></strong><span></span></div>
      <div class="v3d-build-bar" aria-hidden="true">${STAGES.map((s) => `<i data-stage="${s.id}"></i>`).join('')}</div>
      <button class="v3d-btn" type="button" hidden>Skip to the house</button>`;
    overlay.querySelector('.v3d-stage').append(caption);

    this.list = list;
    this.caption = caption;
    this.words = caption.querySelector('.v3d-build-words');
    this.skip = caption.querySelector('button');
    this.skip.addEventListener('click', onSkip);
    this.hide();
  }

  show() {
    this.overlay.classList.add('is-building');
    this.list.hidden = false;
    this.caption.hidden = false;
  }

  hide() {
    this.overlay.classList.remove('is-building');
    this.list.hidden = true;
    this.caption.hidden = true;
    this.skip.hidden = true;
  }

  set({ id, title, note, paper, canSkip }) {
    const [strong, span] = this.words.children;
    if (strong.textContent !== title) {
      strong.textContent = title;
      // Restart the short fade so a new stage is noticed.
      this.words.classList.remove('fresh');
      void this.words.offsetWidth;
      this.words.classList.add('fresh');
    }
    if (span.textContent !== note) span.textContent = note;
    this.caption.classList.toggle('on-paper', paper);
    this.skip.hidden = !canSkip;
    const now = STAGES.findIndex((s) => s.id === id);
    for (const root of [this.list, this.caption]) {
      root.querySelectorAll('[data-stage]').forEach((el, i) => {
        el.classList.toggle('done', i < now);
        el.classList.toggle('now', i === now);
        if (el.tagName === 'LI') {
          if (i === now) el.setAttribute('aria-current', 'step');
          else el.removeAttribute('aria-current');
        }
      });
    }
  }
}
