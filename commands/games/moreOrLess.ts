import {
    ActionRowBuilder,
    APIEmbedField,
    ButtonBuilder,
    ButtonStyle,
    EmbedBuilder,
    InteractionResponse,
    Message,
    MessageFlags,
    SectionBuilder,
    TextDisplayBuilder,
    ThumbnailBuilder,
} from 'discord.js'
import { AbstractCommands } from '../../Abstracts/AbstractCommand'
import { MazariniClient } from '../../client/MazariniClient'
import { GameValues } from '../../general/values'

import { randomUUID } from 'crypto'
import { BtnInteraction, ChatInteraction } from '../../Abstracts/MazariniInteraction'
import { SimpleContainer } from '../../Abstracts/SimpleContainer'
import {
    IMoreOrLess,
    IMoreOrLessBanVote,
    IMoreOrLessSlotState,
    IMoreOrLessStats,
    IMoreOrLessVote,
    MazariniStorage,
    MazariniUser,
    MolSlot,
} from '../../interfaces/database/databaseInterface'

type IMoreOrLessLock = NonNullable<MazariniStorage['moreOrLess']['forcedNextBy']>
import { IInteractionElement, IOnTimedEvent } from '../../interfaces/interactionInterface'
import { CustomMOLHandler } from '../../res/games/moreOrLess/CustomMOLHandler'
import { DateUtils } from '../../utils/dateUtils'
import { FetchUtils } from '../../utils/fetchUtils'
import { MentionUtils, ThreadIds } from '../../utils/mentionUtils'
import { RandomUtils } from '../../utils/randomUtils'
import { TextUtils } from '../../utils/textUtils'
import { UserUtils } from '../../utils/userUtils'

export interface IMoreOrLessData {
    subject: string
    answer: number
    image: string
    /** Ready-made text for the value ("776 BC", "2 g") from the fifth column of the categories that have one - the number is then only used to order the items. */
    display?: string
}

interface IMoreOrLessUserGame {
    id: string
    data: IMoreOrLessData[]
    current?: IMoreOrLessData
    next?: IMoreOrLessData
    correctAnswers: number
    message: Message | InteractionResponse
    active: boolean
    totalQuestions: number
    startTime?: Date
    /** Number of daily attempts already completed before this game, used to decide when to show the entry counter. */
    numAttempts: number
}

export class MoreOrLess extends AbstractCommands {
    /** Reference to the single MoreOrLess instance created by Commands, so scheduled jobs can reach it without a full registry. */
    static instance: MoreOrLess
    private game: IMoreOrLess
    private userGames: Map<string, IMoreOrLessUserGame>
    /** Whether the values of the category last fetched are calendar years - see fetchGameData and formatValue. */
    private valuesAreYears = false
    /** The 18:00 results message posted by this process, with every category's vote - kept so a category's buttons can be disabled when someone locks it with a "Velg MOL" token. */
    private voteMessage?: Message
    /** Category checks (validateGame) already done - the API's answer for a slug, kept for a few hours so picking a long category doesn't refetch every dataset each time. */
    private static validatedCache = new Map<string, { at: number; result?: Pick<IMoreOrLess, 'strings' | 'totalEntries'> }>()
    private static readonly validatedCacheMs = 6 * 60 * 60 * 1000
    /** A category is only blacklisted when every voter wants it gone - and there have to be at least this many voters */
    static readonly minVotersToBlacklist = 2
    /** Historical blacklist, kept as a permanent seed alongside whatever the community votes into `storage.moreOrLess.blacklist` in firebase. */
    // :maggiscared:
    static readonly defaultBlacklistSeed: string[] = [
        'lol-champion-win-rates',
        'lol-champion-prices',
        'fortnite-youtubers',
        'league-of-legends-youtubers',
        'german-league-of-legends-youtubers',
        'lol-champion-skins',
        'german-youtubers',
        'league-of-legends-youtubers',
        'population-by-country',
        'mrbeast-youtube-video-views',
        'carryminati-youtube-video-views',
        'stoke-twins-youtube-video-views',
    ]

    /** The day's categories: a short and a long one (GameValues.moreOrLess.twoMOLCategories), or just the one. */
    static slots(): MolSlot[] {
        return GameValues.moreOrLess.twoMOLCategories ? ['short', 'long'] : ['short']
    }

    /** 'long' from a button id - anything else, and everything while twoMOLCategories is off, is the short (only) category. */
    static parseSlot(value?: string): MolSlot {
        return GameValues.moreOrLess.twoMOLCategories && value === 'long' ? 'long' : 'short'
    }

    /** Which category a game belongs in, by how many items it has - validateGame fills in totalEntries. */
    static slotFor(game: IMoreOrLess): MolSlot {
        return MoreOrLess.parseSlot((game.totalEntries ?? 0) >= GameValues.moreOrLess.longCategoryThreshold ? 'long' : 'short')
    }

    static slotLabel(slot: MolSlot): string {
        return slot === 'long' ? 'Lang kategori' : 'Kort kategori'
    }

    /** " - Kort kategori" for headings, or nothing while there's only one category. */
    static slotSuffix(slot: MolSlot): string {
        return GameValues.moreOrLess.twoMOLCategories ? ` - ${MoreOrLess.slotLabel(slot)}` : ''
    }

    /** Where a player's score for the category is kept in dailyGameStats. */
    static statsKey(slot: MolSlot): 'moreOrLess' | 'moreOrLessLong' {
        return slot === 'long' ? 'moreOrLessLong' : 'moreOrLess'
    }

    /** One category's state: the long one has its own copy under moreOrLess.long, the short (or only) one is moreOrLess itself. */
    static slotState(storage: MazariniStorage, slot: MolSlot): IMoreOrLessSlotState {
        return (slot === 'long' ? storage.moreOrLess?.long : storage.moreOrLess) ?? {}
    }

