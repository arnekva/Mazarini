import { increment } from "firebase/database"
import { after } from "next/server"
import { FirebaseHelper } from "./db/firebaseHelper"
import { AuthenticatedDiscordUser } from "./discordAuth"
import { announceName, announceInChannel } from "./discordMessage"
import { CUSTOM_MOL_GAME_TAG, dondTierLabel, molCompletionDondTier, moreOrLessValues } from "./gameValues"

import cg_norwegianCities from "@/data/more-or-less/norwegianCities.json"
import cg_norwegianMountains from "@/data/more-or-less/norwegianMountains.json"
import cg_celebAge from "@/data/more-or-less/celebAge.json"
import cg_kommuneInnbygger from "@/data/more-or-less/kommuneInnbygger.json"
import cg_kommuneSize from "@/data/more-or-less/largestKommune.json"
import cg_tvSeriesEpisodeCount from "@/data/more-or-less/tvSeriesEpisodeCount.json"
import cg_medalsByCountry from "@/data/more-or-less/medalsByCountry.json"
import cg_footballAllTimeGoalsTop25 from "@/data/more-or-less/footballers-by-goals.json"
import cg_worldPopulationTop40 from "@/data/more-or-less/countries-by-population.json"
import cg_elementsAtomicNumber from "@/data/more-or-less/atom-number.json"
import cg_languagesBySpeakersTop50 from "@/data/more-or-less/language-by-speakers.json"
import cg_animalsTopSpeedTop30 from "@/data/more-or-less/animal-by-topspeed.json"
import cg_companiesFoundedYear from "@/data/more-or-less/companies-by-founding-date.json"
import cg_norwegianTvSeriesPremiere from "@/data/more-or-less/norwegian-TV-by-launch.json"
import cg_mostVisitedTouristAttractions from "@/data/more-or-less/tourist-destionations-by-visitors.json"
import cg_moviesByRuntime from "@/data/more-or-less/movies-by-runtime.json"
import cg_tvSeriesBySeasons from "@/data/more-or-less/tv-series-by-seasons.json"
import cg_top30TaylorSwiftSongs from "@/data/more-or-less/top30-taylor-swift-songs.json"
import cg_top30NorwegianArtistsInternationally from "@/data/more-or-less/top30-norwegian-artists-internationally.json"
import cg_mostKnownWineDistricts from "@/data/more-or-less/most-known-wine-districts.json"
import cg_countriesMostBillboard1Hits from "@/data/more-or-less/countries-most-billboard-1-hits.json"
import cg_legoSetsByPieces from "@/data/more-or-less/lego-sets-by-pieces.json"
import cg_cryptocurrenciesByWorth from "@/data/more-or-less/cryptocurrencies-by-worth.json"
import cg_citiesByAverageRent from "@/data/more-or-less/cities-by-average-rent.json"
import cg_countriesByPassportStrength from "@/data/more-or-less/countries-by-passport-strength.json"
import cg_citiesByPollutionIndex from "@/data/more-or-less/cities-by-pollution-index.json"
import cg_bordersByLength from "@/data/more-or-less/borders-by-length.json"
import cg_imdbRatingsNorwegian from "@/data/more-or-less/imdb-ratings-norwegian.json"
import cg_usStatesByPopulation from "@/data/more-or-less/us-states-by-population.json"
import cg_norwegianGovernments from "@/data/more-or-less/norwegian-governments.json"
import cg_countryIndependence from "@/data/more-or-less/country-independence.json"

