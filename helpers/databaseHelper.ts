import { PutObjectCommandOutput } from '@aws-sdk/client-s3'
import { ITrackedReward } from './rewardTracker'
import { increment, Unsubscribe } from 'firebase/database'
import moment from 'moment'
import { database } from '../client-env'
import { DRGame } from '../commands/games/deathroll'
import {
    botDataPrefix,
    ChipsStats,
    ILootbox,
    ILootSeries,
    ItemRarity,
    MazariniStorage,
    MazariniUser,
    Meme,
    RulettStats,
} from '../interfaces/database/databaseInterface'
import { ObjectUtils } from '../utils/objectUtils'
import { CloudflareHelper } from './cloudflareHelper'
import { FirebaseHelper } from './firebaseHelper'

export interface DeathRollStats {
    userId: string
    didGetNewBiggestLoss: number
    isOnATHLossStreak: number
    currentLossStreak?: number
}
export class DatabaseHelper {
    private db: FirebaseHelper
    private storage: CloudflareHelper
    private userCache = new Map<string, MazariniUser>()
    // One live Firebase listener per user we've ever fetched, so writes from OTHER processes
    // (e.g. the lucky wheel activity, which writes straight to Firebase) reach our cache instantly
    // instead of being masked until a poll/TTL expiry.
    private userListeners = new Map<string, Unsubscribe>()
    private userLoadPromises = new Map<string, Promise<MazariniUser>>()

    // Same live-listener pattern as userCache, but for the single shared MazariniStorage node.
    // getStorage() used to be an uncached Firebase read on every call (many call sites, several
    // per deathroll loss alone) - now it's a live-synced cache after the first read.
    private storageCache: MazariniStorage
    private storageListener: Unsubscribe
    private storageLoadPromise: Promise<MazariniStorage>

    /** What each user object handed out by getUser()/getAllUsers() looked like in the database at that moment - see updateUser(). */
    private handedOut = new WeakMap<MazariniUser, MazariniUser>()

    private track(user: MazariniUser): MazariniUser {
        this.handedOut.set(user, structuredClone(user))
        return user
    }

    /** Entries under "other" that belong to the Activities app (its tables, chats, heartbeats, hand-over flags). The bot only ever
     * writes to these, so they're left out of the storage cache - they change constantly while a game is on. */
    private static isActivityEntry(key: string): boolean {
        return /^(multiplayer|dond|pending|molSession|deathrollPotPending)/.test(key)
    }

    /** Detach every live user listener and clear the cache. Listeners are re-established lazily on next getUser(). */
    public clearUserCache() {
        this.userListeners.forEach((unsubscribe) => unsubscribe())
        this.userListeners.clear()
        this.userCache.clear()
        this.userLoadPromises.clear()
    }

    constructor(firebaseHelper: FirebaseHelper, cloudflareHelper: CloudflareHelper) {
        this.db = firebaseHelper
        this.storage = cloudflareHelper
    }

    /**
     * Get a user object by ID. The first call for a given ID attaches a live Firebase listener
     * (not a one-shot read), so the cached copy is kept in sync with the DB indefinitely afterwards —
     * including updates written by other processes, not just this bot's own updateUser() calls.
     * @param userID ID of the user as a string
     */
    public async getUser(userID: string): Promise<MazariniUser> {
        const cached = this.userCache.get(userID)
        if (cached) return cached

        const pending = this.userLoadPromises.get(userID)
        if (pending) return pending

        const promise = new Promise<MazariniUser>((resolve) => {
            let firstValueHandled = false
            const unsubscribe = this.db.subscribeToUser(userID, (user) => {
                // A record with no id is one the Activities app started by writing a single field for someone the bot hasn't seen yet
                // (see FirebaseHelper.getAllUsers). It's completed with the defaults - only the fields it lacks, so what's there stays.
                if (user && !user.id) {
                    const defaults = DatabaseHelper.defaultUser(userID)
                    const missing = {}
                    for (const key of Object.keys(defaults)) if (user[key] === undefined) missing[`/users/${userID}/${key}`] = defaults[key]
                    this.db.updateData(missing)
                    user = { ...defaults, ...user }
                }
                if (user) {
                    this.userCache.set(userID, this.track(user))
                    if (!firstValueHandled) {
                        firstValueHandled = true
                        this.userLoadPromises.delete(userID)
                        resolve(user)
                    }
                    return
                }
                if (!firstValueHandled) {
                    firstValueHandled = true
                    this.addUser(DatabaseHelper.defaultUser(userID)).then((created) => {
                        this.userCache.set(userID, this.track(created))
                        this.userLoadPromises.delete(userID)
                        resolve(created)
                    })
                }
            })
            this.userListeners.set(userID, unsubscribe)
        })
        this.userLoadPromises.set(userID, promise)
        return promise
    }

