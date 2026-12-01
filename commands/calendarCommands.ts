/* eslint-disable require-await */
import { ActionRowBuilder, ButtonBuilder, EmbedBuilder } from 'discord.js'
import moment from 'moment'
import { AbstractCommands } from '../Abstracts/AbstractCommand'
import { BtnInteraction, ChatInteraction } from '../Abstracts/MazariniInteraction'
import { MazariniClient } from '../client/MazariniClient'
import { GameValues } from '../general/values'
import { DatabaseHelper } from '../helpers/databaseHelper'
import { IUserBuffs, LootboxQuality, MazariniUser, UserCalendarGift } from '../interfaces/database/databaseInterface'
import { IInteractionElement, IOnTimedEvent } from '../interfaces/interactionInterface'
import { ArrayUtils } from '../utils/arrayUtils'
import { DateUtils } from '../utils/dateUtils'
import { DondItems } from './games/content/dondItems'
import { DealOrNoDeal, DonDQuality } from './games/dealOrNoDeal'
import { LootboxCommands } from './store/lootboxCommands'
import { SpecialChests } from './store/specialChests'

/** Chips every calendar gift gives on top of its own reward */
const CALENDAR_BONUS_CHIPS = 2500

export class CalendarCommands extends AbstractCommands {
    constructor(client: MazariniClient) {
        super(client)
    }

    private async claimCalendarGift(interaction: ChatInteraction | BtnInteraction) {
        const isValidTimeFrame = DateUtils.currentDateIsBetween(
            moment(`01-12-${new Date().getFullYear()} 05:00`, 'DD-MM-YYYY HH:mm'),
            moment(`31-12-${new Date().getFullYear()} 23:59`, 'DD-MM-YYYY HH:mm')
        )
        if (!isValidTimeFrame) {
            return this.messageHelper.replyToInteraction(interaction, `Julekalenderen er ikkje ferdiginnpakket før 01 Desember kl 05:00`)
        }

        const embed = new EmbedBuilder()
        embed.setTitle(`:santa: Julekalender :santa:`)

        const user = await this.client.database.getUser(interaction.user.id)
        const gift = await this.getEarliestClaimableGift(user)
        if (gift === 'allOpened') {
            embed.setDescription('Du har åpnet alle kalendergavene dine i år. God jul! :christmas_tree:')
            this.messageHelper.replyToInteraction(interaction, embed)
        } else if (gift) {
            gift.opened = true
            const calendarGift = christmasCalendarGifts.find((calendarGift) => calendarGift.id === gift.calendarGiftId)

            const button = calendarGift.effect(user, this.client.database, this.client)
            user.chips += CALENDAR_BONUS_CHIPS
            embed.setDescription(
                `Din kalendergave for ${DateUtils.formatDate(new Date(gift.date))} er ${
                    calendarGift.message
                }\n\nI tillegg får du ${CALENDAR_BONUS_CHIPS} chips :moneybag:`
            )
            embed.setThumbnail('https://freepngimg.com/thumb/gift/8-2-gift-png-image.png')
            this.client.database.updateUser(user, true)
            this.messageHelper.replyToInteraction(interaction, embed, undefined, Array.isArray(button) ? button : undefined)
        } else {
            embed.setDescription('Du har allerede åpnet dagens kalendergave. Vent te imårå klokkå 05:00')
            this.messageHelper.replyToInteraction(interaction, embed)
        }
    }