interface MolItem {
  subject: string
  answer: number
  image: string
  /** Some categories (dates, weights, running times...) keep a ready-made text for the value in a fifth column - "776 BC", "2 g" - and use the
   * number only to put the items in order. When it's there, that's what's shown instead of the number. */
  display?: string
}
interface MolStrings {
  verb: string
  valueTitle: string
  valuePrefix?: string
  valueSuffix?: string
  buttonMore?: string
  buttonLess?: string
}
interface MolCategory {
  slug: string
  title: string
  description: string
  image: string
  tags?: string[]
  totalEntries?: number
  strings?: MolStrings
}
// A round in progress. Kept outside the user's own record, and in two parts: this small one, which is read and written on every guess,
// and the shuffled deck of items still to come (deckPath), which is written once when the round starts and then only ever read one
// item at a time. It used to be a single object inside the user record, deck and all - rewritten in full on every guess, and delivered
// in full to the bot each time, since the bot listens to the users it knows.
interface MolSession {
  slug: string
  current?: MolItem
  next?: MolItem
  correctAnswers?: number
  /** How many items have been taken off the deck so far, and how many it had. */
  drawn?: number
  deckSize?: number
  /** The values are calendar years (1996) rather than quantities (1 996), so they're shown without digit grouping. */
  isYear?: boolean
}
/** Which of the day's two categories (moreOrLessValues.twoMOLCategories): "short" - fewer than longCategoryThreshold items - or "long".
 * With twoMOLCategories off there's only "short", which then holds a category of any size, as before. Mirrors MolSlot in the bot. */
export type MolSlot = "short" | "long"
/** "long" from a request - anything else, and everything while twoMOLCategories is off, is the short (only) category. */
export const parseSlot = (value: unknown): MolSlot => (moreOrLessValues.twoMOLCategories && value === "long" ? "long" : "short")
export const slotLabel = (slot: MolSlot) => (slot === "long" ? "Lang kategori" : "Kort kategori")
/** Which category a category of this many items belongs in. */
export const slotForSize = (items: number): MolSlot => parseSlot(items >= moreOrLessValues.longCategoryThreshold ? "long" : "short")
/** Where the bot keeps a category's state (MazariniStorage.moreOrLess): the long one has its own copy under moreOrLess/long. */
export const slotBasePath = (slot: MolSlot) => (slot === "long" ? "other/moreOrLess/long" : "other/moreOrLess")

// The long category's rounds and scores are kept beside the short one's rather than inside them, so the short (or only) category's
// paths stay exactly what they were - turning twoMOLCategories off leaves nothing behind that needs moving.
const sessionPath = (userId: string, slot: MolSlot) => `other/${slot === "long" ? "molSessionsLong" : "molSessions"}/${userId}`
const deckPath = (userId: string, slot: MolSlot) => `other/${slot === "long" ? "molSessionItemsLong" : "molSessionItems"}/${userId}`
const statsPath = (userId: string, slot: MolSlot) => `users/${userId}/dailyGameStats/${slot === "long" ? "moreOrLessLong" : "moreOrLess"}`
const categoryPath = (slot: MolSlot) => `${slotBasePath(slot)}/current`

const endSession = (userId: string, slot: MolSlot) => ({ [sessionPath(userId, slot)]: null, [deckPath(userId, slot)]: null })
interface MolStat {
  attempted?: boolean
  firstAttempt?: number
  secondAttempt?: number | null
  bestAttempt?: number
  numAttempts?: number
  completed?: boolean
}

