# Plan My House: design

Approved by the owner on 2027-01-01. Stage 1 of 3.

## Why
Plot owners should be able to answer a few guided questions and get real, dimensioned, editable plans for an
individual, rental or duplex house, before they pay an architect.

## Goals (Stage 1)
- One guided page, `/plan-house`, with seven steps: category, plot, configuration, rooms, preferences, review, plans.
- Individual (1 to 5+ BHK), Duplex (2 to 4+ BHK) and Rental (1 to 4 homes a floor, an owner's home, each floor set up by itself), up to G+2.
- Plots from 15 to 100 ft a side. Setbacks can be edited.
- Up to three different plans, compared side by side, with 2D, 3D, areas and a cost set against the budget.
- "Edit this plan" opens it in Design It Yourself, where rooms, doors, windows and stairs can already be changed.
- When nothing fits: say why, and suggest only changes that the engine has tried and found to work.

## Not in Stage 1
G+3, double-height rooms, choice of stair shape (Stage 2). Styles, colours, elevation, solar, rainwater (Stage 3).
Separate staircases for each rental home (Stage 2). The studio at `/studio` stays as it is.

## Must never happen
- A plan that leaves out something asked for without saying so.
- A canned picture shown as a generated plan.
- A claim that a plan meets local rules. Plans are marked conceptual until an architect and a structural engineer review them.
- A rental home that can only be entered through another home.

## Approaches
1. **New room-placing engine that feeds the drawing board. Chosen.** Everything it makes is checked, drawn, saved and edited by code that exists.
2. Extend the individual-house engine. Rejected: 5,000 lines tuned to one kind of house; changes would risk plans that work.
3. Let AI draw the plans. Rejected: its sizes cannot be trusted.

## How it works
`brief` (the answers) -> `program` (which rooms, in which home, on which floor) -> `arrange` (many candidate layouts)
-> `buildCustomPlan` (walls, doors, windows, checks) -> keep the sound ones, score them, pick three that differ.

- Rooms stand in the corners with the hall between them, so each has an outer wall and opens from the hall. A long passage is used only when nothing else follows Vastu as well.
- Stairs stand at a corner of the house, never before the middle of it.
- Stairs take the same place on every floor.
- Each room may carry `unit`, the home it belongs to. Doors and openings never join two homes. Each home gets its own
  entrance from outside or from a shared lobby.
- Each category is its own module under `src/engine/planner/categories/`.

## My calls
- Requested room sizes are minimums ("at least").
- Needs the engine cannot draw (separate meters, water lines, tenants, road width) are kept and listed as notes for the architect.
- Saving uses the present project format with a `brief` beside the design, so the database does not change.

## Changed after the first review

- Individual houses use the design studio's own strategies, choices and plot limits, unchanged. Only rental and duplex houses are placed by the new planner.
- The balcony of an upper floor runs along the whole front of the house, not only before one room.

## Changed on 2027-01-02

- Four screens instead of seven: house and plot, floors, rooms, plans. Room sizes, open space, budget, place, kitchen style, tenants, services and the check page are gone.
- The rooms of each floor are one list of checkboxes, with balcony, parking and garden in it. A plan has exactly the ticked rooms, on the floor where they were ticked.
- Vastu is always followed as closely as the plot allows, and empty corners inside the outline count against a layout.
- Individual houses come from the studio's layout strategies where those have exactly the ticked rooms, and from the planner too. Both pass the same checks. A strategy may stand 2 ft from a side or the back where the planner keeps 3 ft. `/studio` is unchanged.