    private async getEarliestClaimableGift(user: MazariniUser) {
        if (calendarNeedsRenewal(user)) {
            user.christmasCalendar = buildChristmasCalendar()
            user.christmasCalendarCreated = new Date().toISOString()
            await this.client.database.updateUser(user)
        }
        const ecg = user.christmasCalendar.filter((gift) => !gift.opened).sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())[0]
        if (!ecg) return 'allOpened'
        return new Date(ecg.date) <= new Date() ? ecg : undefined
    }

    private resetShuffleEffect() {
        // Reset shuffleIgnoresDigits for global storage if present
        this.client.database
            .getStorage?.()
            .then((storage) => {
                if (storage?.effects?.positive?.shuffleIgnoresDigits) {
                    storage.effects.positive.shuffleIgnoresDigits = GameValues.deathroll.shuffleIgnoresDigitsDefault
                    this.client.database.updateStorage?.(storage)
                    this.client.cache.shuffleIgnoresDigits = GameValues.deathroll.shuffleIgnoresDigitsDefault
                }
            })
            .catch((error) => this.messageHelper.sendLogMessage(`Feil i resetShuffleEffect: ${error}`))
        return true
    }

    getAllInteractions(): IInteractionElement {
        return {
            commands: {
                interactionCommands: [
                    {
                        commandName: 'julekalender',
                        command: (rawInteraction: ChatInteraction) => {
                            this.claimCalendarGift(rawInteraction)
                        },
                    },
                ],
            },
        }
    }
    async onTimedEvent(): Promise<IOnTimedEvent> {
        return {
            daily: [() => this.resetShuffleEffect()],
            weekly: [
                () => {
                    return true
                },
            ],
            hourly: [],
        }
    }
}

/** The year a calendar belongs to: from christmasCalendarCreated, or - for calendars made before that field existed - from its gift dates */
const calendarYear = (user: MazariniUser) => {
    if (user.christmasCalendarCreated) return new Date(user.christmasCalendarCreated).getFullYear()
    const firstGift = user.christmasCalendar?.[0]
    return firstGift ? new Date(firstGift.date).getFullYear() : undefined
}

/** A new calendar is made when the user has none, or has one from an earlier year and it's 1 December (05:00) or later - so everyone gets a fresh one each year without any setup */
export const calendarNeedsRenewal = (user: MazariniUser, now: Date = new Date()) => {
    if (!user.christmasCalendar?.length) return true
    const calendarStart = new Date(`${now.getFullYear()}-12-01T05:00:00`)
    return calendarYear(user) !== now.getFullYear() && now >= calendarStart
}

/** Gifts 1-23 in random order on 1-23 December, and gift 24 (the same for everyone) on 24 December - all opening at 05:00 */
export const buildChristmasCalendar = (): UserCalendarGift[] => {
    const calendar = ArrayUtils.shuffleArray(christmasCalendarGifts.filter((gift) => gift.id !== 24))
    calendar.push(christmasCalendarGifts.find((gift) => gift.id === 24))
    return calendar.map((gift, index) => ({
        date: new Date(`${new Date().getFullYear()}-12-${DateUtils.addZero(index + 1)}T05:00:00`),
        calendarGiftId: gift.id,
        opened: false,
    }))
}

export interface ICalendarGift {
    id: number
    message: string //følger formatet "Din kalendergave for {dato} er {message}"
    effect(user: MazariniUser, db?: DatabaseHelper, client?: MazariniClient): undefined | ActionRowBuilder<ButtonBuilder>[] | 'client'
}

const shuffleIgnoresDigitsEffect = async (db: DatabaseHelper, client: MazariniClient) => {
    const storage = await db.getStorage()
    if (storage) {
        if (!storage.effects) storage.effects = { positive: {} }
        if (!storage.effects.positive) storage.effects.positive = {}
        storage.effects.positive.shuffleIgnoresDigits = true
    }
    db.updateStorage(storage)
    client.cache.shuffleIgnoresDigits = true
}

const addEffect = (user: MazariniUser, apply: (buffs: IUserBuffs) => void) => {
    user.effects = user.effects ?? { positive: {}, negative: {} }
    user.effects.positive = user.effects.positive ?? {}
    apply(user.effects.positive)
}

const chipsGift = (id: number, amount: number): ICalendarGift => ({
    id,
    message: `${amount} chips!`,
    effect: (user: MazariniUser) => {
        user.chips += amount
        return undefined
    },
})

const molTokenGift = (id: number): ICalendarGift => ({
    id,
    message: DondItems.chooseMolReward.message,
    effect: (user: MazariniUser) => {
        user.molTokens = (user.molTokens ?? 0) + 1
        return undefined
    },
})

