import type { ApplicationEmoji, Collection } from 'discord.js'
import { CCGCard, CCGPlayerStats } from '../../commands/ccg/ccgInterface'
import { CodBRStatsType, CodStats } from '../../commands/gaming/callofdutyCommands'
import { rocketLeagueDbData } from '../../commands/gaming/rocketleagueCommands'
import { IPoll } from '../../commands/pollcommands'

export interface DatabaseStructure {
    bot: BotData
    memes: Meme[]
    other: MazariniStorage
    users: MazariniUser[]
    stats: MazariniStats
}

export interface userValPair {
    key: string
    value: string
    opt?: any
}

export interface BotData {
    commitId: string
    status: string
    statusType: number
    statusState?: string
    version: string
}

export interface MazariniStats {
    emojis: EmojiStats[]
}

export enum MazariniEventType {
    DiceRoll = 'dice-roll',
    DeathrollWin = 'deathroll-win',
    DeathrollPotWin = 'deathroll-pot-win',
    CCGHoieWin = 'ccg-hoie-win',
    CCGPlayerWin = 'ccg-player-win',
    VladivostokGambleWin = 'vladivostok-gamble-win',
}

export enum MazariniEventRewardTier {
    VeryLow = 'vlq',
    Low = 'lq',
    Medium = 'mq',
    High = 'hq',
}

export interface IMazariniEventReward {
    tier: MazariniEventRewardTier
}

export interface IMazariniEventEntry {
    id: string
    type: MazariniEventType
    triggerHour: number
    triggerMinute: number
    channelId: string
    title: string
    description: string
    reward: IMazariniEventReward
    activatedAt?: number
    completedAt?: number
    winnerId?: string
}

export interface IMazariniEventState {
    dayKey: string
    scheduled: IMazariniEventEntry[]
    active: IMazariniEventEntry[]
    completed: IMazariniEventEntry[]
}

export interface EmojiStats {
    name: string
    timesUsedInMessages: number
    timesUsedInReactions: number
    added: Date[]
    removed: Date[]
    animated: boolean
    weeklyAverage?: number
}

export type botDataPrefix = 'status' | 'statusType' | 'statusState' | 'version' | 'commit-id'
export type JailState = 'solitairy' | 'max' | 'standard' | 'none'

export interface UserJail {
    /** Days remaining of sentence */
    daysInJail?: number
    /** Counter of attempted jailbreaks current day. Resets with daily jobs */
    attemptedJailbreaks?: number
    /** Current jail state - standard, max or solitairy. Defines what is allowed to do (i.e. bribe, jailbreak) */
    jailState?: JailState
    /** Counter for how many times a user has been jailed today. Used to calculate next sentence state */
    timesJailedToday?: number
    //** Counter of attempted frame jobs current day */
    attemptedFrameJobs?: number
}

export interface MazariniUser {
    /** User id */
    id: string
    /**  dd-mm-yyyy */
    birthday?: string
    /** Custom status */
    status?: string
    /** Number of chips */
    chips: number
    /** No. warnings */
    warningCounter: number
    /** No. bonks */
    bonkCounter: number
    /** No. kjevles (rolling pins to the head). Optional - undefined until the user gets their first one */
    kjevleCounter?: number
    /** Tokens for "Velg MOL" - each lets the user pick tomorrow's More or Less category in the Activities app. Optional, undefined until the first one is won */
    molTokens?: number
    /** Deal or No Deal tokens per tier - each one starts a round in the Activities app */
    dondTokens?: IDondTokens
    lastFMUsername?: string
    dailySpinRewards?: number // Deprecated
    dailySpins?: number
    /** roundId of the last admin-picked daily gift (MazariniStorage.dailyGift) this user claimed. Set by the Activities app. */
    claimedGift?: string
    // shopItems?: any //TODO Cast this
    /** Cod weekly stats */
    codStats?: CodStats | CodBRStatsType
    /**Cod BR */
    codStatsBR?: CodBRStatsType | CodStats
    /** Legacy stats for Warzone 1 */
    codStatsWarzone1?: CodBRStatsType | CodStats
    /** Username for activision. username;platform */
    activisionUserString?: string
    /** Rocket League stats */
    rocketLeagueStats?: rocketLeagueDbData
    /** Username for rocket league. username;platform */
    rocketLeagueUserString?: string
    vivinoId?: string
    daily?: DailyReward
    favoritePol?: FavoritePol
    userStats?: UserStats
    userStatsTotalAllTime?: UserStats
    hasBeenRobbed?: boolean
    jail?: UserJail
    /** Saved as date string */
    whamageddonLoss?: string
    textCommandStrings?: string[]
    collectables?: IUserCollectable[]
    loot?: IUserLoot
    userSettings?: IUserSettings
    effects?: IUserEffects
    christmasCalendar?: UserCalendarGift[]
    /** When christmasCalendar was made (ISO date). A calendar from an earlier year is replaced automatically from 1 December. */
    christmasCalendarCreated?: string
    dailyGameStats?: IDailyGameStats
    ccg?: ICCGUserData
    /** Set by the daily-hub web app while a More or Less round is in progress; cleared on finish or by the daily reset job. */
    moreOrLessSession?: Record<string, unknown> | null
}