    /** Database updates for just the given fields of one category - nothing else is written, so the other category, the blacklist and
     * a Velg MOL lock the Activities app set a moment ago are left as they are. Pass the result to database.updateData. */
    static slotUpdates(slot: MolSlot, fields: Partial<IMoreOrLessSlotState>): Record<string, unknown> {
        const base = slot === 'long' ? '/other/moreOrLess/long' : '/other/moreOrLess'
        const updates: Record<string, unknown> = {}
        for (const key of Object.keys(fields)) updates[`${base}/${key}`] = fields[key] ?? null // firebase has no undefined
        return updates
    }

    /** The Deal or No Deal tier finishing a category of this many items gives (GameValues.moreOrLess.completionDond). */
    static completionDondTier(items: number): 'basic' | 'premium' | 'elite' | 'legendary' {
        const { steps, otherwise } = GameValues.moreOrLess.completionDond
        return steps.find((s) => items < s.below)?.tier ?? otherwise
    }

    /** Button ids carry ";long" for the long category, and nothing for the short one - so buttons posted before there were two still work. */
    private static slotTag(slot: MolSlot): string {
        return slot === 'long' ? ';long' : ''
    }

    constructor(client: MazariniClient) {
        super(client)
        this.userGames = new Map<string, IMoreOrLessUserGame>()
        MoreOrLess.instance = this
    }

    onReady(): void {
        this.database.getStorage().then((storage) => {
            this.game = storage.moreOrLess.current
            this.ensureLongCategory(storage)
        })
        // The Activities app locks tomorrow's category behind the bot's back (a "Velg MOL" token) - disable the vote buttons as soon as it does
        for (const slot of MoreOrLess.slots()) {
            this.database.subscribeToMolLock((lockedBy) => this.refreshVoteMessage(lockedBy), slot === 'long')
        }
    }

    /** The day twoMOLCategories is switched on there's no long category yet - pick one, rather than leaving it empty until 05:00. */
    private async ensureLongCategory(storage: MazariniStorage) {
        if (!GameValues.moreOrLess.twoMOLCategories || MoreOrLess.slotState(storage, 'long').current) return
        const game = await MoreOrLess.getNewMoreOrLessGame([], MoreOrLess.getEffectiveBlacklist(storage), 'long')
        if (!game) return
        await this.database.updateData(MoreOrLess.slotUpdates('long', { current: game, previous: [game.slug] }))
        this.messageHelper.sendLogMessage(`Ingen lang MOL-kategori var satt - ${game.title} ble tilfeldig valgt`)
    }

    public static async fetchAllGames(): Promise<IMoreOrLess[]> {
        const url = 'https://api.moreorless.io/en/games.json'
        const listResponse = await fetch(url, {
            method: 'GET',
            headers: {
                Accept: 'application/json',
            },
        })

        const customGames = CustomMOLHandler.getAllCustomGames()
        if (!listResponse.ok) return customGames
        const games: IMoreOrLess[] = await listResponse.json()
        games.push(...customGames)
        return games
    }

    /** Validates a candidate game, fetching its dataset and strings, and counting its items (totalEntries - which decides short or long).
     * Returns undefined if the game turns out to be unplayable. */
    private static async validateGame(game: IMoreOrLess): Promise<IMoreOrLess | undefined> {
        const cached = MoreOrLess.validatedCache.get(game.slug)
        if (cached && Date.now() - cached.at < MoreOrLess.validatedCacheMs) return cached.result ? { ...game, ...cached.result } : undefined

        let result: Pick<IMoreOrLess, 'strings' | 'totalEntries'> | undefined
        if (game.tags?.includes(CustomMOLHandler.customGameTag)) {
            try {
                const custom = CustomMOLHandler.getJSONByName(game.slug).game
                result = { strings: custom.strings ?? game.strings, totalEntries: custom.data.filter((item) => item.length <= 5).length }
            } catch {
                result = undefined // listed, but there's no data file for it
            }
        } else {
            const dataUrl = `https://api.moreorless.io/en/games/${game.slug}.json`
            const dataResponse = await fetch(dataUrl, {
                method: 'GET',
                headers: {
                    Accept: 'application/json',
                },
            }).catch(() => undefined)
            // A failed request isn't remembered - it may work next time
            if (!dataResponse?.ok) return undefined
            const check: any = (await dataResponse.json()).game
            result = check?.data?.[0] && check.data[0].length <= 5 ? { strings: check.strings, totalEntries: check.data.length } : undefined
        }
        MoreOrLess.validatedCache.set(game.slug, { at: Date.now(), result })
        return result ? { ...game, ...result } : undefined
    }

    /** Picks up to `count` distinct, validated, non-blacklisted categories - preferring ones not in `previous` until that pool runs dry.
     * With `slot` (and twoMOLCategories on), only categories of that size. */
    public static async pickValidGames(count: number, previous: string[], blacklist: string[], slot?: MolSlot): Promise<IMoreOrLess[]> {
        const games = await MoreOrLess.fetchAllGames()
        const pool = games.filter((game) => !blacklist.includes(game.slug))
        // Unplayed ones first; once they run dry, the played ones get another go. Every candidate is tried at most once, so this always ends.
        const candidates = [
            ...RandomUtils.shuffleList(pool.filter((game) => !previous.includes(game.slug))),
            ...RandomUtils.shuffleList(pool.filter((game) => previous.includes(game.slug))),
        ]
        const sizeMatters = slot !== undefined && GameValues.moreOrLess.twoMOLCategories
        const picked: IMoreOrLess[] = []
        // Checked a few at a time: finding categories of the right size can take a good many datasets (only the first time - see validatedCache)
        const batchSize = 8
        for (let i = 0; i < candidates.length && picked.length < count; i += batchSize) {
            const results = await Promise.all(candidates.slice(i, i + batchSize).map((candidate) => MoreOrLess.validateGame(candidate)))
            for (const validated of results) {
                if (picked.length >= count) break
                if (!validated || picked.some((p) => p.slug === validated.slug)) continue
                if (!sizeMatters || MoreOrLess.slotFor(validated) === slot) picked.push(validated)
            }
        }
        return picked
    }