// Own copy of the bot repo's res/games/moreOrLess/customGames/*.json, statically imported so Vercel's
// bundler actually includes them in the deploy - a runtime fs.readFileSync/relative-path lookup into
// the bot's `res/` folder never worked here (that folder isn't part of this deploy), and the previous
// GitHub-raw-fetch fallback added a network dependency + latency for every single game start.
// Same "kept in sync by hand" relationship as gameValues.ts mirroring the bot repo's general/values.ts -
// the bot's own /moreorless command still reads its res/ copy directly (CustomMOLHandler.getJSONByName),
// so that copy stays in place; this is a deliberate duplicate, not dead weight to delete.
const CUSTOM_GAME_DATA: Record<string, unknown> = {
  norwegianCities: cg_norwegianCities,
  norwegianMountains: cg_norwegianMountains,
  celebAge: cg_celebAge,
  kommuneInnbygger: cg_kommuneInnbygger,
  kommuneSize: cg_kommuneSize,
  tvSeriesEpisodeCount: cg_tvSeriesEpisodeCount,
  medalsByCountry: cg_medalsByCountry,
  footballAllTimeGoalsTop25: cg_footballAllTimeGoalsTop25,
  worldPopulationTop40: cg_worldPopulationTop40,
  elementsAtomicNumber: cg_elementsAtomicNumber,
  languagesBySpeakersTop50: cg_languagesBySpeakersTop50,
  animalsTopSpeedTop30: cg_animalsTopSpeedTop30,
  companiesFoundedYear: cg_companiesFoundedYear,
  norwegianTvSeriesPremiere: cg_norwegianTvSeriesPremiere,
  mostVisitedTouristAttractions: cg_mostVisitedTouristAttractions,
  moviesByRuntime: cg_moviesByRuntime,
  tvSeriesBySeasons: cg_tvSeriesBySeasons,
  top30TaylorSwiftSongs: cg_top30TaylorSwiftSongs,
  top30NorwegianArtistsInternationally: cg_top30NorwegianArtistsInternationally,
  mostKnownWineDistricts: cg_mostKnownWineDistricts,
  countriesMostBillboard1Hits: cg_countriesMostBillboard1Hits,
  legoSetsByPieces: cg_legoSetsByPieces,
  cryptocurrenciesByWorth: cg_cryptocurrenciesByWorth,
  citiesByAverageRent: cg_citiesByAverageRent,
  countriesByPassportStrength: cg_countriesByPassportStrength,
  citiesByPollutionIndex: cg_citiesByPollutionIndex,
  bordersByLength: cg_bordersByLength,
  imdbRatingsNorwegian: cg_imdbRatingsNorwegian,
  usStatesByPopulation: cg_usStatesByPopulation,
  norwegianGovernments: cg_norwegianGovernments,
  countryIndependence: cg_countryIndependence,
}

export function loadCustomCategory(slug: string) {
  return loadCustom(slug)
}

function loadCustom(slug: string): { items: MolItem[]; strings?: MolStrings } | null {
  const raw = CUSTOM_GAME_DATA[slug] as { game?: { data?: unknown[]; strings?: MolStrings } } | undefined
  if (!raw) return null
  const game = raw.game ?? (raw as unknown as { data?: unknown[]; strings?: MolStrings })
  const items: MolItem[] = Array.isArray(game?.data)
    ? game.data.filter(isRow).map(toItem)
    : []
  return { items, strings: game?.strings }
}

function apiItems(data: unknown[]): MolItem[] {
  return data.filter(isRow).map(toItem)
}

type Row = [string, number, string?, string?, string?]
const isRow = (x: unknown): x is Row => Array.isArray(x) && x.length >= 2 && x.length <= 5 && typeof x[0] === "string" && typeof x[1] === "number"
const toItem = (x: Row): MolItem => ({ subject: x[0], answer: x[1], image: x[2] ?? "", ...(typeof x[4] === "string" && x[4] ? { display: x[4] } : {}) })

/** Every value a whole number that could be a year - "ble grunnlagt i 1,996" reads wrong, so these are shown without a thousands separator. */
const isYearCategory = (items: MolItem[]) => items.length > 0 && items.every((i) => Number.isInteger(i.answer) && i.answer >= 1000 && i.answer <= 2100)

function shuffle<T>(items: T[]) {
  const copy = [...items]
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[copy[i], copy[j]] = [copy[j], copy[i]]
  }
  return copy
}

function tierReward(from: number, to: number) {
  const r = moreOrLessValues.rewards
  let total = 0
  for (let i = from + 1; i <= to; i++) {
    total += i <= 10 ? r.tier1 : i <= 20 ? r.tier2 : i <= 30 ? r.tier3 : i <= 40 ? r.tier4 : i <= 50 ? r.tier5 : r.tier6
  }
  return total
}

