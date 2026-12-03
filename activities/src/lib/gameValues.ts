// Mirrors general/values.ts and helpers/moneyHelper.ts in the bot repo (can't import TS across the
// two apps, so these are kept in sync by hand - same numbers, same source of truth conceptually).

export const dailyClaimValues = {
  baseReward: 500,
  streakMultiplier: 1.0,
  streak7Reward: "chest" as const,
}

/** Reward is multiplied by this while the user is in jail - see helpers/moneyHelper.ts applyRestrictions. */
export const JAIL_MULTIPLIER = 0.25

/** Channel completion/reward announcements post to - placeholder until a dedicated daily-hub channel exists. */
export const ANNOUNCE_CHANNEL_ID = "808992127249678386"

/** How many daily challenges there are (flag, outline, capital, mastermind). */
export const DAILY_CHALLENGE_COUNT = 4

/** Only when each country game has a single item (see ITEMS_PER_GAME in the bot's Jobs/dailyHubChallengesJob.ts): max rewarded completions per day
 * (flag/outline/capital/mastermind share this pool) - losses don't count against it. With several items per game each right answer pays on its own instead. */
export const MAX_REWARDED_CHALLENGES_PER_DAY = 3

/** Flag / outline / capital. How many items a game has each day is set when the bot makes them (ITEMS_PER_GAME in Jobs/dailyHubChallengesJob.ts) -
 * with just one, it plays as it always did: no counter, no skip, and the single reward below. */
export const countryChallengeValues = {
  /** Wrong guesses allowed on one item before its answer is shown and the next comes up. */
  maxAttempts: 3,
  /** Chips for each item guessed right, when a game has several. */
  rewardPerCorrect: 800,
  /** Chips for solving the one item of a game that has just one. */
  singleItemReward: 800,
}

export const moreOrLessValues = {
  /** Mirrors GameValues.moreOrLess.twoMOLCategories in the bot's general/values.ts - change both together. true: a short and a long category
   * every day, picked between on the More or Less page. false: one category, like before. */
  twoMOLCategories: true,
  /** A category with at least this many items is a long one (GameValues.moreOrLess.longCategoryThreshold). */
  longCategoryThreshold: 50,
  /** Finishing a category (the first time that day) also gives a Deal or No Deal token, its tier set by how many items the category has:
   * the first step whose `below` the count is under, else `otherwise`. Mirrors GameValues.moreOrLess.completionDond in the bot. */
  completionDond: {
    steps: [
      { below: 20, tier: "basic" }, // short, under 20 items: up to 10k
      { below: 35, tier: "premium" }, // short, 20-34: up to 20k
      { below: 120, tier: "elite" }, // short 35-49, and long under 120: up to 50k
    ] as { below: number; tier: DondTier }[],
    otherwise: "legendary" as DondTier, // long, 120+: up to 100k
  },
  rewards: {
    tier1: 400, // 1-10
    tier2: 300, // 11-20
    tier3: 250, // 21-30
    tier4: 200, // 31-40
    tier5: 150, // 41-50
    tier6: 50, // 51+
    completed: 1000, // flat bonus for completing the category the first time today
  },
}

/** The Deal or No Deal tier finishing a More or Less category of this many items gives. */
export const molCompletionDondTier = (items: number): DondTier =>
  moreOrLessValues.completionDond.steps.find((s) => items < s.below)?.tier ?? moreOrLessValues.completionDond.otherwise

/** "Deal or No Deal (opptil 50 000)" - a tier as players know it, by its top case. */
export const dondTierLabel = (tier: DondTier) => `Deal or No Deal (opptil ${Math.max(...DOND_CASES[tier]).toLocaleString("no-NO")})`

export const CUSTOM_MOL_GAME_TAG = "CUSTOM_MAZARINI_GAME"

