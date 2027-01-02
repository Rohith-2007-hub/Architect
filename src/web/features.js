/**
 * The ways to get a plan, in the order of the menu and of the homepage. To add one: build its page,
 * give it a route with its own access rule in src/server/platform/pages.js and add it here.
 */
export const FEATURES = Object.freeze([
  { id: 'house-plan', title: 'Plan My House', route: '/plan-house', action: 'Plan my house', text: 'Choose the floors of your family, rental or duplex house, tick the rooms you want and compare up to three Vastu plans.' },
  { id: 'home-plan', title: 'Draw 2D Home Plan', route: '/studio', action: 'Draw a plan', text: 'Enter your plot, compare plans and see your house in 3D.' },
  { id: 'own-plan', title: 'Design It Yourself', route: '/design', action: 'Place my rooms', text: 'Start with your empty plot, place the rooms you want and give them any size.' },
  { id: 'upload-plan', title: 'Upload My Plan', route: '/design?upload=1', action: 'Choose a file', text: 'Bring a photo or PDF of a plan you already have and see it as a 3D house, the way it is drawn.' },
  { id: 'ready-plans', title: 'Ready Plans', route: '/plans', action: 'See 9 plans', text: 'Pick a finished plan for a 30×40, 30×50 or 40×60 plot and change what you like.' },
]);
