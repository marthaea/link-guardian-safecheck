// Vercel function for "I think this result is wrong" reports.
// Each report is written to the function's log, which you read in Vercel
// (Project > Logs, filter by "link-report"). No database or other service is needed.
export const config = { runtime: "edge" }

declare const process: { env: Record<string, string | undefined> }

const ALLOWED_ORIGINS = [
  "https://link-guardian-safecheck.vercel.app",
  "http://localhost:8080",
  "http://localhost:5173",
  ...(process.env.ALLOWED_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean),
]

const VERDICTS = ["safe", "warning", "danger"]
const SAYS = ["is_safe", "is_unsafe"]

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== "POST") return json({ error: "Use POST" }, 405)

  const origin = req.headers.get("origin")
  if (origin && !ALLOWED_ORIGINS.includes(origin)) return json({ error: "Not allowed" }, 403)

  let body: { checked_input?: unknown; verdict?: unknown; says?: unknown }
  try {
    body = await req.json()
  } catch {
    return json({ error: "Bad request" }, 400)
  }

  const input = typeof body.checked_input === "string" ? body.checked_input.slice(0, 2048) : ""
  if (!input || !VERDICTS.includes(String(body.verdict)) || !SAYS.includes(String(body.says))) {
    return json({ error: "Bad request" }, 400)
  }

  console.log(
    "link-report",
    JSON.stringify({ at: new Date().toISOString(), checked_input: input, verdict: body.verdict, says: body.says })
  )
  return json({ ok: true }, 200)
}
