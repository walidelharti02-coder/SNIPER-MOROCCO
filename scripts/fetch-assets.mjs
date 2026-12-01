// Downloads the CC0 assets used by the game (Poly Haven HDRIs + PBR texture
// sets, three.js water normals) into public/assets. Re-run to refresh.
//   node scripts/fetch-assets.mjs
import { mkdir, writeFile } from "node:fs/promises";

const HDRI = {
  tangier: "approaching_storm",
  tangier_raid: "golden_bay",
  atlas: "fouriesburg_mountain_cloudy",
  merzouga: "rogland_sunset",
  casablanca: "blue_lagoon_night",
  toubkal: "clarens_night_02",
};
const TEXTURES = ["aerial_sand", "aerial_rocks_02", "snow_02", "asphalt_02", "brushed_concrete", "corrugated_iron_02", "patterned_clay_plaster"];

async function get(url, out) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  await writeFile(out, Buffer.from(await res.arrayBuffer()));
  console.log("✓", out);
}

const ONLY_MODELS = process.argv.includes("--models");
await mkdir("public/assets/hdri", { recursive: true });
if (!ONLY_MODELS) for (const [mission, id] of Object.entries(HDRI)) {
  const files = await (await fetch(`https://api.polyhaven.com/files/${id}`)).json();
  for (const res of ["1k", "2k"]) await get(files.hdri[res].hdr.url, `public/assets/hdri/${mission}_${res}.hdr`);
}
if (!ONLY_MODELS) for (const id of TEXTURES) {
  const files = await (await fetch(`https://api.polyhaven.com/files/${id}`)).json();
  await mkdir(`public/assets/textures/${id}`, { recursive: true });
  const pick = (k) => files[k]?.["1k"]?.jpg?.url;
  await get(pick("Diffuse"), `public/assets/textures/${id}/diff.jpg`);
  await get(pick("nor_gl"), `public/assets/textures/${id}/nor.jpg`);
  await get(pick("Rough") ?? pick("arm"), `public/assets/textures/${id}/rough.jpg`);
}
// CC0 glTF models (1K textures; props are re-encoded to 512 px afterwards by
// scripts/shrink-textures.py to keep the download lean)
const MODELS = ["bolt_action_rifle_7_62", "barrel_03", "wooden_military_crate", "concrete_road_barrier", "namaqualand_boulder_02", "portable_searchlight"];
for (const id of MODELS) {
  const files = await (await fetch(`https://api.polyhaven.com/files/${id}`)).json();
  const g = files.gltf["1k"].gltf;
  const dir = `public/assets/models/${id}`;
  await mkdir(dir, { recursive: true });
  await get(g.url, `${dir}/${id}.gltf`);
  for (const [rel, inc] of Object.entries(g.include ?? {})) {
    const out = `${dir}/${rel}`;
    await mkdir(out.slice(0, out.lastIndexOf("/")), { recursive: true });
    await get(inc.url, out);
  }
}

await mkdir("public/assets/water", { recursive: true });
await get("https://raw.githubusercontent.com/mrdoob/three.js/r180/examples/textures/waternormals.jpg", "public/assets/water/waternormals.jpg");