export interface IDondTokens {
    basic?: number
    premium?: number
    elite?: number
    legendary?: number
}

export interface ICCGUserData {
    decks?: ICCGDeck[]
    shards?: number
    dailyShardBonusClaimed?: boolean
    weeklyShardsEarned?: number
    cardback?: string
    pitySinceLastLegendary?: number
}

export interface ICCGDeck {
    name: string
    cards: DeckEditorCard[]
    valid: boolean
    active: boolean
    activeWild?: boolean
}

export interface DeckEditorCard {
    id: string
    series: string
    amount: number
    rarity?: ItemRarity
}
export interface IDailyGameStats {
    /** The (short) More or Less category - or the only one, with GameValues.moreOrLess.twoMOLCategories off */
    moreOrLess?: IMoreOrLessStats
    /** The long More or Less category (twoMOLCategories). Written by the Activities app (lib/moreOrLessHandler.ts) */
    moreOrLessLong?: IMoreOrLessStats
    mastermind?: IMastermindStats
    /** Daily-hub challenges: several items per game (see IDailyHubCountryChallenge.items) */
    flag?: IDailyHubGameStats
    outline?: IDailyHubGameStats
    capital?: IDailyHubGameStats
}

/** Progress in one of today's flag/outline/capital games. Written by the Activities app (lib/countryGuessHandler.ts) - keep the shapes in step. */
export interface IDailyHubGameStats extends IMastermindStats {
    /** How many of the items have been settled (right, out of attempts or skipped) - the one being played is items[index]. Missing on a save from before there were several items. */
    index?: number
    /** How many of those were guessed right */
    correct?: number
    /** Wrong guesses so far on items[index] */
    itemAttempts?: number
}

export interface IMoreOrLessStats {
    attempted?: boolean
    firstAttempt?: number
    secondAttempt?: number | null
    bestAttempt?: number
    numAttempts?: number
    completed?: boolean
}

export interface IMastermindStats {
    attempted?: boolean
    completed?: boolean
    numAttempts?: number
    /** Guess history for the daily-hub Mastermind (the old chat-based game kept this in memory instead - a
     * stateless HTTP API needs it persisted so a page reload doesn't lose progress). Unused by flag/outline/capital. */
    guesses?: { guess: string[]; black: number; white: number }[]
}

export interface IUserSettings {
    safeGambleValue?: number
    onlyShowDupesOnTrade?: boolean
    excludeFromMoL?: boolean
    lootReactionTimer?: number
    activeLootSeries?: string
}

export interface UserCalendarGift {
    date: Date
    calendarGiftId: number
    opened: boolean
}

export interface DailyReward {
    streak: number
    claimedToday: boolean
    dailyFreezeCounter?: number
    prestige?: number
}

export interface IUserEffects {
    positive?: IUserBuffs
    negative?: IUserDebuffs
}

export interface IUserBuffs {
    jailPass?: number
    doublePotWins?: number
    freeRolls?: number
    guaranteedLootColor?: number
    doublePotDeposit?: number
    lootColorsFlipped?: boolean
    deahtrollLootboxChanceMultiplier?: number
    blackjackReDeals?: number
    jailExcemption?: boolean
}

export interface IUserDebuffs {}

export interface ILootSystem {
    boxes: ILootbox[]
    series: ILootSeries[]
    packs: ILootbox[]
}

export interface ILootSeries {
    name: string
    /** Shown instead of name where the series is listed - name is a database key and can't hold spaces or dots */
    displayName?: string
    added: Date
    hasColor: boolean
    common: string[]
    rare: string[]
    epic: string[]
    legendary: string[]
    hasUnobtainable: boolean
    isCCG?: boolean
    unobtainableHolder?: string //userID of current holder
    inventoryArts?: ILootSeriesInventoryArt[]
    /** Shown instead of the formatted item name, for names an id can't hold (æøå, casing, punctuation) */
    displayNames?: Record<string, string>
}

