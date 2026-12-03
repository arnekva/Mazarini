// Server-only. "Velg MOL": a token (users/{id}/molTokens, from a Deal or No Deal effect or a chest) that lets its owner pick tomorrow's
// More or Less category - any of them, blacklisted ones too. Only one pick per day per category: the first one locks it.
// With two categories a day (moreOrLessValues.twoMOLCategories) each has its own lock, and a token picks one of them - someone
// with two tokens can pick both. The category picked has to be the right size for the one it's picked for.
//
// Stored where the bot keeps its shared More or Less state (MazariniStorage.moreOrLess in the bot's interfaces/database/databaseInterface.ts) -
// for the short (or only) category right under other/moreOrLess, for the long one under other/moreOrLess/long:
//   .../forcedNext     the chosen category - the 05:00 job uses it over any vote (the same field /admin moreorless next sets)
//   .../forcedNextBy   who chose it. Its existence IS the lock; the bot reads it to disable the vote buttons and to skip
//                      the "ban yesterday's category" vote on the day the category is played. Cleared by the 05:00 job.
//   .../currentChosenBy  who chose the category being played today (forcedNextBy carried over at 05:00). That person can't
//                      choose that category's tomorrow - nobody picks the same one two days in a row.

import { increment } from "firebase/database"
import { FirebaseHelper } from "./db/firebaseHelper"
import { AuthenticatedDiscordUser } from "./discordAuth"
import { CUSTOM_MOL_GAME_TAG, moreOrLessValues } from "./gameValues"

import allCustomGames from "@/data/more-or-less/allCustomGames.json"
import { loadCustomCategory, MolSlot, parseSlot, slotBasePath, slotForSize, slotLabel } from "./moreOrLessHandler"

const LOCK_PATH = (slot: MolSlot) => `${slotBasePath(slot)}/forcedNextBy`
const CURRENT_CHOSEN_PATH = (slot: MolSlot) => `${slotBasePath(slot)}/currentChosenBy`
const SLOTS: MolSlot[] = moreOrLessValues.twoMOLCategories ? ["short", "long"] : ["short"]
const TOKENS_PATH = (userId: string) => `users/${userId}/molTokens`
const API_LIST_URL = "https://api.moreorless.io/en/games.json"

interface MolCategory {
  slug: string
  title: string
  description?: string
  image?: string
  tags?: string[]
  strings?: { verb: string; valueTitle: string; valueSuffix?: string; buttonMore?: string; buttonLess?: string }
  /** How many items it has - decides whether it's a short or a long category. Filled in by validated(). */
  totalEntries?: number
}

export interface ForcedNextBy {
  id: string
  name: string
  at: number
}

const err = (message: string, status = 400) => Response.json({ error: message }, { status })

/** Every category there is - the ones from the More or Less API and our own custom ones, blacklisted or not. */
async function allCategories(): Promise<MolCategory[]> {
  const custom = allCustomGames as MolCategory[]
  let api: MolCategory[] = []
  try {
    const res = await fetch(API_LIST_URL, { headers: { Accept: "application/json" }, next: { revalidate: 3600 } })
    if (res.ok) api = await res.json()
  } catch {
    // The API being down only costs us its categories - the custom ones can still be picked.
  }
  return [...api, ...custom]
}

/** The category exactly as the bot's own validateGame hands it on (strings filled in), or null if it can't be played. */
async function validated(category: MolCategory): Promise<MolCategory | null> {
  if (category.tags?.includes(CUSTOM_MOL_GAME_TAG)) {
    // Custom games are played from the app's own copy of the data - one the app doesn't have can't be played here, so can't be picked.
    const custom = loadCustomCategory(category.slug)
    if (!custom) return null
    return { ...category, strings: custom.strings ?? category.strings, totalEntries: custom.items.length }
  }
  try {
    const res = await fetch(`https://api.moreorless.io/en/games/${category.slug}.json`, { headers: { Accept: "application/json" }, next: { revalidate: 3600 } })
    if (!res.ok) return null
    const game = (await res.json()).game
    // Rows are [subject, value, image, ...] with an optional ready-made value text in the fifth column - more than that is a kind we don't know.
    if (!game?.data?.[0] || game.data[0].length > 5) return null
    return { ...category, strings: game.strings, totalEntries: game.data.length }
  } catch {
    return null
  }
}

/** Only the categories that can actually be played - offering one that can't (Historical Happenings, say) just ends in an error after Bekreft.
 * Every one is checked, a few at a time; the answers are cached for an hour, so this is a second or so for the first person and free for the rest. */
