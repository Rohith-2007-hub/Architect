# Vastu Floor Plan Studio

A zero-dependency, constraint-based Vastu residential floor-plan generation engine and vector SVG drafting studio for individual houses (`G`, `G+1`, `G+2`).

## Run Locally

Because the app uses native ES modules, serve this folder over HTTP (do not open `index.html` via `file://`):

```powershell
# Using Node.js (zero extra packages needed)
node -e "const http=require('http'),fs=require('fs'),path=require('path');const m={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.svg':'image/svg+xml','.json':'application/json'};http.createServer((req,res)=>{let p=decodeURIComponent(req.url.split('?')[0]);if(p==='/')p='/index.html';const f=path.join(process.cwd(),p);if(!f.startsWith(process.cwd())){res.writeHead(403);res.end('Forbidden');return;}fs.readFile(f,(e,d)=>{if(e){res.writeHead(404);res.end('Not found');return;}res.writeHead(200,{'Content-Type':m[path.extname(f)]||'application/octet-stream'});res.end(d);});}).listen(8765,'127.0.0.1',()=>console.log('http://127.0.0.1:8765'));"
```

Or with Python:

```powershell
python -m http.server 8765 --bind 127.0.0.1
```

Then open **http://127.0.0.1:8765**.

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