export interface ILootSeriesInventoryArt {
    name: string
    opacity: number
}

export interface IUserLoot {
    mazarini?: IUserLootSeries
    sw?: IUserLootSeries
    hp?: IUserLootSeries
    lotr?: IUserLootSeries
    lootfice?: IUserLootSeries
    kjlu?: IUserLootSeries
    mazarini2?: IUserLootSeries
    mazariniCCG?: IUserLootSeries
    swCCG?: IUserLootSeries
    hpCCG?: IUserLootSeries
}

export interface IUserLootSeries {
    name: string
    pityLevel?: IPityTracker
    inventory: IUserLootSeriesInventory
    /** The background shown behind the inventory - one of unlockedArts */
    inventoryArt?: ILootSeriesInventoryArt
    /** Names of the inventory backgrounds bought for this series - each can only be bought once */
    unlockedArts?: string[]
    stats?: ILootStats
}

export interface IPityTracker {
    level: number
    consequtiveDuplicates: number
    chipsSinceNonDuplicate: number
}

export interface IUserLootSeriesInventory {
    common: IUserLootSeriesRarity
    rare: IUserLootSeriesRarity
    epic: IUserLootSeriesRarity
    legendary: IUserLootSeriesRarity
}

export interface IUserLootSeriesRarity {
    img?: string
    items: IUserLootItem[]
}

export interface ILootStats {
    chipsSpent: number
    chestsOpened: ILootStatsQualityCounter
    boxesOpened: ILootStatsQualityCounter
    rarities: ILootStatsRarityCounter
    trades: {
        in: number
        up: number
    }
    achievements: ILootStatsAchievements
}

export interface ILootStatsQualityCounter {
    basic: number
    premium: number
    elite: number
    special: number
}

export interface ILootStatsRarityCounter {
    common: ILootStatsColorCounter
    rare: ILootStatsColorCounter
    epic: ILootStatsColorCounter
    legendary: ILootStatsColorCounter
}

export interface ILootStatsColorCounter {
    none: number
    silver: number
    gold: number
    diamond: number
}

export interface ILootStatsAchievements {
    daysWithUnobtainable?: number
    artsPurchased?: number
}

export interface IUserCollectable {
    name: string
    series: string
    rarity: ItemRarity
    color: ItemColor
    amount: number
}

export interface IUserLootItem {
    name: string
    series: string
    rarity: ItemRarity
    color: ItemColor
    amount: number
    isCCG?: boolean
}

export enum ItemRarity {
    Common = 'common',
    Rare = 'rare',
    Epic = 'epic',
    Legendary = 'legendary',
    Unobtainable = 'unobtainable',
}

export enum ItemColor {
    None = 'none',
    Silver = 'silver',
    Gold = 'gold',
    Diamond = 'diamond',
}

export enum LootboxQuality {
    Basic = 'basic',
    Premium = 'premium',
    Elite = 'elite',
    Limited = 'limited',
}

export interface ILootbox {
    name: string
    price: number
    probabilities: ILootboxDistribution
    isCCG?: boolean
    validFrom?: Date
    validTo?: Date
    rewardOnly?: boolean
    /** Chests only: the chest offers items the opener is missing (effects in the slots there are no missing items for), instead of rolling by the probabilities. */
    nonDupe?: boolean
}

export interface ILootboxDistribution {
    common: number
    rare: number
    epic: number
    legendary: number
    unobtainable?: number
    color: number
}

interface ISavedMessage {
    messageId: string
    purpose?: 'rocket-league'
}

/** Values or objects that can be cached. All props must be marked optional */
export interface MazariniStorage {
    /** Timer of when the storage was last updated. Updated automatically when storage is changed */
    updateTimer: number
    events?: IMazariniEventState
    rocketLeagueTournaments?: {
        mainMessageId: string
        tournaments: RocketLeagueTournament[]
    }

