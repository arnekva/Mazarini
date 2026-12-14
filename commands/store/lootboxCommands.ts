import { randomUUID } from 'crypto'
import {
    ActionRowBuilder,
    AttachmentBuilder,
    ButtonBuilder,
    ButtonStyle,
    GuildMember,
    InteractionResponse,
    MediaGalleryBuilder,
    MediaGalleryItemBuilder,
    Message,
    MessageFlags,
} from 'discord.js'
import { AbstractCommands } from '../../Abstracts/AbstractCommand'
import { ATCInteraction, BtnInteraction, ChatInteraction } from '../../Abstracts/MazariniInteraction'
import { SimpleContainer } from '../../Abstracts/SimpleContainer'
import { MazariniClient } from '../../client/MazariniClient'
import { GameValues } from '../../general/values'
import type { CCGCardGenerator as CCGCardGeneratorType } from '../../helpers/ccgCardGenerator'
import { DatabaseHelper } from '../../helpers/databaseHelper'
import { EmojiHelper } from '../../helpers/emojiHelper'
import type { ImageGenerationHelper } from '../../helpers/imageGenerationHelper'
import { InventoryArts } from '../../helpers/inventoryArts'
import { HolderSwaps } from '../../helpers/holderSwaps'
import type { LootRevealGenerator as LootRevealGeneratorType } from '../../helpers/lootRevealGenerator'
import { LootStatsHelper } from '../../helpers/statsHelper'
import { RewardTracker } from '../../helpers/rewardTracker'
import {
    ILootbox,
    ILootSeries,
    ILootStats,
    ItemColor,
    ItemRarity,
    IUserEffects,
    IUserLootItem,
    LootboxQuality,
    MazariniUser,
} from '../../interfaces/database/databaseInterface'
import { IInteractionElement, IOnTimedEvent } from '../../interfaces/interactionInterface'
import { EmbedUtils } from '../../utils/embedUtils'
import { RandomUtils } from '../../utils/randomUtils'
import { TextUtils } from '../../utils/textUtils'
import { hpCCG } from '../ccg/cards/hpCCG'
import { mazariniCCG } from '../ccg/cards/mazariniCCG'
import { swCCG } from '../ccg/cards/swCCG'
import { CCGCard } from '../ccg/ccgInterface'
import { DondItems } from '../games/content/dondItems'
import { DealOrNoDeal } from '../games/dealOrNoDeal'
import { SpecialChests } from './specialChests'

interface IPendingTrade {
    userId: string
    tradingIn: IUserLootItem[]
    receiving: ItemRarity
    series: string
}

interface IPendingChest {
    userId: string
    quality: string
    series: string
    items: Map<string, IUserLootItem>
    isCCG: boolean
    effect?: IEffectItem
    /** Effects offered in place of items, by button id - see buildNonDupeOffer */
    slotEffects?: Map<string, IEffectItem>
    /** Set once the items (and effect) have been re-rolled - a chest can only be re-rolled once */
    hasRerolled?: boolean
    message?: InteractionResponse<boolean> | Message<boolean>
    buttons?: ActionRowBuilder<ButtonBuilder>
}

export interface IEffectItem {
    label: string
    message: string //følger formatet "Din kalendergave for {dato} er {message}"
    effect(
        user: MazariniUser,
        db?: DatabaseHelper
    ): undefined | void | ActionRowBuilder<ButtonBuilder>[] | 'client-update' | Promise<undefined | ActionRowBuilder<ButtonBuilder>[] | 'client-update'>
    syncClientCache?: (client: MazariniClient, user: MazariniUser) => void | Promise<void>
    lootReward?: {
        type: LootType
        quality: LootboxQuality
    }
}

interface InventoryUpdate {
    userId: string
    series: string
    rarity: ItemRarity
}

export type LootType = 'box' | 'chest' | 'pack'

export class LootboxCommands extends AbstractCommands {
    private imageGenerator: ImageGenerationHelper
    private series: ILootSeries[]
    private swapsRefreshed = new Set<string>()
    private newestSeries: ILootSeries
    private pendingTrades: Map<string, IPendingTrade>
    private pendingChests: Map<string, IPendingChest>
    private inventoryUpdateQueue: Array<InventoryUpdate>

    constructor(client: MazariniClient) {
        super(client)
        this.pendingTrades = new Map<string, IPendingTrade>()
        this.pendingChests = new Map<string, IPendingChest>()
        this.inventoryUpdateQueue = new Array<InventoryUpdate>()
    }

    private getImageGenerator() {
        if (!this.imageGenerator) {
            const { ImageGenerationHelper } = require('../../helpers/imageGenerationHelper') as typeof import('../../helpers/imageGenerationHelper')
            this.imageGenerator = new ImageGenerationHelper(this.client)
        }
        return this.imageGenerator
    }

    private getRevealGenerator() {
        return require('../../helpers/lootRevealGenerator').LootRevealGenerator as typeof LootRevealGeneratorType
    }

    private getCardGenerator() {
        return require('../../helpers/ccgCardGenerator').CCGCardGenerator as typeof CCGCardGeneratorType
    }

    async onReady(): Promise<void> {
        const series = await this.getSeries()
        this.series = series
        this.newestSeries = series.sort((a, b) => new Date(b.added).getTime() - new Date(a.added).getTime())[0]
    }

    /** `rewardId`: loot from a tracked /reward (see RewardTracker) - opening it is recorded there, so /recap loot can post the button again
     * without it being opened twice. Without one, the button holds everything itself and works until it's clicked. */
    static getLootRewardButton(
        userId: string,
        quality: string,
        type: LootType,
        customLabel?: string,
        series: string = '',
        rewardId?: string
    ): ActionRowBuilder<ButtonBuilder> {
        return new ActionRowBuilder<ButtonBuilder>().addComponents(LootboxCommands.getLootRewardButtonComponent(userId, quality, type, customLabel, series, rewardId))
    }

    static getLootRewardButtonComponent(userId: string, quality: string, type: LootType, customLabel?: string, series: string = '', rewardId?: string): ButtonBuilder {
        return new ButtonBuilder({
            custom_id: `OPEN_LOOT;${userId};${quality};${type};${series}${rewardId ? `;${rewardId}` : ''}`,
            style: ButtonStyle.Primary,
            label: customLabel || `Open loot ${type}`,
            disabled: false,
            type: 2,
        })
    }

    private async openLootFromButton(interaction: BtnInteraction) {
        const deferred = await this.messageHelper.deferReply(interaction)
        if (!deferred) return this.messageHelper.sendMessage(interaction.channelId, { text: 'Noe gikk galt med interactionen. Prøv igjen.' })
        const lootboxOwnerId = interaction.customId.split(';')[1]
        if (interaction.user.id === lootboxOwnerId) {
            const type = interaction.customId.split(';')[3]
            const rewardId = interaction.customId.split(';')[5]
            if (rewardId) {
                // The same button can be in #loot and in a /recap loot message - whichever is clicked first opens it
                const reward = RewardTracker.get(rewardId)
                if (reward?.claims?.[interaction.user.id] !== 'claimed') {
                    const why = reward ? 'Du har allerede åpnet denne.' : `Denne er utløpt - rewards kan åpnes i ${GameValues.rewards.trackedDays} dager.`
                    return this.messageHelper.replyToInteraction(interaction, why, { ephemeral: true, hasBeenDefered: true })
                }
                RewardTracker.setClaim(rewardId, interaction.user.id, 'done')
            }
            // Only remove the clicked button's row, so a message with several loot buttons (e.g. julekalender 24. desember) keeps the rest.
            // A /recap loot message is a Components V2 message, which can't take `content` - its button just says it's opened if clicked again.
            if (!interaction.message.flags.has(MessageFlags.IsComponentsV2)) {
                const remainingRows = interaction.message.components.filter(
                    (row) => !('components' in row) || !row.components.some((component) => 'customId' in component && component.customId === interaction.customId)
                )
                interaction.message.edit({ components: remainingRows, content: `${type} er åpnet.` }).catch(() => undefined)
            }
            if (type === 'box') await this.openAndRegisterLootbox(interaction)
            else if (type === 'chest') await this.openAndRegisterLootChest(interaction)
            else if (type === 'pack') await this.openAndRegisterLootPack(interaction)
        } else this.messageHelper.replyToInteraction(interaction, 'Den er ikke din dessverre', { ephemeral: true, hasBeenDefered: true })
    }

    private async purchaseLootArt(interaction: ChatInteraction | BtnInteraction) {
        const user = await this.client.database.getUser(interaction.user.id)
        const series = this.resolveLootSeries(user, interaction)
        const seriesObj = await this.getSeriesOrDefault(series)
        // Each background is an unlock - only ones you don't have yet can come up, and once you have them all there's nothing to buy
        const unlocked = InventoryArts.unlocked(user.loot?.[seriesObj.name])
        const locked = InventoryArts.forSeries(seriesObj).filter((art) => !unlocked.includes(art.name))
        if (locked.length === 0) {
            const reason = unlocked.length > 0 ? 'Du har allerede låst opp alle bakgrunnene i' : 'Det finnes ingen bakgrunner for'
            return this.messageHelper.replyToInteraction(interaction, `${reason} ${seriesObj.name}`, { hasBeenDefered: true })
        }
        if (interaction.isChatInputCommand()) {
            const moneyWasTaken = this.client.bank.takeMoney(user, GameValues.loot.artPrice)
            if (!moneyWasTaken) return this.messageHelper.replyToInteraction(interaction, 'Du har kje råd te den', { hasBeenDefered: true })
        }
        this.lootStats(user, seriesObj.name).registerArt()

        const art = RandomUtils.getRandomItemFromList(locked)
        user.loot[seriesObj.name].unlockedArts = [...unlocked, art.name]
        user.loot[seriesObj.name].inventoryArt = art
        await this.database.updateUser(user)
        this.generateInventoryParts(user, seriesObj.name, [ItemRarity.Common, ItemRarity.Rare, ItemRarity.Epic, ItemRarity.Legendary])
        const fs = require('fs')
        const image = fs.readFileSync(InventoryArts.imagePath(seriesObj.name, art))
        const file = new AttachmentBuilder(image, { name: 'background.png' })
        const left = locked.length - 1
        this.messageHelper.replyToInteraction(
            interaction,
            `Du låste opp **${InventoryArts.displayName(art)}**! Den er satt som inventory-bakgrunn - bytt med \`/loot inventory bakgrunn\`.` +
                (left > 0 ? ` ${left} igjen å låse opp.` : ' Du har nå alle bakgrunnene i serien.'),
            { hasBeenDefered: true },
            undefined,
            [file]
        )
    }

