import { NextRequest } from "next/server";
export const runtime = "nodejs";
const backend = process.env.BACKEND_URL ?? "http://127.0.0.1:8000";
export async function GET(request: NextRequest) {
  const token = request.headers.get("authorization");
  if (!token) return Response.json({ detail: "Bearer token required" }, { status: 401 });
  const [profile, cart] = await Promise.all([
    fetch(`${backend}/api/profile`, { headers: { Authorization: token }, cache: "no-store" }),
    fetch(`${backend}/api/cart`, { headers: { Authorization: token }, cache: "no-store" })
  ]);
  if (!profile.ok) return new Response(await profile.text(), { status: profile.status });
  return Response.json({ profile: await profile.json(), cart: cart.ok ? await cart.json() : null });
}
