import moment from 'moment'
import fetch from 'node-fetch'
import { rapidApiKey, rapidApiKey2 } from '../client-env'
import { MazariniClient } from '../client/MazariniClient'
import { Deathroll } from '../commands/games/deathroll'
import { Mastermind } from '../commands/games/mastermind'
import { MoreOrLess } from '../commands/games/moreOrLess'
import { generateDailyHubChallenges } from './dailyHubChallengesJob'
import { RocketLeagueCommands } from '../commands/gaming/rocketleagueCommands'
import { GameValues } from '../general/values'
import { EmojiHelper, JobStatus } from '../helpers/emojiHelper'
import { MessageHelper } from '../helpers/messageHelper'
import { IMoreOrLess, IMoreOrLessBanVote, IMoreOrLessSlotState, MazariniStorage, MazariniUser, MolSlot, RocketLeagueTournament } from '../interfaces/database/databaseInterface'
import { DateUtils } from '../utils/dateUtils'
import { EmbedUtils } from '../utils/embedUtils'
import { ChannelIds, MentionUtils, ThreadIds } from '../utils/mentionUtils'
import { RandomUtils } from '../utils/randomUtils'
import { UserUtils } from '../utils/userUtils'
/** What closing one More or Less category produced, for the shared 05:00 message. */
interface MolCategorySummary {
    slot: MolSlot
    /** Yesterday's winners (or why there were none) */
    description: string
    /** Each player's best of first/second attempt yesterday, by user id */
    scores: Record<string, number>
    todayTitle: string
    chosenById?: string
    banVote: IMoreOrLessBanVote | null
}

export class DailyJobs {
    private messageHelper: MessageHelper
    private client: MazariniClient

    constructor(messageHelper: MessageHelper, client: MazariniClient) {
        this.messageHelper = messageHelper
        this.client = client
    }

    async runJobs(onlyRl?: boolean) {
        //TODO: Refactor to actually run this
        await this.client.onTimedEvent('daily')

        if (onlyRl) {
            this.updateRLTournaments(rapidApiKey)
        } else {
            //TODO: This could be refactored
            const users = await this.client.database.getAllUsers()
            const embed = EmbedUtils.createSimpleEmbed(`Daily Jobs`, `Kjører 10 jobber`)

            const claim = await this.attempt('Daily claim', () => this.validateAndResetDailyClaims(users))
            embed.addFields({ name: 'Daily claim', value: EmojiHelper.getStatusEmoji(claim) })
            const dailySpin = await this.attempt('Daily spin', () => this.resetDailySpin(users))
            embed.addFields({ name: 'Daily spin', value: EmojiHelper.getStatusEmoji(dailySpin) })
            const userEffects = await this.attempt('User effects', () => this.resetUserEffects(users))
            embed.addFields({ name: 'User effects', value: EmojiHelper.getStatusEmoji(userEffects) })
            const jail = await this.attempt('Jail status', () => this.updateJailAndJailbreakCounters(users))
            embed.addFields({ name: 'Jail status', value: EmojiHelper.getStatusEmoji(jail) })
            const bd = await this.attempt('Bursdager', () => this.checkForUserBirthdays(users))
            embed.addFields({ name: 'Bursdager', value: EmojiHelper.getStatusEmoji(bd) })
            // const rl = await this.updateRLTournaments(rapidApiKey)
            // embed.addFields({ name: 'Rocket League turnering', value: EmojiHelper.getStatusEmoji(rl) })
            const drWinNum = await this.attempt('Deathroll vinnertall', () => this.reRollWinningNumbers())
            embed.addFields({ name: 'Tilfeldige deathroll vinnertall', value: EmojiHelper.getStatusEmoji(drWinNum) })
            const moreOrLess = await this.attempt('More or less', () => this.awardAndResetMoreOrLess(users))
            embed.addFields({ name: 'More or less', value: EmojiHelper.getStatusEmoji(moreOrLess) })
            const shardReward = await this.attempt('Shard-belønning', () => this.awardScheduledShardReward(users))
            embed.addFields({ name: 'Shard-belønning', value: EmojiHelper.getStatusEmoji(shardReward) })
            const dailyHub = await this.attempt('Daily hub-utfordringer', () => generateDailyHubChallenges(this.client, users))
            embed.addFields({ name: 'Daily hub-utfordringer', value: EmojiHelper.getStatusEmoji(dailyHub) })
            const mastermind = await this.attempt('Mastermind', () => this.resetMastermind())
            embed.addFields({ name: 'Mastermind', value: EmojiHelper.getStatusEmoji(mastermind) })
            //const events = await this.generateDailyEvents()
            //embed.addFields({ name: 'Events', value: EmojiHelper.getStatusEmoji(events) })
            const todaysTime = new Date().toLocaleTimeString()
            embed.setFooter({ text: todaysTime })
            this.messageHelper.sendMessage(ChannelIds.ACTION_LOG, { embed: embed })
            this.client.database.clearUserCache()
        }
    }