    public async addUser(user: MazariniUser): Promise<MazariniUser> {
        await this.db.saveUser(user)
        return user
    }

    /** Get an untyped user object. Do not use unless you know what you are doing */
    public async getUntypedUser(userID: string): Promise<any> {
        try {
            return (await this.db.getUser(userID)) as MazariniUser as any
        } catch (error: any) {
            return undefined
        }
    }

    /** Update the user object in DB
     *  @param User - The user object to update
     *  @param logDiff - Set to true to log the difference between updated and current user. Note that this can cause a delay when updating the user, as it first needs to await a fetch for current
     */
    public async updateUser(user: MazariniUser, logDiff?: boolean) {
        if (!user?.id) {
            this.db.msgHelper?.sendLogMessage(`updateUser ble kalt med en bruker uten id - ingenting ble lagret`)
            return
        }
        this.userCache.set(user.id, user)
        const updatedUser = user
        if (logDiff) {
            const oldUser = await this.db.getUser(user.id)
            const diff = ObjectUtils.getDiff<MazariniUser>(oldUser, updatedUser, ['christmasCalendar'])
            this.db.msgHelper.sendLogMessage(
                `User ${user.id} oppdater i Database, diff fra gammel bruker. Oppdaterte keys: ${diff.keys}.\nTotal diff:\n ${diff.diff}`
            )
        }

        // Only what this code actually changed is written - not the whole record. The object in hand can be older than what's in the
        // database (the Activities app writes to the same users, and so can another command running at the same moment), and saving all
        // of it would put every field back to how it was when it was read. Chips - the one field both apps change all the time - go a
        // step further: the *difference* is applied on the server, so "+500 here" and "-200 there" both count whichever lands first.
        const before = this.handedOut.get(user)
        if (!before) {
            // Not an object from getUser()/getAllUsers() (a brand new user, a test fixture): nothing to compare with.
            await this.db.updateUser(updatedUser)
            this.track(user)
            return
        }
        const updates: { [path: string]: unknown } = {}
        for (const key of new Set([...Object.keys(before), ...Object.keys(user)])) {
            const was = before[key]
            const now = user[key]
            if (JSON.stringify(was) === JSON.stringify(now)) continue
            const path = `/users/${user.id}/${key}`
            if (key === 'chips' && Number.isFinite(was) && Number.isFinite(now)) updates[path] = increment(now - was)
            // The JSON round-trip strips `undefined` fields, which Firebase rejects outright.
            else updates[path] = now === undefined ? null : JSON.parse(JSON.stringify(now))
        }
        this.track(user)
        if (Object.keys(updates).length > 0) await this.db.updateData(updates)
    }

    public async updateData(updates: object) {
        await this.db.updateData(updates)
    }

