import { NextRequest } from "next/server";
export const runtime = "nodejs";
const backend = process.env.BACKEND_URL ?? "http://127.0.0.1:8000";
export async function POST(request: NextRequest) {
  const { action, ...body } = await request.json();
  const paths: Record<string, string> = { eval: "/api/eval/token", login: "/api/auth/login", signup: "/api/auth/signup" };
  const path = paths[action]; if (!path) return Response.json({ detail: "Unknown sign-in method" }, { status: 400 });
  const response = await fetch(`${backend}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store" });
  return new Response(await response.text(), { status: response.status, headers: { "Content-Type": "application/json" } });
}