    /** Runs one job. One that throws is reported and marked as failed - it used to take every job after it down with it. */
    private async attempt(name: string, job: () => JobStatus | Promise<JobStatus>): Promise<JobStatus> {
        try {
            return await job()
        } catch (error) {
            console.error(`Daily job "${name}" feilet:`, error)
            this.messageHelper.sendLogMessage(`Daily job "${name}" feilet: ${error}`)
            return 'failed'
        }
    }

    /**
     * Multi-day shard reward: while scheduledTasks.dailyShardReward.daysRemaining > 0,
     * grant every user `shardsPerDay` shards and decrement the counter by one day.
     * Started/stopped from the admin "Cont." panel.
     */
    private async awardScheduledShardReward(users: MazariniUser[]): Promise<JobStatus> {
        try {
            const storage = await this.client.database.getStorage()
            const reward = storage.scheduledTasks?.dailyShardReward
            if (!reward || reward.daysRemaining <= 0 || reward.shardsPerDay <= 0) return 'success' // nothing scheduled

            const updates = this.client.database.getUpdatesObject<'ccg'>()
            users.forEach((user) => {
                user.ccg = { ...user.ccg, shards: (user.ccg?.shards ?? 0) + reward.shardsPerDay }
                const updatePath = this.client.database.getUserPathToUpdate(user.id, 'ccg')
                updates[updatePath] = user.ccg
            })
            this.client.database.updateData(updates)

            const daysRemaining = reward.daysRemaining - 1
            this.client.database.updateStorage({
                scheduledTasks: { ...storage.scheduledTasks, dailyShardReward: { ...reward, daysRemaining } },
            })
            this.messageHelper.sendLogMessage(
                `[DailyJobs] Ga ${reward.shardsPerDay} shards til ${users.length} brukere. ${daysRemaining} dag${daysRemaining === 1 ? '' : 'er'} igjen.`
            )
            return 'success'
        } catch {
            return 'failed'
        }
    }

    public async updateRLTournaments(apiKey: string): Promise<JobStatus> {
        let status: JobStatus = 'success'
        const retryFetch = () => {
            if (apiKey === rapidApiKey) this.updateRLTournaments(rapidApiKey2)
            else {
                status = 'failed'
                this.client.database.updateStorage({
                    rocketLeagueTournaments: {
                        mainMessageId: '',
                        tournaments: [],
                    },
                })
            }
        }
        await fetch('https://rocket-league1.p.rapidapi.com/tournaments/europe', {
            headers: {
                'User-Agent': 'RapidAPI Playground',
                'Accept-Encoding': 'identity',
                '_X-RapidAPI-Key': apiKey,
                get 'X-RapidAPI-Key'() {
                    return this['_X-RapidAPI-Key']
                },
                set 'X-RapidAPI-Key'(value) {
                    this['_X-RapidAPI-Key'] = value
                },
                'X-RapidAPI-Host': 'rocket-league1.p.rapidapi.com',
            },
        })
            .then(async (res) => {
                const data = await res.json()

                const tournaments = data.tournaments as RocketLeagueTournament[]
                if (!tournaments) {
                    this.messageHelper.sendLogMessage(
                        `Klarte ikke hente Rocket League turneringer. Det var ingen turneringer i objektet fra fetchen. ${
                            apiKey === rapidApiKey ? 'Forsøker å hente på ny' : 'Fetch 2 feilet også'
                        }. JSON Resultat: \n${JSON.stringify(data, undefined, 4)}`
                    )
                    status = 'failed'
                    retryFetch()
                } else {
                    tournaments.forEach((t, idx) => {
                        t.id = idx
                    })

                    const embed = RocketLeagueCommands.getEmbed()
                    const activeGameButtonRow = RocketLeagueCommands.getButtonRow(tournaments)
                    const msg = await this.messageHelper.sendMessage(
                        ChannelIds.ROCKET_LEAGUE,
                        { embed: embed, components: [activeGameButtonRow] },
                        { sendAsSilent: true }
                    )
                    this.client.database.updateStorage({
                        rocketLeagueTournaments: {
                            mainMessageId: msg.id,
                            tournaments: tournaments,
                        },
                    })
                    status = 'success'
                }
            })
            .catch((err) => {
                this.messageHelper.sendLogMessage(`Klarte ikke hente Rocket League Tournaments. Error: \n${err}`)
                retryFetch()
            })

        return status
    }