    /** List of countdowns */
    countdown?: MazariniCountdowns
    /** List of ferier */
    ferie?: {
        /** Id of user/owner */
        id: string
        /** Stringied feireItem */
        value: ferieItem
    }[]
    polls?: IPoll[]
    scheduledMessages?: IScheduledMessage[]
    savedMessages?: ISavedMessage[]
    deathrollPot?: number
    loot?: ILootSystem
    moreOrLess?: {
        current: IMoreOrLess
        previous: string[] //list of slugs
        /** Category slugs the community has voted to permanently remove from the pool */
        blacklist?: string[]
        /** Active vote for tomorrow's category. Created at 18:00, resolved and cleared (set to null) at 05:00 */
        vote?: IMoreOrLessVote | null
        /** Admin override for tomorrow's category (/admin moreorless next). Takes priority over any pending vote, cleared at 05:00 once consumed */
        forcedNext?: IMoreOrLess | null
        /** Set (by the Activities app) when forcedNext was picked with a "Velg MOL" token. Its existence locks tomorrow's category: nobody else can override it, and the
         * vote buttons are disabled. Cleared at 05:00 together with forcedNext. */
        forcedNextBy?: { id: string; name: string; at?: number } | null
        /** Who picked today's category with a "Velg MOL" token (carried over from forcedNextBy at 05:00). While set, today's category can't be ban-voted when it closes. */
        currentChosenBy?: { id: string; name: string } | null
        /** Vote to permanently ban the category that just closed, opened alongside the 05:00 "gårsdagens kategori" results. Replaced the next time that job runs. */
        banVote?: IMoreOrLessBanVote | null
        /** The long category's own copy of the fields above (GameValues.moreOrLess.twoMOLCategories) - the ones above are then the short category's.
         * blacklist is shared by both. Read and written through MoreOrLess.slotState / MoreOrLess.updateSlot. */
        long?: IMoreOrLessSlotState | null
    }
    mastermind?: string[]
    luckyWheel?: ILuckyWheelReward[]
    /** The admin-picked daily gift (other/dailyGift) - set from the Activities app's admin panel, claimed from its Daily claim page. */
    dailyGift?: IDailyGift
    effects?: {
        positive?: {
            shuffleIgnoresDigits?: boolean
        }
    }
    ccg?: ICCGSystem
    /** Multi-day scheduled tasks driven down by the daily jobs */
    scheduledTasks?: IScheduledTasks
    /** Today's shared daily-hub puzzles (flag/outline/capital), generated once by the daily job. */
    dailyHubChallenges?: IDailyHubChallenges
    /** Recently-used countries per daily-hub game, to avoid repeats - same "previous" pattern as More or Less: keeps
     * growing until the eligible pool is exhausted, then cycles back to just the latest pick. */
    dailyHubHistory?: {
        flag?: string[]
        capital?: string[]
        outline?: string[]
    }
}

export interface IDailyHubChallenges {
    /** yyyy-mm-dd - the date these puzzles were generated for */
    date: string
    flag: IDailyHubCountryChallenge
    capital: IDailyHubCountryChallenge
    outline: IDailyHubOutlineChallenge
}

export interface IDailyHubCountryChallenge {
    /** Multiple-choice options (shuffled), never includes which one is correct - only the server checks that */
    options: string[]
    answer: string
    /** Only set on the flag challenge */
    flagPng?: string
    /** Only set on the capital challenge - the country name shown to the player */
    countryName?: string
    /** All of today's items for this game, in play order - the first is also spread into the fields above, so a reader that only knows one item still works.
     * Missing on a puzzle made before there were several (then the fields above are the only item). */
    items?: IDailyHubCountryChallenge[]
}

export interface IDailyHubOutlineChallenge {
    options: string[]
    answer: string
    /** Precomputed SVG path for the country's outline, so the activity never has to bundle/process a world map itself */
    path: string
    viewBox: string
    /** See IDailyHubCountryChallenge.items */
    items?: IDailyHubOutlineChallenge[]
}

export interface IScheduledTasks {
    /** Grants every user `shardsPerDay` shards each day until `daysRemaining` hits 0 */
    dailyShardReward?: {
        daysRemaining: number
        shardsPerDay: number
    }
}

export interface ICCGSystem {
    mazariniCCG: CCGCard[]
    swCCG?: CCGCard[]
    hpCCG?: CCGCard[]
}

export interface ILuckyWheelReward {
    name: string
    weight: number
    type: LuckyWheelRewardType
    amount?: number
    quality?: LootboxQuality
    description?: string
}

/** One prize the admin offers in a daily gift round. The Activities app's lib/dailyGift.ts has the same shape and does the granting. */
export interface IDailyGiftOption {
    /** Unique within a round, e.g. "dond-elite", "chips" */
    id: string
    kind: 'dond' | 'box' | 'chest' | 'chips' | 'spin' | 'pot'
    /** dond (basic = 10k, premium = 20k, elite = 50k, legendary = 100k), box (basic/premium/elite) and chest (also the reward-only color/super/fantastic/nondupe) */
    quality?: 'basic' | 'premium' | 'elite' | 'legendary' | 'color' | 'super' | 'fantastic' | 'nondupe'
    /** chips and pot (added to the deathroll pot) only */
    amount?: number
}