    public static async getNewMoreOrLessGame(previous: string[], blacklist: string[] = [], slot?: MolSlot): Promise<IMoreOrLess | undefined> {
        const [game] = await MoreOrLess.pickValidGames(1, previous, blacklist, slot)
        return game
    }

    /** Finds a game by slug (across API + custom games) and validates it, for admin overrides. Returns undefined if not found or unplayable. */
    public static async findAndValidateGame(slug: string): Promise<IMoreOrLess | undefined> {
        const games = await MoreOrLess.fetchAllGames()
        const match = games.find((g) => g.slug === slug)
        if (!match) return undefined
        return MoreOrLess.validateGame(match)
    }

    public static getEffectiveBlacklist(storage: MazariniStorage): string[] {
        return [...(storage.moreOrLess.blacklist ?? []), ...MoreOrLess.defaultBlacklistSeed]
    }

    private getBlacklist(storage: MazariniStorage): string[] {
        return MoreOrLess.getEffectiveBlacklist(storage)
    }

    private async fetchGameData() {
        const storage = await this.client.database.getStorage()
        const blacklist = this.getBlacklist(storage)
        this.game = storage.moreOrLess.current ?? (await MoreOrLess.getNewMoreOrLessGame(storage.moreOrLess.previous ?? [], blacklist))
        let game: any = {}
        if (this.game.tags?.includes(CustomMOLHandler.customGameTag)) {
            game = CustomMOLHandler.getJSONByName(this.game.slug as any).game
        } else {
            const url = `https://api.moreorless.io/en/games/${this.game.slug}.json`
            const response = await fetch(url, {
                method: 'GET',
                headers: {
                    Accept: 'application/json',
                },
            })
            if (!response.ok) {
                const customGames = CustomMOLHandler.getAllCustomGames().filter((g) => !blacklist.includes(g.slug))
                const unplayed = customGames.filter((g) => !storage.moreOrLess.previous?.includes(g.slug))
                this.game = RandomUtils.getRandomItemFromList(unplayed.length > 0 ? unplayed : customGames)
                game = CustomMOLHandler.getJSONByName(this.game.slug).game
            } else {
                game = (await response.json()).game
            }
        }
        const data: IMoreOrLessData[] = game.data
            .filter((item) => item.length <= 5)
            .map((item) => {
                return { subject: item[0], answer: item[1], image: item[2], display: typeof item[4] === 'string' && item[4] ? item[4] : undefined }
            })
        // Every value a whole number that could be a year: shown as 1996 rather than 1,996
        this.valuesAreYears = data.length > 0 && data.every((item) => Number.isInteger(item.answer) && item.answer >= 1000 && item.answer <= 2100)
        this.game.strings = game.strings
        this.game.totalEntries = data.length
        return data
    }

    /** A value as it's shown: the category's own text for it when it has one, else the number (no thousands separator for a year), with its prefix and suffix. */
    private formatValue(item: IMoreOrLessData): string {
        if (item.display) return item.display
        const number = this.valuesAreYears ? String(item.answer) : TextUtils.formatLargeNumber(item.answer)
        return `${this.game.strings?.valuePrefix ?? ''}${number}${this.game.strings?.valueSuffix ?? ''}`
    }

    /** Builds a text block with a small thumbnail alongside it (instead of a full-size image), falling back to plain text if no valid image is given. */
    private buildTextWithThumbnail(content: string, imageUrl?: string): SectionBuilder | TextDisplayBuilder {
        const text = new TextDisplayBuilder().setContent(content)
        if (!imageUrl) return text
        return new SectionBuilder().addTextDisplayComponents(text).setThumbnailAccessory(new ThumbnailBuilder().setURL(imageUrl))
    }

    private async buildIntroContainer(): Promise<SimpleContainer> {
        const container = new SimpleContainer()
        const imageUrl = this.game.image ? `https://api.moreorless.io/img/${this.game.image}_512.jpg` : undefined
        const isImageReal = imageUrl && (await FetchUtils.checkImageUrl(imageUrl))
        container.addComponent(this.buildTextWithThumbnail(`# ${this.game.title}\n${this.game.description}`, isImageReal ? imageUrl : undefined), 'header')
        container.addSeparator()
        container.addComponent(startBtnRow, 'start-btn')
        return container
    }

    private async setupGame(interaction: ChatInteraction | BtnInteraction) {
        const data = await this.fetchGameData()
        const user = await this.database.getUser(interaction.user.id)
        const numAttempts = user.dailyGameStats?.moreOrLess?.numAttempts ?? 0
        if (interaction.isButton()) {
            //assumes origin is play again button
            interaction.deferUpdate()
            const previousGame = this.userGames.get(interaction.user.id)
            previousGame.data = data
            previousGame.correctAnswers = 0
            previousGame.id = randomUUID()
            previousGame.numAttempts = numAttempts
            previousGame.message.edit({
                components: [(await this.buildIntroContainer()).container],
            })
        } else {
            const activeGame = this.userGames.get(interaction.user.id)
            if (activeGame && activeGame.active) {
                const msg = await this.messageHelper.replyToInteraction(interaction, '', { ephemeral: true, dontSendDMOnError: true }, [
                    (await this.buildIntroContainer()).container,
                ])
                activeGame.message = msg
                this.updateGame(activeGame)
            } else {
                const msg = await this.messageHelper.replyToInteraction(interaction, '', { ephemeral: true, dontSendDMOnError: true }, [
                    (await this.buildIntroContainer()).container,
                ])
                const userGame: IMoreOrLessUserGame = {
                    id: randomUUID(),
                    data: data,
                    correctAnswers: 0,
                    message: msg,
                    active: false,
                    totalQuestions: data.length,
                    startTime: new Date(),
                    numAttempts: numAttempts,
                }
                this.userGames.set(interaction.user.id, userGame)
            }
        }
    }

