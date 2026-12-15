import { ApplicationEmojiManager } from 'discord.js'
import * as fs from 'fs'
import sharp from 'sharp'
import { MazariniClient } from '../client/MazariniClient'
import { hpCCG } from '../commands/ccg/cards/hpCCG'
import { mazariniCCG } from '../commands/ccg/cards/mazariniCCG'
import { swCCG } from '../commands/ccg/cards/swCCG'
import { Mastermind } from '../commands/games/mastermind'
import { MoreOrLess } from '../commands/games/moreOrLess'
import { GameValues } from '../general/values'
import { CCGCardGenerator } from '../helpers/ccgCardGenerator'
import { ImageGenerationHelper } from '../helpers/imageGenerationHelper'
import { generateDailyHubChallenges } from '../Jobs/dailyHubChallengesJob'
import { RandomUtils } from '../utils/randomUtils'
import {
    ICCGDeck,
    ILootbox,
    ILootSeries,
    ILootSeriesInventoryArt,
    ILootStats,
    ILootStatsColorCounter,
    ILuckyWheelReward,
    IPityTracker,
    ItemColor,
    ItemRarity,
    IUserLoot,
    IUserLootItem,
    IUserLootSeries,
    LootboxQuality,
    LuckyWheelRewardType,
    MazariniUser,
} from '../interfaces/database/databaseInterface'

export class Scripts {
    private client: MazariniClient

    constructor(client: MazariniClient) {
        this.client = client
    }

    public setLuckyWheelRewards() {
        this.client.database.updateStorage({ luckyWheel: luckyWheelRewards })
    }

    public async prepareNewSeries() {
        const users = await this.client.database.getAllUsers()
        // await this.updateLootSeries()
        // await this.initializeNewInventories()
        const usersWithLoot = users.filter((user) => (user.collectables?.length ?? 0) > 0)
        for (const user of usersWithLoot) {
            await this.generateNewLootInventory(user)
            // await this.setInventoryUrls(user)
        }
        // await this.resetChipsAndPerks()
        // this.client.database.saveDeathrollPot(0)
        // this.client.cache.deathrollPot = 0
    }

    public async addShardsToAllUsers(amount: number) {
        const users = await this.client.database.getAllUsers()
        await Promise.all(
            users.map((user) => {
                user.ccg = { ...user.ccg, shards: (user.ccg?.shards ?? 0) + amount }
                return this.client.database.updateUser(user)
            })
        )
    }

    /** Economy reset: chips, shards and daily back to start, and every token and effect gone (DPN and other buffs, DOND tokens, Velg MOL tokens).
     * The day's daily-hub puzzles and Mastermind code are replaced too - with everyone's progress wiped, the old ones could be solved again from memory. */
    public async resetChipsAndShardsAndDaily() {
        await this.regenerateDailyTasks()
        const users = await this.client.database.getAllUsers()
        for (const user of users) {
            user.chips = 5000
            user.ccg = { ...user.ccg, shards: 50 }
            user.daily = { ...user.daily, claimedToday: false }
            user.dailySpins = 1
            user.dailyGameStats = {}
            user.effects = { positive: {}, negative: {} }
            user.dondTokens = {}
            user.molTokens = 0
            await this.client.database.updateUser(user)
        }
    }

    /** Removes every user's blackjack "Deal på ny" (DPN). Goes through updateUser so the user cache stays in step.
     * Returns how many users had any, and how many redeals were removed in total. */
    public async wipeBlackjackRedeals(): Promise<{ wiped: number; total: number }> {
        const users = await this.client.database.getAllUsers()
        let wiped = 0
        let total = 0
        for (const user of users) {
            const redeals = user.effects?.positive?.blackjackReDeals
            if (redeals === undefined) continue
            if (redeals > 0) {
                wiped++
                total += redeals
            }
            delete user.effects.positive.blackjackReDeals
            await this.client.database.updateUser(user)
        }
        return { wiped, total }
    }

    /** New flag/outline/capital puzzles and a new Mastermind code, the same as the daily job makes */
    public async regenerateDailyTasks() {
        const users = await this.client.database.getAllUsers()
        const status = await generateDailyHubChallenges(this.client, users)
        if (status !== 'success') throw new Error('Klarte ikke å lage nye daily hub-utfordringer')
        const solution = Array.from({ length: GameValues.mastermind.codeLength }, () => RandomUtils.getRandomItemFromList(Mastermind.colors))
        if (this.client.cache) this.client.cache.mastermindSolution = solution
        this.client.database.setMastermindSolution(solution)
    }

    public async resetChipsAndPerks() {
        const users = await this.client.database.getAllUsers()
        for (const user of users) {
            user.effects = {
                positive: {},
                negative: {},
            }
            user.chips = 10000
            user.daily = { ...user.daily, streak: 0, claimedToday: false }
            user.jail = { ...user.jail, daysInJail: 0, jailState: 'none' }
            // user.ccg = { ...user.ccg, shards: 500, pitySinceLastLegendary: 0, weeklyShardsEarned: 0 }
            await this.client.database.updateUser(user)
        }
    }

