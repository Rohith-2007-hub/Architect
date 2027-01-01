/**
 * The website's pages. Each lives in /pages as plain HTML and is wrapped in one of three
 * shared layouts, so the navigation and footer exist in a single place.
 */

import fs from 'node:fs';
import path from 'node:path';
import { BRAND } from './config.js';
import { featurePlots, startLinks } from './featurePlots.js';
import { FEATURES } from '../../web/features.js';
import { readyCards } from './readyCards.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** access: 'open' for anyone, 'guest' for signed-out visitors only, 'member' for signed-in people. */
export const PAGES = Object.freeze({
  '/': { file: 'home', layout: 'public', access: 'open', title: 'Draw your house plan and walk through it in 3D', script: 'home' },
  '/plans': { file: 'plans', layout: 'public', access: 'open', title: 'Ready house plans' },
  '/pricing': { file: 'pricing', layout: 'public', access: 'open', title: 'Pricing' },
  '/about': { file: 'about', layout: 'public', access: 'open', title: 'About' },
  '/contact': { file: 'contact', layout: 'public', access: 'open', title: 'Contact' },
  '/support': { file: 'support', layout: 'public', access: 'open', title: 'Support' },
  '/privacy': { file: 'privacy', layout: 'public', access: 'open', title: 'Privacy policy' },
  '/terms': { file: 'terms', layout: 'public', access: 'open', title: 'Terms and conditions' },
  '/login': { file: 'login', layout: 'auth', access: 'guest', title: 'Log in', script: 'auth' },
  '/register': { file: 'register', layout: 'auth', access: 'guest', title: 'Create your account', script: 'auth' },
  '/forgot-password': { file: 'forgot-password', layout: 'auth', access: 'open', title: 'Reset your password', script: 'auth' },
  '/reset-password': { file: 'reset-password', layout: 'auth', access: 'member', title: 'Choose a new password', script: 'auth' },
  '/dashboard': { file: 'dashboard', layout: 'app', access: 'member', title: 'Dashboard', script: 'dashboard' },
  '/projects': { file: 'projects', layout: 'app', access: 'member', title: 'My projects', script: 'projects' },
  '/account': { file: 'account', layout: 'app', access: 'member', title: 'Profile and settings', script: 'account' },
  // A plan someone shared. The plan itself travels in the part of the address that browsers never send us.
  '/view': { file: 'view', layout: 'public', access: 'open', title: 'A house plan shared with you', script: 'view', isUnlisted: true },
  '/plan-house': { file: 'plan-house', layout: 'app', access: 'member', title: 'Plan my house', script: 'plan-house', style: 'plan-house' },
  '/studio': { whole: 'index.html', access: 'member', title: 'Design studio' },
  '/design': { whole: 'design.html', access: 'member', title: 'Design it yourself' },
});

const MARK = `<svg class="mark" viewBox="0 0 32 32" width="32" height="32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="#7b5b45"/><path d="M7 25V13.5L16 7l9 6.5V25z" fill="none" stroke="#fff" stroke-width="2.4" stroke-linejoin="round"/><path d="M16 16h9v9h-9z" fill="#d2b496"/><path d="M7 16h18M16 16v9" stroke="#fff" stroke-width="2.4"/></svg>`;
const logo = (href) => `<a class="logo" href="${href}">${MARK}<span>${BRAND}</span></a>`;

const link = (href, text, here) => `<a href="${href}"${href === here ? ' aria-current="page"' : ''}>${text}</a>`;