    /** Get the cache. Will create and return an empty object if it doesnt exist */
    public async getStorage(): Promise<MazariniStorage> {
        if (this.storageCache) return this.storageCache

        if (this.storageLoadPromise) return this.storageLoadPromise

        // The listener keeps the cache current one entry at a time (see FirebaseHelper.subscribeToStorage); the one-shot read is what
        // says "everything that exists has been seen", which entry-by-entry events can't. Whatever the listener has delivered by then
        // is the newer of the two.
        const live: { [key: string]: unknown } = {}
        this.storageListener = this.db.subscribeToStorage((key, value) => {
            const target = this.storageCache ?? live
            if (value === undefined) delete target[key]
            else target[key] = value
        }, DatabaseHelper.isActivityEntry)
        this.storageLoadPromise = this.db.getMazariniStorage().then((initial) => {
            const storage = { ...(initial ?? {}) } as MazariniStorage
            for (const key of Object.keys(storage)) if (DatabaseHelper.isActivityEntry(key)) delete storage[key]
            Object.assign(storage, live)
            this.storageCache = storage
            this.storageLoadPromise = undefined
            return storage
        })
        return this.storageLoadPromise
    }

    /** Directly uppdates the storage with the given props.
     * Note that this will overwrite existing cache. Any data you want to keep must be added to the partial. Use getStorage() to get the current cache value */
    public updateStorage(props: Partial<Omit<MazariniStorage, 'updateTimer'>>) {
        const updates = {}
        for (const prop in props) {
            updates[`/other/${prop}`] = props[prop]
        }
        updates['/other/updateTimer'] = moment(new Date()).unix()
        this.db.updateData(updates)
    }

    /** Update the chips stats property of a user stat object. Will set value of property to 1 if not created yet.
     *  Remember that you will still need to call DatabaseHelper.updateUser() to save the information */
    static incrementChipsStats(userObject: MazariniUser, property: keyof ChipsStats) {
        if (userObject.userStats?.chipsStats) {
            userObject.userStats.chipsStats[property] = ++userObject.userStats.chipsStats[property] || 1
        } else {
            if (userObject.userStats) {
                userObject.userStats.chipsStats = {
                    [property]: 1,
                }
            } else {
                userObject.userStats = {
                    chipsStats: {
                        [property]: 1,
                    },
                }
            }
        }
    }

    static incrementMoneyStats(user: MazariniUser, val: number, status: 'won' | 'lost') {
        if (!user.userStats) user.userStats = { moneyStats: { totalLost: 0, totalWon: 0 } }
        if (!user.userStats.moneyStats) user.userStats.moneyStats = { totalLost: 0, totalWon: 0 }
        if (status === 'won') {
            user.userStats.moneyStats.totalWon += val
        } else {
            user.userStats.moneyStats.totalLost += val
        }
        return user
    }
    /** Update the rulett stats property of a user stat object. Will set value of property to 1 if not created yet.
     *  Remember that you will still need to call DatabaseHelper.updateUser() to save the information */
    static incrementRulettStats(userObject: MazariniUser, property: keyof RulettStats) {
        if (userObject.userStats?.rulettStats) {
            userObject.userStats.rulettStats[property] = ++userObject.userStats.rulettStats[property] || 1
        } else {
            if (userObject.userStats) {
                userObject.userStats.rulettStats = {
                    [property]: 1,
                }
            } else {
                userObject.userStats = {
                    rulettStats: {
                        [property]: 1,
                    },
                }
            }
        }
    }

    public async getBotData(prefix: botDataPrefix, silent = false) {
        return await this.db.getBotData(prefix, silent)
    }

    public async getAllBotData() {
        return await this.db.getAllBotData()
    }

    public setBotData(prefix: botDataPrefix, value: any) {
        const updates = {}
        updates[`/bot/${prefix}`] = value
        this.db.updateData(updates)
    }

    public setTextCommandValue(commandName: string, value: any) {
        this.db.addTextCommands(commandName, value)
    }
    public nukeTextCommand(commandName: string, index: number) {
        this.db.deleteData(`textCommand/${commandName}/${index}`)
    }
    public async getTextCommandValueArray(commandName: string) {
        return await this.db.getTextCommands(commandName)
    }

