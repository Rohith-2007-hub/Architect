/**
 * The tools shown on the homepage. To add one: build its page, give it a route on the server
 * (with its own access rule in src/server/platform/pages.js) and mark it 'available' here.
 */
export const FEATURES = Object.freeze([
  { id: 'home-plan', title: 'Draw 2D Home Plan', status: 'available', route: '/studio', text: 'Enter your plot, compare plans and see your house in 3D.' },
  { id: 'own-plan', title: 'Design It Yourself', status: 'available', route: '/design', text: 'Start with your empty plot, place the rooms you want and give them any size.' },
  { id: 'upload-plan', title: 'Upload My Plan', status: 'available', route: '/design?upload=1', text: 'Bring a photo or PDF of a plan you already have and see it as a 3D house, the way it is drawn.' },
  { id: 'future-1', title: 'Future Feature 1', status: 'soon' },
  { id: 'future-2', title: 'Future Feature 2', status: 'soon' },
  { id: 'future-3', title: 'Future Feature 3', status: 'soon' },
  { id: 'future-4', title: 'Future Feature 4', status: 'soon' },
]);
