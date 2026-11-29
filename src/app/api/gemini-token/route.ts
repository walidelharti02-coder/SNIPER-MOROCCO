// Mints a single-use, short-lived Gemini Live token so the server key
// (GEMINI_API_KEY, set in Vercel → Settings → Environment Variables) never
// reaches the browser. Returns 404 when no server key is configured; the game
// then falls back to a personal key or the offline radio.

import { GoogleGenAI } from "@google/genai";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return Response.json({ error: "no-server-key" }, { status: 404 });
  // same-origin only: other sites can't mint tokens on this key
  const origin = req.headers.get("origin");
  const host = req.headers.get("host");
  if (origin && host && new URL(origin).host !== host) return Response.json({ error: "forbidden" }, { status: 403 });
  try {
    const ai = new GoogleGenAI({ apiKey: key });
    const now = Date.now();
    const token = await ai.authTokens.create({
      config: {
        uses: 1,
        expireTime: new Date(now + 30 * 60 * 1000).toISOString(),
        newSessionExpireTime: new Date(now + 60 * 1000).toISOString(),
        httpOptions: { apiVersion: "v1alpha" },
      },
    });
    return Response.json({ token: token.name }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return Response.json({ error: e instanceof Error ? e.message : "token failed" }, { status: 502 });
  }
}