    private reRollWinningNumbers() {
        const status: JobStatus = 'success'

        this.messageHelper.sendLogMessage(`De forrige skjulte tallene var:` + this.client.cache.deathrollWinningNumbers?.join(', '))
        this.client.cache.deathrollWinningNumbers = Deathroll.getRollWinningNumbers()
        return status
    }

    private validateAndResetDailyClaims(users: MazariniUser[]): JobStatus {
        const updates = this.client.database.getUpdatesObject<'daily'>()
        const status: JobStatus = 'success' //No good way to verify yet?
        users.forEach((user) => {
            const daily = user?.daily
            if (!daily || (!daily.streak && !daily.claimedToday)) return //Verify that the user as a streak/claim, otherwise skip
            if (!daily.claimedToday) daily.streak = 0 //If not claimed today, also reset the streak
            daily.claimedToday = false //Reset check for daily claim
            const updatePath = this.client.database.getUserPathToUpdate(user.id, 'daily')
            updates[updatePath] = daily
        })
        this.client.database.updateData(updates)
        return status
    }

    private checkForUserBirthdays(users: MazariniUser[]): JobStatus {
        let status: JobStatus = 'not sendt'
        users.forEach((user) => {
            const birthday = user?.birthday
            if (birthday) {
                const date = moment.utc(`${birthday} 12:00`, 'DD-MM-YYYY HH:mm:ss') // new Date(bdTab[2], bdTab[1], bdTab[0])
                const isBirthdayToday = DateUtils.isToday(date.toDate(), true)
                if (isBirthdayToday) {
                    this.messageHelper.sendMessage(ChannelIds.GENERAL, {
                        text: `Gratulerer med dagen ${UserUtils.findUserById(user.id, this.client)}!`,
                    })
                    status = 'success'
                }
            }
        })
        return status
    }

    private updateJailAndJailbreakCounters(users: MazariniUser[]): JobStatus {
        const updates = this.client.database.getUpdatesObject<'jail'>()
        let status: JobStatus = 'not sendt'
        users.forEach((user) => {
            const daysLeftInJail = user.jail?.daysInJail
            if (user.jail) {
                if (daysLeftInJail && !isNaN(daysLeftInJail) && daysLeftInJail > 0) {
                    user.jail.daysInJail = user.jail.daysInJail ? --user.jail.daysInJail : 0
                }
                if (!user.jail?.daysInJail) {
                    user.jail.jailState = 'none'
                }
                user.jail.attemptedJailbreaks = 0
                user.jail.timesJailedToday = 0
                user.jail.attemptedFrameJobs = 0
                const updatePath = this.client.database.getUserPathToUpdate(user.id, 'jail')
                updates[updatePath] = user.jail
                status = 'success'
            }
        })
        this.client.database.updateData(updates)
        return status
    }

    private resetDailySpin(users: MazariniUser[]): JobStatus {
        const updates = this.client.database.getUpdatesObject<'dailySpins'>()
        users.forEach((user) => {
            user.dailySpins = 1
            const updatePath = this.client.database.getUserPathToUpdate(user.id, 'dailySpins')
            updates[updatePath] = user.dailySpins
        })
        this.client.database.updateData(updates)
        return 'success'
    }

