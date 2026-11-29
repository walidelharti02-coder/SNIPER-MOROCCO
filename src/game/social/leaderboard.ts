// "ترتيب القناصة" national leaderboard: live Supabase REST persistence when
// NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY are set, with an
// instant localStorage + seeded-rivals fallback. 1-tap share for WhatsApp /
// TikTok (Web Share API → WhatsApp link → clipboard).

export interface ScoreEntry {
  nickname: string;
  city: string;
  country: string;
  longest: number;
  accuracy: number;
  score: number;
  mission: string;
  created_at?: string;
}

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const SUPABASE_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
const TABLE = "sniper_scores";
const LOCAL_KEY = "atlashawk:scores:v1";

export const supabaseEnabled = () => Boolean(SUPABASE_URL && SUPABASE_KEY);

const RIVALS: ScoreEntry[] = [
  { nickname: "Saqr_Rif", city: "Al Hoceima", country: "MA", longest: 912, accuracy: 88, score: 9840, mission: "atlas" },
  { nickname: "Zinedine Ghost", city: "Casablanca", country: "MA", longest: 645, accuracy: 93, score: 9120, mission: "casablanca" },
  { nickname: "Lalla Sniper", city: "Rabat", country: "MA", longest: 588, accuracy: 96, score: 8875, mission: "toubkal" },
  { nickname: "Merzouga Wolf", city: "Errachidia", country: "MA", longest: 503, accuracy: 85, score: 8210, mission: "merzouga" },
  { nickname: "Tanja Shadow", city: "Tanger", country: "MA", longest: 421, accuracy: 81, score: 7650, mission: "tangier" },
  { nickname: "Atlas Eagle", city: "Marrakech", country: "MA", longest: 836, accuracy: 77, score: 7420, mission: "atlas" },
  { nickname: "Fassi Precision", city: "Fès", country: "MA", longest: 470, accuracy: 90, score: 6980, mission: "toubkal" },
  { nickname: "Oujda Hawk", city: "Oujda", country: "MA", longest: 512, accuracy: 74, score: 6310, mission: "casablanca" },
  { nickname: "Agadir Calm", city: "Agadir", country: "MA", longest: 398, accuracy: 83, score: 5795, mission: "merzouga" },
  { nickname: "Meknes 7ayed", city: "Meknès", country: "MA", longest: 366, accuracy: 70, score: 4980, mission: "tangier" },
];

function readLocal(): ScoreEntry[] {
  try {
    const raw = window.localStorage.getItem(LOCAL_KEY);
    return raw ? (JSON.parse(raw) as ScoreEntry[]) : [];
  } catch {
    return [];
  }
}

function writeLocal(list: ScoreEntry[]) {
  try {
    window.localStorage.setItem(LOCAL_KEY, JSON.stringify(list.slice(0, 50)));
  } catch {
    /* ignore */
  }
}

const sortScores = (l: ScoreEntry[]) => [...l].sort((a, b) => b.score - a.score);

export async function fetchLeaderboard(): Promise<{ entries: ScoreEntry[]; source: "supabase" | "local" }> {
  const local = readLocal();
  if (supabaseEnabled()) {
    try {
      const ctrl = new AbortController();
      const timer = window.setTimeout(() => ctrl.abort(), 4000);
      const res = await fetch(`${SUPABASE_URL}/rest/v1/${TABLE}?select=nickname,city,country,longest,accuracy,score,mission,created_at&order=score.desc&limit=50`, {
        headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}` },
        signal: ctrl.signal,
      });
      window.clearTimeout(timer);
      if (res.ok) {
        const rows = (await res.json()) as ScoreEntry[];
        return { entries: sortScores(rows.length ? rows : [...RIVALS, ...local]), source: "supabase" };
      }
    } catch {
      /* fall back to local */
    }
  }
  return { entries: sortScores([...RIVALS, ...local]).slice(0, 50), source: "local" };
}

export async function submitScore(e: ScoreEntry): Promise<"supabase" | "local"> {
  const entry = { ...e, nickname: e.nickname.slice(0, 24) || "Anonymous", city: e.city.slice(0, 32) };
  writeLocal(sortScores([...readLocal(), { ...entry, created_at: new Date().toISOString() }]));
  if (!supabaseEnabled()) return "local";
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/${TABLE}`, {
      method: "POST",
      headers: { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, "Content-Type": "application/json", Prefer: "return=minimal" },
      body: JSON.stringify(entry),
    });
    return res.ok ? "supabase" : "local";
  } catch {
    return "local";
  }
}

/** 1-tap share: native share sheet (WhatsApp / TikTok…), WhatsApp link, or clipboard */
export async function shareScore(text: string, url: string): Promise<"shared" | "whatsapp" | "copied" | "failed"> {
  const full = `${text}\n${url}`;
  try {
    if (navigator.share) {
      await navigator.share({ title: "Atlas Hawk: Sniper 2026", text, url });
      return "shared";
    }
  } catch {
    /* user cancelled or unsupported → fall through */
  }
  if (/Android|iPhone|iPad|Mobile/i.test(navigator.userAgent)) {
    window.open(`https://wa.me/?text=${encodeURIComponent(full)}`, "_blank", "noopener");
    return "whatsapp";
  }
  try {
    await navigator.clipboard.writeText(full);
    return "copied";
  } catch {
    return "failed";
  }
}