    private startGame(interaction: BtnInteraction) {
        interaction.deferUpdate()
        const game = this.userGames.get(interaction.user.id)
        const shuffledData = RandomUtils.shuffleList(game.data)
        game.active = true
        game.data = shuffledData
        game.correctAnswers = 0
        game.current = game.data.pop()
        game.next = game.data.pop()
        this.updateGame(game)
    }

    private guess(interaction: BtnInteraction) {
        const game = this.userGames.get(interaction.user.id)
        if (!game.active) return interaction.deferUpdate()
        const gameId = interaction.customId.split(';')[2]
        if (gameId !== game.id)
            return this.messageHelper.replyToInteraction(
                interaction,
                'Du kan kun spille på det nyeste gamet ditt. Start et nytt game dersom du har fjernet dette.',
                { ephemeral: true }
            )
        interaction.deferUpdate()
        const more = interaction.customId.split(';')[1] === 'more'
        let correct = false
        if ((more && game.next.answer >= game.current.answer) || (!more && game.next.answer <= game.current.answer)) {
            game.correctAnswers++
            correct = true
        }
        if (correct && game.data.length > 0) {
            game.current = game.next
            game.next = game.data.pop()
            this.updateGame(game)
        } else {
            this.endGame(game, interaction.user.id, correct)
        }
    }

    private async updateGame(game: IMoreOrLessUserGame) {
        const container = new SimpleContainer()
        container.addComponent(new TextDisplayBuilder().setContent(`# ${this.game.title}`), 'header')

        const currentText = `**${game.current.subject}** ${this.game.strings?.verb} **${this.formatValue(game.current)}** ${this.game.strings?.valueTitle}`
        const isCurrentImageReal = await FetchUtils.checkImageUrl(game.current.image)
        container.addComponent(this.buildTextWithThumbnail(currentText, isCurrentImageReal ? game.current.image : undefined), 'current')

        container.addComponent(new TextDisplayBuilder().setContent('VS'), 'vs')

        const isNextImageReal = await FetchUtils.checkImageUrl(game.next.image)
        container.addComponent(this.buildTextWithThumbnail(`**${game.next.subject}**`, isNextImageReal ? game.next.image : undefined), 'next')

        container.addSeparator()
        const footerText = game.numAttempts >= 2 ? `${game.correctAnswers + 1}/${game.totalQuestions}` : `${game.correctAnswers} riktige.`
        container.addComponent(new TextDisplayBuilder().setContent(footerText), 'footer')
        container.addComponent(guessBtnRow(game.id, this.game.strings?.buttonMore, this.game.strings?.buttonLess), 'guess-btns')

        game.message.edit({
            components: [container.container],
        })
    }

    private async endGame(game: IMoreOrLessUserGame, userId: string, wasCorrect = true) {
        game.active = false
        const user = await this.database.getUser(userId)
        let rewardMsg = ''
        if (!user.dailyGameStats?.moreOrLess?.attempted) {
            user.dailyGameStats = {
                ...user.dailyGameStats,
                moreOrLess: {
                    attempted: true,
                    firstAttempt: game.correctAnswers,
                    bestAttempt: 0,
                    numAttempts: 0,
                    completed: false,
                    secondAttempt: null,
                },
            }
            if (game.correctAnswers === 0) this.database.updateUser(user)
        }

        const completedNow = game.data.length === 0 && wasCorrect
        const completedPreviously = user.dailyGameStats.moreOrLess.completed
        const numTries = (user.dailyGameStats.moreOrLess.numAttempts ?? 0) + 1
        user.dailyGameStats.moreOrLess.numAttempts = numTries
        if (user.dailyGameStats.moreOrLess.firstAttempt !== undefined && user.dailyGameStats.moreOrLess.secondAttempt == null && numTries > 1) {
            user.dailyGameStats.moreOrLess.secondAttempt = game.correctAnswers
        }

        if (game.correctAnswers > user.dailyGameStats.moreOrLess.bestAttempt) {
            const correctAnswers = game.correctAnswers - user.dailyGameStats.moreOrLess.bestAttempt
            let reward = 0
            if (correctAnswers > 0) {
                for (let i = user.dailyGameStats.moreOrLess.bestAttempt + 1; i <= game.correctAnswers; i++) {
                    if (i <= 10) reward += GameValues.moreOrLess.rewards.tier1
                    else if (i <= 20) reward += GameValues.moreOrLess.rewards.tier2
                    else if (i <= 30) reward += GameValues.moreOrLess.rewards.tier3
                    else if (i <= 40) reward += GameValues.moreOrLess.rewards.tier4
                    else if (i <= 50) reward += GameValues.moreOrLess.rewards.tier5
                    else reward += GameValues.moreOrLess.rewards.tier6
                }
            }
            if (completedNow && !completedPreviously) reward += GameValues.moreOrLess.rewards.completed
            user.dailyGameStats.moreOrLess.bestAttempt = game.correctAnswers
            if (game.data.length === 0) user.dailyGameStats.moreOrLess.completed = true
            const awarded = this.client.bank.giveMoney(user, reward)
            rewardMsg = ` og får ${awarded} chips`
        } else this.database.updateUser(user)
        const msg = completedNow ? 'Du har fullført dagens more or less!' : 'Du tok dessverre feil'
        const showEntryCounter = numTries >= 2 && !!this.game.totalEntries
        const description =
            `**${game.next.subject}** ${this.game.strings.verb} **${this.formatValue(game.next)}** ${this.game.strings.valueTitle}` +
            `\n\n${msg}\n\n` +
            `Du fikk ${game.correctAnswers}${showEntryCounter ? `/${this.game.totalEntries}` : ''} riktige${rewardMsg}!`

        const container = new SimpleContainer()
        container.addComponent(new TextDisplayBuilder().setContent(`# ${this.game.title}`), 'header')
        const isNextImageReal = await FetchUtils.checkImageUrl(game.next.image)
        container.addComponent(this.buildTextWithThumbnail(description, isNextImageReal ? game.next.image : undefined), 'description')
        container.addSeparator()
        container.addComponent(playAgainBtnRow, 'play-again-btn')

        game.message.edit({ components: [container.container] })
        if (completedNow && !completedPreviously) {
            const tier = MoreOrLess.completionDondTier(game.totalQuestions)
            const fresh = await this.database.getUser(userId)
            fresh.dondTokens = { ...fresh.dondTokens, [tier]: (fresh.dondTokens?.[tier] ?? 0) + 1 }
            this.database.updateUser(fresh)
            this.messageHelper.sendMessage(ThreadIds.MORE_OR_LESS, {
                text: `Gz med fullført more or less, ${MentionUtils.mentionUser(user.id)}! Du får ${GameValues.moreOrLess.rewards.completed} chips i bonus og en ${tier} Deal or No Deal!`,
            })
        }
    }

