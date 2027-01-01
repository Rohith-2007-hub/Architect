# Plan My House Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** A guided page that turns a visitor's answers into checked, editable plans for individual, rental and duplex houses.

**Architecture:** A DOM-free planner (`src/engine/planner/`) turns a brief into designs for the existing drawing board engine
(`buildCustomPlan`), which draws and checks them. A page module shows the steps and saves through the existing project API.

**Tech Stack:** Plain ES modules, Node 22 test runner, no dependencies.

**Spec:** `docs/superpowers/specs/2027-01-01-plan-my-house-design.md`

## Global Constraints
- No new packages. No database change. `/studio` and existing tests keep working.
- Feet inside the engine. Plots 15 to 100 ft a side. Floors `G`, `G+1`, `G+2`.
- Requested room sizes are minimums. Plans are labelled conceptual.
- The owner has uncommitted work in this folder: do not commit, and do not revert their files.

## Review Focus
- A tiny plot (15 x 20) with a large request: a clear reason, never an empty page.
- A room size larger than the plot: refused with the room's name.
- Settings left over from another category after switching: ignored.
- Two rental homes side by side on an upper floor: each opens from the lobby, never through the other.
- A plan saved, reopened, edited and saved again keeps its homes and its brief.

### Task 1: Rooms that belong to a home, and stairs placed inside or outside
**Files:** Modify `src/engine/custom/{design,walls,doors,plan,stairs}.js`; Test `tests/housePlanner.test.js`
**Produces:** room `unit?: 1..12`; `design.stairs?: 'inside' | 'outside'`.
- [ ] Test: two halls side by side with units 1 and 2 have a wall, no door between them, and two outside doors.
- [ ] Test: `cleanDesign` keeps `unit` and `stairs`, and refuses `unit: 99`.
- [ ] Implement; run `node --test tests/customPlan.test.js tests/planReader.test.js` and see no failures.

### Task 2: Brief and program
**Files:** Create `src/engine/planner/brief.js`, `categories/{individual,duplex,rental}.js`, `program.js`
**Produces:** `cleanBrief(raw) -> { brief, errors: [{ field, step, message }] }`; `programFor(brief) -> { floors: [{ homes: [{ unit, name, rooms }] }] }`.
- [ ] Tests: each BHK choice gives that many bedrooms; fields of other categories are dropped; oversize rooms are refused by name.

### Task 3: Arranger and planner
**Files:** Create `src/engine/planner/arrange.js`, `src/engine/planner/index.js`
**Produces:** `planHouse(rawBrief) -> { ok, errors, options: [{ design, input, facts }], reasons, suggestions }`.
- [ ] Tests over facings, sizes and categories: inside the plot and setbacks, no overlap, all rooms present and reachable, minimum sizes kept, each home has its own way in, 3D scene valid.
- [ ] Test: impossible requests give reasons, and each suggestion gives a plan when applied.

### Task 4: The page
**Files:** Create `pages/plan-house.html`, `src/web/plan-house.js`, `src/web/planHouse/*`, `src/web/plan-house.css`; Modify `pages.js`, `features.js`, `featurePlots.js`, `site.css`, `validate.js`, `src/ui/design/app.js`
- [ ] Tests: the page needs a login and is in the menu; `cleanPlan` keeps a clean brief; saving and reopening keeps units.

### Task 5: Verify
- [ ] Full test suite in parallel groups; try all three categories in a browser on desktop and phone widths.
