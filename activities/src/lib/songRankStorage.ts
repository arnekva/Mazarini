import { RankState } from "./songRanker"

// Per-viewer convenience only (this browser, this device) - not shared state, just resilience
// against a closed tab / crashed page mid-ranking on a 1000+ track playlist.
// Bumped when RankState's shape changes, so a stale save from an old shape doesn't get force-fed
// into the new state machine - it just quietly stops resuming instead of crashing.
const KEY = "songRank:v2"

// A named ranking slot (`?list=` on the page) keeps its own save next to the main one.
const keyFor = (slot?: string | null) => (slot ? `${KEY}:${slot}` : KEY)

export function saveProgress(state: RankState, slot?: string | null) {
  try {
    localStorage.setItem(keyFor(slot), JSON.stringify(state))
  } catch {
    // storage unavailable (private mode, quota, etc.) - progress just won't resume, non-fatal
  }
}

export function loadProgress(slot?: string | null): RankState | null {
  try {
    const raw = localStorage.getItem(keyFor(slot))
    return raw ? (JSON.parse(raw) as RankState) : null
  } catch {
    return null
  }
}

export function clearProgress(slot?: string | null) {
  try {
    localStorage.removeItem(keyFor(slot))
  } catch {
    // ignore
  }
}