    /** "Kort"/"Lang" - the slot's name where space is tight (column headers, button labels). */
    static slotShortName(slot: MolSlot): string {
        return slot === 'long' ? 'Lang' : 'Kort'
    }

    /** Discord's limit for a button label is 80 characters - a long category title would make the send fail. The title is shortened,
     * so the count after it is always shown. */
    private static buttonTitle(title: string, max = 50): string {
        return title.length > max ? `${title.slice(0, max - 3)}...` : title
    }

    /** The category of each of the day's slots. Keeps this.game in step with the short one: it's only refreshed when someone plays a round
     * (see startNewRound), so if the day has rolled over and nobody has played yet, it'd still point at an older category. */
    private async currentGames(storage: MazariniStorage): Promise<Partial<Record<MolSlot, IMoreOrLess>>> {
        const games: Partial<Record<MolSlot, IMoreOrLess>> = {}
        for (const slot of MoreOrLess.slots()) {
            const current = MoreOrLess.slotState(storage, slot).current
            if (slot === 'short' && current && current.slug !== this.game?.slug) this.game = current
            games[slot] = slot === 'short' ? this.game : current
        }
        return games
    }

    /** The day's results for every category, in one grid: a row per player - name | short category | long category. Inline fields go
     * three to a row, and Discord makes each row as tall as its tallest cell, so the columns line up however many lines a cell has.
     * An embed holds 25 fields, so 8 players per embed - more players spill over into more embeds in the same message. */
    private async buildResultsEmbeds(storage: MazariniStorage, resolveUsername: (userId: string) => string, includeEntryCounter = true): Promise<EmbedBuilder[]> {
        const slots = MoreOrLess.slots()
        const twoCategories = slots.length > 1
        const games = await this.currentGames(storage)
        const shouldReveal = DateUtils.isTimeOfDayAfter(18) || DateUtils.isTimeOfDayBefore(5)

        const best = (stats?: IMoreOrLessStats) => Math.max(stats?.firstAttempt ?? 0, stats?.secondAttempt ?? 0)
        const users = (await this.database.getAllUsers()).filter((user) => slots.some((slot) => user.dailyGameStats?.[MoreOrLess.statsKey(slot)]?.attempted))
        if (shouldReveal) {
            const total = (user: MazariniUser) => slots.reduce((sum, slot) => sum + best(user.dailyGameStats?.[MoreOrLess.statsKey(slot)]), 0)
            users.sort((a, b) => total(b) - total(a))
        }

        const cell = (stats: IMoreOrLessStats | undefined, game: IMoreOrLess | undefined) => {
            if (!stats?.attempted) return '-# Ikke spilt'
            const first = stats.firstAttempt
            const second = stats.secondAttempt ?? undefined
            const boldFirst = (first ?? 0) > (second ?? 0)
            const show = (value: number | undefined, bold: boolean) => (value === undefined ? 'Ikke spilt' : bold ? `**${value}**` : `${value}`)
            const numAttempts = stats.numAttempts ?? 0
            const showEntryCounter = includeEntryCounter && numAttempts >= 2 && !!game?.totalEntries
            return (
                `Første: ${shouldReveal ? show(first, boldFirst) : 'Skjult'}` +
                `\nAndre: ${shouldReveal ? show(second, !boldFirst) : 'Skjult'}` +
                `\nBeste: ${stats.bestAttempt ?? 0}${showEntryCounter ? `/${game.totalEntries}` : ''}` +
                `\nForsøk: ${shouldReveal ? numAttempts : 'Skjult'}`
            )
        }

        const zws = '\u200b'
        const rows: APIEmbedField[][] = users.map((user, i) => [
            { name: resolveUsername(user.id), value: zws, inline: true },
            ...slots.map((slot) => ({
                name: i === 0 && twoCategories ? MoreOrLess.slotShortName(slot) : zws,
                value: cell(user.dailyGameStats?.[MoreOrLess.statsKey(slot)], games[slot]),
                inline: true,
            })),
            // Pads a single category's row to three, or the next player would slide up into the empty third column
            ...(twoCategories ? [] : [{ name: zws, value: zws, inline: true }]),
        ])

        const categories = slots.map((slot) => `${twoCategories ? `**${MoreOrLess.slotLabel(slot)}:** ` : ''}${games[slot]?.title ?? 'Ingen kategori'}`)
        const first = new EmbedBuilder()
            .setTitle('Dagens More or Less-resultater')
            .setDescription(categories.join('\n') + (users.length === 0 ? '\n\nIngen har spilt ennå.' : ''))
        if (!twoCategories && games.short?.image) {
            const imageUrl = `https://api.moreorless.io/img/${games.short.image}_512.jpg`
            if (await FetchUtils.checkImageUrl(imageUrl)) first.setThumbnail(imageUrl)
        }

        const playersPerEmbed = 8
        const embeds = [first]
        for (let i = 0; i < rows.length; i += playersPerEmbed) {
            const embed = i === 0 ? first : new EmbedBuilder()
            embed.addFields(rows.slice(i, i + playersPerEmbed).flat())
            if (i > 0) embeds.push(embed)
        }
        // A message holds 10 embeds, and the vote header needs one of them
        return embeds.slice(0, 9)
    }