    /**
     * HP CCG wipe + economy reset for ALL users:
     *  - remove every HP card from inventories
     *  - shards -> 300 (everyone)
     *  - 2 Bertie Bott's added back for anyone who has played CCG before
     *  - chips -> 10000
     *  - daily streak -> 0
     *  - released from jail
     * NB: HP cards remaining in a user's saved decks will make those decks invalid until rebuilt.
     */
    public async wipeHpCardsAndReset() {
        const users = await this.client.database.getAllUsers()
        let hpWiped = 0
        let bertiesGiven = 0
        for (const user of users) {
            // Capture CCG history BEFORE mutating ccg — resetting shards below creates user.ccg for everyone
            const playedCCG = this.hasPlayedCCG(user)

            // 1. Remove ALL HP cards
            if (user.loot?.hpCCG) {
                user.loot.hpCCG.inventory = structuredClone(defaultInventory)
                hpWiped++
            }

            // 2. Shards -> 300 for everyone
            user.ccg = { ...user.ccg, shards: 300 }

            // 3. Give returning CCG players 2 Bertie Bott's back
            if (playedCCG) {
                if (!user.loot) user.loot = {}
                if (!user.loot.hpCCG) {
                    user.loot.hpCCG = {
                        name: 'hpCCG',
                        pityLevel: structuredClone(defaultPityLevel),
                        inventory: structuredClone(defaultInventory),
                        stats: structuredClone(defaultLootStats),
                    }
                }
                user.loot.hpCCG.inventory.epic.items.push({
                    name: 'hp_bertie_botts_n',
                    series: 'hpCCG',
                    rarity: ItemRarity.Epic,
                    color: ItemColor.None,
                    amount: 2,
                    isCCG: true,
                })
                bertiesGiven++
            }

            // 4. Chips -> 10000
            user.chips = 10000

            // 5. Daily -> 0
            user.daily = { ...user.daily, streak: 0, claimedToday: false }

            // 6. Release from jail
            user.jail = { ...user.jail, daysInJail: 0, jailState: 'none', attemptedJailbreaks: 0, timesJailedToday: 0, attemptedFrameJobs: 0 }

            await this.client.database.updateUser(user)

            // Invalidate the cached /ccg inventory image so it regenerates from the wiped data on next view
            const inventoryPath = CCGCardGenerator.getUserInventoryPath(user, 'hpCCG')
            if (fs.existsSync(inventoryPath)) fs.unlinkSync(inventoryPath)
        }
        return { total: users.length, hpWiped, bertiesGiven }
    }

    /** True if the user has ever engaged with CCG (has a ccg data object or any CCG loot) */
    private hasPlayedCCG(user: MazariniUser): boolean {
        if (user.ccg) return true
        const ccgSeries: (keyof IUserLoot)[] = ['mazariniCCG', 'swCCG', 'hpCCG']
        return ccgSeries.some((series) => {
            const inventory = user.loot?.[series]?.inventory
            if (!inventory) return false
            return [inventory.common, inventory.rare, inventory.epic, inventory.legendary].some((rarity) => (rarity?.items?.length ?? 0) > 0)
        })
    }

    public async makeRevealGif() {
        const igh = new ImageGenerationHelper(this.client)
        for (const item of lootfice) {
            for (const color of [ItemColor.None, ItemColor.Silver, ItemColor.Gold, ItemColor.Diamond]) {
                console.log(item.rarity, ' - ', item.name, ` (${color})`)
                const lootItem = { name: item.name, series: 'lootfice', rarity: item.rarity, color: color, amount: 1 }
                const reveal = await igh.generateRevealGifForCollectable(lootItem, item.background)
                this.client.database.uploadLootGif(`loot/lootfice/${item.name}_${color}.webp`, reveal)
            }
        }
    }

    public async uploadLootApplicationEmojis() {
        const appEmoji: ApplicationEmojiManager = this.client.application.emojis
        const appEmojis = await appEmoji.fetch()
        const igh = new ImageGenerationHelper(this.client)
        for (const item of lootfice) {
            for (const color of [ItemColor.None, ItemColor.Silver, ItemColor.Gold, ItemColor.Diamond]) {
                const name = `lootfice_${item.name}_${color.charAt(0)}` // Change for CCG
                const emojiObj = appEmojis.find((emoji) => emoji.name == name)
                if (!emojiObj) {
                    console.log(item.rarity, ' - ', item.name, ` (${color})`)
                    const lootItem = { name: item.name, series: 'lootfice', rarity: item.rarity, color: color, amount: 1 }
                    const emoji = await igh.makeApplicationEmoji(lootItem)
                    appEmoji.create({ name: name, attachment: emoji })
                }
            }
        }
    }

    public async updateLootSeriesAndPacks() {
        const packs = (await this.client.database.getLootpacks()) ?? new Array<ILootbox>()
        if (!packs.some((pack) => pack.name === basicLootPack.name)) packs.push(basicLootPack)
        this.client.database.setLootpacks(packs)
        const allSeries = await this.client.database.getLootboxSeries()
        if (!allSeries.some((series) => series.name === mazariniCCG_series.name)) allSeries.push(mazariniCCG_series)
        if (!allSeries.some((series) => series.name === swCCG_series.name)) allSeries.push(swCCG_series)
        if (!allSeries.some((series) => series.name === hpCCG_series.name)) allSeries.push(hpCCG_series)
        this.client.database.setLootSeries(allSeries)
    }

    public async updateLootSeries() {
        const allSeries = await this.client.database.getLootboxSeries()
        if (!allSeries.some((series) => series.name === lootfice_series.name)) allSeries.push(lootfice_series)
        this.client.database.setLootSeries(allSeries)
    }