    /** Get a list of all database users */
    public async getAllUsers(): Promise<MazariniUser[]> {
        return (await this.db.getAllUsers()).map((user) => this.track(user))
    }

    //TODO: Refactor
    public async deleteSpecificPrefixValues(prefix: keyof MazariniUser) {
        const users = await this.getAllUsers()
        users.forEach((user) => {
            if (prefix === 'status' && !!user.status) {
                delete user.status
            }
            this.updateUser(user)
        })
    }

    public async getMemes(): Promise<Meme[]> {
        return await this.db.getMemes()
    }

    static getProperty(o: MazariniUser, name: keyof MazariniUser) {
        return o[name]
    }

    getUserPathToUpdate(userid: string, prop: keyof MazariniUser) {
        return `/users/${userid}/${prop}` // as `/users/${string}/${keyof MazariniUser}`
    }

    /** The generic is a keyof MazarinUser. Will cast error with "never" not being assignable if generic type is missing  */
    getUpdatesObject<T extends keyof MazariniUser = never>(): { [path: string]: MazariniUser[T] } {
        const updates: { [path: string]: MazariniUser[T] } = {}
        return updates
    }

    // getUpdatesObjectFromKey(k: keyof MazariniUser){

    //     return this.getUpdatesObject<k in Maza>()
    // }

    public async registerEmojiStats(emojiName: string, animated: boolean) {
        let emoji = await this.db.getEmojiStats(emojiName)
        const updates = {}
        if (emoji) emoji.added.push(new Date())
        else {
            emoji = { name: emojiName, timesUsedInMessages: 0, timesUsedInReactions: 0, added: [new Date()], removed: [], animated: animated }
        }
        updates[`/stats/emojis/${emojiName}`] = emoji
        this.db.updateData(updates)
    }

    public async registerEmojiRemoved(emojiName: string) {
        const emoji = await this.db.getEmojiStats(emojiName)
        const updates = {}
        if (emoji) {
            emoji.removed ? emoji.removed.push(new Date()) : (emoji.removed = Array(1).fill(new Date()))
            updates[`/stats/emojis/${emojiName}`] = emoji
            this.db.updateData(updates)
        }
    }

    public async registerEmojiUpdated(oldEmojiName: string, newEmojiName: string) {
        if (oldEmojiName != newEmojiName) {
            const emoji = await this.db.getEmojiStats(oldEmojiName)
            const updates = {}
            if (emoji) {
                emoji.name = newEmojiName
                updates[`/stats/emojis/${oldEmojiName}`] = null
                updates[`/stats/emojis/${newEmojiName}`] = emoji
                this.db.updateData(updates)
            }
        }
    }

    public updateEmojiMessageCounters(emojis: string[]) {
        const paths = []
        emojis.forEach((emoji) => paths.push(`/stats/emojis/${emoji}/timesUsedInMessages`))
        this.db.incrementData(paths)
    }

    public updateEmojiReactionCounter(emoji: string, decrement: boolean = false) {
        const path = []
        path.push(`/stats/emojis/${emoji}/timesUsedInReactions`)
        this.db.incrementData(path, decrement)
    }

    public async getEmojiStats(): Promise<object> {
        return (await this.db.getData('stats/emojis')) as object
    }