/** One menu for the whole site. `here` is the address of the page on show. */
const siteTop = (here, member, kind = '') => `
<header class="top${kind}"><div class="${kind ? '' : 'wrap '}top-row">
  ${logo('/')}
  <button class="menu-btn" type="button" aria-expanded="false" aria-controls="siteNav"><span class="sr">Menu</span><i></i></button>
  <nav id="siteNav" class="top-nav" aria-label="Main">
    ${link('/', 'Home', here)}${FEATURES.map((f) => link(f.route, f.title, here)).join('')}
    ${member
      ? `${link('/dashboard', 'Dashboard', here)}${link('/projects', 'My projects', here)}
    <div class="me">
      <a class="me-link" href="/account"${here === '/account' ? ' aria-current="page"' : ''}><span class="face" data-face></span><span data-me-name>Profile</span><span class="sr"> profile and settings</span></a>
      <button class="link-btn" type="button" data-logout>Log out</button>
    </div>`
      : `<a href="/#how">How it works</a>${link('/pricing', 'Pricing', here)}${link('/login', 'Log in', here)}<a class="btn btn-main" href="/register">Get started</a>`}
  </nav>
</div></header>`;

const publicFoot = (contact) => `
<footer class="foot"><div class="wrap foot-row">
  <div>${logo('/')}<p>House plans and 3D homes for Indian plots.</p></div>
  <nav aria-label="Footer"><a href="/#how">How it works</a>${link('/pricing', 'Pricing')}${link('/about', 'About')}${link('/contact', 'Contact')}${link('/support', 'Support')}${link('/privacy', 'Privacy policy')}${link('/terms', 'Terms and conditions')}</nav>
  <p class="foot-mail"><a href="mailto:${esc(contact)}">${esc(contact)}</a></p>
</div></footer>`;

function shell({ title, layout, file, script, top, body, foot = '', isUnlisted = false, style = '' }) {
  return `<!DOCTYPE html>
<html lang="en-IN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="${layout === 'app' ? '#f1f0ee' : '#2d2926'}">
<meta name="description" content="Enter your plot size, get Vastu-friendly house plans in seconds, and walk through the finished home in 3D.">
${isUnlisted ? '<meta name="robots" content="noindex">\n' : ''}<title>${esc(title)} | ${BRAND}</title>
<link rel="preload" href="/assets/site/fonts/Inter.woff2" as="font" type="font/woff2" crossorigin>
<link rel="icon" href="/assets/site/icon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/src/web/site.css">
${style ? `<link rel="stylesheet" href="/src/web/${style}.css">\n` : ''}</head>
<body class="is-${layout}${file === 'home' ? ' is-home' : ''}">
<a class="skip" href="#main">Skip to the page</a>
${top}
<main id="main">
${body}
</main>
${foot}
<script type="module" src="/src/web/common.js"></script>
${script ? `<script type="module" src="/src/web/${script}.js"></script>` : ''}
</body>
</html>`;
}

export function createPages({ rootDir, contactEmail }) {
  const read = (file) => fs.readFileSync(path.join(rootDir, file), 'utf8');
  return {
    render(route, { member, query = new URLSearchParams() }) {
      const page = PAGES[route];
      // The drawing pages keep a plain heading of their own for when they run without the website.
      if (page.whole) {
        const here = route === '/design' && query.has('upload') ? '/design?upload=1' : route;
        return read(page.whole).replace(/<!--menu-->[\s\S]*?<!--\/menu-->/, () => siteTop(here, member, ' top-draw'));
      }
      const body = read(`pages/${page.file}.html`)
        .replaceAll('{{brand}}', BRAND)
        .replaceAll('{{contact}}', esc(contactEmail))
        .replaceAll('{{start}}', member ? '/studio' : '/register')
        .replace('{{features}}', () => featurePlots())
        .replace('{{ready}}', () => readyCards())
        .replace('{{starts}}', () => startLinks());
      const top = page.layout === 'auth' ? `<header class="top"><div class="wrap top-row">${logo('/')}<a class="btn btn-quiet btn-small" href="/">Back to home</a></div></header>` : siteTop(route, member);
      return shell({ ...page, top, body, foot: page.layout === 'public' ? publicFoot(contactEmail) : '' });
    },
    message({ title, text, action }) {
      return shell({
        title,
        layout: 'public',
        top: `<header class="top"><div class="wrap top-row">${logo('/')}</div></header>`,
        body: `<section class="wrap note-page"><h1>${esc(title)}</h1><p>${esc(text)}</p><a class="btn btn-main" href="${action.href}">${esc(action.text)}</a></section>`,
      });
    },
  };
}
