import { authenticateRequest } from "@/lib/discordAuth"
import { parseSlot, startMoreOrLessGame } from "@/lib/moreOrLessHandler"

export async function POST(request: Request) {
  const { user, error } = await authenticateRequest(request)
  if (error) return error
  const body = await request.json().catch(() => ({}))
  return startMoreOrLessGame(user, parseSlot(body?.slot))
}