    private async openAndRegisterLootbox(interaction: ChatInteraction | BtnInteraction) {
        const user = await this.client.database.getUser(interaction.user.id)
        const quality = this.resolveLootQuality(interaction)
        const series = this.resolveLootSeries(user, interaction)
        const seriesObj = await this.getSeriesOrDefault(series)
        const box = await this.resolveLootbox(quality)
        if (interaction.isChatInputCommand() && !this.checkBalanceAndTakeMoney(user, box, interaction)) return
        this.lootStats(user, seriesObj.name).registerPurchase(box, false, interaction.isChatInputCommand())

        const rewardedItem = this.calculateRewardItem(box, seriesObj, user)
        this.registerItemOnUser(user, rewardedItem)
        if (!(rewardedItem.rarity === ItemRarity.Unobtainable)) this.generateInventoryParts(user, rewardedItem.series, [rewardedItem.rarity])
        this.revealCollectable(interaction, rewardedItem, user.userSettings.lootReactionTimer, seriesObj.name)
    }

    private async openAndRegisterLootChest(interaction: ChatInteraction | BtnInteraction, pendingChest?: IPendingChest) {
        const user = await this.client.database.getUser(interaction.user.id)
        const requestedQuality = this.resolveLootQuality(interaction, pendingChest)
        const series = this.resolveLootSeries(user, interaction, pendingChest)
        const seriesObj = await this.getSeriesOrDefault(series)
        // Special chests are rewards only - typing one into /loot chest must not get it for the price of a basic one
        if (interaction.isChatInputCommand() && SpecialChests.isSpecial(requestedQuality))
            return this.messageHelper.replyToInteraction(interaction, 'Den chesten kan ikke kjøpes', { ephemeral: true, hasBeenDefered: true })
        // A Color chest is worthless in a series without colors (Mazarini Loot 2.0, LOTR) - it opens as an Elite chest there instead
        const quality = requestedQuality === 'color' && !seriesObj.hasColor ? 'elite' : requestedQuality

        const box = await this.resolveLootbox(quality, false, true)
        if (!box) return this.messageHelper.replyToInteraction(interaction, `Fant ingen chest med kvalitet "${quality}". Prøv igjen.`, { hasBeenDefered: true })
        if (interaction.isChatInputCommand() && !this.checkBalanceAndTakeMoney(user, box, interaction, true)) return
        // A re-roll is the same chest, not a new one
        if (!pendingChest) {
            this.lootStats(user, seriesObj.name).registerPurchase(box, true, interaction.isChatInputCommand())
        }

        let chestItems: IUserLootItem[] = new Array<IUserLootItem>()
        let slotEffects: IEffectItem[] = []
        if (box.nonDupe) {
            const offer = this.buildNonDupeOffer(seriesObj, user)
            chestItems = offer.items
            slotEffects = offer.effects
        } else {
            for (let i = 0; i < 3; i++) chestItems.push(this.calculateRewardItem(box, seriesObj, user))
        }

        this.database.updateUser(user) // saves the purchase stats, and any effect change from rolling colors
        const existingChestId = pendingChest && interaction.isButton() ? interaction.customId.split(';')[1] : undefined
        this.revealLootChest(interaction, chestItems, quality, seriesObj, existingChestId, slotEffects)
    }

    private async openAndRegisterLootPack(interaction: ChatInteraction | BtnInteraction) {
        const user = await this.client.database.getUser(interaction.user.id)
        const quality = this.resolveLootQuality(interaction)
        const series = interaction.isChatInputCommand()
            ? (interaction.options.get('series')?.value as string) ?? 'hpCCG'
            : interaction.customId.split(';')[4] || 'hpCCG'
        const seriesObj = await this.getSeriesOrDefault(series, true)

        const box = await this.resolveLootbox(quality, true)
        if (!box) return this.messageHelper.replyToInteraction(interaction, `Fant ingen pakke med kvalitet "${quality}". Prøv igjen.`, { hasBeenDefered: true })
        if (interaction.isChatInputCommand() && !this.checkBalanceAndTakeMoney(user, box, interaction, true)) return
        this.lootStats(user, seriesObj.name).registerPurchase(box, true, interaction.isChatInputCommand())

        const chestItems: IUserLootItem[] = new Array<IUserLootItem>()
        for (let i = 0; i < 3; i++) {
            let item = this.calculateRewardItem(box, seriesObj, user)
            while (this.itemIsDuplicate(item, chestItems)) {
                item = this.calculateRewardItem(box, seriesObj, user)
            }
            chestItems.push(item)
        }

        // Pity timer: exponential growth reaching 100% at 20 packs without a legendary
        const pity = user.ccg?.pitySinceLastLegendary ?? 0
        if (!chestItems.some((item) => item.rarity === ItemRarity.Legendary) && Math.random() < Math.pow(pity / 20, 4.5)) {
            const replaceIdx = Math.floor(Math.random() * chestItems.length)
            chestItems[replaceIdx] = this.getRandomItemForRarity(ItemRarity.Legendary, seriesObj, false, user)
        }
        const gotLegendary = chestItems.some((item) => item.rarity === ItemRarity.Legendary)
        if (!user.ccg) user.ccg = {}
        user.ccg.pitySinceLastLegendary = gotLegendary ? 0 : pity + 1
        this.database.updateUser(user)

        this.revealCCGChest(interaction, chestItems, quality, seriesObj, user)
    }

    private itemIsDuplicate(newItem: IUserLootItem, items: IUserLootItem[]) {
        return items?.some((item) => item.name === newItem.name)
    }

    private resolveLootSeries(user: MazariniUser, interaction: ChatInteraction | BtnInteraction, pendingChest?: IPendingChest) {
        if (pendingChest) return pendingChest.series
        else if (interaction.isChatInputCommand()) return (interaction.options.get('series')?.value as string) ?? user.userSettings.activeLootSeries
        else if (interaction.isButton()) return interaction.customId.split(';')[4] ? interaction.customId.split(';')[4] : user.userSettings.activeLootSeries
    }

    private resolveLootQuality(interaction: ChatInteraction | BtnInteraction, pendingChest?: IPendingChest) {
        if (pendingChest) return pendingChest.quality
        else if (interaction.isChatInputCommand()) return (interaction.options.get('quality')?.value as string) ?? 'basic'
        else if (interaction.isButton()) return interaction.customId.split(';')[2] ?? 'basic'
    }

    /** "Basic loot chest", or "Arne chest" (with a kekw_boom) for one full of plain, uncolored commons - one colored common is enough to spoil it */
    private chestTitle(items: IUserLootItem[], quality: string, accessPoint: ChatInteraction | BtnInteraction) {
        const isArne = this.isArneChest(items)
        const type = isArne ? 'Arne' : SpecialChests.displayName(quality) + ' loot'
        const boom = isArne ? EmojiHelper.getEmoji('kekw_boom', accessPoint) : undefined
        return `${type} chest${boom?.emojiObject ? ` ${boom.id}` : ''}`
    }

    /** A chest with no items at all (a Non-dupe chest for someone who has everything) is not an Arne chest. */
    private isArneChest(items: IUserLootItem[]) {
        return items.length > 0 && items.every((item) => item.rarity === ItemRarity.Common && item.color === ItemColor.None)
    }

    private async revealLootChest(
        interaction: ChatInteraction | BtnInteraction,
        items: IUserLootItem[],
        quality: string,
        series: ILootSeries,
        existingChestId?: string,
        slotEffects: IEffectItem[] = []
    ) {
        const chestEmoji = await EmojiHelper.getEmoji('chest_closed', interaction)
        const prompt = items.length === 0 ? 'Du har alt! Hvilken effekt vil du ha?' : 'Hvilken lootbox vil du åpne og beholde?'
        const embed = EmbedUtils.createSimpleEmbed(this.chestTitle(items, quality, interaction), prompt).setThumbnail(
            `https://cdn.discordapp.com/emojis/${chestEmoji.urlId}.webp?size=96&quality=lossless`
        )
        const chestId = existingChestId ?? randomUUID()
        const chestItems: Map<string, IUserLootItem> = new Map<string, IUserLootItem>()
        const buttons = new ActionRowBuilder<ButtonBuilder>()
        for (const item of items) {
            const itemId = randomUUID()
            chestItems.set(itemId, item)
            const btn = lootChestButton(chestId, itemId)
            if (!series.hasColor) {
                const emoji = (await this.client.getEmoji(`${item.rarity}_button`)).emojiObject
                btn.setEmoji({ name: emoji.name, id: emoji.id })
                btn.setStyle(ButtonStyle.Secondary)
            } else if (item.color !== ItemColor.None) {
                const color = this.getItemColorBadge(item)
                const badge = EmojiHelper.getGuildEmoji(color, interaction)
                btn.setEmoji({ name: badge.name, id: badge.id })
            }
            if (series.hasColor) btn.setLabel(TextUtils.capitalizeFirstLetter(item.rarity))
            buttons.addComponents(btn)
        }
        // Effects standing in for items (Non-dupe chests with little or nothing left to give) - one button each, picked like an item
        const chestSlotEffects = new Map<string, IEffectItem>()
        slotEffects.forEach((slotEffect, i) => {
            const slotId = `effect${i}`
            chestSlotEffects.set(slotId, slotEffect)
            buttons.addComponents(lootChestButton(chestId, slotId).setLabel(slotEffect.label).setStyle(ButtonStyle.Success))
        })
        let effect: IEffectItem = undefined
        if (Math.random() < this.getChestEffectOdds(quality)) {
            const pool = [...chestMarkerEffects, ...DondItems.getChestEffects(quality)]
            effect = RandomUtils.getRandomItemFromList(pool.filter((effect) => series.hasColor || !effect.label.includes('color')))
            // 'deal_or_no_deal' is only a marker in the effects list: what's actually offered is a token of the chest's own tier, claimed like any other effect.
            if (effect.label === 'deal_or_no_deal') effect = DealOrNoDeal.tokenEffect(DealOrNoDeal.tierForChest(quality))
            buttons.addComponents(lootChestButton(chestId, 'effect').setLabel(effect.label))
        }
        // Only the first deal can offer a re-roll - once it's been used (or wasn't offered) it never shows up again
        if (!existingChestId && Math.random() < GameValues.loot.chestRerollOdds) buttons.addComponents(reDealChestButton(chestId))
        let pendingChest: IPendingChest = undefined
        if (existingChestId) {
            pendingChest = this.pendingChests.get(existingChestId)
            pendingChest.buttons = buttons
            pendingChest.items = chestItems
            pendingChest.effect = effect
            pendingChest.slotEffects = chestSlotEffects
            pendingChest.hasRerolled = true
            await pendingChest.message.edit({ embeds: [embed], components: [buttons] })
        } else {
            const msg = await this.messageHelper.replyToInteraction(interaction, embed, { hasBeenDefered: true }, [buttons])
            pendingChest = {
                userId: interaction.user.id,
                quality: quality,
                series: series.name,
                items: chestItems,
                isCCG: false,
                effect: effect,
                slotEffects: chestSlotEffects,
                message: msg,
                buttons: buttons,
            }
        }
        this.pendingChests.set(chestId, pendingChest)
    }