async function playableCategories(): Promise<MolCategory[]> {
  const queue = [...(await allCategories())]
  const playable: MolCategory[] = []
  await Promise.all(
    Array.from({ length: 12 }, async () => {
      for (let category = queue.pop(); category; category = queue.pop()) {
        const game = await validated(category)
        if (game) playable.push(game)
      }
    })
  )
  return playable
}

const nameOf = (user: AuthenticatedDiscordUser) => user.globalName ?? user.username

export async function getMolChoiceStatus(user: AuthenticatedDiscordUser) {
  const firebase = new FirebaseHelper()
  const tokens: number | undefined = await firebase.getData(TOKENS_PATH(user.id))
  const owned = typeof tokens === "number" && tokens > 0 ? tokens : 0
  const states = await Promise.all(
    SLOTS.map(async (slot) => {
      const [lockedBy, currentChosenBy]: [ForcedNextBy | undefined, { id: string } | undefined] = await Promise.all([
        firebase.getData(LOCK_PATH(slot)),
        firebase.getData(CURRENT_CHOSEN_PATH(slot)),
      ])
      // Picked today's category: tomorrow's (of the same kind) is for someone else.
      return { slot, lockedBy, chosenToday: currentChosenBy?.id === user.id }
    })
  )
  // The (long) list is only needed by someone who can actually use it.
  const open = owned > 0 && states.some((s) => !s.lockedBy && !s.chosenToday)
  const playable = open ? await playableCategories() : []
  const sizeMatters = SLOTS.length > 1
  return Response.json({
    tokens: owned,
    twoCategories: sizeMatters,
    slots: states.map(({ slot, lockedBy, chosenToday }) => ({
      slot,
      label: slotLabel(slot),
      lockedBy: lockedBy ? { id: lockedBy.id, name: lockedBy.name } : null,
      chosenToday,
      categories:
        owned > 0 && !lockedBy && !chosenToday
          ? playable
              .filter((c) => !sizeMatters || slotForSize(c.totalEntries ?? 0) === slot)
              .map((c) => ({ slug: c.slug, title: c.title, items: c.totalEntries }))
              .sort((a, b) => a.title.localeCompare(b.title, "nb"))
          : [],
    })),
  })
}

export async function chooseMolCategory(user: AuthenticatedDiscordUser, slug: string, rawSlot?: unknown) {
  const slot = parseSlot(rawSlot)
  const which = SLOTS.length > 1 ? ` ${slotLabel(slot).toLowerCase()}` : " kategori"
  const firebase = new FirebaseHelper()
  const tokens = await firebase.getData(TOKENS_PATH(user.id))
  if (!(typeof tokens === "number" && tokens > 0)) return err("Du har ingen Velg MOL-token")

  // Nobody picks two days in a row: whoever's pick is today's category leaves tomorrow's to someone else. The token isn't touched.
  const currentChosenBy: { id: string } | undefined = await firebase.getData(CURRENT_CHOSEN_PATH(slot))
  if (currentChosenBy?.id === user.id) return err(`Du valgte dagens${which}, så du kan ikke velge morgendagens også. Tokenet ditt er ikke brukt.`, 403)

  const category = (await allCategories()).find((c) => c.slug === slug)
  if (!category) return err("Fant ikke kategorien")
  const game = await validated(category)
  if (!game) return err("Den kategorien kan ikke spilles akkurat nå - velg en annen")
  if (SLOTS.length > 1 && slotForSize(game.totalEntries ?? 0) !== slot) {
    return err(`${game.title} har ${game.totalEntries} elementer og hører ikke hjemme i${which}. Tokenet ditt er ikke brukt.`)
  }

  // Whoever gets here first locks the day - an atomic claim, so two tokens used at the same moment can't both go through.
  const by: ForcedNextBy = { id: user.id, name: nameOf(user), at: Date.now() }
  if (!(await firebase.claim(LOCK_PATH(slot), by))) {
    const winner: ForcedNextBy | undefined = await firebase.getData(LOCK_PATH(slot))
    return err(`Morgendagens${which} har allerede blitt bestemt av ${winner?.name ?? "noen andre"}`, 409)
  }
  // Only the winner of the claim gets here, so spending the token and setting the category can't be done twice.
  await firebase.updateData({ [`${slotBasePath(slot)}/forcedNext`]: game, [TOKENS_PATH(user.id)]: increment(-1) })
  return Response.json({ chosen: { slug: game.slug, title: game.title, slot }, tokens: tokens - 1 })
}