export async function getMoreOrLessStatus(user: AuthenticatedDiscordUser, slot: MolSlot) {
  const firebase = new FirebaseHelper()
  const [stats, category, stored]: [MolStat | undefined, MolCategory | undefined, MolSession | undefined] = await Promise.all([
    firebase.getData(statsPath(user.id, slot)),
    firebase.getData(categoryPath(slot)),
    firebase.getData(sessionPath(user.id, slot)),
  ])
  if (!category) return Response.json({ error: "Ingen kategori satt ennå" }, { status: 503 })

  let session = stored
  if (session && session.slug !== category.slug) {
    // Leftover session from a category the daily reset has since rolled past.
    await firebase.updateData(endSession(user.id, slot))
    session = undefined
  }

  return Response.json({
    category: { title: category.title, description: category.description, image: category.image, strings: category.strings, totalEntries: category.totalEntries, isYear: session?.isYear },
    unsupported: false,
    stats: stats ?? {},
    hasActiveSession: !!session,
    active:
      session?.current && session?.next
        ? { current: session.current, next: { subject: session.next.subject, image: session.next.image }, correctAnswers: session.correctAnswers ?? 0 }
        : undefined,
  })
}

export async function startMoreOrLessGame(user: AuthenticatedDiscordUser, slot: MolSlot) {
  const firebase = new FirebaseHelper()
  const category = (await firebase.getData(categoryPath(slot))) as MolCategory | undefined
  if (!category) return Response.json({ error: "Ingen kategori satt ennå" }, { status: 503 })

  let items: MolItem[]
  let strings = category.strings
  if (category.tags?.includes(CUSTOM_MOL_GAME_TAG)) {
    const custom = loadCustom(category.slug)
    if (!custom) return Response.json({ error: "Klarte ikke å laste denne kategorien i appen" }, { status: 400 })
    items = custom.items
    strings = custom.strings ?? strings
  } else {
    const response = await fetch(`https://api.moreorless.io/en/games/${category.slug}.json`, { headers: { Accept: "application/json" } })
    if (!response.ok) return Response.json({ error: "Klarte ikke å hente kategori-data" }, { status: 502 })
    const body = await response.json()
    items = apiItems(body.game?.data ?? [])
    strings = body.game?.strings ?? strings
  }
  if (items.length < 2) return Response.json({ error: "For få elementer i kategorien" }, { status: 502 })

  const [current, next, ...deck] = shuffle(items)
  const isYear = isYearCategory(items)
  const session: MolSession = { slug: category.slug, current, next, correctAnswers: 0, drawn: 0, deckSize: deck.length, isYear }
  await firebase.updateData({
    [sessionPath(user.id, slot)]: session,
    // Firebase drops an empty array, which is fine: an empty deck is never read from.
    [deckPath(user.id, slot)]: deck,
    // Where a round in progress used to be kept.
    [`users/${user.id}/moreOrLessSession`]: null,
  })

  return Response.json({ current, next: { subject: next.subject, image: next.image }, correctAnswers: 0, totalEntries: items.length, strings, isYear })
}

