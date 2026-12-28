# PlanMyHome

A zero-dependency, constraint-based Vastu residential floor-plan generation engine and vector SVG drafting studio for individual houses (`G`, `G+1`, `G+2`).

## Run Locally

Because the app includes a secure backend AI proxy alongside the 2D/3D studio, start the unified Node.js server:

1. Copy `.env.example` to `.env` and add your server-side API keys (never commit `.env`):
   ```env
   GEMINI_API_KEY=your_gemini_api_key_here
   GROQ_API_KEY=your_groq_api_key_here
   ADMIN_STATUS_TOKEN=your_admin_status_token_here
   SUPABASE_URL=https://your-project-ref.supabase.co
   SUPABASE_PUBLISHABLE_KEY=your_publishable_key_here
   SITE_URL=http://localhost:3000
   ```
2. Start the server:
   ```powershell
   npm start
   ```
3. Open **http://localhost:3000** (use this exact address, because email links return to it).
4. Optional administrator key connectivity check (prints Connected / Not configured / Unavailable without revealing keys):
   ```powershell
   npm run check-ai
   ```

How the parts fit together, and what to set up before going public: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Run Automated Tests

```powershell
npm test
```

## Key Features & Rules

- **Plot inputs:** Width `25–55 ft`, length `40–70 ft` (`ft`, `m`, `yd` units), all 4 road-facing directions (`North`, `South`, `East`, `West`) with a true North-up coordinate system.
- **Setbacks & Staircase:** Minimum `2 ft` left/right/rear setbacks (with wider Vastu side clearances when space permits; up to `9 ft` rear yard for Option 3). External attached staircase (`11–13 ft` width; `7–7.5 ft` depth on `< 60 ft` plots with L-shaped front step-forward on Option 1 & 2, `7–10 ft` on `>= 60 ft` plots) keeps a `2 ft` front stair gap on Balanced/Spacious options and `4–6 ft` on Open Yard.
- **Vastu & Layout Rules:** Kitchen in SE (`<= 7.5 ft` depth) with external window and East-facing stove; Pooja room in NE (when enabled) reachable without crossing kitchen/baths/bedrooms; Master bedroom prefers SW; bathrooms keep W/S/NW placement with external ventilators; South-facing `2BHK` also includes an East-side entry reference option (`Balanced · East Entry`).
- **Independent Width & Depth Allocation:** Width profiles (`src/engine/config/widthProfiles.js`) are decoupled from functional depth rules (`src/engine/config/depthConfig.js`), with larger bedroom widths (`>= 13.5 ft`) prioritized on `40–50 ft` North/South frontages.
- **Multi-Floor Upper Floors:** `G+1` / `G+2` align upper-floor access doors directly from the flat external stair landing slab (`upperLandingRect`), group West 2-bed upper bedrooms cleanly with dual attached baths, and unify contiguous `Open Terrace` zones.
- **Building Types:** `Individual House` is implemented; `Duplex House` and `Rental Building` show an honest not-available-yet notice.
- **Validation & Infeasibility:** Candidates must pass hard geometry, connectivity, ventilation, furniture, parking, external-stair, and multi-floor checks before rendering. Infeasible requests return conflict diagnostics and practical relaxations instead of invalid plans.

## Project Structure

- `index.html`, `styles.css`, `src/ui/app.js` — Drafting studio UI and SVG export
- `src/renderer/svgPlanRenderer.js` — Pure vector SVG plan renderer with viewer-facing road-bottom transform (decoupled from solver)
- `src/engine/` — Constraint-based layout engine, validators, ranker, and infeasibility analyzer
- `src/engine/config/` — Units, width profiles, depth rules, Vastu rules, furniture footprints, floor/BHK/parking/stair configs
- `src/engine/strategies/` — Building-type strategy registry (`individual` implemented)
- `tests/` — Unit validator and strict 100-case matrix tests (`22` test cases total)