    private async revealResults(interaction: ChatInteraction) {
        const storage = await this.database.getStorage()
        const embeds = await this.buildResultsEmbeds(storage, (userId) => UserUtils.findMemberByUserID(userId, interaction).user.username, false)
        this.messageHelper.replyToInteraction(interaction, embeds)
    }

    private resolveUsername = (userId: string) => UserUtils.findUserById(userId, this.client)?.username ?? 'Ukjent'

    /** Two rows per category: the vote buttons, then the blacklist buttons. Both categories' rows together stay within a message's 5 rows. */
    private buildVoteButtonRows(vote: IMoreOrLessVote, slot: MolSlot, locked = false): ActionRowBuilder<ButtonBuilder>[] {
        const counts: { [key: string]: number } = {}
        Object.values(vote.votes ?? {}).forEach((choice) => {
            counts[choice] = (counts[choice] ?? 0) + 1
        })
        const totalVoters = Object.keys(vote.votes ?? {}).length

        const blacklistCounts: { [key: string]: number } = {}
        Object.values(vote.blacklistVotes ?? {}).forEach((slugs) => {
            slugs.forEach((slug) => {
                blacklistCounts[slug] = (blacklistCounts[slug] ?? 0) + 1
            })
        })

        const prefix = GameValues.moreOrLess.twoMOLCategories ? `${MoreOrLess.slotShortName(slot)}: ` : ''
        const voteRow = new ActionRowBuilder<ButtonBuilder>()
        const blacklistRow = new ActionRowBuilder<ButtonBuilder>()
        vote.candidates.forEach((candidate, i) => {
            // the 3rd candidate is kept as a surprise pick, so its name is hidden - and since no one knows what it is, it can't be voted to be blacklisted either
            const isMystery = i === 2
            voteRow.addComponents(
                new ButtonBuilder({
                    custom_id: `MORE_OR_LESS_VOTE;${candidate.slug}${MoreOrLess.slotTag(slot)}`,
                    style: ButtonStyle.Primary,
                    label: `${prefix}${isMystery ? 'Mysteriekategori' : MoreOrLess.buttonTitle(candidate.title)} (${counts[candidate.slug] ?? 0})`,
                    disabled: locked,
                    type: 2,
                })
            )
            if (isMystery) return
            blacklistRow.addComponents(
                new ButtonBuilder({
                    custom_id: `MORE_OR_LESS_BLACKLIST;${candidate.slug}${MoreOrLess.slotTag(slot)}`,
                    style: ButtonStyle.Danger,
                    label: `Blacklist ${MoreOrLess.buttonTitle(candidate.title)} (${blacklistCounts[candidate.slug] ?? 0}/${totalVoters})`,
                    disabled: locked,
                    type: 2,
                })
            )
        })
        return blacklistRow.components.length > 0 ? [voteRow, blacklistRow] : [voteRow]
    }

    /** The whole 18:00 message: the results grid, then a "## Morgendagens kategori" header with every category's vote buttons below it.
     * Votes and locks are read from storage; pass `votes` to use a vote that was just changed. A lock ("Velg MOL" token) disables that category's buttons. */
    private async buildResultsMessage(votes: Partial<Record<MolSlot, IMoreOrLessVote>> = {}): Promise<{ embeds: EmbedBuilder[]; components: ActionRowBuilder<ButtonBuilder>[] }> {
        const storage = await this.database.getStorage()
        const embeds = await this.buildResultsEmbeds(storage, this.resolveUsername)
        const twoCategories = GameValues.moreOrLess.twoMOLCategories
        const components: ActionRowBuilder<ButtonBuilder>[] = []
        const lines: string[] = []
        for (const slot of MoreOrLess.slots()) {
            const state = MoreOrLess.slotState(storage, slot)
            const vote = votes[slot] ?? state.vote
            if (!vote?.candidates?.length) continue
            const lockedBy = state.forcedNextBy ?? null
            const label = twoCategories ? `Morgendagens ${MoreOrLess.slotLabel(slot).toLowerCase()}` : 'Morgendagens kategori'
            if (lockedBy) lines.push(`${label} har blitt bestemt av ${MentionUtils.mentionUser(lockedBy.id)}.`)
            components.push(...this.buildVoteButtonRows(vote, slot, !!lockedBy))
        }
        if (components.length > 0) {
            const header = twoCategories ? 'Morgendagens kategorier' : 'Morgendagens kategori'
            embeds.push(new EmbedBuilder().setDescription([`## ${header}`, ...lines].join('\n')))
        }
        return { embeds, components }
    }

    /** Messages posted before the results became an embed are Components V2 messages, which can't be edited into one with embeds. */
    private static canEditResults(message: Message): boolean {
        return !message.flags.has(MessageFlags.IsComponentsV2)
    }

    private async editResultsMessage(message: Message | undefined, votes: Partial<Record<MolSlot, IMoreOrLessVote>> = {}) {
        if (!message || !MoreOrLess.canEditResults(message)) return
        const { embeds, components } = await this.buildResultsMessage(votes)
        await message.edit({ embeds, components }).catch(() => undefined)
    }

    /** Who has locked tomorrow's category with a "Velg MOL" token, if anyone - read fresh, since the Activities app sets it behind the bot's back. */
    private async getMolLock(slot: MolSlot): Promise<IMoreOrLessLock | null> {
        const lock = await this.client.database.getStorage().then((s) => MoreOrLess.slotState(s, slot).forcedNextBy)
        return lock ?? null
    }

    /** Rebuilds the posted results message (if this process posted it) so a category's buttons are disabled the moment a token is used. */
    private async refreshVoteMessage(lockedBy: IMoreOrLessLock | null) {
        if (!lockedBy) return
        await this.editResultsMessage(this.voteMessage)
    }