    private async revealCCGChest(
        interaction: ChatInteraction | BtnInteraction,
        items: IUserLootItem[],
        quality: string,
        series: ILootSeries,
        user: MazariniUser
    ) {
        const cardbacks = await this.getCardbackImage(user)
        const attachment = new AttachmentBuilder(cardbacks, { name: 'cardbacks.png' })
        const embed = EmbedUtils.createSimpleEmbed('CCG card pack', ' ').setImage('attachment://cardbacks.png')
        const color = (interaction.member as GuildMember).displayColor
        embed.setColor(color)
        const chestId = randomUUID()
        const chestItems: Map<string, IUserLootItem> = new Map<string, IUserLootItem>()
        const cards = await this.getFullCards(items)
        const buttons = new ActionRowBuilder<ButtonBuilder>()
        for (const item of items) {
            const itemId = randomUUID()
            chestItems.set(itemId, item)
            const btn = lootChestButton(chestId, itemId)
            const card = cards.find((card) => card.id === item.name)
            const emoji = await this.getLootApplicationEmoji(item)
            if (emoji.emojiObject) btn.setLabel(' ').setEmoji({ name: emoji.emojiObject.name, id: emoji.emojiObject.id })
            else btn.setLabel(card.name)
            buttons.addComponents(btn)
        }

        const msg = await this.messageHelper.replyToInteraction(interaction, embed, { hasBeenDefered: true }, undefined, [attachment])
        const pendingChest: IPendingChest = {
            userId: interaction.user.id,
            quality: quality,
            series: series.name,
            items: chestItems,
            isCCG: true,
            message: msg,
            buttons: buttons,
        }

        this.pendingChests.set(chestId, pendingChest)
        this.ccgGradualReveal(user, pendingChest, cards, color)
    }

    private async ccgGradualReveal(user: MazariniUser, pendingChest: IPendingChest, cards: CCGCard[], color: number) {
        for (let i = 0; i < cards.length; i++) {
            await this.delay(1500)
            const cardImage = await this.getCCGChestImage(user, cards.slice(0, i + 1), 2 - i)
            const attachment = new AttachmentBuilder(cardImage, { name: 'cards.png' })
            const embed = EmbedUtils.createSimpleEmbed('CCG card pack', ' ').setImage('attachment://cards.png')
            embed.setColor(color)
            if (i < cards.length - 1) pendingChest.message.edit({ embeds: [embed], files: [attachment] })
            else pendingChest.message.edit({ embeds: [embed], components: [pendingChest.buttons], files: [attachment] })
        }
    }

    private delay(ms: number): Promise<void> {
        return new Promise((resolve) => setTimeout(resolve, ms))
    }

    private async getCCGChestImage(user: MazariniUser, cards: CCGCard[], numCardbacks: number) {
        const buffers = await Promise.all(
            cards.map(async (card) => {
                return Buffer.from(await this.getCCGCardImage(card))
            })
        )
        if (numCardbacks > 0) {
            const cardback = Buffer.from(await this.getCCGCardback(user))
            for (let i = 0; i < numCardbacks; i++) buffers.push(cardback)
        }
        return await this.getImageGenerator().stitchImages(buffers, 'horizontal')
    }

    private async getCCGCardImage(card: CCGCard) {
        return await this.getCardGenerator().getCardBuffer(card)
    }

    private async getCardbackImage(user: MazariniUser) {
        const cardback = Buffer.from(await this.getCCGCardback(user))
        return await this.getImageGenerator().stitchImages([cardback, cardback, cardback], 'horizontal')
    }

    private async getCCGCardback(user: MazariniUser) {
        const cardback = user.ccg?.cardback ?? GameValues.ccg.defaultCardback
        const path = `loot/cardbacks/${cardback}_small.png`
        return await this.database.getFromStorage(path)
    }

    private async getFullCards(items: IUserLootItem[]) {
        const cards = { mazariniCCG, swCCG, hpCCG }
        const userCards = new Array<CCGCard>()
        for (const item of items) {
            const series = cards[item.series] as CCGCard[]
            const card = series?.find((card) => card.id === item.name)
            if (card) userCards.push(card)
        }
        return userCards
    }

    private getChestEffectOdds(quality: string) {
        if (['basic', 'premium', 'elite'].includes(quality.toLowerCase())) return GameValues.loot.chestEffectOdds[quality.toLowerCase()]
        else return 0
    }

    private getItemColorBadge(item: IUserLootItem) {
        let color = ''
        if (item.color === ItemColor.Silver) color = 'silver_badge'
        else if (item.color === ItemColor.Gold) color = 'gold_badge'
        else if (item.color === ItemColor.Diamond) color = 'diamond_badge'
        return color
    }

    private async selectChestItem(interaction: BtnInteraction) {
        const pendingChest = this.getPendingChest(interaction)
        const user = await this.client.database.getUser(interaction.user.id)
        if (!pendingChest) return this.messageHelper.replyToInteraction(interaction, 'Denne er dessverre ikke gyldig lenger')
        if (!(pendingChest.userId === interaction.user.id)) {
            return this.messageHelper.replyToInteraction(interaction, 'nei')
        }
        if (pendingChest.isCCG) return this.selectCCGChestItem(interaction, pendingChest, user)
        const deferred = await this.messageHelper.deferReply(interaction)
        if (!deferred) return this.messageHelper.sendMessage(interaction.channelId, { text: 'Noe gikk galt med interactionen. Prøv igjen.' })
        const chestEmoji = await EmojiHelper.getEmoji('chest_open', interaction)
        const embed = EmbedUtils.createSimpleEmbed(
            this.chestTitle(Array.from(pendingChest.items.values()), pendingChest.quality, interaction),
            `Åpner lootboxen!`
        ).setThumbnail(`https://cdn.discordapp.com/emojis/${chestEmoji.urlId}.webp?size=96&quality=lossless`)
        const disabledBtns = pendingChest.buttons.components.map((btn) => {
            btn.setDisabled(true)
            const btnProps: any = btn.toJSON()
            if (btnProps.custom_id === interaction.customId) btn.setLabel((btnProps.label ?? '') + ' *')
            return btn
        })
        const btnRow = new ActionRowBuilder<ButtonBuilder>().addComponents(disabledBtns)
        interaction.message.edit({ embeds: [embed], components: [btnRow] })
        const choice = interaction.customId.split(';')[2]
        const slotEffect = pendingChest.slotEffects?.get(choice)
        if (choice === 'effect' || slotEffect) {
            const effect = slotEffect ?? pendingChest.effect
            await effect.effect(user, this.database)
            await effect.syncClientCache?.(this.client, user)

            this.database.updateUser(user)
            this.messageHelper.replyToInteraction(interaction, `Du valgte ${effect.message}`, { hasBeenDefered: true })
        } else {
            const item = this.getChestItem(interaction, pendingChest)
            this.registerItemOnUser(user, item)
            if (!(item.rarity === ItemRarity.Unobtainable)) this.generateInventoryParts(user, item.series, [item.rarity])
            this.revealCollectable(interaction, item, user.userSettings.lootReactionTimer, pendingChest.series)
            this.deletePendingChest(interaction)
        }
    }

    private selectCCGChestItem(interaction: BtnInteraction, pendingChest: IPendingChest, user: MazariniUser) {
        interaction.deferUpdate()
        const item = this.getChestItem(interaction, pendingChest)
        this.registerItemOnUser(user, item)
        const disabledBtns = pendingChest.buttons.components.map((btn) => {
            btn.setDisabled(true)
            const btnProps: any = btn.toJSON()
            if (btnProps.custom_id === interaction.customId) btn.setStyle(ButtonStyle.Success)
            else btn.setStyle(ButtonStyle.Secondary)
            return btn
        })
        const btnRow = new ActionRowBuilder<ButtonBuilder>().addComponents(disabledBtns)
        interaction.message.edit({ components: [btnRow] })
        this.imageGenerator.generateCcgInventory(user, item.series)
        this.deletePendingChest(interaction)
    }

    private getPendingChest(interaction: BtnInteraction) {
        const chestId = interaction.customId.split(';')[1]
        return this.pendingChests.get(chestId)
    }

    private deletePendingChest(interaction: BtnInteraction) {
        const chestId = interaction.customId.split(';')[1]
        this.pendingChests.delete(chestId)
    }