    private resetUserEffects(users: MazariniUser[]): JobStatus {
        const updates = this.client.database.getUpdatesObject<'effects'>()
        users.forEach((user) => {
            const buffs = user.effects?.positive
            if (buffs) {
                buffs.lootColorsFlipped = false
                buffs.deahtrollLootboxChanceMultiplier = 1
                const updatePath = this.client.database.getUserPathToUpdate(user.id, 'effects')
                updates[updatePath] = user.effects
            }
        })
        this.client.database.updateData(updates)
        return 'success'
    }

    private async generateDailyEvents(): Promise<JobStatus> {
        await this.client.mazariniEvents.generateDailyEvents()
        return 'success'
    }

    private async resetMastermind(): Promise<JobStatus> {
        // Reset user stats
        const users = await this.client.database.getAllUsers()
        const usersWithStats = users.filter((user) => user.dailyGameStats?.mastermind?.attempted)
        const updates = {}
        users.forEach((user) => {
            const updatePath = this.client.database.getUserPathToUpdate(user.id, 'dailyGameStats')
            updates[`${updatePath}/mastermind`] = { attempted: false, completed: false, numAttempts: 0 }
        })
        this.client.database.updateData(updates)

        // Set new solution
        const newSolution = new Array<string>()
        for (let i = 0; i < GameValues.mastermind.codeLength; i++) {
            newSolution.push(RandomUtils.getRandomItemFromList(Mastermind.colors))
        }
        this.client.cache.mastermindSolution = newSolution
        this.client.database.setMastermindSolution(newSolution)

        return 'success'
    }

    /**
     * Resolves tomorrow's More or Less category (for one of the day's categories - see GameValues.moreOrLess.twoMOLCategories) from the previous
     * evening's vote (if one was cast). A candidate is blacklisted for good only if it got zero regular votes AND every single person who
     * cast a category vote also voted to blacklist it (100% agreement). Any candidate that survives is
     * eligible to win, and the one with the most regular votes does.
     * Falls back to the old random pick if no vote is pending (e.g. the feature just got enabled).
     */
    private async resolveNextMoreOrLessGame(
        state: IMoreOrLessSlotState,
        slot: MolSlot,
        blacklist: string[]
    ): Promise<{ game: IMoreOrLess | undefined; blacklist: string[]; blacklistedTitles: string[] }> {
        const label = GameValues.moreOrLess.twoMOLCategories ? ` (${MoreOrLess.slotLabel(slot).toLowerCase()})` : ''
        const previous = state.previous ?? []
        if (state.forcedNext) {
            // An admin manually forced tomorrow's category, or someone used a "Velg MOL" token - takes priority over any pending vote
            return { game: state.forcedNext, blacklist, blacklistedTitles: [] }
        }
        const vote = state.vote
        if (!vote || vote.candidates.length === 0) {
            const game = await MoreOrLess.getNewMoreOrLessGame(previous, [...blacklist, ...MoreOrLess.defaultBlacklistSeed], slot)
            if (game) this.messageHelper.sendLogMessage(`Kategori ${game.title} ble tilfeldig valgt og blir dagens MOL${label} (ingen avstemning var aktiv)`)
            return { game, blacklist, blacklistedTitles: [] }
        }

        const voteCounts: { [slug: string]: number } = {}
        Object.values(vote.votes ?? {}).forEach((choice) => {
            voteCounts[choice] = (voteCounts[choice] ?? 0) + 1
        })
        const totalVoters = Object.keys(vote.votes ?? {}).length

        const blacklistCounts: { [slug: string]: number } = {}
        Object.values(vote.blacklistVotes ?? {}).forEach((slugs) => {
            slugs.forEach((slug) => {
                blacklistCounts[slug] = (blacklistCounts[slug] ?? 0) + 1
            })
        })

        // one person alone can't blacklist a category - it takes everyone who voted, and at least two of them
        const newlyBlacklisted =
            totalVoters >= MoreOrLess.minVotersToBlacklist
                ? vote.candidates.filter((c) => (voteCounts[c.slug] ?? 0) === 0 && (blacklistCounts[c.slug] ?? 0) === totalVoters)
                : []
        const remainingCandidates = vote.candidates.filter((c) => !newlyBlacklisted.includes(c))
        const newBlacklist = newlyBlacklisted.length > 0 ? [...blacklist, ...newlyBlacklisted.map((c) => c.slug)] : blacklist
        const blacklistedTitles = newlyBlacklisted.map((c) => c.title)

        if (remainingCandidates.length === 0) {
            const game = await MoreOrLess.getNewMoreOrLessGame(previous, [...newBlacklist, ...MoreOrLess.defaultBlacklistSeed], slot)
            this.messageHelper.sendLogMessage(
                `Kategoriene ${blacklistedTitles.join(', ')} ble blacklistet, og kategori ${game?.title ?? '(ingen)'} ble tilfeldig valgt${label}`
            )
            return { game, blacklist: newBlacklist, blacklistedTitles }
        }

        const maxVotes = Math.max(0, ...remainingCandidates.map((c) => voteCounts[c.slug] ?? 0))
        const topCandidates = maxVotes > 0 ? remainingCandidates.filter((c) => (voteCounts[c.slug] ?? 0) === maxVotes) : remainingCandidates
        const game = RandomUtils.getRandomItemFromList(topCandidates)
        if (blacklistedTitles.length > 0) {
            this.messageHelper.sendLogMessage(`Kategoriene ${blacklistedTitles.join(', ')} ble blacklistet`)
        }
        this.messageHelper.sendLogMessage(`Kategori ${game.title} vant med ${maxVotes} stemmer og blir dagens MOL${label}`)
        return { game, blacklist: newBlacklist, blacklistedTitles }
    }

