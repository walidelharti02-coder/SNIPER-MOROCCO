# Atlas Hawk: Sniper 2026 — صقر الأطلس: القناص

Mobile-first 3D tactical sniper web game set in Morocco. 5 story missions, real ballistics,
optical / thermal / night-vision scope, slow-motion Bullet Cam, armory, national leaderboard.

**Stack:** Next.js 15 (App Router) · TypeScript strict · Tailwind CSS v4 · pure `three` · PWA manifest · Google Font Cairo (`next/font`).

## Run

```bash
npm install
npm run dev            # http://localhost:3000
npm run build && npm start
```

Checks: `npx tsc --noEmit` · `npm run lint` · `npm run build`.
The WebGL game is loaded with `next/dynamic(..., { ssr: false })`, so the server build never touches `window`/`document`.

## Deploy (Vercel)

Import the repo (framework preset: Next.js). Optional env vars — see `.env.example`:

| Variable | Purpose |
| --- | --- |
| `NEXT_PUBLIC_SUPABASE_URL` | Live national leaderboard ("ترتيب القناصة") |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase anon key (run `supabase/schema.sql` first) |
| `GEMINI_API_KEY` | **Server-only** key for the "صقر 2" voice teammate. `/api/gemini-token` mints single-use, 30-min Gemini Live tokens so the key never reaches the browser. Without it, players can paste their own key in the 📻 tab (stored only on their device) or play with the offline radio. |

Without them the leaderboard uses `localStorage` + seeded rival snipers. `NEXT_PUBLIC_*` values are inlined at build time → redeploy after adding them.

## Missions

| # | Mission | Key mechanic |
| --- | --- | --- |
| 1 | الفصل 1 — ميناء الضباب (Tangier Night Port) | Disable the speedboat engine before it escapes + 3 smugglers |
| 2 | الفصل 2 — ممر العاصفة (Tizi n'Tichka) | Stop 3 armored trucks (tires / engine) at 600–850 m in a 9 m/s crosswind |
| 3 | الفصل 3 — شبح الرمال (Merzouga) | Thermal vision through a sandstorm, protect the hostage extraction |
| 4 | الفصل 4 — سطوح كازا (Casablanca) | Protect the VIP convoy; shots during thunder are fully masked |
| 5 | الفصل 5 — الظلام التام (Toubkal) | Shoot the transformer → blackout → night vision, clear 8 guards |
| 6 | الفصل 6 — مداهمة باب بوجلود (Fes Medina Raid) | **Assault**: sniper overwatch from a roof, then push through Bab Boujloud, Talaa Kebira and Nejjarine square with AR / SMG — rescue the hostage |
| 7 | الفصل 7 — اقتحام الميناء (Tangier Dock Assault) | **Assault**: night raid through the container rows, then disable the boat engine on the quay |

### Assault missions (multi-role)

Enemies shoot back (bursts with tracers, distance-based accuracy), health regenerates after 4 s without damage, **تخبّى COVER** makes you untargetable (firing pops you up), **تقدّم ADVANCE** moves the squad to the next cover point once the zone is clear. Weapons: the armory sniper rifle, **Atlas AR-7** (30 rds, 720 RPM, 1.8x holo) and **Derb-9** SMG (32 rds, 900 RPM) — recoil climb + recovery, hip / ADS spread, damage falloff, magazine reloads.

### "صقر 2" — Gemini Live voice teammate

`src/game/ai/`: full-duplex Gemini Live audio (mic → 16 kHz PCM worklet, 24 kHz replies through a radio filter with squelch, barge-in, live subtitles). The system prompt teaches the whole game in Moroccan Darija (weapons, wind/holdover, thermal, cover, every chapter's objectives). Tools the model calls on the engine: `get_situation` (health, ammo, contacts by clock position and metres…), `mark_targets` (on-screen pings), `engage_target` (teammate takes a shot, 14 s cooldown), `resupply` (2 mags + 35 HP, 40 s). Game events (contact, hits, zone clear, low health…) are streamed as short prompts. The model ID and voice are editable in the 📻 tab.

## Controls

- **Mobile:** drag anywhere to aim (precision scales with zoom) · right thumb: **إطلاق FIRE**, **ZOOM** (1x/4x/8x/16x), **كتم النفس HOLD BREATH** (0.45x time, steady scope, heartbeat), **VISION** (عادي / حراري / ليلي).
- **Desktop:** click to lock the mouse, then move to aim · left-click fire (hold for full-auto) · right-click / wheel zoom or ADS · Shift hold breath · V vision · 1/2/3 or X weapons · R reload · C cover · G advance · T mark · Y cover-fire · U resupply · M mic · Esc release.

## Systems

- **Ballistics** (`src/game/ballistics.ts`): muzzle velocity, quadratic drag relative to the wind (gravity drop + crosswind drift), 1/600 s swept-segment substeps; guards use head-sphere + body-capsule hitboxes, vehicles have engine / tire / body zones, plus barrels & transformer. The scope shows the solved point of impact, mil-dot elevation ticks, live laser range and wind.
- **Rendering:** HDR scene → one post pass (ACES, scope chromatic edge, sunset god-rays, lightning, iron-bow thermal, phosphor NVG). Instanced guards / containers / rocks / barrels, merged static geometry, GPU-animated weather — measured 17–42 draw calls per frame across the missions in headless tests. Quality tiers Ultra / High / Medium cap DPR 2 / 1.5 / 1 with automatic resolution fallback below 45 FPS.
- **GLB pipeline** (`src/game/assets/glbLoader.ts`): drop `public/models/weapons/{atlas-m24,ghost-v9,sahara-50}.glb` and `public/models/characters/guard.glb` (optional `idle` / `patrol` / `alert` animations) — Draco supported, auto-scaled, y = 0 aligned, upgraded to clearcoat PBR. Missing files keep the procedural models.
- **Audio** (`src/game/audio/tacticalAudio.ts`): fully procedural Web Audio.
- **Armory** (`src/game/armory.ts`): Atlas-M24, Ghost-V9 (suppressed), Sahara-50 (anti-materiel, all vision modes) + Scope / Breath / Suppressor / AP upgrades, saved in `localStorage`. Daily contract with DH bonus.

## CC0 assets & cinema pipeline

All real-world assets are CC0 from [Poly Haven](https://polyhaven.com) (HDRIs, PBR textures, models) plus the three.js water normal map:

- `scripts/fetch-assets.mjs` downloads them (`--models` for models only; set `NODE_USE_ENV_PROXY=1` behind a proxy).
- `scripts/shrink-textures.py` re-encodes prop textures to 512 px; `scripts/decimate-models.py` builds lightweight `lod.gltf` props (900–3,300 vertices).
- First-person rifle: Poly Haven `bolt_action_rifle_7_62` (1K maps, transmissive scope glass, animated bolt, real cartridge as ejected brass) + procedural gloved hands.
- Each mission downloads only its own HDRI / textures / models while the briefing is open (progress bar), never at menu load.
- Post: per-mission film grades, scope lens refraction + edge chromatic aberration + outer blur, rain beads on the scope glass, desert heat shimmer, Bullet Cam speed lines + 2.39:1 letterbox, half-res bloom on Ultra.
- Atmosphere: batched volumetric light shafts (1 draw call), drifting fog/dust wisps (1 draw call), Tangier ocean swell + quay foam.

Measured draw calls (headless Chromium, hip / scope): ≤ 63 on every mission at Ultra, High and Medium.