    /** The ban-vote buttons on the 05:00 "gårsdagens kategori" message - one per category that can be banned. Only the users who played a category may vote to ban it. */
    static buildBanVoteButtonRow(banVotes: IMoreOrLessBanVote[]): ActionRowBuilder<ButtonBuilder> {
        const twoCategories = GameValues.moreOrLess.twoMOLCategories
        return new ActionRowBuilder<ButtonBuilder>().addComponents(
            banVotes.map(
                (banVote) =>
                    new ButtonBuilder({
                        custom_id: `MORE_OR_LESS_BAN_CATEGORY${MoreOrLess.slotTag(banVote.slot ?? 'short')}`,
                        style: ButtonStyle.Danger,
                        label: banVote.banned
                            ? `${twoCategories ? MoreOrLess.buttonTitle(banVote.title) : 'Kategorien'} er bannet!`
                            : `Ban ${twoCategories ? MoreOrLess.buttonTitle(banVote.title) : 'gårsdagens kategori'} (${banVote.votes.length}/${banVote.eligibleVoters.length})`,
                        disabled: !!banVote.banned,
                        type: 2,
                    })
            )
        )
    }

    /** Automatically posts the daily More or Less results to the dedicated thread at 18:00, along with a vote for tomorrow's category -
     * every category in the one message, each with its own vote. */
    public async sendScheduledResults(): Promise<void> {
        if (!this.game) return
        const storage = await this.client.database.getStorage()
        const blacklist = this.getBlacklist(storage)
        const votes: Partial<Record<MolSlot, IMoreOrLessVote>> = {}
        const updates: Record<string, unknown> = {}
        for (const slot of MoreOrLess.slots()) {
            try {
                const candidates = await MoreOrLess.pickValidGames(3, MoreOrLess.slotState(storage, slot).previous ?? [], blacklist, slot)
                if (candidates.length > 0) votes[slot] = { candidates, votes: {} }
            } catch (e) {
                this.messageHelper.sendLogMessage(`MOL-avstemning (${MoreOrLess.slotLabel(slot)}) feilet: ${e}`)
            }
            Object.assign(updates, MoreOrLess.slotUpdates(slot, { vote: votes[slot] ?? null }))
        }
        await this.client.database.updateData(updates)

        const { embeds, components } = await this.buildResultsMessage(votes)
        this.voteMessage = await this.messageHelper.sendMessage(ThreadIds.MORE_OR_LESS, { embeds, components })
    }

    /** Tells a user who clicked a vote button on a message that's gone stale (the category got locked after it was posted), and fixes the message. */
    private async rejectVoteIfLocked(interaction: BtnInteraction, slot: MolSlot): Promise<boolean> {
        const lockedBy = await this.getMolLock(slot)
        if (!lockedBy) return false
        this.messageHelper.replyToInteraction(interaction, `Morgendagens kategori har blitt bestemt av ${MentionUtils.mentionUser(lockedBy.id)}.`, { ephemeral: true })
        await this.editResultsMessage(interaction.message)
        return true
    }

    /** Title to use in logs/messages for a vote candidate - never the real title for the hidden 3rd (mystery) candidate. */
    private candidateLogName(vote: IMoreOrLessVote, slug: string): string {
        const isMystery = vote.candidates.findIndex((c) => c.slug === slug) === 2
        if (isMystery) return 'Mysteriekategori'
        return vote.candidates.find((c) => c.slug === slug)?.title ?? slug
    }

    private async castVote(interaction: BtnInteraction) {
        const [, choice, slotId] = interaction.customId.split(';')
        const slot = MoreOrLess.parseSlot(slotId)
        const storage = await this.client.database.getStorage()
        const vote = MoreOrLess.slotState(storage, slot).vote
        if (!vote) {
            return this.messageHelper.replyToInteraction(interaction, 'Avstemningen for morgendagens kategori er ikke lenger åpen.', { ephemeral: true })
        }
        if (await this.rejectVoteIfLocked(interaction, slot)) return
        vote.votes = vote.votes ?? {} // firebase drops empty objects, so a freshly created vote may come back without `votes`
        vote.votes[interaction.user.id] = choice
        await this.client.database.updateData(MoreOrLess.slotUpdates(slot, { vote }))

        this.messageHelper.sendLogMessage(`${interaction.user.username} stemte for ${this.candidateLogName(vote, choice)}${MoreOrLess.slotSuffix(slot)}`)

        interaction.deferUpdate()
        await this.editResultsMessage(interaction.message, { [slot]: vote })
    }

    /** Toggles the calling user's blacklist vote for a single candidate. Unlike the category vote, a user can blacklist any number of candidates. */
    private async castBlacklistVote(interaction: BtnInteraction) {
        const [, choice, slotId] = interaction.customId.split(';')
        const slot = MoreOrLess.parseSlot(slotId)
        const storage = await this.client.database.getStorage()
        const vote = MoreOrLess.slotState(storage, slot).vote
        if (!vote) {
            return this.messageHelper.replyToInteraction(interaction, 'Avstemningen for morgendagens kategori er ikke lenger åpen.', { ephemeral: true })
        }
        if (await this.rejectVoteIfLocked(interaction, slot)) return
        if (!vote.votes?.[interaction.user.id]) {
            return this.messageHelper.replyToInteraction(interaction, 'Du må stemma på ein kategori før du kan velga stemma for å blacklista', {
                ephemeral: true,
            })
        }
        vote.blacklistVotes = vote.blacklistVotes ?? {} // firebase drops empty objects, so a freshly created vote may come back without `blacklistVotes`
        const userBlacklistVotes = vote.blacklistVotes[interaction.user.id] ?? []
        const alreadyVoted = userBlacklistVotes.includes(choice)
        vote.blacklistVotes[interaction.user.id] = alreadyVoted ? userBlacklistVotes.filter((slug) => slug !== choice) : [...userBlacklistVotes, choice]
        await this.client.database.updateData(MoreOrLess.slotUpdates(slot, { vote }))

        this.messageHelper.sendLogMessage(
            `${interaction.user.username} stemte ${alreadyVoted ? 'ikke lenger' : ''} for å blackliste ${this.candidateLogName(vote, choice)}`
        )

        interaction.deferUpdate()
        await this.editResultsMessage(interaction.message, { [slot]: vote })
    }