/** A daily gift round: everyone in `recipients` may claim exactly one of `options`. Publishing again starts a new round. */
export interface IDailyGift {
    roundId: string
    options: IDailyGiftOption[]
    recipients: string[]
    createdAt: number
    /** userId -> what they picked this round */
    claims?: { [userId: string]: { optionId: string; at: number } }
}

export enum LuckyWheelRewardType {
    chips = 'chips',
    shards = 'shards',
    dond = 'dond',
    chest = 'chest',
    box = 'box',
    pack = 'pack',
    effect_dpn = 'effect_dpn',
    effect_double_pot_win = 'effect_double_pot_win',
    effect_free_rolls = 'effect_free_rolls',
    effect_double_pot_addition = 'effect_double_pot_addition',
    effect_lootbox_odds = 'effect_lootbox_odds',
}

/** Which of the day's two More or Less categories: 'short' (fewer than GameValues.moreOrLess.longCategoryThreshold items) or 'long'.
 * With twoMOLCategories off there is only 'short', which then holds a category of any size. */
export type MolSlot = 'short' | 'long'

/** One category's day: what's being played, tomorrow's vote and Velg MOL lock, and the ban vote on yesterday's. See MazariniStorage.moreOrLess. */
export interface IMoreOrLessSlotState {
    current?: IMoreOrLess
    previous?: string[]
    vote?: IMoreOrLessVote | null
    forcedNext?: IMoreOrLess | null
    forcedNextBy?: { id: string; name: string; at?: number } | null
    currentChosenBy?: { id: string; name: string } | null
    banVote?: IMoreOrLessBanVote | null
}

export interface IMoreOrLessVote {
    /** The 3 candidate categories put up for vote, fully validated so the winner can be used directly */
    candidates: IMoreOrLess[]
    /** userId -> slug of the candidate voted for */
    votes: { [userId: string]: string }
    /** userId -> slugs the user has voted to blacklist. Independent of `votes` - a user can blacklist any number of candidates */
    blacklistVotes?: { [userId: string]: string[] }
}

export interface IMoreOrLessBanVote {
    /** Which category it was - missing on a ban vote from before there were two */
    slot?: MolSlot
    slug: string
    title: string
    /** Snapshot of userIds who played this category, taken when it closes (their `attempted` flag gets reset right after) - only they may vote to ban it */
    eligibleVoters: string[]
    /** userIds who have voted to ban this category */
    votes: string[]
    /** Set once `votes` covers every eligible voter and the category has been added to the blacklist */
    banned?: boolean
}

export interface IMoreOrLess {
    title: string
    description: string
    tags?: string[]
    seoTitle?: string
    badge?: string
    slug: string
    image: string
    /** Number of entries/items in this category's dataset. Populated once the dataset has been fetched. */
    totalEntries?: number
    strings?: {
        verb: string
        valueTitle: string
        valuePrefix?: string
        valueSuffix?: string
        buttonMore?: string
        buttonLess?: string
    }
}

export interface ICache {
    deathrollWinningNumbers: number[]
    deathrollPot?: number
    shuffleIgnoresDigits?: boolean
    ccg?: ICCGSystem
    rocketLeagueTournaments?: MazariniStorage['rocketLeagueTournaments']
    applicationEmojis?: Collection<string, ApplicationEmoji>
    mastermindSolution?: string[]
}

export type FavoritePol = {
    id?: string
    longitude?: string
    latitude?: string
}
export interface DonDStats {
    tenKStats?: DealOrNoDealStats
    twentyKStats?: DealOrNoDealStats
    fiftyKStats?: DealOrNoDealStats
    hundredKStats?: DealOrNoDealStats
}
export type UserStats = {
    chipsStats?: ChipsStats
    rulettStats?: RulettStats
    deathrollStats?: DeathrollStats
    moneyStats?: MoneyStats
    dondStats?: DonDStats
    wordleStats?: WordleStats
    ccgStats?: CCGPlayerStats[]
}