    private getChestItem(interaction: BtnInteraction, chest: IPendingChest) {
        const chestId = interaction.customId.split(';')[2]
        return chest.items.get(chestId)
    }

    private async resolveLootbox(quality: string, isPack: boolean = false, isChest: boolean = false): Promise<ILootbox> {
        const boxes = isPack ? await this.getLootpacks() : await this.getLootboxes()
        if (isChest && SpecialChests.isSpecial(quality)) return SpecialChests.resolve(quality, boxes)
        return boxes.find((box) => box.name === quality)
    }

    private async getLootboxes(): Promise<ILootbox[]> {
        const lootboxes = await this.client.database.getLootboxes()
        return lootboxes.filter((box) => LootboxCommands.lootboxIsValid(box))
    }

    private async getLootpacks(): Promise<ILootbox[]> {
        const lootboxes = await this.client.database.getLootpacks()
        return lootboxes.filter((box) => LootboxCommands.lootboxIsValid(box))
    }

    static lootboxIsValid(box: ILootbox): boolean {
        const from = box.validFrom ? new Date(box.validFrom) : new Date()
        const now = new Date()
        const to = box.validTo ? new Date(box.validTo) : new Date()
        return now >= from && now <= to
    }

    private checkBalanceAndTakeMoney(user: MazariniUser, box: ILootbox, interaction: ChatInteraction, isChest: boolean = false) {
        const moneyWasTaken = box.isCCG ? this.client.bank.takeShards(user, box.price) : this.client.bank.takeMoney(user, isChest ? box.price * 2 : box.price)
        if (!moneyWasTaken) this.messageHelper.replyToInteraction(interaction, 'Du har kje råd te den', { ephemeral: true, hasBeenDefered: true })
        return moneyWasTaken
    }

    private calculateRewardItem(box: ILootbox, series: ILootSeries, user: MazariniUser) {
        const itemRoll = Math.random()
        let colored = Math.random() < box.probabilities.color
        // A charge of "guaranteed color" is only spent when it's needed - not on an item that was colored anyway (a Color chest, say)
        if (!colored && series.hasColor && (user.effects?.positive?.guaranteedLootColor ?? 0) > 0) {
            colored = true
            user.effects.positive.guaranteedLootColor -= 1
        }
        // Joke: 1/1000 KJLU pulls is David Wallace from Lootfice, revealed with the KJLU intro and put in the Lootfice inventory
        if (series.name === 'kjlu' && Math.random() < 1 / 1000) {
            return { name: 'david_wallace', series: 'lootfice', rarity: ItemRarity.Epic, color: this.getRandomColor(colored, user), amount: 1, isCCG: false }
        }
        if (series.hasUnobtainable && itemRoll < (box.probabilities.unobtainable ?? 0) && (series.unobtainableHolder ?? '') !== user.id) {
            return this.getRandomItemForRarity(ItemRarity.Unobtainable, series, colored, user)
        } else if (itemRoll < box.probabilities.legendary) {
            return this.getRandomItemForRarity(ItemRarity.Legendary, series, colored, user)
        } else if (itemRoll < box.probabilities.epic) {
            return this.getRandomItemForRarity(ItemRarity.Epic, series, colored, user)
        } else if (itemRoll < box.probabilities.rare) {
            return this.getRandomItemForRarity(ItemRarity.Rare, series, colored, user)
        } else {
            return this.getRandomItemForRarity(ItemRarity.Common, series, colored, user)
        }
    }

    /** Every item the user doesn't own yet, in every color the series has (unobtainables don't count). */
    private findMissingItems(series: ILootSeries, user: MazariniUser): IUserLootItem[] {
        const colors = series.hasColor ? [ItemColor.None, ItemColor.Silver, ItemColor.Gold, ItemColor.Diamond] : [ItemColor.None]
        const missing: IUserLootItem[] = []
        for (const rarity of [ItemRarity.Common, ItemRarity.Rare, ItemRarity.Epic, ItemRarity.Legendary]) {
            for (const name of this.getRarityItems(series, rarity) ?? []) {
                for (const color of colors) {
                    const item: IUserLootItem = { name, series: series.name, rarity, color, amount: 1, isCCG: series.isCCG ?? false }
                    if (!this.userOwnsItem(user, item)) missing.push(item)
                }
            }
        }
        return missing
    }

    /** What a Non-dupe chest offers: up to 3 random items the user is missing. Every slot there's no missing item for is an effect from the high pool instead -
     * so someone missing two items gets those two plus an effect, and someone with everything gets three effects. */
    private buildNonDupeOffer(series: ILootSeries, user: MazariniUser): { items: IUserLootItem[]; effects: IEffectItem[] } {
        const items = RandomUtils.shuffleList(this.findMissingItems(series, user)).slice(0, 3)
        const effectPool = DondItems.getChestEffects(LootboxQuality.Elite).filter((effect) => series.hasColor || !effect.label.includes('color'))
        const effects = RandomUtils.shuffleList(effectPool).slice(0, 3 - items.length)
        return { items, effects }
    }

    private userOwnsItem(user: MazariniUser, item: IUserLootItem) {
        const owned = (user.loot?.[item.series]?.inventory?.[item.rarity]?.items as IUserLootItem[]) ?? []
        return owned.some((ownedItem) => this.equalItems(ownedItem, item) && ownedItem.amount > 0)
    }

    private getRandomItemForRarity(rarity: ItemRarity, series: ILootSeries, colored: boolean, user: MazariniUser): IUserLootItem {
        const rarityItems = this.getRarityItems(series, rarity)
        const item = RandomUtils.getRandomItemFromList(rarityItems)
        const color = this.getRandomColor(colored && series.hasColor, user)
        return { name: item, series: series.name, rarity: rarity, color: color, amount: 1, isCCG: series.isCCG ?? false }
    }

    private async getSeriesOrDefault(series: string, isPack: boolean = false): Promise<ILootSeries> {
        const lootboxSeries = (await this.getSeries()).filter((serie) => (isPack && serie.isCCG) || (!isPack && (!serie.isCCG || GameValues.ccg.isLootable)))
        const seriesName = series && series !== '' ? series : lootboxSeries.sort((a, b) => new Date(b.added).getTime() - new Date(a.added).getTime())[0].name
        const selectedSeries = lootboxSeries.find((x) => x.name === seriesName) ?? lootboxSeries[0]
        return await this.filterOutNonCollectible(selectedSeries)
    }

    private async filterOutNonCollectible(series: ILootSeries): Promise<ILootSeries> {
        if (!series.isCCG) return series
        const cards = { mazariniCCG, swCCG, hpCCG }
        const fullSeries = cards[series.name] as CCGCard[]
        return {
            ...series,
            common: this.filterRarity(series.common, fullSeries),
            rare: this.filterRarity(series.rare, fullSeries),
            epic: this.filterRarity(series.epic, fullSeries),
            legendary: this.filterRarity(series.legendary, fullSeries),
        }
    }

    private filterRarity(items: string[], series: CCGCard[]) {
        return items.filter((item) => this.isCollectible(item, series))
    }

    private isCollectible(item: string, series: CCGCard[]) {
        const seriesItem = series.find((card) => card.id == item)
        return seriesItem.collectible ?? true
    }

    private async getSeriesOrDefaultForInventory(series: string): Promise<ILootSeries> {
        const lootboxSeries = await this.getSeries()
        const seriesName = series && series !== '' ? series : lootboxSeries.sort((a, b) => new Date(b.added).getTime() - new Date(a.added).getTime())[0].name
        return lootboxSeries.find((x) => x.name === seriesName) ?? lootboxSeries[0]
    }

    private async getSeries(): Promise<ILootSeries[]> {
        if (!this.series) this.series = await this.client.database.getLootboxSeries()
        return this.series
    }

    private getRarityItems(series: ILootSeries, rarity: ItemRarity): string[] {
        if (rarity === ItemRarity.Common) return series.common
        else if (rarity === ItemRarity.Rare) return series.rare
        else if (rarity === ItemRarity.Epic) return series.epic
        else if (rarity === ItemRarity.Legendary) return series.legendary
        else if (rarity === ItemRarity.Unobtainable) return ['unobtainable']
        else return undefined
    }

    private getRandomColor(colored: boolean, user: MazariniUser): ItemColor {
        const flipped = user.effects?.positive?.lootColorsFlipped
        const roll = Math.random()
        if (!colored) return ItemColor.None
        else if (roll < 1 / 6) return flipped ? ItemColor.Silver : ItemColor.Diamond // 1/6 chance for diamond
        else if (roll < 1 / 2) return ItemColor.Gold // 2/6 chance for gold
        else return flipped ? ItemColor.Diamond : ItemColor.Silver // 3/6 chance for silver
    }

    private registerItemOnUser(user: MazariniUser, newItem: IUserLootItem) {
        this.ensureUserLootSeries(user, newItem.series)
        if (newItem.rarity === ItemRarity.Unobtainable) {
            // still save the user - the box/chest purchase was already counted in their stats
            this.client.database.updateUser(user)
            return this.updateUnobtainableHolder(newItem.series, user)
        }
        let items = (user.loot[newItem.series][`inventory`][newItem.rarity]['items'] as IUserLootItem[]) ?? new Array<IUserLootItem>()
        const itemAlreadyCollected = items.some((item) => this.equalItems(item, newItem))
        if (itemAlreadyCollected) {
            items = this.incrementItemCount(items, newItem)
        } else {
            items.push(newItem)
        }
        user.loot[newItem.series][`inventory`][newItem.rarity]['img'] = ''
        user.loot[newItem.series][`inventory`][newItem.rarity]['items'] = items
        this.lootStats(user, newItem.series).registerItem(newItem)
        this.client.database.updateUser(user)
    }

    /** Stats for the user's series, creating the series entry (or missing stats on an old one) first so a new series can't crash on it */
    private lootStats(user: MazariniUser, seriesName: string) {
        this.ensureUserLootSeries(user, seriesName)
        return new LootStatsHelper(user.loot[seriesName].stats)
    }

