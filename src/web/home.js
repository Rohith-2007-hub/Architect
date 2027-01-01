/**
 * The homepage story: the house builds itself once, then scrolling takes it from a plan on paper
 * to a lit home. Without 3D the plain drawing underneath stays in its place.
 */
const story = document.getElementById('story');
const stage = document.getElementById('stage3d');
const scenes = [...story.querySelectorAll('[data-scene]')];
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const phone = matchMedia('(max-width: 860px)');

// The menu marks the part of the page being read. Pricing used to be a part of this page.
const toPricing = () => location.hash === '#pricing' && location.replace('/pricing');
toPricing();
addEventListener('hashchange', toPricing);
const parts = [['/#how', 'how'], ['/', 'main']]
  .map(([href, id]) => ({ link: document.querySelector(`#siteNav a[href="${href}"]`), part: document.getElementById(id) }))
  .filter((p) => p.link); // signed-in people have no "How it works" in their menu
const tools = document.getElementById('features');
function markMenu() {
  // The steps end where the ways to start begin again.
  const isPast = tools.getBoundingClientRect().top <= innerHeight * 0.4;
  const now = (!isPast && parts.find((p) => p.part.getBoundingClientRect().top <= innerHeight * 0.4)) || parts.at(-1);
  for (const p of parts) {
    if (p === now) p.link.setAttribute('aria-current', p.part.id === 'main' ? 'page' : 'location');
    else p.link.removeAttribute('aria-current');
  }
}
document.fonts.ready.then(markMenu); // measuring earlier would lay the page out twice
addEventListener('scroll', markMenu, { passive: true });
addEventListener('resize', markMenu);
parts.at(-1).link.addEventListener('click', (e) => {
  if (e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault();
  history.replaceState(null, '', '/');
  scrollTo({ top: 0 });
});

const VIEWS = {
  hero: { lift: 0, dusk: 0.5, az: 0.72, el: 0.33, dist: 44, y: 2.2 },
  plan: { t: 4.4, lift: 0, dusk: 0, az: 1.5708, el: 1.5, dist: 44, y: 0 },
  build: { lift: 0, dusk: 0, az: 0.95, el: 0.5, dist: 44, y: 2.2 },
  open: { lift: 1, dusk: 0.15, az: 0.95, el: 0.72, dist: 60, y: 2.4 },
  night: { lift: 0, dusk: 1, az: 0.42, el: 0.17, dist: 38, y: 2.9 },
};

const smooth = (k) => k * k * (3 - 2 * k);
const between = (a, b, k) => a + (b - a) * k;

/** Where the page is between two scenes, holding still while each one is being read. */
function position() {
  const at = scrollY / innerHeight;
  const i = Math.min(scenes.length - 1, Math.max(0, Math.floor(at)));
  const k = Math.min(1, Math.max(0, at - i));
  return { i, k, held: smooth(Math.min(1, Math.max(0, (k - 0.12) / 0.76))) };
}

try {
  const { createHouse } = await import('./house3d.js');
  const place = () => (phone.matches ? { shift: 0, rise: 0.54 } : { shift: 0.46, rise: 0 });
  // On a phone the first screen also holds the four buttons, so the house stands smaller below them.
  const first = () => (phone.matches ? { ...VIEWS.hero, dist: 64, shift: 0, rise: 0.72 } : { ...VIEWS.hero, ...place() });
  const house = await createHouse(stage, {
    goal: first(),
    start: { t: 0, el: 1.15, dist: 52, dusk: 0 },
    drag: story,
  });
  stage.classList.add('is-ready');
  const built = house.total;
  const viewOf = (i) => ({ t: built, ...(i ? { ...VIEWS[scenes[i].dataset.scene], ...place() } : first()) });
  let opening = scrollY < innerHeight * 0.3 && !calm;
  house.pace = opening ? 3.1 : 0;

  const follow = () => {
    const { i, k, held } = position();
    if (i > 0 || k > 0.25) opening = false;
    const a = viewOf(i);
    const b = viewOf(Math.min(scenes.length - 1, i + 1));
    const view = Object.fromEntries(Object.keys(a).map((key) => [key, between(a[key], b[key], held)]));
    // Building follows the thumb directly, so the walls go up as fast as the page is moved.
    view.t = between(a.t, b.t, i === 1 ? k : held);
    house.pace = opening ? 3.1 : 0;
    house.sway = 1 - (i === 0 ? held : i === 1 ? 1 - held : 0);
    house.set(view);
  };
  follow();
  addEventListener('scroll', follow, { passive: true });
  addEventListener('resize', follow);
  document.getElementById('turnHint').hidden = phone.matches || calm;
} catch (err) {
  console.warn('3D is not available here, so the drawing is shown instead.', err);
}

/** Small pictures play when they come into view. */
const seen = new IntersectionObserver((list) => {
  for (const e of list) e.target.classList.toggle('is-seen', e.isIntersecting);
}, { threshold: 0.35 });
for (const el of document.querySelectorAll('.tile, .plots li')) seen.observe(el);