interface WordleStats {
    wins: number
    winsOnGuessNumber?: {
        one: number
        two: number
        three: number
        four: number
        five: number
        six: number
    }
    gamesPlayed: number
}
interface MoneyStats {
    totalLost: number
    totalWon: number
}
interface DealOrNoDealStats {
    /** Total number of games */
    totalGames: number
    /** Wins where the user did NOT accept a deal */
    winningsFromKeepOrSwitch: number
    /** Wins where the user accepted the bank's deal */
    winningsFromAcceptDeal: number
    /** Total difference of what the user has won and what they could have won. If they win 100 chips on a 10k game, this will be increase by 9900 */
    totalMissedMoney: number
    /** Number of times the user has won a game and earned less than 1000 chips (a win of 1000 is not counted) */
    timesWonLessThan1000: number
    /** Number of times the user has won only 1 chip */
    winsOfOne: number
    /** Number of times the user has accepted a deal. */
    timesAcceptedDeal: number
    /** A value showing how the user is performing when keeping or switching case. Note that this number can go negative if the player gets a lot of "wrong" choices. */
    keepSwitchBalance: number
    keepWasCorrectChoice: number
    switchWasCorrectChoice: number
    userWasCorrect: number
    acceptedEffect?: number
}
export interface DeathrollStats {
    totalGames: number
    totalLosses: number
    weeklyLosses?: number
    weeklyGames?: number
    weeklyLossSum?: number
    biggestLoss?: number[]
    currentLossStreak?: number
    longestLossStreak?: number
    potSkips?: number
}
export type dbPrefix =
    | 'birthday'
    | 'spinCounter'
    | 'favoritePol'
    | 'prestige'
    | 'dailyFreezeCounter'
    | 'dailyClaimStreak'
    | 'dailyClaim'
    | 'debuff'
    | 'inventory'
    | 'displayName'
    | 'rocketLeagueUserString'
    | 'activisionUserString'
    | 'codStatsBR'
    | 'codStats'
    | 'codStats'
    | 'codStatsBR'
    | 'lastFMUsername'
    | 'bonkCounter'
    | 'warningCounter'
    | 'chips'
    | 'ATHspin'
    | 'status'
    | 'id'
    | 'daysInJail'
    | 'attemptedJailbreaks'

export interface betObject {
    description: string
    value: string
    positivePeople: string[]
    negativePeople: string[]
    messageId: string
}
export interface betObjectReturned {
    discriminator: 'BETOBJECT'
    description: string
    value: string
    positivePeople: string
    negativePeople: string
    messageId: string
}

export interface itemsBoughtAtStore {
    itemList: any[]
}

export interface debuffItem {
    item: string
    amount: number
}

export interface ferieItem {
    fromDate: Date
    toDate: Date
}
export interface ChipsStats {
    krigWins?: number
    krigLosses?: number
    gambleWins?: number
    gambleLosses?: number
    slotWins?: number
    slotLosses?: number
    roulettWins?: number
    rouletteLosses?: number
    blackjackLosses?: number
    blackjackWins?: number
    blackjackDraws?: number
    blackjackLossDealer21?: number
}
export interface RulettStats {
    red?: number
    black?: number
    green?: number
    odd?: number
    even?: number
}
export interface ICountdownItem {
    ownerId: string
    date: Date
    description: string
    tags?: string[]
}

export interface MazariniCountdowns {
    allCountdowns?: ICountdownItem[]
}

export interface RocketLeagueTournament {
    id: number
    players: number
    starts: string | Date
    mode: string
    shouldNotify?: boolean
}

export interface Meme {
    id: string
    name: string
    url: string
    width: number
    height: number
    box_count: number
    captions: number
    tags: string[]
    boxes?: MemeBox[]
}

export interface MemeBox {
    x?: number
    y?: number
    width?: number
    height?: number
    color?: string
    outline_color?: string
}

export interface ValuePair {
    key: string
    val: string
}
export interface ValuePair {
    key: string
    val: string
}
export interface prefixVal {
    anyName: string
}

export interface IScheduledMessage {
    message: string
    /** Saved as unix timestamp */
    dateToSendOn: number
    channelId: string
}

export const prefixList: dbPrefix[] = [
    'birthday',
    'spinCounter',
    'favoritePol',
    'prestige',
    'dailyFreezeCounter',
    'dailyClaimStreak',
    'dailyClaim',
    'displayName',
    'rocketLeagueUserString',
    'activisionUserString',
    'codStatsBR',
    'codStats',
    'lastFMUsername',
    'bonkCounter',
    'warningCounter',
    'chips',
    'ATHspin',
    'status',
    'id',
    'daysInJail',
    'attemptedJailbreaks',
]