export async function guessMoreOrLess(user: AuthenticatedDiscordUser, more: boolean, slot: MolSlot) {
  const firebase = new FirebaseHelper()
  const [session, category, storedStat]: [MolSession | undefined, MolCategory | undefined, MolStat | undefined] = await Promise.all([
    firebase.getData(sessionPath(user.id, slot)),
    firebase.getData(categoryPath(slot)),
    firebase.getData(statsPath(user.id, slot)),
  ])
  if (!session) return Response.json({ error: "Ingen aktiv runde - start en ny" }, { status: 400 })
  if (!category || session.slug !== category.slug || !session.current || !session.next) {
    await firebase.updateData(endSession(user.id, slot))
    return Response.json({ error: "Ugyldig spillrunde - start en ny" }, { status: 400 })
  }

  const drawn = session.drawn ?? 0
  const correct = (more && session.next.answer >= session.current.answer) || (!more && session.next.answer <= session.current.answer)
  const correctAnswers = correct ? (session.correctAnswers ?? 0) + 1 : (session.correctAnswers ?? 0)
  const completedNow = correct && drawn >= (session.deckSize ?? 0)
  const stat = storedStat ?? {}

  if (correct && !completedNow) {
    const newNext = (await firebase.getData(`${deckPath(user.id, slot)}/${drawn}`)) as MolItem | undefined
    if (!newNext) return Response.json({ error: "Ugyldig spillrunde - start en ny" }, { status: 400 })
    await firebase.updateData({ [sessionPath(user.id, slot)]: { ...session, current: session.next, next: newNext, correctAnswers, drawn: drawn + 1 } })
    const best = typeof stat.bestAttempt === "number" ? stat.bestAttempt : 0
    return Response.json({
      correct: true,
      finished: false,
      current: { subject: session.next.subject, answer: session.next.answer, image: session.next.image, display: session.next.display },
      next: { subject: newNext.subject, image: newNext.image },
      correctAnswers,
      bestAttempt: best,
      liveReward: correctAnswers > best ? tierReward(best, correctAnswers) : 0,
    })
  }

  const oldBest = typeof stat.bestAttempt === "number" ? stat.bestAttempt : 0
  const attempts = typeof stat.numAttempts === "number" ? stat.numAttempts + 1 : 1
  // The daily reset job writes { attempted: false, firstAttempt: 0, secondAttempt: null, ... } for everyone, so
  // firstAttempt being a number says nothing about whether they've played - `attempted` is the real signal
  // (same as commands/games/moreOrLess.ts's endGame). Keying off firstAttempt made every first attempt stick at 0.
  const alreadyPlayed = stat.attempted === true
  const firstAttempt = alreadyPlayed && typeof stat.firstAttempt === "number" ? stat.firstAttempt : correctAnswers
  // The *second* play of the day is captured once; any later play leaves both first and second alone.
  const secondAttempt = alreadyPlayed && typeof stat.secondAttempt === "number" ? stat.secondAttempt : alreadyPlayed ? correctAnswers : null
  const completedPreviously = stat.completed === true
  const newBest = Math.max(oldBest, correctAnswers)
  // Completing the category the first time today pays a flat chip bonus on top of the tier chips
  const completionBonus = completedNow && !completedPreviously
  const reward = (correctAnswers > oldBest ? tierReward(oldBest, correctAnswers) : 0) + (completionBonus ? moreOrLessValues.rewards.completed : 0)
  // ...and a Deal or No Deal token, a bigger one the more items the category has. The whole deck plus the two first shown.
  const dondTier = completionBonus ? molCompletionDondTier((session.deckSize ?? 0) + 2) : undefined
  const newStat: MolStat = { attempted: true, firstAttempt, secondAttempt, bestAttempt: newBest, numAttempts: attempts, completed: completedPreviously || completedNow }
  await firebase.updateData({
    // Added on the server rather than written as "what it was + reward": the balance may have changed since anyone last read it.
    ...(reward > 0 ? { [`users/${user.id}/chips`]: increment(reward) } : {}),
    ...(dondTier ? { [`users/${user.id}/dondTokens/${dondTier}`]: increment(1) } : {}),
    [statsPath(user.id, slot)]: newStat,
    ...endSession(user.id, slot),
  })

  if (completionBonus) {
    after(() =>
      announceInChannel(user.channelId, {
        content: `${announceName(user)} fullførte dagens More or Less (${moreOrLessValues.twoMOLCategories ? `${slotLabel(slot).toLowerCase()}: ` : ""}${category.title}) med ${correctAnswers} riktige og fikk ${reward} chips og en ${dondTierLabel(dondTier!)}!`,
      })
    )
  }

  return Response.json({
    correct,
    finished: true,
    completedNow,
    completionBonus,
    dondTier,
    correctAnswers,
    reward,
    bestAttempt: newBest,
    numAttempts: attempts,
    // The item the player guessed wrong on (or the final one, if they just completed the category) -
    // the client never learned its value mid-round, so it needs revealing here.
    revealedNext: { subject: session.next.subject, answer: session.next.answer, image: session.next.image, display: session.next.display },
  })
}