const guaranteedColorGift = (id: number, amount: number): ICalendarGift => ({
    id,
    message:
        amount === 1
            ? 'at din neste loot-item har garantert farge (gjelder ikke trade)!'
            : `at dine neste ${amount} loot-items har garantert farge (gjelder ikke trade)!`,
    effect: (user: MazariniUser) => {
        addEffect(user, (buffs) => (buffs.guaranteedLootColor = (buffs.guaranteedLootColor ?? 0) + amount))
        return undefined
    },
})

const superShuffleGift = (id: number): ICalendarGift => ({
    id,
    message: 'super-shuffle! Shuffle er ikke lenger siffer-begrenset for alle ut dagen!',
    effect: (user: MazariniUser, db: DatabaseHelper, client: MazariniClient) => {
        shuffleIgnoresDigitsEffect(db, client)
        return undefined
    },
})

const dondTokenGift = (id: number, quality: DonDQuality): ICalendarGift => {
    const token = DealOrNoDeal.tokenEffect(quality)
    return {
        id,
        message: token.message,
        effect: (user: MazariniUser) => {
            token.effect(user)
            return undefined
        },
    }
}

const lootGift = (id: number, quality: string, type: 'box' | 'chest', message: string): ICalendarGift => ({
    id,
    message,
    effect: (user: MazariniUser) => [LootboxCommands.getLootRewardButton(user.id, quality, type, `Åpne ${SpecialChests.displayName(quality)} ${type}`)],
})

const flippedColorOddsGift = (id: number): ICalendarGift => ({
    id,
    message: 'at loot-farge-sannsynlighetene snus på hodet! Du har nå større sannsynlighet for å få diamond enn silver ut dagen!',
    effect: (user: MazariniUser) => {
        addEffect(user, (buffs) => (buffs.lootColorsFlipped = true))
        return undefined
    },
})

/** Every gift also gives CALENDAR_BONUS_CHIPS on top (see claimCalendarGift). Ids 1-23 are shuffled per user, id 24 is always 24 December. */
const christmasCalendarGifts: Array<ICalendarGift> = [
    molTokenGift(1),
    molTokenGift(2),
    guaranteedColorGift(3, 3),
    guaranteedColorGift(4, 2),
    guaranteedColorGift(5, 1),
    superShuffleGift(6),
    superShuffleGift(7),
    {
        id: 8,
        message: 'at dine to neste hasjwins dobles!',
        effect: (user: MazariniUser) => {
            addEffect(user, (buffs) => (buffs.doublePotWins = (buffs.doublePotWins ?? 0) + 2))
            return undefined
        },
    },
    lootGift(9, 'color', 'chest', 'en color chest! Alle items har farge.'),
    dondTokenGift(10, DonDQuality.Premium),
    dondTokenGift(11, DonDQuality.Premium),
    dondTokenGift(12, DonDQuality.Elite),
    dondTokenGift(13, DonDQuality.Elite),
    dondTokenGift(14, DonDQuality.Legendary),
    chipsGift(15, 10000),
    chipsGift(16, 20000),
    lootGift(17, LootboxQuality.Premium, 'box', 'en premium lootbox!'),
    lootGift(18, LootboxQuality.Premium, 'box', 'en premium lootbox!'),
    lootGift(19, LootboxQuality.Premium, 'box', 'en premium lootbox!'),
    lootGift(20, LootboxQuality.Basic, 'chest', 'en basic lootchest!'),
    flippedColorOddsGift(21),
    flippedColorOddsGift(22),
    {
        id: 23,
        message: 'at deathroll potten økes med 20.000 chips!',
        effect: (user: MazariniUser, db: DatabaseHelper, client: MazariniClient) => {
            const newPot = (client.cache.deathrollPot ?? 0) + 20000
            client.cache.deathrollPot = newPot
            db.saveDeathrollPot(newPot)
            return undefined
        },
    },
    {
        id: 24,
        message: 'en super chest OG en color chest! God jul :christmas_tree:',
        effect: (user: MazariniUser) => [
            LootboxCommands.getLootRewardButton(user.id, 'super', 'chest', 'Åpne Super chest'),
            LootboxCommands.getLootRewardButton(user.id, 'color', 'chest', 'Åpne Color chest'),
        ],
    },
]