    private async updateUnobtainableHolder(seriesName: string, user: MazariniUser) {
        const allSeries = await this.getSeries()
        const updateSeries = allSeries.find((x) => x.name === seriesName)
        const previousHolder = updateSeries.unobtainableHolder
        updateSeries.unobtainableHolder = user.id
        this.series = allSeries.map((s) => (s.name === seriesName ? updateSeries : s))
        this.database.updateLootboxSeries(updateSeries)
        this.regenerateSwappedInventories(updateSeries, [previousHolder, user.id])
    }

    /** The holder's stored inventory may predate a swap (or a restart lost track of it) - redraw the swapped rarities once per run.
     * Queues the update synchronously, so printInventory waits for the new images */
    private refreshSwappedItemsOnce(user: MazariniUser, series: ILootSeries) {
        const key = `${user.id};${series.name}`
        if (series.unobtainableHolder !== user.id || this.swapsRefreshed.has(key) || !user.loot?.[series.name]) return
        const rarities = HolderSwaps.raritiesWithSwaps(series)
        if (rarities.length === 0) return
        this.swapsRefreshed.add(key)
        this.generateInventoryParts(user, series.name, rarities)
    }

    /** Items that look different for the unobtainable holder have to be redrawn for both the new and the previous holder */
    private async regenerateSwappedInventories(series: ILootSeries, userIds: string[]) {
        const rarities = HolderSwaps.raritiesWithSwaps(series)
        if (rarities.length === 0) return
        for (const userId of [...new Set(userIds)].filter((id) => id && id.length > 0)) {
            try {
                const user = await this.client.database.getUser(userId)
                if (!user?.loot?.[series.name]) continue
                await this.generateInventoryParts(user, series.name, rarities)
            } catch (e) {
                this.messageHelper.sendLogMessage(`Klarte ikke å oppdatere inventory for ${userId} etter ny unobtainable-eier i ${series.name}: ${e}`)
            }
        }
    }

    equalItems = (item1: IUserLootItem, item2: IUserLootItem) => item1.name === item2.name && item1.color === item2.color

    public giveCardsForTesting(user: MazariniUser, items: IUserLootItem[]) {
        for (const item of items) this.registerItemOnUser(user, item)
    }

    /** Creates a blank loot series entry on the user if it doesn't exist yet, and blank stats on an entry that has none */
    private ensureUserLootSeries(user: MazariniUser, seriesName: string) {
        const blankStats = (): ILootStats => ({
            chipsSpent: 0,
            chestsOpened: { basic: 0, premium: 0, elite: 0, special: 0 },
            boxesOpened: { basic: 0, premium: 0, elite: 0, special: 0 },
            rarities: {
                common: { none: 0, silver: 0, gold: 0, diamond: 0 },
                rare: { none: 0, silver: 0, gold: 0, diamond: 0 },
                epic: { none: 0, silver: 0, gold: 0, diamond: 0 },
                legendary: { none: 0, silver: 0, gold: 0, diamond: 0 },
            },
            trades: { in: 0, up: 0 },
            achievements: { daysWithUnobtainable: 0 },
        })
        if (user.loot?.[seriesName]) {
            if (!user.loot[seriesName].stats) user.loot[seriesName].stats = blankStats()
            return
        }
        if (!user.loot) user.loot = {} as any
        user.loot[seriesName] = {
            name: seriesName,
            pityLevel: { level: 0, consequtiveDuplicates: 0, chipsSinceNonDuplicate: 0 },
            inventory: {
                common: { items: [], img: '' },
                rare: { items: [], img: '' },
                epic: { items: [], img: '' },
                legendary: { items: [], img: '' },
            },
            stats: blankStats(),
        }
    }

    private incrementItemCount(items: IUserLootItem[], newItem: IUserLootItem) {
        return items.map((item) => (this.equalItems(item, newItem) ? { ...item, amount: item.amount + newItem.amount } : item))
    }

    private removeItemsFromUser(itemsToRemove: IUserLootItem[], user: MazariniUser) {
        let items = user.loot[itemsToRemove[0].series][`inventory`][itemsToRemove[0].rarity]['items'] as IUserLootItem[]
        itemsToRemove.forEach((item) => {
            items = items.map((el) => (this.equalItems(el, item) ? { ...el, amount: el.amount - item.amount } : el))
        })
        user.loot[itemsToRemove[0].series][`inventory`][itemsToRemove[0].rarity]['img'] = ''
        items.filter((item) => item.amount > 0)
        user.loot[itemsToRemove[0].series][`inventory`][itemsToRemove[0].rarity]['items'] = items
    }

    private collectableToString(item: IUserLootItem) {
        return `${item.series};${item.rarity};${item.name};${item.color}`
    }

    /** openedSeries is the series the box/chest was opened from - an item from another series (the KJLU David Wallace) gets that series' intro */
    private async revealCollectable(interaction: ChatInteraction | BtnInteraction, item: IUserLootItem, timer?: number, openedSeries?: string) {
        if (item.isCCG) return this.revealCCGLoot()
        const mgItemBuilder = new MediaGalleryItemBuilder()
        const files: AttachmentBuilder[] = []
        const isCrossover = !!openedSeries && openedSeries !== item.series && this.getRevealGenerator().hasAssets(openedSeries)
        if (isCrossover || this.getRevealGenerator().hasAssets(item.series)) {
            const reveal = await (isCrossover ? this.generateCrossoverReveal(openedSeries, item) : this.generateReveal(item, interaction.user.id)).catch(
                (e) => {
                    this.messageHelper.sendLogMessage(`Klarte ikke å generere reveal for ${item.series} ${item.name} (${item.color}): ${e}`)
                    return undefined
                }
            )
            if (!reveal) {
                const name = await this.getItemDisplayName(item)
                return this.messageHelper.replyToInteraction(interaction, `Du fikk ${name} (${item.rarity}, ${item.color})`, { hasBeenDefered: true })
            }
            files.push(new AttachmentBuilder(reveal, { name: 'reveal.webp' }))
            mgItemBuilder.setURL('attachment://reveal.webp')
        } else {
            mgItemBuilder.setURL(await this.client.database.getLootGifLink(this.getGifPath(item)))
        }
        const container = new SimpleContainer()
        const mg = new MediaGalleryBuilder()
        mg.addItems(mgItemBuilder)
        container.addComponent(mg, 'loot-gif')
        const color = (interaction.member as GuildMember).displayColor
        container.setColor(color)
        const reply = await this.messageHelper.replyToInteraction(interaction, '', { hasBeenDefered: true }, [container.container], files)
        this.addReaction(reply, item, timer)
    }

    /** Built on every open (~0.7s) instead of stored. The motive is the series' full-size file, or the item's emoji if there's none */
    private async generateReveal(item: IUserLootItem, userId: string): Promise<Buffer> {
        const generator = this.getRevealGenerator()
        // The unobtainable holder sees some items swapped (e.g. Rizztoffer instead of Kristoffer Joner)
        const swap = HolderSwaps.forItem(
            (await this.getSeries()).find((s) => s.name === item.series),
            userId,
            item
        )
        const swappedMotive = swap ? HolderSwaps.motive(item, swap) : undefined
        if (swappedMotive) return generator.generate(item, swappedMotive, swap.displayName)
        const motive = generator.localMotive(item) ?? (await this.getEmojiMotive(item))
        return generator.generate(item, motive, await this.getItemDisplayName(item))
    }

    /** The item's own stored reveal ends on its card - that card goes under the opened series' intro */
    private async generateCrossoverReveal(openedSeries: string, item: IUserLootItem): Promise<Buffer> {
        const link = await this.client.database.getLootGifLink(this.getGifPath(item))
        const otherReveal = Buffer.from(await (await fetch(link)).arrayBuffer())
        return this.getRevealGenerator().generateCrossover(openedSeries, item, otherReveal)
    }

    /** Discord keeps application emojis at 128x128, so this is only the fallback for a missing motive file */
    private async getEmojiMotive(item: IUserLootItem): Promise<Buffer> {
        const emoji = await this.getLootApplicationEmoji(item)
        if (!emoji.emojiObject) throw new Error('fant hverken motivfil eller emoji')
        return Buffer.from(await (await fetch(emoji.emojiObject.imageURL({ extension: 'png', size: 128 }))).arrayBuffer())
    }

    private async getItemDisplayName(item: IUserLootItem): Promise<string> {
        return this.displayNameIn(await this.getSeries(), item)
    }

    /** The item's real name from its series (item ids are emoji-safe, e.g. 'kj' for Kristoffer Joner) */
    private displayNameIn(allSeries: ILootSeries[], item: IUserLootItem): string {
        const series = allSeries.find((serie) => serie.name === item.series)
        return series?.displayNames?.[item.name] ?? TextUtils.formatRevealGifString(item.name)
    }

    private async revealCCGLoot() {
        //TODO
    }

    private async addReaction(reply: Message | InteractionResponse, item: IUserLootItem, timer?: number) {
        const emoji = await this.getLootApplicationEmoji(item)
        if (!emoji.emojiObject) return // new series may not have its emojis uploaded yet
        let msg = undefined
        if (reply instanceof InteractionResponse) {
            msg = await reply.fetch()
        } else {
            msg = reply
        }
        setTimeout(
            () => {
                msg.react(emoji.emojiObject.identifier)
            },
            timer ? timer * 1000 : 30000
        )
    }

    private async getLootApplicationEmoji(item: IUserLootItem) {
        let emojiName = `${item.series}_${item.name}_${item.color.charAt(0)}`.toLowerCase()
        if (item.rarity === ItemRarity.Unobtainable) emojiName = `${item.series}_unobtainable`
        return await this.client.getEmoji(emojiName)
    }

    private getGifPath(item: IUserLootItem): string {
        if (item.rarity === ItemRarity.Unobtainable) return `loot/${item.series}/unobtainable.webp`
        let fileFormat = '.webp'
        if (['mazarini', 'sw'].includes(item.series)) fileFormat = '.gif'
        return `loot/${item.series}/${item.name}_${item.color}${fileFormat}`
    }

