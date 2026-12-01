// Five Moroccan story missions: intelligence briefings (Arabic / Moroccan
// Darija), environment & weather setup, wind, sniper nest, rewards.
// The interactive world + objective logic lives in scenarios.ts.

import type { MissionId, VisionMode } from "../types";
import type { WeaponClass } from "../weapons/guns";

export type EnvKind = "port" | "pass" | "desert" | "rooftops" | "facility" | "medina";

/** assault missions: the squad pushes through these cover points in order */
export interface CoverPoint {
  x: number;
  y: number;
  z: number;
  /** what the teammate calls this position on the radio */
  label: string;
}
export type Weather = "rain" | "wind" | "sandstorm" | "storm" | "night";

export interface SkyPreset {
  top: string;
  horizon: string;
  ground: string;
  sun: string;
  sunElevation: number;
  sunAzimuth: number;
  sunIntensity: number;
  ambient: number;
  stars: number;
  exposure: number;
}

export interface MissionDef {
  id: MissionId;
  chapter: number;
  titleAr: string;
  titleFr: string;
  place: string;
  env: EnvKind;
  weather: Weather;
  sky: SkyPreset;
  fogColor: string;
  fogDensity: number;
  /** wind blowing TOWARD this heading (deg, 0 = +x/east, 90 = -z/away from sniper) in m/s */
  wind: { speed: number; dir: number; gust: number };
  sniper: { x: number; y: number; z: number; yawRange: [number, number]; pitchRange: [number, number]; startYaw: number; startPitch: number };
  timeLimit: number;
  /** "assault" = enemies shoot back, health, cover & advance (default "sniper") */
  mode?: "sniper" | "assault";
  /** issued weapons (default: the armory sniper rifle only) */
  weapons?: WeaponClass[];
  /** assault cover points; position i engages enemies of zone i */
  positions?: CoverPoint[];
  /** vision modes issued for this mission (Sahara-50 unlocks all) */
  issuedVision: VisionMode[];
  reward: number;
  briefing: {
    situation: string[];
    objectives: string[];
    stealth: string;
    target: string;
    conditions: string;
    range: string;
  };
}