    public async registerDeathrollStats(game: DRGame): Promise<DeathRollStats> {
        let loserStats: DeathRollStats = { didGetNewBiggestLoss: 0, isOnATHLossStreak: 0, userId: '' }
        const players = await Promise.all(game.players.map((player) => this.getUser(player.userID)))
        for (let i = 0; i < game.players.length; i++) {
            const player = game.players[i]

            const user = players[i]

            if (user) {
                const defaultStats = {
                    //avoid null-references
                    totalGames: user.userStats?.deathrollStats?.totalGames ?? 0,
                    totalLosses: user.userStats?.deathrollStats?.totalLosses ?? 0,
                    weeklyGames: user.userStats?.deathrollStats?.weeklyGames ?? 0,
                    weeklyLosses: user.userStats?.deathrollStats?.weeklyLosses ?? 0,
                    weeklyLossSum: user.userStats?.deathrollStats?.weeklyLossSum ?? 0,
                    currentLossStreak: user.userStats?.deathrollStats?.currentLossStreak ?? 0,
                    longestLossStreak: user.userStats?.deathrollStats?.longestLossStreak ?? 0,
                    biggestLoss: user.userStats?.deathrollStats?.biggestLoss ?? [],
                    potSkips: user.userStats?.deathrollStats?.potSkips ?? 0,
                }
                if (!user.userStats)
                    user.userStats = {
                        deathrollStats: defaultStats,
                    }
                else user.userStats.deathrollStats = defaultStats

                user.userStats.deathrollStats.totalGames++
                user.userStats.deathrollStats.weeklyGames++

                if (game.loserID === user.id) {
                    const currStat: DeathRollStats = {
                        didGetNewBiggestLoss: 0,
                        isOnATHLossStreak: 0,
                        userId: player.userID,
                    }
                    if (!user.userStats.deathrollStats.biggestLoss) {
                        user.userStats.deathrollStats.biggestLoss = [game.lastRoll]
                    } else {
                        //Make sure array is sorted
                        const largestLosses = user.userStats.deathrollStats.biggestLoss.sort((a, b) => a - b)
                        //If the array is less than 10, or the last roll is larger than the smallest value in the array
                        //We need the second check here, such that [10,7,6,5,2,2,2,2,2,2] will trigger true in the next check when we add a new 2.
                        if (largestLosses.length < 10 || game.lastRoll > largestLosses[0]) {
                            largestLosses.push(game.lastRoll)
                            largestLosses.sort((a, b) => a - b)
                            if (largestLosses.length > 10) {
                                largestLosses.shift()
                            }
                            if (largestLosses.includes(game.lastRoll)) {
                                currStat.didGetNewBiggestLoss = game.lastRoll
                            }
                        }
                    }
                    user.userStats.deathrollStats.totalLosses++
                    user.userStats.deathrollStats.weeklyLosses++
                    user.userStats.deathrollStats.weeklyLossSum += game.lastRoll
                    user.userStats.deathrollStats.currentLossStreak++
                    if (user.userStats.deathrollStats.currentLossStreak > user.userStats.deathrollStats.longestLossStreak) {
                        currStat.isOnATHLossStreak = user.userStats.deathrollStats.currentLossStreak
                        user.userStats.deathrollStats.longestLossStreak = user.userStats.deathrollStats.currentLossStreak
                    }
                    currStat.currentLossStreak = user.userStats.deathrollStats.currentLossStreak
                    loserStats = currStat
                } else {
                    user.userStats.deathrollStats.currentLossStreak = 0
                }
                this.updateUser(user)
            }
        }
        return loserStats
    }

    public incrementPotSkip(userId: string) {
        const path = []
        path.push(`users/${userId}/userStats/deathrollStats/potSkips`)
        this.db.incrementData(path)
    }

    public async findAndRewardWeeklyDeathrollWinner() {
        const users = await this.getAllUsers()
        const sorted = users
            .filter((user) => (user.userStats?.deathrollStats?.weeklyGames ?? 0) > 9)
            .sort((a, b) => this.getUserLossRatio(a) - this.getUserLossRatio(b))
        const winners = sorted
            .filter((user) => this.getUserLossRatio(user) == this.getUserLossRatio(sorted[0]))
            .sort((a, b) => b.userStats.deathrollStats.weeklyGames - a.userStats.deathrollStats.weeklyGames)
        if (winners.length > 1 && winners[1].userStats.deathrollStats.weeklyGames == winners[0].userStats.deathrollStats.weeklyGames) return undefined
        const winner = winners[0]
        if (winner) {
            winner.chips += 100 * winner.userStats.deathrollStats.weeklyGames
            this.updateUser(winner)
        }
        return winner
    }