    private async qualityAutocomplete(interaction: ATCInteraction) {
        const cmd = interaction.options.getSubcommand()
        const boxes = cmd === 'pack' ? await this.getLootpacks() : await this.getLootboxes()
        const price = (box: ILootbox) => (cmd === 'pack' ? `${box.price} shards` : `${(cmd === 'chest' ? 2 : 1) * (box.price / 1000)}K`)
        interaction.respond(
            boxes.filter((box) => !box.rewardOnly).map((box) => ({ name: `${TextUtils.capitalizeFirstLetter(box.name)} ${price(box)}`, value: box.name }))
        )
    }

    private async seriesAutocomplete(interaction: ATCInteraction) {
        const cmd = interaction.options.getSubcommand()
        const series = await this.getSeries()
        let filteredSeries = series
        if (cmd === 'art') filteredSeries = filteredSeries.filter((serie) => InventoryArts.forSeries(serie).length > 0)
        else if (cmd === 'pack') filteredSeries = filteredSeries.filter((serie) => serie.isCCG)
        else filteredSeries = filteredSeries.filter((series) => !series.isCCG || GameValues.ccg.isLootable)
        const optionList: any = interaction.options
        const input = optionList.getFocused().toLowerCase()
        interaction.respond(
            filteredSeries
                .filter((series) => `${series.name} ${series.displayName ?? ''}`.toLowerCase().includes(input))
                .map((series) => ({ name: series.displayName ?? series.name, value: series.name }))
        )
    }

    /** Switches to one of the user's unlocked backgrounds and starts regenerating the inventory with it. Returns an error message if it can't */
    private async setInventoryBackground(user: MazariniUser, series: ILootSeries, name: string): Promise<string | undefined> {
        const art = InventoryArts.forSeries(series).find((a) => a.name === name)
        if (!art || !InventoryArts.unlocked(user.loot?.[series.name]).includes(name)) return 'Du har ikke låst opp den bakgrunnen'
        this.ensureUserLootSeries(user, series.name)
        user.loot[series.name].unlockedArts = InventoryArts.unlocked(user.loot[series.name]) // keeps a pre-unlock purchase once it's been switched away from
        user.loot[series.name].inventoryArt = art
        // saved before regenerating - that re-reads and saves the user too, and must not overwrite the new choice
        await this.database.updateUser(user)
        // queues the update synchronously, so printInventory waits for the new images
        this.generateInventoryParts(user, series.name, [ItemRarity.Common, ItemRarity.Rare, ItemRarity.Epic, ItemRarity.Legendary])
        return undefined
    }

    private async backgroundAutocomplete(interaction: ATCInteraction) {
        const user = await this.client.database.getUser(interaction.user.id)
        const seriesParam = (interaction.options.get('series')?.value as string) ?? user.userSettings?.activeLootSeries
        const series = await this.getSeriesOrDefaultForInventory(seriesParam)
        const unlocked = InventoryArts.unlocked(user.loot?.[series.name])
        const input = ((interaction.options as any).getFocused() as string).toLowerCase()
        interaction.respond(
            InventoryArts.forSeries(series)
                .filter((art) => unlocked.includes(art.name) && InventoryArts.displayName(art).toLowerCase().includes(input))
                .slice(0, 25)
                .map((art) => ({ name: InventoryArts.displayName(art), value: art.name }))
        )
    }

    private async printInventory(interaction: ChatInteraction | BtnInteraction) {
        if (interaction.isButton()) {
            interaction.deferUpdate()
            if (interaction.customId.split(';')[1] !== interaction.user.id) return
        }
        let user = await this.client.database.getUser(interaction.user.id)
        const seriesParam = this.resolveLootSeries(user, interaction)
        const series = await this.getSeriesOrDefaultForInventory(seriesParam)
        const chosenBackground = interaction.isChatInputCommand() ? (interaction.options.get('bakgrunn')?.value as string) : undefined
        if (chosenBackground) {
            const error = await this.setInventoryBackground(user, series, chosenBackground)
            if (error) return this.messageHelper.replyToInteraction(interaction, error, { hasBeenDefered: true })
        }
        this.refreshSwappedItemsOnce(user, series)
        let attempts = 0
        const intervalId = setInterval(async () => {
            attempts++
            if (attempts > 20) {
                this.messageHelper.replyToInteraction(interaction, 'Klarte ikke å hente inventory', { hasBeenDefered: true })
                clearInterval(intervalId)
            }
            if (!this.userHasInventoryInQueue(user.id, series.name)) {
                clearInterval(intervalId)
                try {
                    user = await this.client.database.getUser(interaction.user.id)
                    if (!(await this.verifyUserHasInventoryImages(user, series.name))) {
                        return this.printInventory(interaction)
                    }
                    if (!(await this.userHasValidInventoryLinks(user, series.name))) {
                        user = await this.client.database.getUser(interaction.user.id)
                    }
                    const unobtainableSeries = (series.unobtainableHolder ?? '') === user.id ? series.name : ''
                    const img = await this.getImageGenerator().stitchInventory(user.loot[series.name].inventory, unobtainableSeries)
                    const file = new AttachmentBuilder(img, { name: 'inventory.png' })
                    const refreshBtn = refreshInventoryBtn(user.id, series.name)
                    if (interaction.isButton()) {
                        interaction.message.edit({ files: [file], components: [refreshBtn] })
                    }
                    this.messageHelper.replyToInteraction(interaction, '', { hasBeenDefered: true }, [refreshBtn], [file])
                } catch (e) {
                    this.messageHelper.sendLogMessage(`Klarte ikke å generere inventory for ${interaction.user.username} (${series.name}): ${e}`)
                    this.messageHelper.replyToInteraction(interaction, 'Klarte ikke å hente inventory', { hasBeenDefered: true })
                }
            }
        }, 1500)
    }

    private userHasInventoryInQueue(userid: string, series: string) {
        return this.inventoryUpdateQueue.some((update) => update.userId === userid && update.series === series)
    }

    private async verifyUserHasInventoryImages(user: MazariniUser, series: string) {
        let inventoryComplete = true
        const rarities = [ItemRarity.Common, ItemRarity.Rare, ItemRarity.Epic, ItemRarity.Legendary]
        for (const rarity of rarities) {
            const url = user.loot[series].inventory[rarity].img
            if (!url || url.length === 0) {
                inventoryComplete = false
                await this.generateInventoryParts(user, series, [rarity])
            }
        }
        return inventoryComplete
    }

    private async userHasValidInventoryLinks(user: MazariniUser, series: string) {
        let allLinksValid = true
        const rarities = [ItemRarity.Common, ItemRarity.Rare, ItemRarity.Epic, ItemRarity.Legendary]
        for (const rarity of rarities) {
            const url = user.loot[series].inventory[rarity].img
            const res = await fetch(url)
            if (!res.ok) {
                allLinksValid = false
                await this.generateInventoryParts(user, series, [rarity])
            }
        }
        return allLinksValid
    }

    /* LEAVE THIS FOR NOW - can revisit if containers can set image size
    
    private async printInventoryV2(interaction: ChatInteraction) {
        const user = await this.client.database.getUser(interaction.user.id)
        const seriesParam = this.resolveLootSeries(user, interaction)
        const series = await this.getSeriesOrDefault(seriesParam)
        const inventory = user.loot[series.name]['inventory']
        const container = inventoryContainer()
        const notUpdated = this.updateInventoryContainer(container, ['common', 'rare', 'epic', 'legendary'], inventory)

        // MediaGallery approach
        const msg = await this.messageHelper.replyToInteraction(interaction, '', { hasBeenDefered: true }, [container.container])

        // File approach
        // const attachments = await this.getInventoryAttachements(['common', 'rare', 'epic', 'legendary'], inventory)
        // const msg = await this.messageHelper.replyToInteraction(interaction, '', { hasBeenDefered: true }, [container.container], attachments)

        if (notUpdated && notUpdated.length > 0) this.updateInventoryAfterSent(container, series.name, notUpdated, msg, user.id)
    }

    Needed for file approach
    private async getInventoryAttachements(rarities: string[], inventory: IUserLootSeriesInventory): Promise<AttachmentBuilder[]> {
        const attachments = new Array<AttachmentBuilder>()
        for (const rarity of rarities) {
            const { body } = await request(inventory[rarity]['img'])
            const buffer = Buffer.from(await body.arrayBuffer())

            // wrap in attachment
            const attachment = new AttachmentBuilder(buffer, { name: `${rarity}.png` })
            attachments.push(attachment)
        }
        return attachments
    }

    private updateInventoryContainer(container: SimpleContainer, rarities: string[], inventory: IUserLootSeriesInventory): string[] {
        const notUpdated = []
        for (const rarity of rarities) {
            if (inventory[rarity]['img']) {
                // MediaGallery approach
                const inventoryPart = ComponentsHelper.createMediaGalleryComponent().addItems([
                    ComponentsHelper.createMediaItemComponent().setURL(inventory[rarity]['img']),
                ])

                // File approach
                // const inventoryPart = new FileBuilder({
                //     file: { url: `attachment://${rarity}.png` },
                // })

                container.replaceComponent(rarity, inventoryPart)
            } else {
                notUpdated.push(rarity)
            }
        }
        return notUpdated
    }

    private updateInventoryAfterSent(container: SimpleContainer, series: string, rarities: string[], msg: Message | InteractionResponse, userId: string) {
        let toUpdate = rarities
        let attempts = 0
        const intervalId = setInterval(async () => {
            attempts++
            const user = await this.client.database.getUser(userId)
            const inventory = user.loot[series]['inventory']
            toUpdate = this.updateInventoryContainer(container, toUpdate, inventory)
            if (!toUpdate || toUpdate.length === 0) {
                msg.edit({ components: [container.container] })
                clearInterval(intervalId)
            }
            if (attempts > 5) clearInterval(intervalId)
        }, 5000)
    }
    */

