import { authenticateRequest } from "@/lib/discordAuth"
import { getMoreOrLessStatus, parseSlot } from "@/lib/moreOrLessHandler"

export async function GET(request: Request) {
  const { user, error } = await authenticateRequest(request)
  if (error) return error
  // ?slot=long for the long category - without it, the short (or only) one
  return getMoreOrLessStatus(user, parseSlot(new URL(request.url).searchParams.get("slot")))
}