    private getUserLossRatio(user: MazariniUser) {
        return (user.userStats?.deathrollStats?.weeklyLosses ?? 0) / (user.userStats?.deathrollStats?.weeklyGames ?? 1)
    }

    public async getDeathrollPot() {
        return (await this.db.getData('other/deathrollPot')) as number
    }

    /** Calls `callback` when the Activities app has queued something up for the pot (and once on attach, if something already is). */
    public subscribeToPendingDeathrollPot(callback: (amount: number) => void): Unsubscribe {
        return this.db.subscribeToPendingDeathrollPot(callback)
    }

    /** Calls `callback` when tomorrow's More or Less category gets locked by someone's "Velg MOL" token (or unlocked again by the daily job). */
    /** `long`: the long category's lock (GameValues.moreOrLess.twoMOLCategories) rather than the short (or only) one's. */
    public subscribeToMolLock(callback: (lockedBy: { id: string; name: string } | null) => void, long = false): Unsubscribe {
        return this.db.subscribeToMolLock(callback, long)
    }

    /** Takes everything the Activities app has queued up for the pot (other/deathrollPotPending) and returns it. The pending
     * value is reduced with an atomic increment rather than reset to 0, so an amount added between the read and the
     * subtraction is kept for the next drain instead of lost. */
    public async drainPendingDeathrollPot(): Promise<number> {
        const pending = ((await this.db.getData('other/deathrollPotPending', true)) as number) ?? 0
        // Only ever a positive amount: the listener can briefly report negatives while it sees its own drain before the server confirms it.
        if (!(pending > 0)) return 0
        await this.db.updateData({ '/other/deathrollPotPending': increment(-pending) })
        return pending
    }

    public async saveDeathrollPot(amount: number) {
        if (isNaN(amount)) {
            amount = 0
        }
        const updates = {}
        updates[`/other/deathrollPot`] = amount
        await this.db.updateData(updates)
    }
    public saveDeathrollGames(games: DRGame[]) {
        if (games) {
            const updates = {}
            // The JSON round-trip strips `undefined` fields (a game without a channel id, say), which Firebase rejects outright.
            updates[`/other/deathrollGames`] = JSON.parse(JSON.stringify(games))
            this.db.updateData(updates)
        }
    }

    /** The Activities app only acts on a blackjack auto-start (other/pendingBlackjackAutoStart/{userId}) that's a few minutes old at
     * most - so an unused one doesn't pull its owner into a blackjack table the next time they open the Activity for something else.
     * This restarts that clock for one that's still waiting, and is called when its owner actually clicks "Spill Blackjack". */
    public async refreshPendingBlackjackAutoStart(userId: string) {
        const path = `other/pendingBlackjackAutoStart/${userId}`
        if (await this.db.getData(path, true)) await this.db.updateData({ [`/${path}/createdAt`]: Date.now() })
    }

    /** The /reward rewards still being tracked (see RewardTracker) - written on save/restart and hourly, not on every claim. */
    public saveTrackedRewards(rewards: ITrackedReward[]) {
        // The JSON round-trip strips `undefined` fields, which Firebase rejects outright. An empty list removes the node.
        return this.db.updateData({ '/other/trackedRewards': JSON.parse(JSON.stringify(rewards)) })
    }

    public async getTrackedRewards(): Promise<ITrackedReward[]> {
        const saved = await this.db.getData('/other/trackedRewards', true)
        // Firebase hands an array back as an object if it ever has gaps
        return saved ? (Object.values(saved) as ITrackedReward[]) : []
    }

    public async getDeathrollGames() {
        // Silent: no games in progress is the normal state now that the list is saved as it changes (an empty list isn't stored at all).
        return (await this.db.getData('/other/deathrollGames', true)) as DRGame[]
    }