    private async generateInventoryParts(user: MazariniUser, series: string, rarities: Array<ItemRarity>, isCCG: boolean = false) {
        const updates: InventoryUpdate[] = rarities.map((rarity) => ({ userId: user.id, series: series, rarity: rarity }))
        this.inventoryUpdateQueue.push(...updates)
        const seriesObj = await this.getSeriesOrDefault(series, isCCG)
        for (const rarity of rarities) {
            const img = await this.getImageGenerator().generateImageForCollectablesRarity(user, seriesObj, rarity)
            await this.database.uploadUserInventory(user, `${series}/${rarity}.png`, img)
        }
        await this.updateUserInventoryLinks(user.id, series, rarities)
    }

    private async updateUserInventoryLinks(userId: string, series: string, rarities: Array<ItemRarity>) {
        const user = await this.client.database.getUser(userId)
        for (const rarity of rarities) {
            const imgUrl = await this.database.getUserInventory(user, series, rarity)
            user.loot[series]['inventory'][rarity]['img'] = imgUrl
        }
        await this.database.updateUser(user)
        const updates: InventoryUpdate[] = rarities.map((rarity) => ({ userId: user.id, series: series, rarity: rarity }))
        this.removeInventoryUpdatesFromQueue(updates)
    }

    private removeInventoryUpdatesFromQueue(updates: InventoryUpdate[]) {
        for (const update of updates) {
            const index = this.inventoryUpdateQueue.findIndex((obj) => Object.entries(update).every(([key, value]) => (obj as any)[key] === value))
            if (index !== -1) this.inventoryUpdateQueue.splice(index, 1)
        }
    }

    private getColorOrder(color: ItemColor) {
        if (color === ItemColor.None) return 1
        else if (color === ItemColor.Silver) return 2
        else if (color === ItemColor.Gold) return 3
        else if (color === ItemColor.Diamond) return 4
    }

    private getRarityOrder(rarity: ItemRarity) {
        if (rarity === ItemRarity.Common) return 1
        else if (rarity === ItemRarity.Rare) return 2
        else if (rarity === ItemRarity.Epic) return 3
        else if (rarity === ItemRarity.Legendary) return 4
    }

    private async itemAutocomplete(interaction: ATCInteraction) {
        const user = await this.client.database.getUser(interaction.user.id)
        const optionList: any = interaction.options
        const focused = optionList._hoistedOptions.find((option) => option.focused)
        const isTradeUp = interaction.options.getSubcommand() === 'up'
        if (focused.name === 'item1') this.firstItemAutocomplete(interaction, user, isTradeUp)
        else this.secondaryItemsAutocomplete(interaction, user, isTradeUp)
    }

    private async firstItemAutocomplete(interaction: ATCInteraction, user: MazariniUser, filterOutLegendaries: boolean) {
        const optionList: any = interaction.options
        const collectables = this.getSortedCollectables(user, filterOutLegendaries)
        interaction.respond(await this.itemChoices(collectables, optionList.getFocused()))
    }

    private async itemChoices(collectables: IUserLootItem[], focused: string) {
        const allSeries = await this.getSeries()
        const search = focused.toLowerCase()
        return collectables
            .map((item) => ({ item, name: this.displayNameIn(allSeries, item) }))
            .filter(({ item, name }) => this.collectableToString(item).includes(search) || name.toLowerCase().includes(search))
            .slice(0, 25)
            .map(({ item, name }) => ({ name: `${name} (${item.color}) x${item.amount}`, value: this.collectableToString(item) }))
    }

    private async secondaryItemsAutocomplete(interaction: ATCInteraction, user: MazariniUser, filterOutLegendaries: boolean) {
        const optionList: any = interaction.options
        const allItems = optionList._hoistedOptions
        const filter = this.getSortFilter(allItems.find((item) => item.name === 'item1')?.value)
        const collectables = this.getSortedCollectables(user, filterOutLegendaries, filter)
        const filteredCollectables = this.removeSelectedItems(collectables, allItems)
        interaction.respond(await this.itemChoices(filteredCollectables, optionList.getFocused()))
    }

    private getSortedCollectables(user: MazariniUser, filterOutLegendaries: boolean, filter?: { series: string; rarity: string }) {
        const onlyShowDups = user.userSettings?.onlyShowDupesOnTrade ?? false
        const activeSeries = user.userSettings?.activeLootSeries ?? ''
        const allItems = this.getUserLoot(user, filter)
        const filtered = allItems
            .map((item) => (onlyShowDups ? { ...item, amount: item.amount - 1 } : item))
            .filter((item) => item.amount >= 1)
            .sort((a, b) => this.collectableSortString(a, activeSeries).localeCompare(this.collectableSortString(b, activeSeries)))
        if (filterOutLegendaries) return filtered.filter((item) => item.rarity !== ItemRarity.Legendary)
        else return filtered
    }

    private getUserLoot(user: MazariniUser, filter?: { series: string; rarity: string }) {
        const loot = new Array<IUserLootItem>()
        const series = filter ? [filter.series] : (this.series ?? []).filter((serie) => !serie.isCCG).map((serie) => serie.name)
        const rarities = filter ? [filter.rarity] : ['common', 'rare', 'epic', 'legendary']
        for (const serie of series) {
            for (const rarity of rarities) {
                const items = user.loot?.[serie]?.inventory?.[rarity]?.items
                if (items) loot.push(...items)
            }
        }
        return loot
    }

    private collectableSortString(item: IUserLootItem, activeSeries?: string) {
        let num = item.series === this.newestSeries.name ? 1 : 2
        if (activeSeries && activeSeries === item.series) num = 0
        return `${num}_${item.series}_${this.getRarityOrder(item.rarity)}_${item.name}_${this.getColorOrder(item.color)}`
    }

    private getSortFilter(input: string): { series: string; rarity: string } {
        if (!input) return undefined
        const split = input.split(';')
        if (split.length === 4) return { series: split[0], rarity: split[1] }
        else return undefined
    }

    private removeSelectedItems(collectables: IUserLootItem[], inputs: any[]) {
        let filtered = collectables.slice()
        inputs
            .filter((input) => !input.focused)
            .forEach((input) => {
                const split = input.value.split(';')
                if (split.length === 4) {
                    filtered = filtered.map((el) => (el.name === split[2] && el.color === split[3] ? { ...el, amount: el.amount - 1 } : el))
                }
            })
        return filtered.filter((item) => item.amount > 0)
    }

    private verifyInputIsValid(inputs: any[], user: MazariniUser) {
        return this.formatIsCorrect(inputs) && this.isSameSeriesAndRarity(inputs) && this.allItemsAreOwned(this.inputsToIUserLootItems(inputs), user)
    }

    private formatIsCorrect(inputs: any[]) {
        return inputs.every((input) => input.value.split(';').length === 4)
    }

    private isSameSeriesAndRarity(inputs: any[]) {
        const filter = this.getSortFilter(inputs.find((item) => item.name === 'item1').value)
        if (!filter) return false
        return inputs.every((input) => {
            const split = input.value.split(';')
            return filter.series === split[0] && filter.rarity === split[1]
        })
    }

    private inputsToIUserLootItems(inputs: any[]): IUserLootItem[] {
        const collectables: IUserLootItem[] = new Array<IUserLootItem>()
        inputs.forEach((input) => {
            const split = input.value.split(';')
            collectables.push({
                series: split[0],
                rarity: split[1],
                name: split[2],
                color: split[3],
                amount: 1,
            })
        })
        return collectables
    }

    private allItemsAreOwned(inputs: IUserLootItem[], user: MazariniUser) {
        let collectables = user.loot[inputs[0].series].inventory[inputs[0].rarity].items
        let foundAll = true
        inputs.forEach((input) => {
            let found = false
            collectables = collectables.map((item) => {
                if (this.collectableToString(item) === this.collectableToString(input)) {
                    found = true
                    return { ...item, amount: item.amount - 1 }
                } else {
                    return item
                }
            })
            if (!found) foundAll = false
            collectables = collectables.filter((item) => item.amount > 0)
        })
        return foundAll
    }

    private async tradeItems(interaction: ChatInteraction) {
        const user = await this.client.database.getUser(interaction.user.id)
        const optionList: any = interaction.options
        const allItems = optionList._hoistedOptions
        if (!this.verifyInputIsValid(allItems, user)) {
            return this.messageHelper.replyToInteraction(
                interaction,
                'Du har ugyldig input. Sørg for å velge fra de foreslåtte parameterne når du velger trade gjenstander.',
                { hasBeenDefered: true }
            )
        }
        const inputAsCollectables = this.inputsToIUserLootItems(allItems)
        const tradingToRarity = this.getResultingTradeRarity(inputAsCollectables[0].rarity, allItems.length)
        const pendingTrade: IPendingTrade = {
            userId: interaction.user.id,
            receiving: tradingToRarity,
            tradingIn: inputAsCollectables,
            series: inputAsCollectables[0].series,
        }
        const tradeID = randomUUID()
        this.pendingTrades.set(tradeID, pendingTrade)
        const collectableNames = await this.getCollectableNamesPrintString(inputAsCollectables)
        const embed = EmbedUtils.createSimpleEmbed('Trade', `Er du sikker på at du vil bytte: \n${collectableNames}\nfor en ny ${tradingToRarity} gjenstand?`)
        const buttons = tradeButtons(tradeID)
        this.messageHelper.replyToInteraction(interaction, embed, { hasBeenDefered: true }, [buttons])
    }

    private async getCollectableNamesPrintString(collectables: IUserLootItem[]): Promise<string> {
        const allSeries = await this.getSeries()
        const mergedCollectables = collectables.reduce((acc, current) => {
            const existing = acc.find((item) => this.collectableToString(item) === this.collectableToString(current))
            if (existing) existing.amount += current.amount
            else acc.push({ ...current })
            return acc
        }, new Array<IUserLootItem>())
        return mergedCollectables.reduce((acc, current) => {
            return acc + `${current.amount}x ${this.displayNameIn(allSeries, current)} (${current.color})\n`
        }, '\n')
    }

    private getResultingTradeRarity(rarity: ItemRarity, paramLength: number): ItemRarity {
        if (paramLength === 3) return rarity
        else if (rarity === ItemRarity.Common) return ItemRarity.Rare
        else if (rarity === ItemRarity.Rare) return ItemRarity.Epic
        else if (rarity === ItemRarity.Epic) return ItemRarity.Legendary
    }