    /** Closes yesterday's More or Less - each of the day's categories on its own (GameValues.moreOrLess.twoMOLCategories): its winners, its
     * results message and ban vote, and its next category. They share the blacklist, so that's carried from one to the next and written once. */
    private async awardAndResetMoreOrLess(users: MazariniUser[]): Promise<JobStatus> {
        const storage = await this.client.database.getStorage()
        let blacklist = storage.moreOrLess.blacklist ?? []
        const updates: Record<string, unknown> = {}
        const summaries: MolCategorySummary[] = []
        for (const slot of MoreOrLess.slots()) {
            const result = await this.closeMoreOrLessCategory(users, storage, slot, blacklist)
            blacklist = result.blacklist
            Object.assign(updates, result.updates)
            summaries.push(result.summary)
        }
        updates['/other/moreOrLess/blacklist'] = blacklist
        await this.client.database.updateData(updates)
        this.sendMoreOrLessSummary(summaries)

        // Clear any in-progress session left over from a round nobody finished before the day rolled
        // over - otherwise the next guess would be resolved against yesterday's category data.
        const usersWithSession = users.filter((user) => user.moreOrLessSession)
        if (usersWithSession.length > 0) {
            const sessionUpdates = {}
            usersWithSession.forEach((user) => {
                sessionUpdates[this.client.database.getUserPathToUpdate(user.id, 'moreOrLessSession')] = null
            })
            this.client.database.updateData(sessionUpdates)
        }

        return 'success'
    }

