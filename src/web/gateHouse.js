/** Beside the login forms, a house is drawn, built, opened up and lit, over and over. Left out on phones. */
const side = document.getElementById('gateSide');
const words = document.getElementById('gateNow');

const STEPS = (built) => [
  { say: 'Drawing the plan', wait: 5, pace: 1.1, t: 4.5, lift: 0, dusk: 0, el: 1.05, az: 1.05, dist: 48, y: 0.4 },
  { say: 'Raising the walls', wait: 9, pace: 2.9, t: 27, lift: 0, dusk: 0, el: 0.5, az: 0.95, dist: 48, y: 1.8 },
  { say: 'Casting the roof', wait: 4, pace: 1.6, t: built, lift: 0, dusk: 0.1, el: 0.45, az: 0.85, dist: 48, y: 2.2 },
  { say: 'Opening every floor', wait: 6, pace: 1, t: built, lift: 1, dusk: 0.1, el: 0.66, az: 0.95, dist: 62, y: 2.2 },
  { say: 'Turning on the lights', wait: 12, pace: 1, t: built, lift: 0, dusk: 1, el: 0.24, az: 0.6, dist: 44, y: 2.6 },
];

async function play() {
  const { createHouse } = await import('./house3d.js');
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const first = STEPS(32.1)[calm ? 4 : 0];
  const house = await createHouse(side, { goal: { ...first, wait: 0, say: 0, pace: 0 }, start: { t: 0 }, sway: 0.28, drag: side });
  side.classList.add('is-ready');
  if (calm) return;
  const steps = STEPS(house.total);
  let i = -1;
  const next = () => {
    i = (i + 1) % steps.length;
    const { say, wait, pace, ...view } = steps[i];
    // Starting over goes quickly back to bare paper.
    house.pace = i === 0 && house.now.t > 5 ? 14 : pace;
    house.set(view);
    words.style.opacity = 0;
    setTimeout(() => {
      words.textContent = say;
      words.style.opacity = 1;
    }, 350);
    setTimeout(next, wait * 1000);
  };
  next();
}

if (matchMedia('(min-width: 861px)').matches) play().catch((err) => console.warn('3D is not available here.', err));