    private async confirmTrade(interaction: BtnInteraction) {
        const deferred = await this.messageHelper.deferReply(interaction)
        if (!deferred) return this.messageHelper.sendMessage(interaction.channelId, { text: 'Noe gikk galt med interactionen. Prøv igjen.' })
        const user = await this.client.database.getUser(interaction.user.id)
        const pendingTrade = this.getPendingTrade(interaction)
        if (!(pendingTrade.userId === interaction.user.id)) {
            const really = await EmojiHelper.getEmoji('geggireally', interaction)
            return this.messageHelper.replyToInteraction(interaction, `${really.id}`, { hasBeenDefered: true })
        }
        if (!this.allItemsAreOwned(pendingTrade.tradingIn, user)) {
            await this.messageHelper.replyToInteraction(interaction, 'Du har ikke alle gjenstandene du prøver å bytte inn.', { hasBeenDefered: true })
            return this.cancelTrade(interaction)
        }
        const collectableNames = await this.getCollectableNamesPrintString(pendingTrade.tradingIn)
        const embed = EmbedUtils.createSimpleEmbed('Trade', `Bytter inn: \n${collectableNames}\nfor en ${pendingTrade.receiving} gjenstand`)
        interaction.message.edit({ embeds: [embed], components: [] })
        const colorChance = this.getTradeColorChance(pendingTrade.tradingIn)

        const colored = Math.random() < colorChance
        const seriesObj = await this.getSeriesOrDefault(pendingTrade.series)
        let rewardedItem = this.getRandomItemForRarity(pendingTrade.receiving, seriesObj, colored, user)
        while (this.itemIsSameAsTradedIn(rewardedItem, pendingTrade.tradingIn)) {
            rewardedItem = this.getRandomItemForRarity(pendingTrade.receiving, seriesObj, colored, user)
        }
        this.lootStats(user, rewardedItem.series).registerTrade(pendingTrade.tradingIn.length === 5)
        this.removeItemsFromUser(pendingTrade.tradingIn, user)
        this.registerItemOnUser(user, rewardedItem)
        this.generateInventoryParts(user, pendingTrade.series, [...new Set([pendingTrade.receiving, pendingTrade.tradingIn[0].rarity])])
        this.revealCollectable(interaction, rewardedItem)
        this.deletePendingTrade(interaction)
    }

    private itemIsSameAsTradedIn(newItem: IUserLootItem, tradingIn: IUserLootItem[]) {
        return tradingIn.some((item) => item.name === newItem.name && item.color === newItem.color)
    }

    private getTradeColorChance(items: IUserLootItem[]) {
        const initalChance = items.length > 3 ? 1 / 5 : 1 / 3 // 20% for trade up, 25% for trade in
        const silvers = items.filter((item) => item.color === ItemColor.Silver).length
        const golds = items.filter((item) => item.color === ItemColor.Gold).length
        const diamonds = items.filter((item) => item.color === ItemColor.Diamond).length
        return initalChance + (silvers * 1) / 10 + (golds * 1) / 5 + (diamonds * 1) / 3.33
    }

    private cancelTrade(interaction: BtnInteraction) {
        const pendingTrade = this.getPendingTrade(interaction)
        if (!(pendingTrade.userId === interaction.user.id)) return interaction.deferUpdate()
        interaction.message.delete()
        this.deletePendingTrade(interaction)
    }

    private getPendingTrade(interaction: BtnInteraction) {
        const tradeID = interaction.customId.split(';')[1]
        return this.pendingTrades.get(tradeID)
    }

    private deletePendingTrade(interaction: BtnInteraction) {
        const tradeID = interaction.customId.split(';')[1]
        return this.pendingTrades.delete(tradeID)
    }

    private async handleChestReDeal(interaction: BtnInteraction) {
        const deferred = await this.messageHelper.deferUpdate(interaction)
        if (!deferred) return this.messageHelper.sendMessage(interaction.channelId, { text: 'Noe gikk galt med interactionen. Prøv igjen.' })
        const pendingChest = this.getPendingChest(interaction)
        if (pendingChest?.userId === interaction.user.id && !pendingChest.hasRerolled) {
            pendingChest.hasRerolled = true // before the async work, so a double click can't re-roll twice
            this.openAndRegisterLootChest(interaction, pendingChest)
        }
    }

    private async executeLootSubCommand(interaction: ChatInteraction) {
        const deferred = await this.messageHelper.deferReply(interaction)
        if (!deferred) return this.messageHelper.sendMessage(interaction.channelId, { text: 'Noe gikk galt med interactionen. Prøv igjen.' })
        const cmdGroup = interaction.options.getSubcommandGroup()
        const cmd = interaction.options.getSubcommand()
        if (!cmdGroup && cmd === 'box') this.openAndRegisterLootbox(interaction)
        else if (!cmdGroup && cmd === 'chest') this.openAndRegisterLootChest(interaction)
        else if (!cmdGroup && cmd === 'pack') this.openAndRegisterLootPack(interaction)
        else if (!cmdGroup && cmd === 'inventory') this.printInventory(interaction)
        else if (!cmdGroup && cmd === 'art') this.purchaseLootArt(interaction)
        else if (cmdGroup && cmdGroup === 'trade') this.tradeItems(interaction)
    }

    private delegateAutocomplete(interaction: ATCInteraction) {
        const optionList: any = interaction.options
        const focused = optionList._hoistedOptions.find((option) => option.focused)
        if (focused.name === 'series') this.seriesAutocomplete(interaction)
        else if (focused.name === 'bakgrunn') this.backgroundAutocomplete(interaction)
        else if (focused.name.includes('quality')) this.qualityAutocomplete(interaction)
        else if (focused.name.includes('item')) this.itemAutocomplete(interaction)
    }

    // eslint-disable-next-line require-await
    async onTimedEvent(): Promise<IOnTimedEvent> {
        return { daily: [() => this.resetPendingChests(), () => this.incrementUnobtainable()], weekly: [], hourly: [] }
    }

    private resetPendingChests() {
        this.pendingChests.forEach((chest) => {
            const msg = chest.message
            if (msg) msg.delete()
        })
        this.pendingChests.clear()
        return true
    }

    private async incrementUnobtainable() {
        const allSeries = (await this.getSeries()).filter((series) => series.hasUnobtainable)
        for (const series of allSeries) {
            const holder = series.unobtainableHolder
            if (holder && holder.length > 0) {
                const user = await this.database.getUser(holder)
                if (user) {
                    this.lootStats(user, series.name).registerDayWithUnobtainable()
                    this.database.updateUser(user)
                }
            }
        }
        return true
    }

    getAllInteractions(): IInteractionElement {
        return {
            commands: {
                interactionCommands: [
                    {
                        commandName: 'loot',
                        command: (rawInteraction: ChatInteraction) => {
                            this.executeLootSubCommand(rawInteraction)
                        },
                        autoCompleteCallback: (interaction: ATCInteraction) => {
                            this.delegateAutocomplete(interaction)
                        },
                    },
                ],
                buttonInteractionComands: [
                    {
                        commandName: 'OPEN_LOOT',
                        command: (rawInteraction: BtnInteraction) => {
                            this.openLootFromButton(rawInteraction)
                        },
                    },
                    {
                        commandName: 'LOOT_TRADE_CONFIRM',
                        command: (rawInteraction: BtnInteraction) => {
                            this.confirmTrade(rawInteraction)
                        },
                    },
                    {
                        commandName: 'LOOT_TRADE_CANCEL',
                        command: (rawInteraction: BtnInteraction) => {
                            this.cancelTrade(rawInteraction)
                        },
                    },
                    {
                        commandName: 'LOOT_CHEST_SELECT',
                        command: (rawInteraction: BtnInteraction) => {
                            this.selectChestItem(rawInteraction)
                        },
                    },
                    {
                        commandName: 'LOOT_CHEST_REDEAL',
                        command: (rawInteraction: BtnInteraction) => {
                            this.handleChestReDeal(rawInteraction)
                        },
                    },
                    {
                        commandName: 'REFRESH_INVENTORY',
                        command: (rawInteraction: BtnInteraction) => {
                            this.printInventory(rawInteraction)
                        },
                    },
                ],
            },
        }
    }
}

const tradeButtons = (tradeID: string) => {
    return new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder({
            custom_id: `LOOT_TRADE_CONFIRM;${tradeID}`,
            style: ButtonStyle.Primary,
            label: `Bekreft`,
            disabled: false,
            type: 2,
        }),
        new ButtonBuilder({
            custom_id: `LOOT_TRADE_CANCEL;${tradeID}`,
            style: ButtonStyle.Secondary,
            label: `Avbryt`,
            disabled: false,
            type: 2,
        })
    )
}

const lootChestButton = (chestId: string, itemId: string) => {
    return new ButtonBuilder({
        custom_id: `LOOT_CHEST_SELECT;${chestId};${itemId}`,
        style: ButtonStyle.Primary,
        disabled: false,
        type: 2,
    })
}

const reDealChestButton = (chestId: string) => {
    return new ButtonBuilder({
        custom_id: `LOOT_CHEST_REDEAL;${chestId}`,
        style: ButtonStyle.Primary,
        label: `Re-roll items`,
        disabled: false,
        type: 2,
    })
}

const refreshInventoryBtn = (userId: string, series: string) => {
    return new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder({
            custom_id: `REFRESH_INVENTORY;${userId};;;${series}`,
            style: ButtonStyle.Secondary,
            label: `Refresh`,
            disabled: false,
            type: 2,
        })
    )
}

/** Not a reward from one of the tier pools, so it's offered whatever the chest quality: a Deal or No Deal token (of the chest's own tier). */
const chestMarkerEffects: Array<IEffectItem> = [
    {
        label: 'deal_or_no_deal',
        message: '',
        effect: (): void => {},
    },
]

const defaultEffects: IUserEffects = {
    positive: {},
    negative: {},
}