    private async closeMoreOrLessCategory(
        users: MazariniUser[],
        storage: MazariniStorage,
        slot: MolSlot,
        currentBlacklist: string[]
    ): Promise<{ blacklist: string[]; updates: Record<string, unknown>; summary: MolCategorySummary }> {
        const statsKey = MoreOrLess.statsKey(slot)
        const state = MoreOrLess.slotState(storage, slot)
        const usersWithStats = users.filter((user) => !user.userSettings?.excludeFromMoL).filter((user) => user.dailyGameStats?.[statsKey]?.attempted)
        const attempted = (usersWithStats?.length ?? 0) > 0

        const chestWinners: string[] = []

        //Find highest first attempt
        const highestFirstOrSecondAttempt = Math.max(
            ...usersWithStats.map((user) => Math.max(user.dailyGameStats[statsKey].firstAttempt ?? 0, user.dailyGameStats[statsKey].secondAttempt ?? 0))
        )
        //Find all users with highest first
        const topFirstUsers = usersWithStats
            .filter((user) => !user.userSettings?.excludeFromMoL)
            .filter(
                (user) =>
                    user.dailyGameStats[statsKey].firstAttempt === highestFirstOrSecondAttempt ||
                    user.dailyGameStats[statsKey].secondAttempt === highestFirstOrSecondAttempt
            )

        //Find the BEST attempt of the users with the highest first score
        const bestAttemptInBestFirstUsers = Math.max(...topFirstUsers.map((user) => user.dailyGameStats[statsKey].bestAttempt))

        //Find all users with the best attempt in the best first users
        const topFirstUsersWithBestTotalAttempts = topFirstUsers.filter((user) => user.dailyGameStats[statsKey].bestAttempt === bestAttemptInBestFirstUsers)

        if (topFirstUsersWithBestTotalAttempts && usersWithStats.length > 1) {
            topFirstUsersWithBestTotalAttempts.forEach((user) => {
                user.ccg = { ...user.ccg, shards: (user.ccg?.shards ?? 0) + GameValues.moreOrLess.rewards.bestAttemptShards }
                this.client.bank.giveMoney(user, GameValues.moreOrLess.rewards.bestAttempt)
                chestWinners.push(UserUtils.findUserById(user.id, this.client).username)
            })
        }

        const resolved = await this.resolveNextMoreOrLessGame(state, slot, currentBlacklist)
        const { blacklist, blacklistedTitles } = resolved
        // Nothing could be picked (the API down and no custom category of the right size left) - keep playing the one there is
        const game = resolved.game ?? state.current
        const oldPrevious = state.previous ?? []
        const previous = game ? (oldPrevious.includes(game.slug) ? [] : [...oldPrevious]) : oldPrevious
        if (game) previous.push(game.slug)
        const yesterdayTitle = state.current?.title ?? 'ukjent'
        let description = `Ingen forsøk ble gjort på gårsdagens tema *${yesterdayTitle}*.`
        if (usersWithStats.length === 1) {
            description = `Bare 1 spiller spilte gårsdagens *${yesterdayTitle}*, ingen premie deles ut.`
        } else if (usersWithStats.length > 1) {
            description = `Gratulerer til gårsdagens vinner${chestWinners.length > 1 ? 'e' : ''} for beste første forsøk på *${yesterdayTitle}*, ${chestWinners.join(
                ' og '
            )}, som vinner ${GameValues.moreOrLess.rewards.bestAttempt} chips og ${GameValues.moreOrLess.rewards.bestAttemptShards} shards!`
        }
        if (blacklistedTitles.length > 0) {
            description += `\nAlle stemmer gikk til å blackliste kategorien${blacklistedTitles.length > 1 ? 'e' : ''} ${blacklistedTitles.join(', ')}, som nå er fjernet for godt.`
        }
        const scores: Record<string, number> = {}
        usersWithStats.forEach((user) => {
            // Someone who played once has no second attempt - and Math.max with a missing value is NaN.
            scores[user.id] = Math.max(user.dailyGameStats[statsKey].firstAttempt ?? 0, user.dailyGameStats[statsKey].secondAttempt ?? 0)
        })

        // Snapshotted here since usersWithStats' `attempted` flag gets reset below, once the new day's category takes over
        // A category someone picked with a "Velg MOL" token can't be voted away the day after - that would waste the token
        // Nor can one person alone - no ban button unless at least two played
        const banVote: IMoreOrLessBanVote | null =
            attempted && state.current && !state.currentChosenBy && usersWithStats.length >= MoreOrLess.minVotersToBlacklist
                ? { slot, slug: state.current.slug, title: state.current.title, eligibleVoters: usersWithStats.map((u) => u.id), votes: [] }
                : null

        const chosenBy = state.forcedNext ? state.forcedNextBy : undefined
        const summary: MolCategorySummary = { slot, description, scores, todayTitle: game?.title ?? 'ukjent', chosenById: chosenBy?.id, banVote }

        const updates: Record<string, unknown> = MoreOrLess.slotUpdates(slot, {
            current: game,
            previous: previous,
            vote: null,
            forcedNext: null,
            // The Velg MOL lock is lifted - tomorrow's category is open again
            forcedNextBy: null,
            currentChosenBy: state.forcedNext && state.forcedNextBy ? { id: state.forcedNextBy.id, name: state.forcedNextBy.name } : null,
            banVote: banVote,
        })

        if (attempted) {
            usersWithStats.forEach((user) => {
                const updatePath = this.client.database.getUserPathToUpdate(user.id, 'dailyGameStats')
                updates[`${updatePath}/${statsKey}`] = { attempted: false, firstAttempt: 0, bestAttempt: 0, secondAttempt: null, numAttempts: 0 }
            })
        }

        return { blacklist, updates, summary }
    }