    /** Adds the KJLU series, or updates its item lists and names if it's already there (keeps added date and unobtainable holder).
     * Being the newest series makes it the default - so everyone's old "default loot series" setting is cleared too. */
    public async addKjluSeries() {
        const users = await this.client.database.getAllUsers()
        for (const user of users) {
            const movedLoot = this.moveKjcuLootToKjlu(user)
            const hadSetting = !!user.userSettings?.activeLootSeries
            if (hadSetting) user.userSettings.activeLootSeries = ''
            if (movedLoot || hadSetting) await this.client.database.updateUser(user)
        }
        // 'kjcu' was the series' name before launch - if the old version of this script added it, it's replaced (keeping its added date and holder)
        const current = (await this.client.database.getLootboxSeries()) ?? []
        const old = current.find((series) => series.name === 'kjcu')
        const allSeries = current.filter((series) => series.name !== 'kjcu')
        const existing = allSeries.find((series) => series.name === kjlu_series.name) ?? old
        const series = { ...kjlu_series, added: existing?.added ?? kjlu_series.added, unobtainableHolder: existing?.unobtainableHolder ?? '' }
        const hasKjlu = allSeries.some((s) => s.name === series.name)
        this.client.database.setLootSeries(hasKjlu ? allSeries.map((s) => (s.name === series.name ? series : s)) : [...allSeries, series])
    }