    /** Lets a user who played the category that just closed (posted at 05:00) vote to permanently blacklist it. Goes through once every eligible voter agrees. */
    private async castBanVote(interaction: BtnInteraction) {
        const slot = MoreOrLess.parseSlot(interaction.customId.split(';')[1])
        const storage = await this.client.database.getStorage()
        const banVote = MoreOrLess.slotState(storage, slot).banVote
        if (!banVote || banVote.banned) {
            interaction.deferUpdate()
            return
        }
        if (!banVote.eligibleVoters.includes(interaction.user.id)) {
            return this.messageHelper.replyToInteraction(interaction, 'Bare de som spilte denne kategorien kan stemme på å banne den.', { ephemeral: true })
        }
        banVote.votes = banVote.votes ?? []
        const alreadyVoted = banVote.votes.includes(interaction.user.id)
        banVote.votes = alreadyVoted ? banVote.votes.filter((id) => id !== interaction.user.id) : [...banVote.votes, interaction.user.id]

        const shouldBan = banVote.votes.length === banVote.eligibleVoters.length && banVote.votes.length >= MoreOrLess.minVotersToBlacklist
        const updates = MoreOrLess.slotUpdates(slot, { banVote })
        if (shouldBan) {
            banVote.banned = true
            const existing = storage.moreOrLess.blacklist ?? []
            if (!existing.includes(banVote.slug)) updates['/other/moreOrLess/blacklist'] = [...existing, banVote.slug]
        }
        await this.client.database.updateData(updates)

        this.messageHelper.sendLogMessage(
            `${interaction.user.username} stemte ${alreadyVoted ? 'ikke lenger ' : ''}for å banne ${banVote.title}${
                shouldBan ? ' - kategorien er nå blacklistet!' : ''
            }`
        )

        interaction.deferUpdate()
        // Only the categories whose button is on this message - one posted before the categories shared a message has just its own
        const idsOnMessage = JSON.stringify(interaction.message.components.map((c) => c.toJSON()))
        const banVotes = MoreOrLess.slots()
            .map((s) => (s === slot ? banVote : MoreOrLess.slotState(storage, s).banVote))
            .filter((b): b is IMoreOrLessBanVote => !!b && idsOnMessage.includes(`"MORE_OR_LESS_BAN_CATEGORY${MoreOrLess.slotTag(b.slot ?? 'short')}"`))
        await interaction.message.edit({ components: [MoreOrLess.buildBanVoteButtonRow(banVotes)] })
    }

    private wipeGames() {
        this.userGames.clear()
        return true
    }

    // eslint-disable-next-line require-await
    async onTimedEvent(): Promise<IOnTimedEvent> {
        return { daily: [() => this.wipeGames()], weekly: [], hourly: [] }
    }

    getAllInteractions(): IInteractionElement {
        return {
            commands: {
                interactionCommands: [
                    {
                        commandName: 'moreorless',
                        command: (rawInteraction: ChatInteraction) => {
                            const cmd = rawInteraction.options.getSubcommand()
                            if (cmd === 'spill') this.messageHelper.replyToInteraction(rawInteraction, 'Denne er nå flyttet til /daily')
                            else if (cmd === 'resultater') this.revealResults(rawInteraction)
                        },
                    },
                ],
                buttonInteractionComands: [
                    {
                        commandName: 'MORE_OR_LESS_START',
                        command: (rawInteraction: BtnInteraction) => {
                            this.startGame(rawInteraction)
                        },
                    },
                    {
                        commandName: 'MORE_OR_LESS_GUESS',
                        command: (rawInteraction: BtnInteraction) => {
                            this.guess(rawInteraction)
                        },
                    },
                    {
                        commandName: 'MORE_OR_LESS_TRY_AGAIN',
                        command: (rawInteraction: BtnInteraction) => {
                            this.setupGame(rawInteraction)
                        },
                    },
                    {
                        commandName: 'MORE_OR_LESS_VOTE',
                        command: (rawInteraction: BtnInteraction) => {
                            this.castVote(rawInteraction)
                        },
                    },
                    {
                        commandName: 'MORE_OR_LESS_BLACKLIST',
                        command: (rawInteraction: BtnInteraction) => {
                            this.castBlacklistVote(rawInteraction)
                        },
                    },
                    {
                        commandName: 'MORE_OR_LESS_BAN_CATEGORY',
                        command: (rawInteraction: BtnInteraction) => {
                            this.castBanVote(rawInteraction)
                        },
                    },
                ],
            },
        }
    }
}

const startBtnRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder({
        custom_id: `MORE_OR_LESS_START`,
        style: ButtonStyle.Success,
        label: `Start`,
        disabled: false,
        type: 2,
    })
)

const guessBtnRow = (gameId: string, btnMore: string = 'More', btnLess: string = 'Less') =>
    new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder({
            custom_id: `MORE_OR_LESS_GUESS;less;${gameId}`,
            style: ButtonStyle.Primary,
            label: btnLess,
            disabled: false,
            emoji: { name: 'arrow_d', id: '1331548470854684702' },
            type: 2,
        }),
        new ButtonBuilder({
            custom_id: `MORE_OR_LESS_GUESS;more;${gameId}`,
            style: ButtonStyle.Danger,
            label: btnMore,
            disabled: false,
            emoji: { name: 'arrow_u', id: '1331548537716080661' },
            type: 2,
        })
    )

const playAgainBtnRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
    new ButtonBuilder({
        custom_id: `MORE_OR_LESS_TRY_AGAIN`,
        style: ButtonStyle.Success,
        label: `Play again`,
        disabled: false,
        type: 2,
    })
)