export const MISSIONS: MissionDef[] = [
  {
    id: "tangier",
    chapter: 1,
    titleAr: "الفصل 1 — ميناء الضباب",
    titleFr: "Tangier Night Port",
    place: "طنجة · Port Tanger Ville",
    env: "port",
    weather: "rain",
    sky: { top: "#0b1620", horizon: "#2a3a44", ground: "#0a0f12", sun: "#a9c4d8", sunElevation: 34, sunAzimuth: 120, sunIntensity: 1.0, ambient: 1.35, stars: 0, exposure: 1.12 },
    fogColor: "#1c2a33",
    fogDensity: 0.0016,
    wind: { speed: 3.5, dir: 20, gust: 1.2 },
    sniper: { x: 262, y: 1.7, z: -257.5, yawRange: [-80, 80], pitchRange: [-25, 25], startYaw: 0, startPitch: 0 },
    timeLimit: 150,
    issuedVision: ["optical", "night"],
    reward: 900,
    briefing: {
      situation: [
        "نتا واقف فطرف الرصيف تحت الشتا، والبروجيكتورات كيضويو على البحر الهايج.",
        "شبكة ديال المهربين كتشارجي سلعة فـ زودياك سريعة غادية تهرب للبحر.",
        "عندك شوية ديال الوقت قبل ما يطلقو المحرك ويختفيو فالظلام.",
      ],
      objectives: ["عطّل محرك الزودياك قبل ما تهرب", "صفّي 3 مهربين مسلحين"],
      stealth: "بونيس التخفي: ما تخلي حتى واحد يحس بيك",
      target: "زودياك سوداء — المحرك فالمؤخرة (Hors-bord)",
      conditions: "🌧️ شتا · ريح خفيفة 3.5 م/ث · ليل",
      range: "150 — 600 م",
    },
  },
  {
    id: "atlas",
    chapter: 2,
    titleAr: "الفصل 2 — ممر العاصفة",
    titleFr: "Atlas Pass — Tizi n'Tichka",
    place: "تيزي ن تيشكا · الأطلس الكبير",
    env: "pass",
    weather: "wind",
    sky: { top: "#5b7899", horizon: "#c7d1d6", ground: "#4a4a44", sun: "#fff1d9", sunElevation: 32, sunAzimuth: 210, sunIntensity: 2.6, ambient: 0.9, stars: 0, exposure: 0.85 },
    fogColor: "#aab6bd",
    fogDensity: 0.00022,
    wind: { speed: 9, dir: 0, gust: 3 },
    sniper: { x: 0, y: 0, z: 0, yawRange: [-70, 70], pitchRange: [-45, 15], startYaw: 0, startPitch: -12 },
    timeLimit: 210,
    issuedVision: ["optical"],
    reward: 1400,
    briefing: {
      situation: [
        "نتا ناعس فوق صخرة على علو 260 متر، والسحاب داخل للوادي تحتك.",
        "قافلة مدرعة ديال المهربين طالعة فالطريق ديال تيشكا وغادية للنفق.",
        "الريح قوية بزاف فالممر — شوف الرايات وصحح التصويبة ديالك.",
      ],
      objectives: ["وقّف 3 كاميونات قبل ما يدخلو للنفق (الرويضة ولا المحرك)"],
      stealth: "كل كاميون توقف بطلقة وحدة = بونيس دقة",
      target: "كاميونات مدرعة — الرويضات والمحرك نقط الضعف",
      conditions: "💨 ريح جانبية 9 م/ث · ضباب الجبل",
      range: "450 — 1200 م",
    },
  },
  {
    id: "merzouga",
    chapter: 3,
    titleAr: "الفصل 3 — شبح الرمال",
    titleFr: "Merzouga Desert Kasbah",
    place: "مرزوكة · عرق الشبي",
    env: "desert",
    weather: "sandstorm",
    sky: { top: "#3b4d7a", horizon: "#f29a4a", ground: "#6b4425", sun: "#ffb05c", sunElevation: 6, sunAzimuth: 222, sunIntensity: 3.2, ambient: 0.7, stars: 0, exposure: 0.7 },
    fogColor: "#c98a52",
    fogDensity: 0.0036,
    wind: { speed: 6, dir: 160, gust: 2.5 },
    sniper: { x: 0, y: 0, z: 0, yawRange: [-50, 50], pitchRange: [-20, 12], startYaw: 0, startPitch: -2 },
    timeLimit: 150,
    issuedVision: ["optical", "thermal"],
    reward: 1600,
    briefing: {
      situation: [
        "عاصفة رملية دايرة بالقصبة والشمس كتغرب.",
        "الرهينة غادي تخرج من الباب وتمشي للهيليكوبتر.",
        "الحراس مخبيين فالعجاج — بالعين ما غاديش تشوفهم. خدم بالحراري.",
      ],
      objectives: ["صفّي 6 حراس مخبيين", "حمي الرهينة حتى توصل لنقطة الإخلاء"],
      stealth: "ما تقيسش الرهينة! · بونيس إلا ما تفيق حتى واحد",
      target: "حراس بالشاش — كيبانو سخونين فالحراري",
      conditions: "🌪️ عاصفة رملية · ريح 6 م/ث · غروب",
      range: "350 — 520 م",
    },
  },
  {
    id: "casablanca",
    chapter: 4,
    titleAr: "الفصل 4 — سطوح كازا",
    titleFr: "Casablanca Storm Overwatch",
    place: "الدار البيضاء · وسط المدينة",
    env: "rooftops",
    weather: "storm",
    sky: { top: "#070a12", horizon: "#2a2f45", ground: "#08080c", sun: "#a9b8ff", sunElevation: 35, sunAzimuth: 60, sunIntensity: 0.3, ambient: 0.5, stars: 0, exposure: 1.1 },
    fogColor: "#1a1e2e",
    fogDensity: 0.00085,
    wind: { speed: 5, dir: 300, gust: 2 },
    sniper: { x: -1.5, y: 48.5, z: -5.2, yawRange: [-70, 70], pitchRange: [-35, 30], startYaw: 0, startPitch: -5 },
    timeLimit: 160,
    issuedVision: ["optical", "night"],
    reward: 1800,
    briefing: {
      situation: [
        "موكب ديال شخصية مهمة (VIP) دايز من وسط كازا فالليل.",
        "قناصة ومسلحين غادي يطلعو للسطوح باش يضربو الموكب.",
        "العاصفة معاك: الطلقة فوقت الرعد ما كتسمعش ⚡",
      ],
      objectives: ["حمي موكب الـ VIP حتى يوصل", "صفّي جميع المسلحين فالسطوح"],
      stealth: "طلقة مع الرعد = تخفي 100% ⚡",
      target: "مسلحين فوق السطوح — كيصوبو على الموكب",
      conditions: "⛈️ عاصفة · برق ورعد · شتا",
      range: "250 — 600 م",
    },
  },
  {
    id: "toubkal",
    chapter: 5,
    titleAr: "الفصل 5 — الظلام التام",
    titleFr: "Toubkal Blackout",
    place: "توبقال · قاعدة سرية فالجبل",
    env: "facility",
    weather: "night",
    sky: { top: "#040814", horizon: "#070c1c", ground: "#020306", sun: "#7f93c9", sunElevation: 32, sunAzimuth: 300, sunIntensity: 0.22, ambient: 0.2, stars: 1, exposure: 1.35 },
    fogColor: "#040814",
    fogDensity: 0.0013,
    wind: { speed: 4, dir: 200, gust: 1.5 },
    sniper: { x: 0, y: 0, z: 0, yawRange: [-55, 55], pitchRange: [-22, 12], startYaw: 0, startPitch: -3 },
    timeLimit: 240,
    issuedVision: ["optical", "night"],
    reward: 2200,
    briefing: {
      situation: [
        "قاعدة سرية فالجبل ديال توبقال — الضو ديال البروجيكتورات قوي.",
        "ضرب الترانسفورماتور باش تطفي الضو كامل على المعسكر.",
        "من بعد شعل الرؤية الليلية وصفّي الحراس واحد بواحد بلا صداع.",
      ],
      objectives: ["ضرب الترانسفورماتور وطفي الضو", "صفّي 8 حراس"],
      stealth: "صمت تام = بونيس x1.5",
      target: "ترانسفورماتور كهربائي — كيلمع",
      conditions: "🌑 ليل كحل · برد · ريح 4 م/ث",
      range: "420 — 650 م",
    },
  },
  {
    id: "fes",
    chapter: 6,
    titleAr: "الفصل 6 — مداهمة باب بوجلود",
    titleFr: "Fes Medina Raid — Bab Boujloud",
    place: "فاس · باب بوجلود · الطالعة الكبيرة",
    env: "medina",
    weather: "wind",
    sky: { top: "#3d5b8f", horizon: "#f0a35e", ground: "#5a3a22", sun: "#ffc27e", sunElevation: 26, sunAzimuth: 30, sunIntensity: 3.0, ambient: 0.95, stars: 0, exposure: 0.85 },
    fogColor: "#c99a6e",
    fogDensity: 0.0024,
    wind: { speed: 2.5, dir: 40, gust: 1 },
    sniper: { x: 0, y: 13.6, z: 0, yawRange: [-180, 180], pitchRange: [-60, 50], startYaw: 0, startPitch: -4 },
    timeLimit: 480,
    mode: "assault",
    weapons: ["sniper", "ar", "smg"],
    positions: [
      { x: 0, y: 13.6, z: 0, label: "السطح — مراقبة" },
      { x: -2, y: 1.65, z: -62, label: "ساحة بوجلود" },
      { x: 1, y: 1.65, z: -121, label: "تحت القوس ديال الباب" },
      { x: -0.5, y: 1.65, z: -162, label: "الطالعة الكبيرة" },
      { x: 0, y: 1.65, z: -196, label: "ساحة النجارين" },
    ],
    issuedVision: ["optical", "thermal"],
    reward: 2600,
    briefing: {
      situation: [
        "خلية مسلحة شدات رهينة وسط مدينة فاس القديمة، مع الغروب.",
        "كتبدا من السطح بالقناصة: صفّي المراقبين فوق باب بوجلود.",
        "من بعد كتهبط مع صقر 2: الرشاش فالساحة، والـ SMG فالزناقي الضيقين.",
      ],
      objectives: ["صفّي المراقبين فوق الباب", "اقتحم ساحة بوجلود", "نظّف الطالعة الكبيرة", "حرر الرهينة فساحة النجارين"],
      stealth: "طلقات فالراس = بونيس · ما تقيسش الرهينة",
      target: "مسلحين بالكاغول — كيضربو عليك! تخبّى وتقدّم",
      conditions: "🌇 غروب · ريح خفيفة · قتال قريب",
      range: "8 — 140 م",
    },
  },
  {
    id: "tangier_raid",
    chapter: 7,
    titleAr: "الفصل 7 — اقتحام الميناء",
    titleFr: "Tangier Dock Assault",
    place: "طنجة · Port Tanger Ville · ليلة الشتا",
    env: "port",
    weather: "rain",
    sky: { top: "#05070f", horizon: "#1b2238", ground: "#06070c", sun: "#9fb4ff", sunElevation: 28, sunAzimuth: 120, sunIntensity: 0.5, ambient: 0.8, stars: 0.2, exposure: 0.95 },
    fogColor: "#141a2b",
    fogDensity: 0.0019,
    wind: { speed: 3.5, dir: 20, gust: 1.2 },
    sniper: { x: -1.5, y: 1.65, z: -96, yawRange: [-180, 180], pitchRange: [-60, 55], startYaw: 0, startPitch: 0 },
    timeLimit: 420,
    mode: "assault",
    weapons: ["ar", "smg", "sniper"],
    positions: [
      { x: -1.5, y: 1.65, z: -96, label: "مدخل الكونتونيرات" },
      { x: -1.5, y: 1.65, z: -138, label: "الصف الثاني" },
      { x: -1, y: 1.65, z: -182, label: "الصف الأخير" },
      { x: 1, y: 1.65, z: -236, label: "الرصيف" },
    ],
    issuedVision: ["optical", "night"],
    reward: 2400,
    briefing: {
      situation: [
        "المهربين رجعو للميناء بزودياك جديدة — هاد المرة غادي ندخلو ليهم.",
        "تقدّم بين صفوف الكونتونيرات مع صقر 2، الشتا كتغطي الصوت.",
        "فالرصيف: عطّل محرك الزودياك قبل ما تهرب، بالقناصة ولا بالرشاش.",
      ],
      objectives: ["نظّف صفوف الكونتونيرات", "وصل للرصيف", "عطّل محرك الزودياك"],
      stealth: "استعمل الرؤية الليلية فالظلام",
      target: "مهربين مسلحين — فوق الكونتونيرات وبيناتهم",
      conditions: "🌧️ شتا · ليل · قتال قريب",
      range: "10 — 90 م",
    },
  },
];

export const missionById = (id: MissionId) => MISSIONS.find((m) => m.id === id) ?? MISSIONS[0];