    /** Adds Mazarini Loot 2.0 (or updates its items, keeping the added date), uploads its application emojis from the motives,
     * and clears everyone's chosen loot series so the newest series - this one - becomes the default. Returns how many emojis were uploaded */
    public async addMazarini2Series(): Promise<number> {
        const allSeries = (await this.client.database.getLootboxSeries()) ?? []
        const existing = allSeries.find((series) => series.name === mazarini2_series.name)
        const series = { ...mazarini2_series, added: existing?.added ?? mazarini2_series.added }
        this.client.database.setLootSeries(existing ? allSeries.map((s) => (s.name === series.name ? series : s)) : [...allSeries, series])

        const users = await this.client.database.getAllUsers()
        for (const user of users.filter((u) => !!u.userSettings?.activeLootSeries)) {
            user.userSettings.activeLootSeries = ''
            await this.client.database.updateUser(user)
        }

        const appEmojis = await this.client.application.emojis.fetch()
        let uploaded = 0
        for (const id of [...series.common, ...series.rare, ...series.epic, ...series.legendary]) {
            const name = `${series.name}_${id}_n`
            if (appEmojis.some((emoji) => emoji.name === name)) continue
            const motive = fs.readFileSync(`res/loot/${series.name}/motives/${id}_n.png`)
            const emoji = await sharp(motive).resize({ width: 128, height: 128, fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer()
            await this.client.application.emojis.create({ name, attachment: emoji })
            uploaded++
        }
        return uploaded
    }

    /** Moves anything a user got while the series was called 'kjcu' (items, stats, pity, background) over to 'kjlu'. Returns whether anything moved. */
    private moveKjcuLootToKjlu(user: MazariniUser): boolean {
        const old = (user.loot as any)?.kjcu as IUserLootSeries | undefined
        if (!old) return false
        const renamed = (items?: IUserLootItem[]) => (items ?? []).map((item) => ({ ...item, series: 'kjlu' }))
        const target = user.loot.kjlu
        if (!target) {
            user.loot.kjlu = { ...old, name: 'kjlu' }
            for (const rarity of ['common', 'rare', 'epic', 'legendary']) {
                if (old.inventory?.[rarity]) user.loot.kjlu.inventory[rarity] = { items: renamed(old.inventory[rarity].items), img: '' } // images are regenerated
            }
        } else {
            // both exist (someone played under both names): keep kjlu's entry and add the old items to it
            for (const rarity of ['common', 'rare', 'epic', 'legendary']) {
                const merged = [...(target.inventory?.[rarity]?.items ?? [])]
                for (const item of renamed(old.inventory?.[rarity]?.items)) {
                    const same = merged.find((m) => m.name === item.name && m.color === item.color)
                    if (same) same.amount += item.amount
                    else merged.push(item)
                }
                target.inventory[rarity] = { items: merged, img: '' }
            }
        }
        delete (user.loot as any).kjcu
        return true
    }

    public setLootPacks() {
        this.client.database.setLootpacks([basicLootPack, premiumLootPack])
    }

    public setCCGCards() {
        this.client.database.updateStorage({
            ccg: {
                mazariniCCG: mazariniCCG,
                swCCG: swCCG,
                hpCCG: hpCCG,
            },
        })
    }

    /** One-time migration: pushes the old hardcoded More or Less blacklist into firebase (storage.moreOrLess.blacklist),
     * merged with whatever is already there, so previously-blacklisted categories can't reappear once the code-side list is removed. */
    public async seedMoreOrLessBlacklist(): Promise<string[]> {
        const storage = await this.client.database.getStorage()
        const merged = Array.from(new Set([...(storage.moreOrLess.blacklist ?? []), ...MoreOrLess.defaultBlacklistSeed]))
        await this.client.database.updateStorage({
            moreOrLess: {
                ...storage.moreOrLess,
                blacklist: merged,
            },
        })
        return merged
    }

    public updateCCGSeries() {
        this.setCCGCards()
        this.client.database.updateLootboxSeries(mazariniCCG_series)
        this.client.database.updateLootboxSeries(swCCG_series)
        this.client.database.updateLootboxSeries(hpCCG_series)
    }

    public async initializeHpCCGInventory() {
        const users = await this.client.database.getAllUsers()
        for (const user of users) {
            if (!user.loot?.hpCCG) {
                user.loot = {
                    ...user.loot,
                    hpCCG: {
                        name: 'hpCCG',
                        pityLevel: structuredClone(defaultPityLevel),
                        inventory: structuredClone(defaultInventory),
                        stats: structuredClone(defaultLootStats),
                    },
                }
                await this.client.database.updateUser(user)
            }
        }
    }

    public async resetSwCCGInventory() {
        const users = await this.client.database.getAllUsers()
        const usersWithSwCCG = users.filter((user) => user.loot?.swCCG)
        for (const user of usersWithSwCCG) {
            user.loot.swCCG = {
                name: 'swCCG',
                pityLevel: structuredClone(defaultPityLevel),
                inventory: structuredClone(defaultInventory),
                stats: structuredClone(defaultLootStats),
            }
            await this.client.database.updateUser(user)
        }
    }

    public async refactorUserLoot(user: MazariniUser) {
        const mazarini: IUserLootSeries = {
            name: 'mazarini',
            inventoryArt: undefined,
            pityLevel: structuredClone(defaultPityLevel),
            inventory: structuredClone(defaultInventory),
            stats: structuredClone(defaultLootStats),
        }
        const sw: IUserLootSeries = {
            name: 'sw',
            inventoryArt: undefined,
            pityLevel: structuredClone(defaultPityLevel),
            inventory: structuredClone(defaultInventory),
            stats: structuredClone(defaultLootStats),
        }
        const hp: IUserLootSeries = {
            name: 'hp',
            inventoryArt: undefined,
            pityLevel: structuredClone(defaultPityLevel),
            inventory: structuredClone(defaultInventory),
            stats: structuredClone(defaultLootStats),
        }
        const lotr: IUserLootSeries = {
            name: 'lotr',
            inventoryArt: undefined,
            pityLevel: structuredClone(defaultPityLevel),
            inventory: structuredClone(defaultInventory),
            stats: structuredClone(defaultLootStats),
        }
        const mazariniCCG: IUserLootSeries = {
            name: 'mazariniCCG',
            pityLevel: user.loot.mazariniCCG?.pityLevel ?? structuredClone(defaultPityLevel),
            inventory: user.loot.mazariniCCG?.inventory ?? structuredClone(defaultInventory),
            stats: user.loot.mazariniCCG?.stats ?? structuredClone(defaultLootStats),
        }
        const loot: IUserLoot = { mazarini: mazarini, sw: sw, hp: hp, lotr: lotr, mazariniCCG: mazariniCCG }
        if (user.collectables) {
            for (const item of user.collectables) {
                loot[item.series]['inventory'][item.rarity]['items'].push(item)
            }
        }
        user.loot = loot
        await this.client.database.updateUser(user)
    }

    public async initializeNewInventories() {
        const users = (await this.client.database.getAllUsers()).filter((user) => (user.collectables?.length ?? 0) > 0)
        for (const user of users) {
            const lootfice: IUserLootSeries = {
                name: 'lootfice',
                pityLevel: user.loot.lootfice?.pityLevel ?? structuredClone(defaultPityLevel),
                inventory: user.loot.lootfice?.inventory ?? structuredClone(defaultInventory),
                stats: user.loot.lootfice?.stats ?? structuredClone(defaultLootStats),
            }
            user.loot = { ...user.loot, lootfice: lootfice }
            // user.loot.lootfice = lootfice
            // user.ccg = { ...user.ccg, decks: [startingDeck] }
            await this.client.database.updateUser(user)
        }
    }

    public async generateNewLootInventory(user: MazariniUser) {
        const seriess = await this.client.database.getLootboxSeries()
        const imgGen = new ImageGenerationHelper(this.client)
        for (const series of seriess) {
            if (series.name === 'lootfice') {
                const common = await imgGen.generateImageForCollectablesRarity(user, series, ItemRarity.Common)
                this.client.database.uploadUserInventory(user, `${series.name}/common.png`, common)

                const rare = await imgGen.generateImageForCollectablesRarity(user, series, ItemRarity.Rare)
                this.client.database.uploadUserInventory(user, `${series.name}/rare.png`, rare)

                const epic = await imgGen.generateImageForCollectablesRarity(user, series, ItemRarity.Epic)
                this.client.database.uploadUserInventory(user, `${series.name}/epic.png`, epic)

                const legendary = await imgGen.generateImageForCollectablesRarity(user, series, ItemRarity.Legendary)
                this.client.database.uploadUserInventory(user, `${series.name}/legendary.png`, legendary)
            }
        }
    }

    public async uploadInventoryArts() {
        const series = (await this.client.database.getLootboxSeries()).find((serie) => serie.name === 'lotr')
        series.inventoryArts = lotrInventoryArts
        this.client.database.updateLootboxSeries(series)
    }

    public async setInventoryUrls(user: MazariniUser) {
        for (const series of ['mazarini', 'sw', 'hp', 'lotr']) {
            const commonUrl = await this.client.database.getUserInventory(user, series, ItemRarity.Common)
            user.loot[series]['inventory']['common']['img'] = commonUrl

            const rareUrl = await this.client.database.getUserInventory(user, series, ItemRarity.Rare)
            user.loot[series]['inventory']['rare']['img'] = rareUrl

            const epicUrl = await this.client.database.getUserInventory(user, series, ItemRarity.Epic)
            user.loot[series]['inventory']['epic']['img'] = epicUrl

            const legendaryUrl = await this.client.database.getUserInventory(user, series, ItemRarity.Legendary)
            user.loot[series]['inventory']['legendary']['img'] = legendaryUrl

            this.client.database.updateUser(user)
        }
    }
}

const defaultInventory = {
    common: { img: '', items: new Array<IUserLootItem>() },
    rare: { img: '', items: new Array<IUserLootItem>() },
    epic: { img: '', items: new Array<IUserLootItem>() },
    legendary: { img: '', items: new Array<IUserLootItem>() },
}

const defaultPityLevel: IPityTracker = {
    level: 0,
    consequtiveDuplicates: 0,
    chipsSinceNonDuplicate: 0,
}

const lootColorStats: ILootStatsColorCounter = {
    none: 0,
    silver: 0,
    gold: 0,
    diamond: 0,
}

const defaultLootStats: ILootStats = {
    chipsSpent: 0,
    chestsOpened: {
        basic: 0,
        premium: 0,
        elite: 0,
        special: 0,
    },
    boxesOpened: {
        basic: 0,
        premium: 0,
        elite: 0,
        special: 0,
    },
    rarities: {
        common: structuredClone(lootColorStats),
        rare: structuredClone(lootColorStats),
        epic: structuredClone(lootColorStats),
        legendary: structuredClone(lootColorStats),
    },
    trades: {
        in: 0,
        up: 0,
    },
    achievements: {
        daysWithUnobtainable: 0,
    },
}

const mazariniCCG_series: ILootSeries = {
    name: 'mazariniCCG',
    added: new Date('2024-01-01'),
    common: mazariniCCG.filter((c) => c.rarity === ItemRarity.Common).map((c) => c.id),
    rare: mazariniCCG.filter((c) => c.rarity === ItemRarity.Rare).map((c) => c.id),
    epic: mazariniCCG.filter((c) => c.rarity === ItemRarity.Epic).map((c) => c.id),
    legendary: mazariniCCG.filter((c) => c.rarity === ItemRarity.Legendary).map((c) => c.id),
    hasColor: false,
    hasUnobtainable: false,
    isCCG: true,
}

const swCCG_series: ILootSeries = {
    name: 'swCCG',
    added: new Date('2024-06-01'),
    common: swCCG.filter((c) => c.rarity === ItemRarity.Common).map((c) => c.id),
    rare: swCCG.filter((c) => c.rarity === ItemRarity.Rare).map((c) => c.id),
    epic: swCCG.filter((c) => c.rarity === ItemRarity.Epic).map((c) => c.id),
    legendary: swCCG.filter((c) => c.rarity === ItemRarity.Legendary).map((c) => c.id),
    hasColor: false,
    hasUnobtainable: false,
    isCCG: true,
}

const hpCCG_series: ILootSeries = {
    name: 'hpCCG',
    added: new Date('2025-01-01'),
    common: hpCCG.filter((c) => c.rarity === ItemRarity.Common).map((c) => c.id),
    rare: hpCCG.filter((c) => c.rarity === ItemRarity.Rare).map((c) => c.id),
    epic: hpCCG.filter((c) => c.rarity === ItemRarity.Epic).map((c) => c.id),
    legendary: hpCCG.filter((c) => c.rarity === ItemRarity.Legendary).map((c) => c.id),
    hasColor: false,
    hasUnobtainable: true,
    isCCG: true,
}

const lotr_series: ILootSeries = {
    name: 'lotr',
    added: new Date(),
    common: [
        'barlinman_butterbur',
        'pj_cameo',
        'grima_wormtongue',
        'sharku',
        'ugluk',
        'elven_brooch',
        'lembas_bread',
        'bag_end',
        'meduseld',
        'gondor_shield',
        'shagrat',
        'elven_shield',
        'brego',
        'gamling',
        'hama',
        'farmer_maggot',
        'gaffer_gamgee',
        'l_s_baggins',
        'odo_proudfoot',
        'rosie_cotton',
    ],
    rare: [
        'grond',
        'king_of_the_dead',
        'grishnakh',
        'snaga',
        'treebeard',
        'haldir',
        'argonath',
        'black_gate',
        'minas_morgul',
        'eighth_nazgul',
        'fell_beast',
        'gothmog',
        'ninth_nazgul',
        'seventh_nazgul',
        'sixth_nazgul',
        'crown_of_gondor',
        'horn_of_gondor',
        'gorbag',
        'sting',
        'eowyn',
    ],
    epic: [
        'gandalf_the_gray',
        'lurtz',
        'palantir',
        'celeborn',
        'light_of_earendil',
        'helms_deep',
        'mount_doom',
        'orthanc',
        'fifth_nazgul',
        'fourth_nazgul',
        'second_nazgul',
        'third_nazgul',
        'denethor',
        'isildur',
        'shelob',
        'balrog',
        'arwen',
        'shards_of_narsil',
        'eomer',
        'bilbo',
    ],
    legendary: [
        'aragorn',
        'boromir',
        'gandalf_the_white',
        'gimli',
        'legolas',
        'frodo',
        'merry',
        'pippin',
        'samwise',
        'anduril',
        'saruman',
        'galadriel',
        'barad_dur',
        'witch_king',
        'faramir',
        'staff_of_gandalf',
        'sauron',
        'gollum',
        'elrond',
        'theoden',
    ],
    hasColor: false,
    hasUnobtainable: false,
    unobtainableHolder: '',
}

const lootfice: gifTemplate[] = [
    // Legendary
    { name: 'michael', background: 'office', rarity: ItemRarity.Legendary },
    { name: 'dwight', background: 'office', rarity: ItemRarity.Legendary },
    { name: 'jim', background: 'office', rarity: ItemRarity.Legendary },
    { name: 'pam', background: 'office', rarity: ItemRarity.Legendary },
    { name: 'robert_california', background: 'office', rarity: ItemRarity.Legendary },

    // Epic
    { name: 'gabe', background: 'office', rarity: ItemRarity.Epic },
    { name: 'darryl', background: 'office', rarity: ItemRarity.Epic },
    { name: 'creed', background: 'office', rarity: ItemRarity.Epic },
    { name: 'david_wallace', background: 'office', rarity: ItemRarity.Epic },
    { name: 'ryan', background: 'office', rarity: ItemRarity.Epic },

    // Rare
    { name: 'kelly', background: 'office', rarity: ItemRarity.Rare },
    { name: 'oscar', background: 'office', rarity: ItemRarity.Rare },
    { name: 'stanley', background: 'office', rarity: ItemRarity.Rare },
    { name: 'andy', background: 'office', rarity: ItemRarity.Rare },
    { name: 'kevin', background: 'office', rarity: ItemRarity.Rare },

    // Common
    { name: 'meredith', background: 'office', rarity: ItemRarity.Common },
    { name: 'phyllis', background: 'office', rarity: ItemRarity.Common },
    { name: 'toby', background: 'office', rarity: ItemRarity.Common },
    { name: 'angela', background: 'office', rarity: ItemRarity.Common },
    { name: 'erin', background: 'office', rarity: ItemRarity.Common },
]

const lootfice_series: ILootSeries = {
    name: 'lootfice',
    added: new Date(),
    common: lootfice.filter((entry) => entry.rarity === ItemRarity.Common).map((entry) => entry.name),
    rare: lootfice.filter((entry) => entry.rarity === ItemRarity.Rare).map((entry) => entry.name),
    epic: lootfice.filter((entry) => entry.rarity === ItemRarity.Epic).map((entry) => entry.name),
    legendary: lootfice.filter((entry) => entry.rarity === ItemRarity.Legendary).map((entry) => entry.name),
    hasColor: true,
    hasUnobtainable: false,
}

/** Item ids are also emoji names (kjlu_<id>_<n|s|g|d>), so they must be a-z, 0-9 and _ only - real names go in displayNames */
const kjlu_items: Record<Exclude<ItemRarity, ItemRarity.Unobtainable>, Record<string, string>> = {
    [ItemRarity.Common]: {
        kyrre_haugen_sydness: 'Kyrre Haugen Sydness',
        tom_cruise: 'Tom Cruise',
        leonardo_dicaprio: 'Leonardo DiCaprio',
        dag_solstad: 'Dag Solstad',
        ane_dahl_torp: 'Ane Dahl Torp',
    },
    [ItemRarity.Rare]: {
        marko_kanic: 'Marko Kanic',
        julanissen: 'Julanissen',
        bjarte_tjostheim: 'Bjarte Tjøstheim',
        rolf_kristian_larsen: 'Rolf Kristian Larsen',
        pal_sverre_hagen: 'Pål Sverre Hagen',
    },
    [ItemRarity.Epic]: {
        silje_salomonsen: 'Silje Salomonsen',
        arthur_berning: 'Arthur Berning',
        tore_renberg: 'Tore Renberg',
        asgeir: 'Asgeir',
        per_inge_torkelsen: 'Per Inge Torkelsen',
    },
    [ItemRarity.Legendary]: {
        kj: 'Kristoffer Joner',
        vegar_hoel: 'Vegar Hoel',
        pia_tjelta: 'Pia Tjelta',
        bjorn_sundquist: 'Bjørn Sundquist',
        sally_nilsson: 'Sally Nilsson',
    },
}

export const kjlu_series: ILootSeries = {
    name: 'kjlu',
    added: new Date(),
    common: Object.keys(kjlu_items.common),
    rare: Object.keys(kjlu_items.rare),
    epic: Object.keys(kjlu_items.epic),
    legendary: Object.keys(kjlu_items.legendary),
    hasColor: true,
    hasUnobtainable: true,
    displayNames: {
        ...kjlu_items.common,
        ...kjlu_items.rare,
        ...kjlu_items.epic,
        ...kjlu_items.legendary,
        unobtainable: '50/50 blanding av himmelske safter og kugdiesel',
    },
}

/** Mazarini Loot 2.0: the Mazarini emojis, no colors (like LOTR). Ids are emoji names (mazarini2_<id>_n) and file names in res/loot/mazarini2/motives */
const mazarini2_items: Record<Exclude<ItemRarity, ItemRarity.Unobtainable>, Record<string, string>> = {
    [ItemRarity.Common]: {
        arne: 'Arne',
        arnesuperior: 'Arne Superior',
        arne_satisfied: 'Arne Satisfied',
        arne_not_amused: 'Arne Not Amused',
        arne_wtf: 'Arne WTF',
        arne_gun: 'Arne Gun',
        arne_shrug: 'Arne Shrug',
        arne_disgusted: 'Arne Disgusted',
        arne_2: 'Arne II',
        arne_caveman: 'Arne Caveman',
        arne_code: 'Arne Code',
        arne_goat: 'Arne Goat',
        arne_huh: 'Arne Huh',
        arne_kms: 'Arne KMS',
        arne_neck: 'Arne Neck',
        arne_will_find_you: 'Arne Will Find You',
        solbrent_arne: 'Solbrent Arne',
        solbrent_arne_gun: 'Solbrent Arne Gun',
        arnenymous: 'Arnenymous',
        ahhhhhrne: 'Ahhhhhrne',
    },
    [ItemRarity.Rare]: {
        geggireally: 'Geggi Really',
        geggiexcited: 'Geggi Excited',
        geggi_satisfied: 'Geggi Satisfied',
        geggi_gun: 'Geggi Gun',
        geggi_kill: 'Geggi Kill',
        geggi_gold: 'Geggi Gold',
        arne_yikes: 'Arne Yikes',
        ahhhhhrne_gun: 'Ahhhhhrne Gun',
        arnissen: 'Arnissen',
        autist: 'Autist',
        jarjarne: 'Jarjarne',
        jarne: 'Jarne',
        yarrne: 'Yarrne',
    },
    [ItemRarity.Epic]: {
        henrik: 'Henrik',
        henrik_red: 'Red Henrik',
        hhhhheeehhhhhh: 'Hhhhheeehhhhhh',
        hhhhheeehhhhh_gun: 'Hhhhheeehhhhh Gun',
        ass: 'Ass',
        kroneberg: 'Kroneberg',
        ais: 'AIS',
        als: 'ALS',
        pls: 'PLS',
    },
    [ItemRarity.Legendary]: {
        thomas: 'Thomas',
        david_wallace: 'David Wallace',
        klovneberg: 'Klovneberg',
        cross: 'Kryss',
        check: 'Check',
    },
}

export const mazarini2_series: ILootSeries = {
    name: 'mazarini2',
    displayName: 'Mazarini Loot 2.0',
    added: new Date(),
    common: Object.keys(mazarini2_items.common),
    rare: Object.keys(mazarini2_items.rare),
    epic: Object.keys(mazarini2_items.epic),
    legendary: Object.keys(mazarini2_items.legendary),
    hasColor: false,
    hasUnobtainable: false,
    displayNames: {
        ...mazarini2_items.common,
        ...mazarini2_items.rare,
        ...mazarini2_items.epic,
        ...mazarini2_items.legendary,
    },
}

export interface gifTemplate {
    name: string
    rarity?: ItemRarity
    background: string
}

const lotr_common: gifTemplate[] = [
    { name: 'barlinman_butterbur', background: 'bree' },
    { name: 'pj_cameo', background: 'bree' },
    { name: 'grima_wormtongue', background: 'isengard' },
    { name: 'sharku', background: 'isengard' },
    { name: 'ugluk', background: 'isengard' },
    { name: 'elven_brooch', background: 'lothlorien' },
    { name: 'lembas_bread', background: 'lothlorien' },
    { name: 'bag_end', background: 'middle_earth' },
    { name: 'meduseld', background: 'middle_earth' },
    { name: 'gondor_shield', background: 'minas_tirith' },
    { name: 'shagrat', background: 'mordor' },
    { name: 'elven_shield', background: 'rivendell' },
    { name: 'brego', background: 'rohan' },
    { name: 'gamling', background: 'rohan' },
    { name: 'hama', background: 'rohan' },
    { name: 'farmer_maggot', background: 'shire' },
    { name: 'gaffer_gamgee', background: 'shire' },
    { name: 'l_s_baggins', background: 'shire' },
    { name: 'odo_proudfoot', background: 'shire' },
    { name: 'rosie_cotton', background: 'shire' },
]

const lotr_rare: gifTemplate[] = [
    { name: 'grond', background: 'minas_morgul' },
    { name: 'king_of_the_dead', background: 'dunharrow' },
    { name: 'grishnakh', background: 'isengard' },
    { name: 'snaga', background: 'isengard' },
    { name: 'treebeard', background: 'isengard' },
    { name: 'haldir', background: 'lothlorien' },
    { name: 'argonath', background: 'middle_earth' },
    { name: 'black_gate', background: 'middle_earth' },
    { name: 'minas_morgul', background: 'middle_earth' },
    { name: 'eight_nazgul', background: 'minas_morgul' },
    { name: 'fell_beast', background: 'minas_morgul' },
    { name: 'gothmog', background: 'minas_morgul' },
    { name: 'ninth_nazgul', background: 'minas_morgul' },
    { name: 'seventh_nazgul', background: 'minas_morgul' },
    { name: 'sixth_nazgul', background: 'minas_morgul' },
    { name: 'crown_of_gondor', background: 'minas_tirith' },
    { name: 'horn_of_gondor', background: 'minas_tirith' },
    { name: 'gorbag', background: 'mordor' },
    { name: 'sting', background: 'rivendell' },
    { name: 'eowyn', background: 'rohan' },
]

const lotr_epic: gifTemplate[] = [
    { name: 'gandalf_the_gray', background: 'council_of_elrond' },
    { name: 'lurtz', background: 'isengard' },
    { name: 'palantir', background: 'isengard' },
    { name: 'celeborn', background: 'lothlorien' },
    { name: 'light_of_earendil', background: 'lothlorien' },
    { name: 'helms_deep', background: 'middle_earth' },
    { name: 'mount_doom', background: 'middle_earth' },
    { name: 'orthanc', background: 'middle_earth' },
    { name: 'fifth_nazgul', background: 'minas_morgul' },
    { name: 'fourth_nazgul', background: 'minas_morgul' },
    { name: 'second_nazgul', background: 'minas_morgul' },
    { name: 'third_nazgul', background: 'minas_morgul' },
    { name: 'denethor', background: 'minas_tirith' },
    { name: 'isildur', background: 'mordor' },
    { name: 'shelob', background: 'mordor' },
    { name: 'balrog', background: 'moria' },
    { name: 'arwen', background: 'rivendell' },
    { name: 'shards_of_narsil', background: 'rivendell' },
    { name: 'eomer', background: 'rohan' },
    { name: 'bilbo', background: 'shire' },
]

const lotr_legendary: gifTemplate[] = [
    { name: 'aragorn', background: 'council_of_elrond' },
    { name: 'boromir', background: 'council_of_elrond' },
    { name: 'gandalf_the_white', background: 'council_of_elrond' },
    { name: 'gimli', background: 'council_of_elrond' },
    { name: 'legolas', background: 'council_of_elrond' },
    { name: 'frodo', background: 'council_of_elrond' },
    { name: 'merry', background: 'council_of_elrond' },
    { name: 'pippin', background: 'council_of_elrond' },
    { name: 'samwise', background: 'council_of_elrond' },
    { name: 'anduril', background: 'dunharrow' },
    { name: 'saruman', background: 'isengard' },
    { name: 'galadriel', background: 'lothlorien' },
    { name: 'barad_dur', background: 'middle_earth' },
    { name: 'witch_king', background: 'minas_morgul' },
    { name: 'faramir', background: 'minas_tirith' },
    { name: 'staff_of_gandalf', background: 'minas_tirith' },
    { name: 'sauron', background: 'mordor' },
    { name: 'gollum', background: 'mordor' },
    { name: 'elrond', background: 'rivendell' },
    { name: 'theoden', background: 'rohan' },
]

const unobtainable: gifTemplate = { name: 'the_one_ring', background: 'black_texture' }

const lotrInventoryArts: ILootSeriesInventoryArt[] = [
    { name: 'Argonath', opacity: 0.5 },
    { name: 'Black_Gate', opacity: 0.5 },
    { name: 'Gandalf_vs_Balrog', opacity: 0.5 },
    { name: 'Helms_Deep', opacity: 0.5 },
    { name: 'Minas_Tirith', opacity: 0.5 },
    { name: 'Mount_Doom', opacity: 0.5 },
    { name: 'Nazgul', opacity: 0.5 },
    { name: 'Sauron', opacity: 0.5 },
    { name: 'Shire_dark', opacity: 0.5 },
    { name: 'Shire_light', opacity: 0.5 },
    { name: 'Two_Towers', opacity: 0.5 },
    { name: 'Witch_King', opacity: 0.5 },
]

// Total weight: 100. Each 500 chips slice = 17%, every other chip slice = 5%, the loot chest = 1%.
export const luckyWheelRewards: ILuckyWheelReward[] = [
    { name: '4500 chips', type: LuckyWheelRewardType.chips, amount: 4500, weight: 5 },
    { name: '3500 chips', type: LuckyWheelRewardType.chips, amount: 3500, weight: 5 },
    { name: '3000 chips', type: LuckyWheelRewardType.chips, amount: 3000, weight: 5 },
    { name: '2500 chips', type: LuckyWheelRewardType.chips, amount: 2500, weight: 5 },
    { name: '2000 chips', type: LuckyWheelRewardType.chips, amount: 2000, weight: 5 },
    { name: '1500 chips', type: LuckyWheelRewardType.chips, amount: 1500, weight: 5 },
    { name: '500 chips', type: LuckyWheelRewardType.chips, amount: 500, weight: 17 },
    { name: 'Loot chest', type: LuckyWheelRewardType.chest, quality: LootboxQuality.Basic, weight: 1 },
    { name: '500 chips', type: LuckyWheelRewardType.chips, amount: 500, weight: 17 },
    { name: '1500 chips', type: LuckyWheelRewardType.chips, amount: 1500, weight: 5 },
    { name: '2000 chips', type: LuckyWheelRewardType.chips, amount: 2000, weight: 5 },
    { name: '2500 chips', type: LuckyWheelRewardType.chips, amount: 2500, weight: 5 },
    { name: '3000 chips', type: LuckyWheelRewardType.chips, amount: 3000, weight: 5 },
    { name: '3500 chips', type: LuckyWheelRewardType.chips, amount: 3500, weight: 5 },
    { name: '4500 chips', type: LuckyWheelRewardType.chips, amount: 4500, weight: 5 },
    { name: '5500 chips', type: LuckyWheelRewardType.chips, amount: 5500, weight: 5 },
]

const basicLootPack: ILootbox = {
    name: 'basic',
    price: 50,
    probabilities: {
        common: 1,
        rare: 0.75,
        epic: 0.22,
        legendary: 0.02,
        color: 0,
    },
    isCCG: true,
    rewardOnly: false,
}

const premiumLootPack: ILootbox = {
    name: 'premium',
    price: 75,
    probabilities: {
        common: 1,
        rare: 1,
        epic: 0.44,
        legendary: 0.04,
        color: 0,
    },
    isCCG: true,
    rewardOnly: false,
}

const startingInventory: IUserLootItem[] = [
    { name: 'arne', color: ItemColor.None, series: 'mazariniCCG', amount: 5, isCCG: true, rarity: ItemRarity.Common },
    { name: 'arne_caveman', color: ItemColor.None, series: 'mazariniCCG', amount: 5, isCCG: true, rarity: ItemRarity.Common },
    { name: 'geggiexcited', color: ItemColor.None, series: 'mazariniCCG', amount: 2, isCCG: true, rarity: ItemRarity.Common },
]

//Test comment
const startingDeck: ICCGDeck = {
    name: 'default',
    active: true,
    valid: true,
    cards: [
        { id: 'arne', series: 'mazariniCCG', amount: 5 },
        { id: 'arne_caveman', series: 'mazariniCCG', amount: 5 },
        { id: 'geggiexcited', series: 'mazariniCCG', amount: 2 },
    ],
}