    public async resetWeeklyDeathrollStats() {
        const users = await this.getAllUsers()
        users
            .filter((user) => (user.userStats?.deathrollStats?.weeklyGames ?? 0) > 0)
            .forEach((user) => {
                user.userStats.deathrollStats.weeklyGames = 0
                user.userStats.deathrollStats.weeklyLosses = 0
                user.userStats.deathrollStats.weeklyLossSum = 0
                this.updateUser(user)
            })
    }

    public setLootboxes(boxes: ILootbox[]) {
        const updates = {}
        updates[`/other/loot/boxes`] = boxes
        this.db.updateData(updates)
    }

    public setLootpacks(boxes: ILootbox[]) {
        const updates = {}
        updates[`/other/loot/packs`] = boxes
        this.db.updateData(updates)
    }

    public async getLootboxes() {
        return (await this.db.getData('/other/loot/boxes')) as ILootbox[]
    }

    public async getLootpacks() {
        return (await this.db.getData('/other/loot/packs')) as ILootbox[]
    }

    public async addLootboxSeries(series: ILootSeries) {
        const updates = {}
        const currentSeries = (await this.getLootboxSeries()) ?? []
        updates[`/other/loot/series`] = [...currentSeries, series]
        this.db.updateData(updates)
    }

    public setLootSeries(series: ILootSeries[]) {
        const updates = {}
        updates[`/other/loot/series`] = series
        this.db.updateData(updates)
    }

    public async updateLootboxSeries(series: ILootSeries) {
        const updates = {}
        const allSeries = (await this.getLootboxSeries()) ?? []
        const exists = allSeries.some((s) => s.name === series.name)
        const updatedSeries = exists ? allSeries.map((s) => (s.name === series.name ? series : s)) : [...allSeries, series]
        updates[`/other/loot/series`] = updatedSeries
        this.db.updateData(updates)
    }

    public async getLootboxSeries() {
        return (await this.db.getData('/other/loot/series')) as ILootSeries[]
    }

    public async getFromStorage(path: string): Promise<ArrayBuffer> {
        return await this.storage.getStorageData(path)
    }

    public uploadLootGif(path: string, gif: Buffer) {
        this.storage.uploadToStorage(path, gif, 'application/octet-stream')
    }

    public async uploadUserInventory(user: MazariniUser, path: string, img: Buffer): Promise<PutObjectCommandOutput> {
        const key = `loot_inventory/${user.id}/${database}/${path}`
        return await this.storage.uploadToStorage(key, img)
    }

    public async getUserInventory(user: MazariniUser, series: string, rarity: ItemRarity): Promise<string> {
        // Same folder uploadUserInventory writes to - the database's name, which needn't be the environment's.
        return await this.storage.getStorageLink(`loot_inventory/${user.id}/${database}/${series}/${rarity}.png`)
    }

    public async createBackup() {
        return await this.db.createBackup()
    }

    public async getLootGifLink(path: string): Promise<string> {
        return await this.storage.getStorageLink(path)
    }

    public async getMastermindSolution(): Promise<string[]> {
        return (await this.db.getData('/other/mastermind')) as string[]
    }

    public setMastermindSolution(solution: string[]) {
        const updates = {}
        updates[`/other/mastermind`] = solution
        this.db.updateData(updates)
    }

    static defaultUser(id: string): MazariniUser {
        return {
            bonkCounter: 0,
            chips: 5000,
            id: id,
            warningCounter: 0,
            activisionUserString: '',
            birthday: '',
            daily: {
                streak: 0,
                claimedToday: false,
                dailyFreezeCounter: 0,
                prestige: 0,
            },
            lastFMUsername: '',
            rocketLeagueUserString: '',
            status: '',
        }
    }

    static defaultCache(): Partial<MazariniStorage> {
        return {
            updateTimer: moment().unix(),
            polls: [],
        }
    }
}