    /** The 05:00 message: yesterday's winners and today's category for every category, a score grid - player | short category | long
     * category, a column per field so the rows line up - and every category's ban button together at the bottom. */
    private sendMoreOrLessSummary(summaries: MolCategorySummary[]) {
        const twoCategories = summaries.length > 1
        const label = (slot: MolSlot) => MoreOrLess.slotLabel(slot)
        const description = summaries
            .map((s) => (twoCategories ? `**${label(s.slot)}**\n${s.description}` : s.description))
            .join('\n\n')
        const embed = EmbedUtils.createSimpleEmbed('More or Less', description)

        const playerIds = [...new Set(summaries.flatMap((s) => Object.keys(s.scores)))]
        const total = (id: string) => summaries.reduce((sum, s) => sum + (s.scores[id] ?? 0), 0)
        playerIds.sort((a, b) => total(b) - total(a))
        if (playerIds.length > 0) {
            const name = (id: string) => UserUtils.findUserById(id, this.client)?.username ?? 'Ukjent'
            embed.addFields(
                { name: 'Spiller', value: playerIds.map(name).join('\n'), inline: true },
                ...summaries.map((s) => ({
                    name: twoCategories ? MoreOrLess.slotShortName(s.slot) : 'Resultat',
                    value: playerIds.map((id) => (s.scores[id] !== undefined ? `${s.scores[id]}` : '–')).join('\n'),
                    inline: true,
                }))
            )
        }

        const today = summaries.map(
            (s) =>
                `${twoCategories ? `${MoreOrLess.slotShortName(s.slot)}: ` : ''}**${s.todayTitle}**${
                    s.chosenById ? ` (valgt av ${MentionUtils.mentionUser(s.chosenById)} med Velg MOL)` : ''
                }`
        )
        embed.addFields({ name: twoCategories ? 'Dagens kategorier' : 'Dagens tema', value: today.join('\n') })

        const banVotes = summaries.map((s) => s.banVote).filter((b): b is IMoreOrLessBanVote => !!b)
        this.messageHelper.sendMessage(ThreadIds.MORE_OR_LESS, { embed, ...(banVotes.length > 0 ? { components: [MoreOrLess.buildBanVoteButtonRow(banVotes)] } : {}) })
    }

    public async runSpecificJobs(jobKeys: string[]): Promise<void> {
        const needsUsers = jobKeys.some((k) => ['daily_claim', 'daily_spin', 'user_effects', 'jail', 'more_or_less'].includes(k))
        const users = needsUsers ? await this.client.database.getAllUsers() : []
        if (jobKeys.includes('daily_claim')) this.validateAndResetDailyClaims(users)
        if (jobKeys.includes('daily_spin')) this.resetDailySpin(users)
        if (jobKeys.includes('user_effects')) this.resetUserEffects(users)
        if (jobKeys.includes('jail')) this.updateJailAndJailbreakCounters(users)
        if (jobKeys.includes('deathroll_numbers')) this.reRollWinningNumbers()
        if (jobKeys.includes('more_or_less')) await this.awardAndResetMoreOrLess(users)
        if (jobKeys.includes('mastermind')) await this.resetMastermind()
    }

    private logEvent() {
        const todaysTime = new Date().toLocaleTimeString()
        console.log(`Daily jobs ran at ${todaysTime}`)
    }
}