export const mastermindValues = {
  totalAttempts: 10,
  codeLength: 4,
  colors: ["red", "blue", "yellow", "green", "black", "white"] as const,
  /** reward = baseReward - perGuessPenalty * numGuesses, floored at 0 */
  baseReward: 5000,
  perGuessPenalty: 200,
}


// Mirrors general/values.ts (dealOrNoDeal) and the case tables in commands/games/dealOrNoDeal.ts in the bot repo.
export const dondValues = {
  effectItemChance: 10, // percent chance a bank offer is an effect instead of chips
  offerBase: 0.5,
  offerPerRound: 0.05,
}

export type DondTier = "basic" | "premium" | "elite" | "legendary"

/** Case values per tier - 26 cases each, shuffled per game. */
export const DOND_CASES: Record<DondTier, number[]> = {
  basic: [1, 5, 10, 25, 50, 75, 100, 250, 500, 750, 1000, 1250, 1500, 1750, 2000, 2500, 3000, 3500, 4000, 4500, 5000, 6000, 7000, 8000, 9000, 10000],
  premium: [1, 5, 10, 25, 50, 100, 250, 500, 750, 1000, 1500, 2000, 3000, 4000, 5000, 6000, 7000, 8000, 9000, 10000, 11000, 12500, 14000, 16000, 18000, 20000],
  elite: [1, 5, 10, 25, 50, 75, 100, 250, 500, 750, 1000, 2500, 5000, 7500, 10000, 12500, 15000, 17500, 20000, 22500, 25000, 30000, 35000, 40000, 45000, 50000],
  legendary: [1, 5, 10, 25, 50, 100, 250, 500, 1000, 1500, 2000, 5000, 10000, 15000, 20000, 25000, 30000, 35000, 40000, 45000, 50000, 60000, 70000, 80000, 90000, 100000],
}

export const DOND_TIER_K: Record<DondTier, number> = { basic: 10, premium: 20, elite: 50, legendary: 100 }

// Mirrors general/values.ts (blackjack) in the bot repo.
export const blackjackValues = {
  deathrollRefundEnabled: false, // "tilbakelegg": half of a lost deathroll-pot stake goes back to the pot
}

// Payouts mirror the bot's /rulett (commands/money/gamblingCommands.ts); the timings are specific to the shared table.
export const rouletteValues = {
  /** A number (0-36) pays this many times the stake, stake included. */
  numberPayout: 36,
  /** Red / black / odd / even pay this many times the stake, stake included. */
  categoryPayout: 2,
  red: [1, 3, 5, 7, 9, 12, 14, 16, 18, 19, 21, 23, 25, 27, 30, 32, 34, 36],
  minBet: 1,
  /** How long bets are open each round. */
  bettingMs: 25000,
  /** How long the result stays up before the next round opens - long enough for the whole show below plus a moment to read the outcome. */
  resultMs: 14000,
  /** The wheel grows for a moment (about 0.7s), then there is a pause before the ball is launched: result -> spin. */
  spinDelayMs: 1700,
  /** The wheel animation itself, shown before the outcome text and the new balance. */
  spinMs: 8000,
  /** The ball stays on the winning number this long before the wheel shrinks back. */
  holdMs: 2000,
  /** The server keeps accepting a bet request that arrived before the deadline for this long after it, so a request already
   * in flight isn't lost to the spin - nothing new is accepted past the deadline itself. */
  lateBetGraceMs: 4000,
  /** When every player with a bet has hit Spin: bets close immediately and the wheel starts this long after. */
  forcedSpinDelayMs: 1500,
}

/** The Lykkehjul prize types the app knows how to hand out. The bot's list (LuckyWheelRewardType) also has dond, pack and effect_* -
 * nothing grants those yet, so they're kept off the wheel entirely rather than being a segment that wins you nothing. */
const GRANTABLE_WHEEL_REWARDS = ["chips", "shards", "chest", "box"]
export const isGrantableWheelReward = (type: string) => GRANTABLE_WHEEL_REWARDS.includes(type)
