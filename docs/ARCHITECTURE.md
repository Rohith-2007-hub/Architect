# PlanMyHome: how it is put together

## The parts

| Part | Where | What it does |
| --- | --- | --- |
| Website pages | `pages/`, `src/web/` | Homepage, login, dashboard, projects, profile |
| Design studio | `index.html`, `src/ui/`, `src/renderer/`, `src/viewer3d/` | Draws plans and shows the 3D house |
| Plan engine | `src/engine/` | Works out rooms, Vastu and cost. Runs in the browser and on the server |
| Web server | `server.js` | Serves everything and guards every private address |
| Accounts and projects | `src/server/platform/` | Login, sessions, projects, versions, 3D status |
| 3D builder on the server | `src/server/blender/`, `blender/` | Makes the house with Blender, if the server has it |
| 3D builder in the browser | `src/viewer3d/webhouse/` | Makes the same house on the visitor's phone or computer when the server cannot |
| Assistant | `src/server/ai*` | Calls Gemini or Groq with keys kept on the server |
| Database, login, files | Supabase (Mumbai) | Set up by `supabase/migrations/` |

## How a request travels

The browser talks only to our server. It never holds a Supabase key or a login token.

1. Login tokens sit in cookies that page scripts cannot read (HttpOnly, SameSite=Lax, and Secure on https).
2. For each private request the server asks Supabase who the token belongs to. An id sent by the page is never trusted.
3. The server reads and writes data with **that person's** token and the publishable key, so the database's own row rules decide what they can touch, even if our code has a mistake.
4. No service key exists in this project. Deleting an account needs one, so it runs inside Supabase (`supabase/functions/delete-account`).

Without Supabase settings the private pages answer "not set up" instead of opening.

## Database

`profiles`, `projects`, `floor_plans` (one row per version, newest 20 kept), `generated_models`, `project_assets`.
Files are in two private stores, `avatars` and `project-files`, under a folder named after the owner. The tables hold only paths.

`supabase/tests/isolation.sql` proves that one person cannot reach another's rows or files. It always ends in an error on purpose, which undoes its made-up people.

## Adding a new tool

1. Add its page to `pages.js` in `src/server/platform/` with an access rule.
2. Add its routes next to `projectRoutes.js`.
3. Add it to `src/web/features.js`. The menu, the homepage and the dashboard list every tool in that file.

## Plan My House

The guided page (`/plan-house`, scripts in `src/web/planHouse`) sends its answers to `planHouse()` in `src/engine/planner`. For individual houses `strategies.js` first takes the layouts of the studio's strategies (`spatialLayoutSolver.js`) that have exactly the ticked rooms, and turns them into designs of the drawing board. They are checked like every other plan: Vastu, used space, doors, open edges. The planner's own layouts stand next to them, and are used alone for rental and duplex houses, which the strategies do not know.
It has four screens: the house and plot, the floors, the rooms of each floor as one list of checkboxes, and the plans.
`brief.js` checks the answers, `program.js` holds the rooms that can be ticked and turns them into homes and floors, and `corners.js` tries layouts with the rooms in the corners and the hall between them. `arrange.js` adds more layouts, also some with a passage. A plan with a passage longer than 11 feet is offered only when no other plan follows Vastu as well. Stairs stand at a corner of the house. Upper floors end where the ground floor ends, so that no floor stands on columns over empty ground, and plans whose upper floors are built out fully go first. A balcony is added only when it is ticked. Two homes on an upper floor share no passage: an open landing at the stairs leads to both front doors. The best are drawn by the engine of Design It Yourself, and only those without a fault are offered.
Layouts against Vastu or with empty corners cost the most in the choice, and only plans with the fewest Vastu points are shown.
All three kinds of house are placed by it. The design studio (`/studio`) keeps its own strategies.
To add a room or a kind of house, add it to the lists at the top of `program.js`. The answers are saved with the plan as `input.brief`.

## Ready plans, shared links and the PDF

The nine ready plans are studio answers listed in `src/web/readyPlans.js`. After a change to the engine, draw their pictures again with `node scripts/make-ready-plans.mjs`; a test compares them.
A shared link (`/view#…`, made in `src/web/shareLink.js`) holds the details a plan is drawn from. Nothing is stored, and the part after `#` never reaches the server.
`src/ui/builderPdf.js` makes the PDF: the plans first, then lists from `src/engine/schedules.js` and `costEstimator.js`.

## The live house on the website

`src/web/house3d.js` draws it on the homepage, the login pages and the dashboard, from `assets/site/house.json`. That file is one real plan from our engine. Remake it with `node scripts/make-home-model.mjs`. Colours and type for the whole site are in `src/web/theme.css`.

## Tests

- `npm test` runs everything. The plan matrix takes about ten minutes.
- `node --test tests/platform.test.js` checks accounts and security in a few seconds, against a stand-in Supabase on this computer.
- `node tests/support/runLocal.js` opens the whole site on http://localhost:3100 with the same stand-in. Emails appear at `/__outbox`.

## Before going public

- **Email:** Supabase's built-in sender only reaches the project's own team and sends a few an hour. Add an SMTP service under Authentication, Emails.
- **Address:** set `SITE_URL`, and the same address under Authentication, URL Configuration, with `/auth/callback**` as an allowed redirect.
- **Google login:** create a Google OAuth client and enter it under Authentication, Providers. The button appears by itself.
- **Login limits:** all visitors reach Supabase through our server's one address, so raise its per-address limits under Authentication, Rate Limits. Our own limits still apply per person.
- **Hosting:** the server needs only Node. Blender is optional: with it, houses also get a photo-style picture and more exact light. Behind a proxy, set `TRUST_PROXY=true`.
- **Storage:** a 3D file is about 35 MB and the free plan holds 1 GB. Set `STORE_MODEL_FILES=false` to keep only pictures; houses are then rebuilt when opened.
- **Legal pages:** the privacy policy and terms are drafts. Have a lawyer read them.
