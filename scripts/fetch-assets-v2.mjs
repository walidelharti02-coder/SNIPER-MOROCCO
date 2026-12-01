// "Cinema" asset pass: higher-resolution Poly Haven CC0 sets for the rebuilt
// scenes. Each texture set ships two tiers:
//   diff.jpg / nor.jpg / rough.jpg      1K  (High, Medium)
//   diff_2k.jpg / nor_2k.jpg            2K  (Ultra)
// then scripts/recompress-textures.py makes the 1K copies and recompresses.
//   NODE_USE_ENV_PROXY=1 node scripts/fetch-assets-v2.mjs
import { mkdir, writeFile } from "node:fs/promises";

const TEXTURES = [
  "rocks_ground_02", // Atlas slopes (olive scree)
  "dry_riverbed_rock", // Atlas cliffs (grey strata)
  "rocky_trail", // Atlas sniper ledge
  "cliff_side", // Atlas cliffs
  "gravel_road", // Atlas switchbacks
  "container_side", // Tangier containers
  "worn_asphalt", // Tangier quay, Casablanca roofs
  "white_stucco", // Casablanca walls
  "worn_cracked_plaster", // Casablanca old medina
  "palm_tree_bark", // Merzouga palms
  "sand_02", // Merzouga dunes
  "cobblestone_floor_08", // Fes squares
  "rusty_metal_02", // cranes, dishes, rust
];
const MODELS = ["rock_face_01", "shrub_04", "boulder_01"];
const ONLY = process.argv.slice(2);

async function get(url, out) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${url}`);
  await writeFile(out, Buffer.from(await res.arrayBuffer()));
  console.log("✓", out);
}

for (const id of TEXTURES.filter((t) => !ONLY.length || ONLY.includes(t))) {
  const files = await (await fetch(`https://api.polyhaven.com/files/${id}`)).json();
  const dir = `public/assets/textures/${id}`;
  await mkdir(dir, { recursive: true });
  const pick = (k, r) => files[k]?.[r]?.jpg?.url;
  await get(pick("Diffuse", "2k"), `${dir}/diff_2k.jpg`);
  await get(pick("nor_gl", "2k"), `${dir}/nor_2k.jpg`);
  await get(pick("Rough", "1k") ?? pick("arm", "1k"), `${dir}/rough.jpg`);
}
for (const id of MODELS.filter((t) => !ONLY.length || ONLY.includes(t))) {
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
