import {
    ActionRowBuilder,
    ActivityType,
    APIInteractionGuildMember,
    ButtonBuilder,
    ButtonInteraction,
    ButtonStyle,
    ComponentType,
    GuildMember,
    ModalSubmitInteraction,
    StringSelectMenuBuilder,
    StringSelectMenuOptionBuilder,
    User,
} from 'discord.js'
import moment from 'moment'
import { AbstractCommands } from '../../Abstracts/AbstractCommand'
import { ATCInteraction, BtnInteraction, ChatInteraction, ModalInteraction, SelectStringInteraction } from '../../Abstracts/MazariniInteraction'
import { SimpleContainer } from '../../Abstracts/SimpleContainer'
import { environment } from '../../client-env'
import { MazariniClient } from '../../client/MazariniClient'
import { CCGCardGenerator } from '../../helpers/ccgCardGenerator'
import { ClientHelper } from '../../helpers/clientHelper'
import { ComponentsHelper } from '../../helpers/componentsHelper'
import { dbPrefix, ILootbox, MazariniEventType, prefixList } from '../../interfaces/database/databaseInterface'
import { IInteractionElement, IOnTimedEvent } from '../../interfaces/interactionInterface'
import { ITrackedReward, RewardTracker, RewardType } from '../../helpers/rewardTracker'
import { DailyJobs } from '../../Jobs/dailyJobs'
import { WeeklyJobs } from '../../Jobs/weeklyJobs'
import { MazariniBot } from '../../main'
import { Scripts } from '../../scripts/scripts'
import { EmbedUtils } from '../../utils/embedUtils'
import { MentionUtils } from '../../utils/mentionUtils'
import { MessageUtils } from '../../utils/messageUtils'
import { TextUtils } from '../../utils/textUtils'
import { DealOrNoDeal, DonDQuality } from '../games/dealOrNoDeal'
import { SpecialChests } from '../store/specialChests'
import { MoreOrLess } from '../games/moreOrLess'
import { GameValues } from '../../general/values'
import { LootboxCommands, LootType } from '../store/lootboxCommands'

const { ModalBuilder, TextInputBuilder, TextInputStyle } = require('discord.js')
// const { exec } = require('child_process')
// const { spawn } = require('node:child_process')
const pm2 = require('pm2')

export class Admin extends AbstractCommands {
    private static readonly eventTriggerSelectId = 'ADMIN_EVENT_TRIGGER_SELECT'

    constructor(client: MazariniClient) {
        super(client)
    }

    /** The rewards saved before the restart - their claim and Open loot buttons work again, and nobody can claim one twice. */
    async onReady() {
        const saved = await this.client.database.getTrackedRewards().catch(() => [])
        RewardTracker.load(saved)
    }

    override async onSave() {
        await this.saveTrackedRewards()
        return true
    }

    private async saveTrackedRewards() {
        await this.client.database.saveTrackedRewards(RewardTracker.all()).catch((e) => this.messageHelper.sendLogMessage(`Lagring av rewards feilet: ${e}`))
    }

    // eslint-disable-next-line require-await
    async onTimedEvent(): Promise<IOnTimedEvent> {
        // onSave doesn't run if the bot crashes, so the rewards are also saved every hour
        return {
            daily: [],
            weekly: [],
            hourly: [
                () => {
                    this.saveTrackedRewards()
                    return true
                },
            ],
        }
    }

    private async setSpecificValue(interaction: ChatInteraction): Promise<void> {
        const user = interaction.options.get('bruker')?.user
        const property = interaction.options.get('property')?.value as string | number
        const value = interaction.options.get('verdi')?.value
        const secondaryProperty = interaction.options.get('secondary')?.value as string | number

        //TODO: REFACTOR
        if (property === 'daily') {
            const dj = new DailyJobs(this.messageHelper, this.client)
            dj.runJobs()
            this.messageHelper.sendLogMessage(`Daily Jobs was forced to run by ${interaction.user.username}`)
        } else if (property === 'weekly') {
            const wj = new WeeklyJobs(this.messageHelper, this.client)
            wj.runJobs()
        } else {
            let logMsg = ''
            let hasAck = false

            //Double check that all where supplied in the interaction
            if (user && property && value) {
                const dbUser = await this.client.database.getUntypedUser(user.id)
                if (dbUser) {
                    const prop = dbUser[property] //Check if property exists on DB user

                    if (prefixList.includes(property as dbPrefix) || prop) {
                        let oldVal = dbUser[property] //Used for logging

                        if (typeof prop === 'object') {
                            //if prop is an object, we need to find the value that should actually be set
                            if (secondaryProperty && prop[secondaryProperty]) {
                                oldVal = dbUser[property][secondaryProperty]
                                //If the property within the object exists, we update it
                                dbUser[property][secondaryProperty] = value
                            } else {
                                hasAck = true
                                this.messageHelper.replyToInteraction(
                                    interaction,
                                    secondaryProperty
                                        ? `Det ser ut som du prøver å sette en verdi på et objekt. Du må legge til verdien som skal settes på dette objektet ved bruk av argumentet "secondary".`
                                        : `Du har prøvd å sette en verdi i objektet ${prop} og har brukt verdien ${secondaryProperty}. Denne finnes ikke på objektet, eller så mangler brukeren objektet.`,
                                    { ephemeral: true }
                                )
                            }
                        } else if (typeof prop === 'number') dbUser[property] = Number(value)
                        else dbUser[property] = value

                        this.client.database.updateUser(dbUser)
                        if (!hasAck)
                            this.messageHelper.replyToInteraction(
                                interaction,
                                `Oppdaterte ${property} for ${user.username}. Ny verdi er ${value}, gammel verdi var ${oldVal}`
                            )
                        logMsg = `Setvalue ble brukt av ${interaction.user.username} for å sette verdi for bruker ${user.username} sin ${property}. Gammel verdi var ${oldVal}, ny verdi er ${value}`
                    } else {
                        logMsg = `Setvalue ble brukt av ${interaction.user.username} for å sette verdi for bruker ${user.username} men brukte feil prefix. Prefix forsøkt brukt var ${property}`
                    }
                }
                if (environment === 'prod') this.messageHelper.sendLogMessage(logMsg)
            } else {
                this.messageHelper.replyToInteraction(interaction, `Alle nødvendige parametere ble ikke funnet. `, { ephemeral: true })
            }
        }
    }

    private async replyToMsgAsBot(interaction: ChatInteraction) {
        this.messageHelper.replyToInteraction(interaction, `Svarer på meldingen hvis jeg finner den`, { ephemeral: true })

        const id = interaction.options.get('melding-id')?.value as string
        const replyString = interaction.options.get('tekst')?.value as string
        let searchCounter = 0
        const message = await MessageUtils.findMessageById(id, this.client, () => {
            searchCounter++
        })
        if (message) {
            message.reply(replyString)
            this.messageHelper.sendLogMessage(
                `${interaction.user.username} brukte */reply*, på en melding fra ${message.author.username} i kanalen ${MentionUtils.mentionChannel(
                    message.channelId
                )}. Søkte gjennom ${searchCounter} kanaler for å finne den.`
            )
        }
    }

    private translateActivityType(type: string): Exclude<ActivityType, ActivityType.Custom> {
        switch (type.toUpperCase()) {
            case 'COMPETING':
            case 'COM':
                return ActivityType.Competing
            case 'LIS':
            case 'LISTENING':
                return ActivityType.Listening
            case 'PLA':
            case 'PLAYING':
                return ActivityType.Playing
            case 'STR':
            case 'STREAMING':
                return ActivityType.Streaming
            case 'WAT':
            case 'WATCHING':
                return ActivityType.Watching
            default:
                return ActivityType.Playing
        }
    }

    private async getBotStatistics(interaction: ChatInteraction) {
        await interaction.deferReply()
        const start = MazariniBot.startTime
        const numMessages = MazariniBot.numMessages
        const numMessagesFromBot = MazariniBot.numMessagesFromBot
        const numErrorMessages = MazariniBot.numMessagesNumErrorMessages
        const numCommands = MazariniBot.numCommands
        const storage = await this.client.database.getStorage()
        const statsReply =
            `Statistikk (fra og med oppstart ${start.toLocaleDateString('nb', {
                weekday: 'long',
                year: 'numeric',
                month: 'long',
                day: 'numeric',
            })} ${start.toLocaleTimeString('nb')}):` +
            `\nAntall meldinger: ${numMessages}` +
            `\nAntall meldinger fra bot: ${numMessagesFromBot}` +
            `\nAntall kommandoer: ${numCommands}` +
            `\nAntall logger: ${numErrorMessages}` +
            `\nAntall servere tilkoblet: ${this.client.guilds.cache.size}` +
            `\nForrige oppdatering av storage: <t:${storage?.updateTimer}:R>` +
            `\nKjørt siden: <t:${moment(start).unix()}:R>`
        this.messageHelper.replyToInteraction(interaction, statsReply, { hasBeenDefered: true })
    }

    private async buildSendModal(interaction: ChatInteraction) {
        if (interaction) {
            const modal = new ModalBuilder().setCustomId(Admin.adminSendModalID).setTitle('Send melding som Høie')
            const today = new Date()
            const channelID = new TextInputBuilder()
                .setCustomId('channelID')
                // The label is the prompt the user sees for this input
                .setLabel('ID-en til kanalen meldingen skal sendes til')
                .setPlaceholder(`${interaction.channelId}`)
                .setValue(`${interaction.channelId}`)
                // Short means only a single line of text
                .setStyle(TextInputStyle.Short)
            const scheduledDate = new TextInputBuilder()
                .setCustomId('scheduledDate')
                // The label is the prompt the user sees for this input
                .setLabel('Planlegg til senere (DD:MM:YYYY HH:mm)')
                .setPlaceholder(`${today.getDate()}-${today.getMonth() + 1}-${today.getFullYear()} ${today.getHours()}:${today.getMinutes()}`)
                .setRequired(false)
                // Short means only a single line of text
                .setStyle(TextInputStyle.Short)

            const message = new TextInputBuilder()
                .setCustomId('messageInput')
                .setLabel('Melding')
                // Paragraph means multiple lines of text.
                .setStyle(TextInputStyle.Paragraph)

            const firstActionRow = new ActionRowBuilder().addComponents(channelID)
            const secondActionRow = new ActionRowBuilder().addComponents(message)
            const thirdActionRow = new ActionRowBuilder().addComponents(scheduledDate)
            modal.addComponents(firstActionRow, secondActionRow, thirdActionRow)
            await interaction.showModal(modal)
        }
    }
    private handleLocking(interaction: ChatInteraction) {
        const isBot = interaction.options.getSubcommand() === 'bot'
        const isUser = interaction.options.getSubcommand() === 'user'
        const isChannel = interaction.options.getSubcommand() === 'channel'
        const user = interaction.options.get('bruker')?.user
        let locked = false
        if (isBot) {
            locked = !this.client.lockHandler.getbotLocked()
            this.client.lockHandler.setBotLocked(!this.client.lockHandler.getbotLocked())
        } else if (isChannel) {
            if (this.client.lockHandler.getlockedThread().includes(interaction?.channelId)) {
                this.client.lockHandler.removeThread(interaction?.channelId)
            } else this.client.lockHandler.setLockedThread(interaction?.channelId)
            locked = this.client.lockHandler.getlockedThread().includes(interaction?.channelId)
        } else if (isUser) {
            if (this.client.lockHandler.getlockedUser().includes(user?.id)) {
                this.client.lockHandler.removeUserLock(user.id)
            } else this.client.lockHandler.setLockedUser(user.id)
            locked = this.client.lockHandler.getlockedUser().includes(user?.id)
        }
        this.messageHelper.replyToInteraction(interaction, `${locked ? 'Låst' : 'Åpnet'}`)
    }

    private reward(interaction: ChatInteraction) {
        const rewardType = interaction.options.getSubcommand() as RewardType
        const rewardId = RewardTracker.newId()
        const reason = interaction.options.get('reason')?.value as string
        const chips = interaction.options.get('chips')?.value as number
        const quality = interaction.options.get('quality')?.value as string
        const series = interaction.options.get('series')?.value as string
        if (rewardType === 'chips' && !(chips > 0)) {
            return this.messageHelper.replyToInteraction(interaction, 'En chips-reward må være på minst 1 chip', { ephemeral: true })
        }
        const pendingReward: ITrackedReward = {
            id: rewardId,
            type: rewardType,
            reason: reason,
            chipsAmount: chips,
            quality: quality,
            series: series,
            createdAt: Date.now(),
        }
        const user = interaction.options.get('user')?.user
        if (user) {
            // Paid out on the spot - only loot is tracked, until it's opened, so /recap loot can find its Open button again
            if (RewardTracker.isLoot(rewardType)) RewardTracker.add({ ...pendingReward, userId: user.id, claims: { [user.id]: 'claimed' } })
            return this.rewardUser(interaction, pendingReward, user)
        }
        RewardTracker.add(pendingReward)
        const reward = claimRewardBtn(rewardId, rewardType)
        const container = new SimpleContainer()
        const text = ComponentsHelper.createTextComponent()
        text.setContent('# Felles reward' + `\n### ${reason}`)
        container.addComponent(text, 'text')
        container.addComponent(reward, 'btn')
        this.messageHelper.replyToInteraction(interaction, '', undefined, [container.container])
    }

    private claimReward(interaction: BtnInteraction) {
        const customId = interaction.customId.split(';')
        const userId = interaction.user.id
        const pendingReward = RewardTracker.get(customId[1])
        if (!pendingReward || pendingReward.userId) {
            return this.messageHelper.replyToInteraction(interaction, 'Denne premien er ikke lenger gyldig.', { ephemeral: true })
        }
        if (pendingReward.claims?.[userId]) {
            return this.messageHelper.replyToInteraction(interaction, 'Du har allerede claimet denne premien', { ephemeral: true })
        }
        RewardTracker.setClaim(pendingReward.id, userId, RewardTracker.isLoot(pendingReward.type) ? 'claimed' : 'done')
        this.rewardUser(interaction, pendingReward, interaction.user)
    }

    private rewardUser(interaction: ChatInteraction | BtnInteraction, reward: ITrackedReward, user: User) {
        if (reward.type === 'chips') {
            this.rewardUserWithChips(interaction, reward, user)
        } else if (reward.type === 'dealornodeal') {
            this.rewardUserWithDealOrNoDeal(interaction, reward, user)
        } else if (['box', 'chest', 'pack'].includes(reward.type)) {
            this.rewardUserWithLoot(interaction, reward, user)
        }
    }

    private async rewardUserWithChips(interaction: ChatInteraction | BtnInteraction, pendingReward: ITrackedReward, user: User) {
        const dbUser = await this.client.database.getUser(user.id)
        const awarded = this.client.bank.giveMoney(dbUser, pendingReward.chipsAmount)
        this.client.database.updateUser(dbUser)
        const text = `${MentionUtils.mentionUser(user.id)} har mottatt en reward på ${awarded} chips på grunn av *${pendingReward.reason}*`
        const embed = EmbedUtils.createSimpleEmbed('Reward', text)
        this.messageHelper.replyToInteraction(interaction, embed)
        this.messageHelper.sendLogMessage(
            `${user.username} har mottatt en reward på ${awarded} chips på grunn av *${pendingReward.reason}*. Kanal: ${MentionUtils.mentionChannel(
                interaction.channelId
            )}. `
        )
    }

    private rewardUserWithLoot(interaction: ChatInteraction | BtnInteraction, pendingReward: ITrackedReward, user: User) {
        const type = pendingReward.type as LootType
        const lootButton = LootboxCommands.getLootRewardButton(user.id, pendingReward.quality, type, undefined, pendingReward.series, pendingReward.id)
        const text = `${MentionUtils.mentionUser(user.id)} har mottatt en reward på en ${SpecialChests.displayName(pendingReward.quality)} loot ${type} på grunn av *${
            pendingReward.reason
        }*`
        const embed = EmbedUtils.createSimpleEmbed('Reward', text)
        this.messageHelper.replyToInteraction(interaction, embed, undefined, [lootButton])
        this.messageHelper.sendLogMessage(
            `${user.username} har mottatt en reward på en ${SpecialChests.displayName(pendingReward.quality)} loot ${type} på grunn av *${
                pendingReward.reason
            }*. Kanal: ${MentionUtils.mentionChannel(interaction.channelId)}. `
        )
    }

    private async lootQualityAutocomplete(interaction: ATCInteraction) {
        const cmd = interaction.options.getSubcommand()
        let boxes = cmd === 'pack' ? await this.client.database.getLootpacks() : await this.client.database.getLootboxes()
        boxes = boxes.filter((box) => LootboxCommands.lootboxIsValid(box))
        const price = (box: ILootbox) => (cmd === 'pack' ? `${box.price} shards` : `${(cmd === 'chest' ? 2 : 1) * (box.price / 1000)}K`)
        const choices = boxes.filter((box) => !box.rewardOnly).map((box) => ({ name: `${TextUtils.capitalizeFirstLetter(box.name)} ${price(box)}`, value: box.name }))
        interaction.respond(cmd === 'chest' ? [...choices, ...SpecialChests.autocompleteChoices()] : choices)
    }

    private async lootSeriesAutocomplete(interaction: ATCInteraction) {
        const cmd = interaction.options.getSubcommand()
        const series = (await this.database.getLootboxSeries()).filter((series) => (series.isCCG && cmd === 'pack') || (!series.isCCG && cmd !== 'pack'))
        const optionList: any = interaction.options
        const input = optionList.getFocused().toLowerCase()
        interaction.respond(series.filter((series) => series.name.toLowerCase().includes(input)).map((series) => ({ name: series.name, value: series.name })))
    }

    private dondAutocomplete(interaction: ATCInteraction) {
        interaction.respond([
            { name: 'Basic 10K', value: '10' },
            { name: 'Premium 20K', value: '20' },
            { name: 'Elite 50K', value: '50' },
            { name: 'Legendary 100K', value: '100' },
        ])
    }

    /** Grants a Deal or No Deal token for the chosen tier - it's spent to start a game in the Activities app. */
    private async rewardUserWithDealOrNoDeal(interaction: ChatInteraction | BtnInteraction, pendingReward: ITrackedReward, user: User) {
        const dondQuality = Number(pendingReward.quality) as DonDQuality
        const tier = DealOrNoDeal.tokenTier(dondQuality)
        const dbUser = await this.client.database.getUser(user.id)
        dbUser.dondTokens = { ...dbUser.dondTokens, [tier]: (dbUser.dondTokens?.[tier] ?? 0) + 1 }
        await this.client.database.updateUser(dbUser)

        const tokenLabel = `${dondQuality}K Deal or No Deal-token`
        const text = `${MentionUtils.mentionUser(user.id)} har mottatt en ${tokenLabel} på grunn av *${pendingReward.reason}*

Bruk den i Activities for å spille.`
        const embed = EmbedUtils.createSimpleEmbed('Reward', text)
        this.messageHelper.replyToInteraction(interaction, embed)
        this.messageHelper.sendLogMessage(
            `${user.username} har mottatt en ${tokenLabel} på grunn av *${pendingReward.reason}*. Kanal: ${MentionUtils.mentionChannel(interaction.channelId)}. `
        )
    }

    /** Saves/refunds every command class's state, then exits - Docker's restart policy brings the bot back up. */
    private async restartBot(interaction: ChatInteraction) {
        await interaction.deferReply()
        await this.client.onRestart()
        ClientHelper.setDisplayNameMode(this.client, 'offline')
        await this.messageHelper.replyToInteraction(interaction, `Restarter botten ...`, { hasBeenDefered: true })
        const restartMsg = `Restart trigget av ${interaction.user.username} i kanalen ${MentionUtils.mentionChannel(
            interaction.channelId
        )}. Restarter botten ...`
        await this.messageHelper.sendLogMessage(restartMsg)
        // Running in Docker: exiting the process triggers the container restart policy (unless-stopped),
        // which brings the bot back up on the current image. New code is deployed separately via CI + Watchtower.
        setTimeout(() => process.exit(0), 1500)
    }
    //TODO: Make a command that triggers this
    private async refreshBot() {
        await this.client.onRefresh()
    }

    private async stopBot(interaction: ChatInteraction) {
        const text = interaction.options.get('env')?.value as string
        if (text === 'prod') {
            await this.messageHelper.sendLogMessage('Stanser bot i prod')
            pm2?.killDaemon()
            pm2?.disconnect()
        } else {
            await this.messageHelper.replyToInteraction(interaction, `Stopper lokale bot-er`)
            process.exit()
        }
    }

    private handleAdminSendModalDialog(modalInteraction: ModalSubmitInteraction) {
        const chatID = modalInteraction.fields.getTextInputValue('channelID')
        const text = modalInteraction.fields.getTextInputValue('messageInput')
        const schedule = modalInteraction.fields.getTextInputValue('scheduledDate')
        const date = moment(schedule, 'DD-MM-YYYY HH:mm')
        if (schedule) {
            this.messageHelper.scheduleMessage(text, chatID, date)
            this.messageHelper.replyToInteraction(
                modalInteraction,
                `Meldingen *${text}* vil sendes til ${MentionUtils.mentionChannel(chatID)} ${date.toString()}`,
                {
                    ephemeral: true,
                }
            )
            this.messageHelper.sendLogMessage(
                `${modalInteraction.user.username} planla en melding til ${MentionUtils.mentionChannel(
                    chatID
                )} med innholdet '*${text}*', som vil sendes ${date.toString()}`
            )
        } else {
            this.messageHelper.sendMessage(chatID, { text: text })
            this.messageHelper.replyToInteraction(modalInteraction, `Meldingen *${text}* ble sent til ${MentionUtils.mentionChannel(chatID)}`, {
                ephemeral: true,
            })
            this.messageHelper.sendLogMessage(
                `${modalInteraction.user.username} sendte en melding som botten til kanalen ${MentionUtils.mentionChannel(chatID)} med innholdet '*${text}*'`
            )
        }
    }

    private delegateAutocomplete(interaction: ATCInteraction) {
        const cmd = interaction.options.getSubcommand()
        const optionList: any = interaction.options
        const focused = optionList._hoistedOptions.find((option) => option.focused)
        if (['box', 'chest', 'pack'].includes(cmd)) {
            if (focused.name === 'series') this.lootSeriesAutocomplete(interaction)
            else this.lootQualityAutocomplete(interaction)
        } else if (cmd === 'dealornodeal') this.dondAutocomplete(interaction)
    }

    private async moreOrLessSlugAutocomplete(interaction: ATCInteraction) {
        const optionList: any = interaction.options
        const input = (optionList.getFocused() as string).toLowerCase()
        const games = await MoreOrLess.fetchAllGames()
        const matches = games.filter((g) => g.title.toLowerCase().includes(input) || g.slug.toLowerCase().includes(input)).slice(0, 25)
        interaction.respond(matches.map((g) => ({ name: `${g.title} (${g.slug})`, value: g.slug })))
    }

    private async adminMoreOrLessNext(interaction: ChatInteraction) {
        await interaction.deferReply({ ephemeral: true })
        const slug = interaction.options.get('slug')?.value as string
        const game = await MoreOrLess.findAndValidateGame(slug)
        if (!game) {
            return this.messageHelper.replyToInteraction(interaction, `Fant ingen gyldig kategori med slug \`${slug}\`.`, {
                hasBeenDefered: true,
                ephemeral: true,
            })
        }
        // With two categories it goes in the one its size belongs to
        const slot = MoreOrLess.slotFor(game)
        await this.client.database.updateData(MoreOrLess.slotUpdates(slot, { forcedNext: game }))
        const which = GameValues.moreOrLess.twoMOLCategories ? ` (${MoreOrLess.slotLabel(slot).toLowerCase()}, ${game.totalEntries} elementer)` : ''
        this.messageHelper.replyToInteraction(interaction, `Morgendagens more or less${which} er nå satt til **${game.title}** (\`${game.slug}\`).`, {
            hasBeenDefered: true,
            ephemeral: true,
        })
        this.messageHelper.sendLogMessage(`${interaction.user.username} tvang neste kategori til å bli ${game.title}`)
    }

    private async adminMoreOrLessBlacklist(interaction: ChatInteraction) {
        await interaction.deferReply({ ephemeral: true })
        const slug = interaction.options.get('slug')?.value as string
        const storage = await this.client.database.getStorage()
        const existing = storage.moreOrLess.blacklist ?? []
        if (existing.includes(slug)) {
            return this.messageHelper.replyToInteraction(interaction, `\`${slug}\` er allerede blacklistet.`, { hasBeenDefered: true, ephemeral: true })
        }
        const blacklist = [...existing, slug]
        // Also strip it from any currently pending vote (in either category), so people can't vote for something that just got blacklisted
        const updates: Record<string, unknown> = { '/other/moreOrLess/blacklist': blacklist }
        for (const slot of MoreOrLess.slots()) {
            const vote = MoreOrLess.slotState(storage, slot).vote
            if (vote?.candidates.some((c) => c.slug === slug)) {
                Object.assign(updates, MoreOrLess.slotUpdates(slot, { vote: { ...vote, candidates: vote.candidates.filter((c) => c.slug !== slug) } }))
            }
        }
        await this.client.database.updateData(updates)
        this.messageHelper.replyToInteraction(interaction, `\`${slug}\` er nå lagt til i blacklisten.`, { hasBeenDefered: true, ephemeral: true })
        this.messageHelper.sendLogMessage(`${interaction.user.username} blacklistet ${slug}`)
    }

    private async adminMoreOrLessList(interaction: ChatInteraction) {
        await interaction.deferReply({ ephemeral: true })
        const type = interaction.options.get('type')?.value as 'blacklisted' | 'completed' | 'remaining'
        const storage = await this.client.database.getStorage()
        const allGames = await MoreOrLess.fetchAllGames()
        const titleForSlug = (slug: string) => allGames.find((g) => g.slug === slug)?.title ?? slug

        let title: string
        let slugs: string[]
        if (type === 'blacklisted') {
            title = 'Blacklistede kategorier'
            slugs = MoreOrLess.getEffectiveBlacklist(storage)
        } else if (type === 'completed') {
            title = 'Spilte kategorier (denne runden)'
            slugs = Array.from(new Set(MoreOrLess.slots().flatMap((slot) => MoreOrLess.slotState(storage, slot).previous ?? [])))
        } else {
            title = 'Gjenstående kategorier (ikke spilt ennå)'
            const blacklist = MoreOrLess.getEffectiveBlacklist(storage)
            const previous = MoreOrLess.slots().flatMap((slot) => MoreOrLess.slotState(storage, slot).previous ?? [])
            slugs = allGames.map((g) => g.slug).filter((slug) => !blacklist.includes(slug) && !previous.includes(slug))
        }

        if (slugs.length === 0) {
            return this.messageHelper.replyToInteraction(interaction, `${title}: ingen.`, { hasBeenDefered: true, ephemeral: true })
        }

        const lines = slugs.map((slug) => `- ${titleForSlug(slug)}`)
        const header = `**${title} (${slugs.length}):**\n`
        const chunks: string[] = []
        let current = header
        for (const line of lines) {
            if (current.length + line.length + 1 > 1900) {
                chunks.push(current)
                current = ''
            }
            current += `${line}\n`
        }
        if (current) chunks.push(current)

        await this.messageHelper.replyToInteraction(interaction, chunks[0], { hasBeenDefered: true, ephemeral: true })
        for (const chunk of chunks.slice(1)) {
            await interaction.followUp({ content: chunk, ephemeral: true })
        }
    }

    private async fetchCCGFromDB(interaction: BtnInteraction) {
        await interaction.deferReply({ ephemeral: true })
        const storage = await this.client.database.getStorage()
        const dbCcg = storage?.ccg
        if (!dbCcg?.mazariniCCG?.length) {
            await interaction.editReply('Ingen CCG-kort funnet i DB.')
            return
        }
        const dbCards = Object.values(dbCcg).flat()
        this.messageHelper.sendLogMessage(`[CCG] ${interaction.user.username} hentet CCG fra DB (${dbCards.length} kort) og starter regenerering.`)
        await CCGCardGenerator.generateAll(this.client, dbCards)
        await interaction.editReply(`CCG hentet fra DB: ${dbCards.length} kort lastet og generert.`)
    }

    private async pushCCGtoDB(interaction: BtnInteraction) {
        await interaction.deferReply({ ephemeral: true })
        const scripts = new Scripts(this.client)
        this.messageHelper.sendLogMessage(`[CCG] ${interaction.user.username} pusher CCG til DB (lokale data) og starter regenerering.`)
        scripts.updateCCGSeries()
        await CCGCardGenerator.generateAll(this.client)
        await interaction.editReply('CCG-kort pushet til DB og bilder regenerert fra lokale data.')
    }

    private async regenCCGCards(interaction: BtnInteraction) {
        await interaction.deferReply({ ephemeral: true })
        this.messageHelper.sendLogMessage(`[CCG] ${interaction.user.username} tvinger full regenerering av CCG-bilder (cache tømt).`)
        CCGCardGenerator.clearHashes()
        await CCGCardGenerator.generateAll(this.client)
        await interaction.editReply('CCG-bilder regenerert fra disk (cache tømt, alle kort tegnet på nytt).')
    }

    private async showCCGModal(interaction: BtnInteraction) {
        await interaction.showModal({
            custom_id: Admin.ccgModalId,
            title: 'CCG',
            components: [
                {
                    type: ComponentType.Label,
                    label: 'CCG-handlinger (velg én eller flere):',
                    component: {
                        type: ComponentType.CheckboxGroup,
                        custom_id: 'ccg_actions',
                        required: false,
                        min_values: 0,
                        options: [
                            { value: 'fetch', label: 'Fetch CCG fra DB' },
                            { value: 'push', label: 'Push CCG til DB' },
                            { value: 'regen', label: 'Regen CCG bilder' },
                            { value: 'clear_cache', label: 'Tøm CCG cache' },
                        ],
                    },
                },
            ],
        } as any)
    }

    private async handleCCGModal(modalInteraction: ModalSubmitInteraction) {
        await modalInteraction.deferReply({ ephemeral: true })
        const selected = this.getModalCheckboxValues(modalInteraction, 'ccg_actions')
        const results: string[] = []

        if (selected.includes('fetch')) {
            const storage = await this.client.database.getStorage()
            const dbCcg = storage?.ccg
            if (!dbCcg?.mazariniCCG?.length) {
                results.push('Fetch: ingen CCG-kort funnet i DB.')
            } else {
                const dbCards = Object.values(dbCcg).flat()
                await CCGCardGenerator.generateAll(this.client, dbCards)
                results.push(`Fetch: ${dbCards.length} kort hentet fra DB og generert.`)
                this.messageHelper.sendLogMessage(`[CCG] ${modalInteraction.user.username} hentet CCG fra DB (${dbCards.length} kort).`)
            }
        }
        if (selected.includes('push')) {
            const scripts = new Scripts(this.client)
            scripts.updateCCGSeries()
            await CCGCardGenerator.generateAll(this.client)
            results.push('Push: CCG-kort pushet til DB og bilder regenerert.')
            this.messageHelper.sendLogMessage(`[CCG] ${modalInteraction.user.username} pushet CCG til DB.`)
        }
        if (selected.includes('regen')) {
            CCGCardGenerator.clearHashes()
            await CCGCardGenerator.generateAll(this.client)
            results.push('Regen: CCG-bilder regenerert (cache tømt).')
            this.messageHelper.sendLogMessage(`[CCG] ${modalInteraction.user.username} tvinger full regenerering av CCG-bilder.`)
        }
        if (selected.includes('clear_cache')) {
            results.push('Cache-tømming ikke lenger nødvendig — kort leses direkte fra kode.')
        }

        await modalInteraction.editReply(results.length ? results.join('\n') : 'Ingenting valgt.')
    }

    private async showScriptsModal(interaction: BtnInteraction) {
        await interaction.showModal({
            custom_id: Admin.scriptsModalId,
            title: 'Scripts',
            components: [
                {
                    type: ComponentType.Label,
                    label: 'Scripts (velg én eller flere):',
                    component: {
                        type: ComponentType.CheckboxGroup,
                        custom_id: 'script_actions',
                        required: false,
                        min_values: 0,
                        options: [
                            { value: 'reset_chips_shards_daily', label: 'Reset chips (5000), shards (50), daily, DPN/effects, DOND- og Velg MOL-tokens for alle' },
                            { value: 'add_shards_100', label: 'Gi alle 100 shards' },
                            {
                                value: 'hp_wipe_reset',
                                label: 'HP-wipe + reset (slett HP-kort, shards=300, 2 Bertie til CCG-spillere, chips=10000, daily=0, løslat)',
                            },
                            { value: 'clear_user_cache', label: 'Tøm brukercache (tvinger ny henting fra Firebase)' },
                            { value: 'seed_mol_blacklist', label: 'Push MOL-blacklist (hardkodet liste) til Firebase' },
                            { value: 'add_kjlu_series', label: 'Legg til KJLU-serien og gjør den til default (nullstiller valgt loot-serie)' },
                            { value: 'wipe_blackjack_redeals', label: 'Fjern alle "Deal på ny" (blackjack redeals) fra alle brukere' },
                            { value: 'push_lucky_wheel', label: 'Push lykkehjul-premiene (hardkodet liste i scripts.ts) til Firebase' },
                            {
                                value: 'add_mazarini2_series',
                                label: 'Legg til Mazarini Loot 2.0, last opp emojiene og gjør den til default (nullstiller valgt loot-serie)',
                            },
                        ],
                    },
                },
            ],
        } as any)
    }

    private async handleScriptsModal(modalInteraction: ModalSubmitInteraction) {
        await modalInteraction.deferReply({ ephemeral: true })
        const selected = this.getModalCheckboxValues(modalInteraction, 'script_actions')
        const results: string[] = []

        if (selected.includes('reset_chips_shards_daily')) {
            const scripts = new Scripts(this.client)
            await scripts.resetChipsAndShardsAndDaily()
            results.push('Reset chips/shards/daily: fullført for alle brukere.')
            this.messageHelper.sendLogMessage(`[Scripts] ${modalInteraction.user.username} kjørte reset chips/shards/daily for alle brukere.`)
        }
        if (selected.includes('add_shards_100')) {
            const scripts = new Scripts(this.client)
            await scripts.addShardsToAllUsers(100)
            results.push('Ga alle brukere 100 shards.')
            this.messageHelper.sendLogMessage(`[Scripts] ${modalInteraction.user.username} ga alle brukere 100 shards.`)
        }
        if (selected.includes('hp_wipe_reset')) {
            const scripts = new Scripts(this.client)
            const res = await scripts.wipeHpCardsAndReset()
            results.push(`HP-wipe + reset fullført: ${res.total} brukere (${res.hpWiped} HP-inventar tømt, ${res.bertiesGiven} fikk 2 Bertie's).`)
            this.messageHelper.sendLogMessage(
                `[Scripts] ${modalInteraction.user.username} kjørte HP-wipe + reset for alle brukere (${res.total} brukere, ${res.bertiesGiven} fikk Bertie's).`
            )
        }
        if (selected.includes('clear_user_cache')) {
            this.client.database.clearUserCache()
            results.push('Brukercache tømt. Neste henting vil hente fersk data fra Firebase.')
            this.messageHelper.sendLogMessage(`[Scripts] ${modalInteraction.user.username} tømte brukercachen.`)
        }
        if (selected.includes('seed_mol_blacklist')) {
            const scripts = new Scripts(this.client)
            const blacklist = await scripts.seedMoreOrLessBlacklist()
            results.push(`MOL-blacklist pushet til Firebase: ${blacklist.length} kategorier.`)
            this.messageHelper.sendLogMessage(`[Scripts] ${modalInteraction.user.username} pushet MOL-blacklist til Firebase (${blacklist.length} kategorier).`)
        }
        if (selected.includes('add_kjlu_series')) {
            const scripts = new Scripts(this.client)
            await scripts.addKjluSeries()
            this.client.database.clearUserCache() // every user's default loot series was just reset
            results.push(
                'KJLU-serien er lagt til (en gammel KJCU-serie er erstattet, og loot/stats fra KJCU er flyttet over), og alles valgte loot-serie er nullstilt. Restart botten for at den skal bli default (serielisten caches).'
            )
            this.messageHelper.sendLogMessage(`[Scripts] ${modalInteraction.user.username} la til KJLU-serien og nullstilte alles valgte loot-serie.`)
        }
        if (selected.includes('wipe_blackjack_redeals')) {
            const scripts = new Scripts(this.client)
            const res = await scripts.wipeBlackjackRedeals()
            results.push(`Fjernet "Deal på ny" fra ${res.wiped} brukere (${res.total} redeals totalt).`)
            this.messageHelper.sendLogMessage(
                `[Scripts] ${modalInteraction.user.username} fjernet alle "Deal på ny" (${res.total} redeals fordelt på ${res.wiped} brukere).`
            )
        }
        if (selected.includes('push_lucky_wheel')) {
            new Scripts(this.client).setLuckyWheelRewards()
            results.push('Lykkehjul-premiene er pushet til Firebase.')
            this.messageHelper.sendLogMessage(`[Scripts] ${modalInteraction.user.username} pushet lykkehjul-premiene til Firebase.`)
        }
        if (selected.includes('add_mazarini2_series')) {
            const scripts = new Scripts(this.client)
            const uploaded = await scripts.addMazarini2Series()
            this.client.database.clearUserCache() // every user's default loot series was just reset
            results.push(
                `Mazarini Loot 2.0 er lagt til (${uploaded} nye emojis lastet opp), og alles valgte loot-serie er nullstilt. Restart botten for at den skal bli default (serielisten caches).`
            )
            this.messageHelper.sendLogMessage(`[Scripts] ${modalInteraction.user.username} la til Mazarini Loot 2.0 og nullstilte alles valgte loot-serie.`)
        }

        await modalInteraction.editReply(results.length ? results.join('\n') : 'Ingenting valgt.')
    }

    /** Multi-day "continuous" scripts that are driven down one step per daily job run */
    private async showContinuousModal(interaction: BtnInteraction) {
        await interaction.showModal({
            custom_id: Admin.continuousModalId,
            title: 'Continuous scripts',
            components: [
                {
                    type: ComponentType.Label,
                    label: 'Flerdagers-scripts (velg én eller flere):',
                    component: {
                        type: ComponentType.CheckboxGroup,
                        custom_id: 'continuous_actions',
                        required: false,
                        min_values: 0,
                        options: [
                            { value: 'start_shard_reward_7d', label: 'Start: 50 shards til alle hver dag i 7 dager' },
                            { value: 'stop_shard_reward', label: 'Stopp: pågående daglig shard-belønning' },
                        ],
                    },
                },
            ],
        } as any)
    }

    private async handleContinuousModal(modalInteraction: ModalSubmitInteraction) {
        await modalInteraction.deferReply({ ephemeral: true })
        const selected = this.getModalCheckboxValues(modalInteraction, 'continuous_actions')
        const results: string[] = []

        if (selected.includes('start_shard_reward_7d')) {
            const storage = await this.client.database.getStorage()
            this.client.database.updateStorage({
                scheduledTasks: { ...storage.scheduledTasks, dailyShardReward: { daysRemaining: 7, shardsPerDay: 50 } },
            })
            results.push('Startet daglig shard-belønning: 50 shards til alle i 7 dager (teller ned med daily jobs).')
            this.messageHelper.sendLogMessage(`[Scripts] ${modalInteraction.user.username} startet daglig shard-belønning (50 shards x 7 dager).`)
        }
        if (selected.includes('stop_shard_reward')) {
            const storage = await this.client.database.getStorage()
            this.client.database.updateStorage({
                scheduledTasks: { ...storage.scheduledTasks, dailyShardReward: { daysRemaining: 0, shardsPerDay: 0 } },
            })
            results.push('Stoppet pågående daglig shard-belønning.')
            this.messageHelper.sendLogMessage(`[Scripts] ${modalInteraction.user.username} stoppet daglig shard-belønning.`)
        }

        await modalInteraction.editReply(results.length ? results.join('\n') : 'Ingenting valgt.')
    }

    private async showEventsModal(interaction: BtnInteraction) {
        await interaction.showModal({
            custom_id: Admin.eventsModalId,
            title: 'Events',
            components: [
                {
                    type: ComponentType.Label,
                    label: 'Hendelser (velg én eller flere):',
                    component: {
                        type: ComponentType.CheckboxGroup,
                        custom_id: 'event_modal_actions',
                        required: false,
                        min_values: 0,
                        options: [
                            { value: 'print_schedule', label: 'Print eventplan' },
                            { value: MazariniEventType.DiceRoll, label: 'Trigge: Terningevent' },
                            { value: MazariniEventType.DeathrollWin, label: 'Trigge: Deathrollevent' },
                            { value: MazariniEventType.DeathrollPotWin, label: 'Trigge: Deathroll pot' },
                            { value: MazariniEventType.CCGHoieWin, label: 'Trigge: CCG-event' },
                            { value: MazariniEventType.CCGPlayerWin, label: 'Trigge: CCG PVP' },
                            { value: MazariniEventType.VladivostokGambleWin, label: 'Trigge: Vladivostok-event' },
                        ],
                    },
                },
            ],
        } as any)
    }

    private async handleEventsModal(modalInteraction: ModalSubmitInteraction) {
        await modalInteraction.deferReply({ ephemeral: true })
        const selected = this.getModalCheckboxValues(modalInteraction, 'event_modal_actions')
        const results: string[] = []

        if (selected.includes('print_schedule')) {
            const schedule = await this.client.mazariniEvents.getPrintableSchedule()
            const embed = EmbedUtils.createSimpleEmbed(schedule.title, `Planlagte:\n${schedule.scheduled}`)
            embed.addFields({ name: 'Aktive', value: schedule.active }, { name: 'Fullførte', value: schedule.completed })
            await modalInteraction.followUp({ embeds: [embed.toJSON()], ephemeral: true })
        }

        const eventsToTrigger = selected.filter((v) => v !== 'print_schedule') as MazariniEventType[]
        if (eventsToTrigger.length > 0) {
            for (const eventType of eventsToTrigger) {
                await this.client.mazariniEvents.activateSpecificEvent(eventType)
            }
            results.push(`Trigget ${eventsToTrigger.length} event${eventsToTrigger.length > 1 ? 's' : ''}: ${eventsToTrigger.join(', ')}`)
            this.messageHelper.sendLogMessage(`Events trigget manuelt av ${modalInteraction.user.username}: ${eventsToTrigger.join(', ')}`)
        }

        await modalInteraction.editReply(results.length ? results.join('\n') : 'Fullført.')
    }

    private updateBotSettings(interaction: ChatInteraction) {
        const settingsBtn = new ButtonBuilder({
            custom_id: 'ADMIN_BOT_SETTINGS',
            style: ButtonStyle.Primary,
            label: 'Bot Innstillinger',
            type: 2,
        })
        const ccgBtn = new ButtonBuilder({
            custom_id: 'ADMIN_CCG_MODAL',
            style: ButtonStyle.Secondary,
            label: 'CCG',
            type: 2,
        })
        const eventsBtn = new ButtonBuilder({
            custom_id: 'ADMIN_EVENTS_MODAL',
            style: ButtonStyle.Secondary,
            label: 'Events',
            type: 2,
        })
        const scriptsBtn = new ButtonBuilder({
            custom_id: 'ADMIN_SCRIPTS_MODAL',
            style: ButtonStyle.Danger,
            label: 'Scripts',
            type: 2,
        })
        const continuousBtn = new ButtonBuilder({
            custom_id: 'ADMIN_CONTINUOUS_MODAL',
            style: ButtonStyle.Danger,
            label: 'Cont.',
            type: 2,
        })
        const statusBtn = new ButtonBuilder({
            custom_id: 'ADMIN_STATUS_MODAL',
            style: ButtonStyle.Secondary,
            label: 'Status',
            type: 2,
        })
        const firstRow = new ActionRowBuilder<ButtonBuilder>().addComponents(settingsBtn, ccgBtn, eventsBtn, scriptsBtn, continuousBtn)
        const secondRow = new ActionRowBuilder<ButtonBuilder>().addComponents(statusBtn)
        this.messageHelper.replyToInteraction(interaction, 'Admin panel:', { ephemeral: true }, [firstRow, secondRow])
    }
    static ccgModalId = 'ccgActionsModal'
    static statusModalId = 'statusModal'
    static scriptsModalId = 'scriptsActionsModal'
    static continuousModalId = 'continuousActionsModal'
    static eventsModalId = 'eventsActionsModal'
    static botSettingsId = 'botSettingsModal'
    private async buildSettingsModal(interaction: ChatInteraction | BtnInteraction) {
        if (interaction) {
            const potValue = new TextInputBuilder()
                .setCustomId('potValue')
                // The label is the prompt the user sees for this input
                .setLabel('Deathroll Pot')
                .setPlaceholder(`Ja/Nei`)
                .setValue(`${this.client.cache.deathrollPot ?? 0}`)
                .setRequired(false)
                // Short means only a single line of text
                .setStyle(TextInputStyle.Short)
            const firstActionRow = new ActionRowBuilder().addComponents(potValue)
            // Pass the modal as a raw object to avoid LabelBuilder calling createComponentBuilder
            // on type 22 (CheckboxGroup) which is not yet registered in the builder registry.
            await interaction.showModal({
                custom_id: Admin.botSettingsId,
                title: 'Bot Innstillinger',
                components: [
                    ...[firstActionRow].map((r: any) => r.toJSON()),
                    {
                        type: ComponentType.Label,
                        label: 'Kjør daglige jobber (velg én eller flere):',
                        component: {
                            type: ComponentType.CheckboxGroup,
                            custom_id: 'daily_jobs',
                            required: false,
                            min_values: 0,
                            options: [
                                { value: 'daily_claim', label: 'Daily claim' },
                                { value: 'daily_spin', label: 'Daily spin' },
                                { value: 'user_effects', label: 'User effects' },
                                { value: 'jail', label: 'Jail status' },
                                { value: 'deathroll_numbers', label: 'Deathroll vinnertall' },
                                { value: 'more_or_less', label: 'More or less' },
                                { value: 'mastermind', label: 'Reset mastermind' },
                            ],
                        },
                    },
                    {
                        type: ComponentType.Label,
                        label: 'Trigge events manuelt (velg én eller flere):',
                        component: {
                            type: ComponentType.CheckboxGroup,
                            custom_id: 'event_actions',
                            required: false,
                            min_values: 0,
                            options: [
                                { value: MazariniEventType.DiceRoll, label: 'Terningevent' },
                                { value: MazariniEventType.DeathrollWin, label: 'Deathrollevent' },
                                { value: MazariniEventType.DeathrollPotWin, label: 'Deathroll pot' },
                                { value: MazariniEventType.CCGHoieWin, label: 'CCG-event' },
                                { value: MazariniEventType.CCGPlayerWin, label: 'CCG PVP' },
                                { value: MazariniEventType.VladivostokGambleWin, label: 'Vladivostok-event' },
                            ],
                        },
                    },
                ],
            } as any)
        }
    }

    private static readonly statusTypeOptions = [
        { value: 'WATCHING', label: 'Watching' },
        { value: 'LISTENING', label: 'Listening' },
        { value: 'PLAYING', label: 'Playing' },
        { value: 'STREAMING', label: 'Streaming' },
        { value: 'COMPETING', label: 'Competing' },
    ]

    private async buildStatusModal(interaction: BtnInteraction) {
        const botData = await this.client.database.getAllBotData()

        const status = new TextInputBuilder()
            .setCustomId('status')
            .setLabel('Status')
            .setPlaceholder(`statustekst`)
            .setValue(`${botData?.status ?? ''}`)
            .setRequired(false)
            .setStyle(TextInputStyle.Short)
        const statusState = new TextInputBuilder()
            .setCustomId('statusState')
            .setLabel('Undertekst (valgfritt)')
            .setPlaceholder(`vises som ekstra linje under statusen`)
            .setValue(`${botData?.statusState ?? ''}`)
            .setRequired(false)
            .setStyle(TextInputStyle.Short)
        const firstActionRow = new ActionRowBuilder().addComponents(status)
        const secondActionRow = new ActionRowBuilder().addComponents(statusState)

        const currentType = `${botData?.statusType ?? 'WATCHING'}`.toUpperCase()
        // Pass the modal as a raw object, same as buildSettingsModal, since discord.js's builders don't yet
        // support wrapping a StringSelect in a Label inside a modal.
        await interaction.showModal({
            custom_id: Admin.statusModalId,
            title: 'Bot Status',
            components: [
                ...[firstActionRow, secondActionRow].map((r: any) => r.toJSON()),
                {
                    type: ComponentType.Label,
                    label: 'Type',
                    component: {
                        type: ComponentType.StringSelect,
                        custom_id: 'statusType',
                        required: false,
                        min_values: 0,
                        max_values: 1,
                        options: Admin.statusTypeOptions.map((o) => ({ ...o, default: o.value === currentType })),
                    },
                },
            ],
        } as any)
    }

    private async handleStatusModalDialog(modalInteraction: ModalSubmitInteraction) {
        const status = modalInteraction.fields.getTextInputValue('status')
        const statusState = modalInteraction.fields.getTextInputValue('statusState')
        const selectedType = this.getModalCheckboxValues(modalInteraction, 'statusType')[0]

        if (status) this.client.database.setBotData('status', status)
        this.client.database.setBotData('statusState', statusState ?? '')
        const actualStatusType = selectedType ? this.translateActivityType(selectedType) : undefined
        if (actualStatusType !== undefined) this.client.database.setBotData('statusType', actualStatusType)

        const statusToUse = status || ((await this.client.database.getBotData('status')) as string)
        const statusTypeToUse = actualStatusType ?? ((await this.client.database.getBotData('statusType')) as Exclude<ActivityType, ActivityType.Custom>)

        ClientHelper.updatePresence(this.client, statusTypeToUse, statusToUse, undefined, statusState)
        this.messageHelper.sendLogMessage(
            `Bot status ble oppdatert av ${modalInteraction.user.username} til '${statusTypeToUse}' med teksten '${statusToUse}'${
                statusState ? ` (${statusState})` : ''
            }`
        )
        this.messageHelper.replyToInteraction(modalInteraction, 'Status er nå oppdatert', { ephemeral: true })
    }

    private async printEventSchedule(interaction: ChatInteraction | BtnInteraction) {
        const schedule = await this.client.mazariniEvents.getPrintableSchedule()
        const embed = EmbedUtils.createSimpleEmbed(schedule.title, `Planlagte:\n${schedule.scheduled}`)
        embed.addFields({ name: 'Aktive', value: schedule.active }, { name: 'Fullførte', value: schedule.completed })
        this.messageHelper.replyToInteraction(interaction as any, embed, { ephemeral: true })
    }

    private showEventTriggerMenu(interaction: BtnInteraction) {
        const menu = new StringSelectMenuBuilder()
            .setCustomId(Admin.eventTriggerSelectId)
            .setPlaceholder('Velg events som skal trigges')
            .setMinValues(1)
            .setMaxValues(6)
            .addOptions(
                new StringSelectMenuOptionBuilder().setLabel('Terningevent').setValue(MazariniEventType.DiceRoll),
                new StringSelectMenuOptionBuilder().setLabel('Deathrollevent').setValue(MazariniEventType.DeathrollWin),
                new StringSelectMenuOptionBuilder().setLabel('Deathroll pot').setValue(MazariniEventType.DeathrollPotWin),
                new StringSelectMenuOptionBuilder().setLabel('CCG-event').setValue(MazariniEventType.CCGHoieWin),
                new StringSelectMenuOptionBuilder().setLabel('CCG PVP').setValue(MazariniEventType.CCGPlayerWin),
                new StringSelectMenuOptionBuilder().setLabel('Vladivostok-event').setValue(MazariniEventType.VladivostokGambleWin)
            )
        const row = new ActionRowBuilder<StringSelectMenuBuilder>().addComponents(menu)
        this.messageHelper.replyToInteraction(interaction, 'Velg events som skal aktiveres nå:', { ephemeral: true }, [row])
    }

    private async handleEventTriggerSelect(interaction: SelectStringInteraction) {
        const selectedEvents = interaction.values as MazariniEventType[]
        for (const eventType of selectedEvents) {
            await this.client.mazariniEvents.activateSpecificEvent(eventType)
        }
        this.messageHelper.sendLogMessage(`Events trigget manuelt av ${interaction.user.username}: ${selectedEvents.join(', ')}`)
        await interaction.update({ content: `Trigget ${selectedEvents.length} event${selectedEvents.length > 1 ? 's' : ''}.`, components: [] })
    }

    private getModalCheckboxValues(modalInteraction: ModalSubmitInteraction, customId: string): string[] {
        try {
            const field = (modalInteraction.fields as any).getField?.(customId)
            if (Array.isArray(field?.values)) return field.values
        } catch {
            // Fall back to raw component traversal below for compatibility.
        }

        const interactionAsAny = modalInteraction as any
        const roots = [interactionAsAny.components, interactionAsAny.data?.components, interactionAsAny.toJSON?.()?.data?.components].filter((value) => !!value)

        const visit = (node: any): string[] | undefined => {
            if (!node) return undefined
            if (Array.isArray(node)) {
                for (const item of node) {
                    const result = visit(item)
                    if (result) return result
                }
                return undefined
            }
            if ((node.customId === customId || node.custom_id === customId) && Array.isArray(node.values)) return node.values
            if ((node.component?.customId === customId || node.component?.custom_id === customId) && Array.isArray(node.component?.values)) {
                return node.component.values
            }
            return visit(node.components ?? node.component)
        }

        for (const root of roots) {
            const result = visit(root)
            if (result) return result
        }
        return []
    }

    private async handleBotSettingsModalDialog(modalInteraction: ModalSubmitInteraction) {
        const potValue = modalInteraction.fields.getTextInputValue('potValue')
        if (potValue) {
            const potNum = Number(potValue)
            if (potNum && !isNaN(potNum) && potNum !== this.client.cache.deathrollPot) {
                this.client.database.saveDeathrollPot(potNum)
                this.client.cache.deathrollPot = potNum
                this.messageHelper.sendLogMessage(`Pot ble oppdatert av ${modalInteraction.user.username} til '${potNum}'`)
            }
        }

        const selectedJobs = this.getModalCheckboxValues(modalInteraction, 'daily_jobs')
        const selectedEvents = this.getModalCheckboxValues(modalInteraction, 'event_actions') as MazariniEventType[]
        if (selectedJobs.length > 0) {
            const dj = new DailyJobs(this.messageHelper, this.client)
            await dj.runSpecificJobs(selectedJobs)
            this.messageHelper.sendLogMessage(`Daglige jobber kjørt manuelt av ${modalInteraction.user.username}: ${selectedJobs.join(', ')}`)
        }
        if (selectedEvents.length > 0) {
            for (const eventType of selectedEvents) {
                await this.client.mazariniEvents.activateSpecificEvent(eventType)
            }
            this.messageHelper.sendLogMessage(`Events trigget manuelt av ${modalInteraction.user.username}: ${selectedEvents.join(', ')}`)
        }
        this.messageHelper.replyToInteraction(modalInteraction, 'Dine innstillinger er nå oppdatert', { ephemeral: true })
    }

    getAllInteractions(): IInteractionElement {
        return {
            commands: {
                interactionCommands: [
                    {
                        commandName: 'admin',
                        command: (rawInteraction: ChatInteraction) => {
                            const group = rawInteraction.options.getSubcommandGroup(false)
                            const cmd = rawInteraction.options.getSubcommand()
                            if (group === 'moreorless') {
                                if (cmd === 'next') this.adminMoreOrLessNext(rawInteraction)
                                else if (cmd === 'blacklist') this.adminMoreOrLessBlacklist(rawInteraction)
                                else if (cmd === 'list') this.adminMoreOrLessList(rawInteraction)
                            }
                        },
                        autoCompleteCallback: (interaction: ATCInteraction) => {
                            this.moreOrLessSlugAutocomplete(interaction)
                        },
                    },
                    {
                        commandName: 'send',
                        command: (rawInteraction: ChatInteraction) => {
                            this.buildSendModal(rawInteraction)

                            this.messageHelper.sendLogMessage(
                                `${rawInteraction.user.username} trigget 'send' fra ${MentionUtils.mentionChannel(rawInteraction?.channelId)}.`
                            )
                        },
                    },
                    {
                        commandName: 'botinnstillinger',
                        command: (interaction: ChatInteraction) => {
                            this.updateBotSettings(interaction)
                        },
                    },
                    {
                        commandName: 'lock',
                        command: (rawInteraction: ChatInteraction) => {
                            this.handleLocking(rawInteraction)
                        },
                    },

                    {
                        commandName: 'set',
                        command: (rawInteraction: ChatInteraction) => {
                            this.setSpecificValue(rawInteraction)
                        },
                    },
                    {
                        commandName: 'reward',
                        command: (rawInteraction: ChatInteraction) => {
                            this.reward(rawInteraction)
                        },
                        autoCompleteCallback: (interaction: ATCInteraction) => {
                            this.delegateAutocomplete(interaction)
                        },
                    },
                    {
                        commandName: 'botstats',
                        command: (rawInteraction: ChatInteraction) => {
                            this.getBotStatistics(rawInteraction)
                        },
                    },
                    {
                        commandName: 'reply',
                        command: (rawInteraction: ChatInteraction) => {
                            this.replyToMsgAsBot(rawInteraction)
                        },
                    },

                    {
                        commandName: 'restart',
                        command: (rawInteraction: ChatInteraction) => {
                            this.restartBot(rawInteraction)
                        },
                    },
                    {
                        commandName: 'stopp',
                        command: (rawInteraction: ChatInteraction) => {
                            this.stopBot(rawInteraction)
                        },
                    },
                ],
                buttonInteractionComands: [
                    {
                        commandName: 'ADMIN_BOT_SETTINGS',
                        command: (rawInteraction: BtnInteraction) => {
                            this.buildSettingsModal(rawInteraction)
                        },
                    },
                    {
                        commandName: 'ADMIN_STATUS_MODAL',
                        command: (rawInteraction: BtnInteraction) => {
                            this.buildStatusModal(rawInteraction)
                        },
                    },
                    {
                        commandName: 'ADMIN_CCG_MODAL',
                        command: (rawInteraction: BtnInteraction) => {
                            this.showCCGModal(rawInteraction)
                        },
                    },
                    {
                        commandName: 'ADMIN_EVENTS_MODAL',
                        command: (rawInteraction: BtnInteraction) => {
                            this.showEventsModal(rawInteraction)
                        },
                    },
                    {
                        commandName: 'ADMIN_SCRIPTS_MODAL',
                        command: (rawInteraction: BtnInteraction) => {
                            this.showScriptsModal(rawInteraction)
                        },
                    },
                    {
                        commandName: 'ADMIN_CONTINUOUS_MODAL',
                        command: (rawInteraction: BtnInteraction) => {
                            this.showContinuousModal(rawInteraction)
                        },
                    },
                    {
                        commandName: 'ADMIN_CCG_FETCH',
                        command: (rawInteraction: BtnInteraction) => {
                            this.fetchCCGFromDB(rawInteraction)
                        },
                    },
                    {
                        commandName: 'ADMIN_CCG_PUSH',
                        command: (rawInteraction: BtnInteraction) => {
                            this.pushCCGtoDB(rawInteraction)
                        },
                    },
                    {
                        commandName: 'ADMIN_CCG_REGEN',
                        command: (rawInteraction: BtnInteraction) => {
                            this.regenCCGCards(rawInteraction)
                        },
                    },
                    {
                        commandName: 'ADMIN_EVENT_SCHEDULE',
                        command: (rawInteraction: BtnInteraction) => {
                            this.printEventSchedule(rawInteraction)
                        },
                    },
                    {
                        commandName: 'ADMIN_EVENT_TRIGGER_MENU',
                        command: (rawInteraction: BtnInteraction) => {
                            this.showEventTriggerMenu(rawInteraction)
                        },
                    },
                    {
                        commandName: 'ADMIN_CLAIM_REWARD',
                        command: (rawInteraction: BtnInteraction) => {
                            this.claimReward(rawInteraction)
                        },
                    },
                ],
                modalInteractionCommands: [
                    {
                        commandName: Admin.adminSendModalID,
                        command: (rawInteraction: ModalInteraction) => {
                            this.handleAdminSendModalDialog(rawInteraction)
                        },
                    },
                    {
                        commandName: Admin.botSettingsId,
                        command: (rawInteraction: ModalInteraction) => {
                            this.handleBotSettingsModalDialog(rawInteraction)
                        },
                    },
                    {
                        commandName: Admin.statusModalId,
                        command: (rawInteraction: ModalInteraction) => {
                            this.handleStatusModalDialog(rawInteraction)
                        },
                    },
                    {
                        commandName: Admin.ccgModalId,
                        command: (rawInteraction: ModalInteraction) => {
                            this.handleCCGModal(rawInteraction)
                        },
                    },
                    {
                        commandName: Admin.eventsModalId,
                        command: (rawInteraction: ModalInteraction) => {
                            this.handleEventsModal(rawInteraction)
                        },
                    },
                    {
                        commandName: Admin.scriptsModalId,
                        command: (rawInteraction: ModalInteraction) => {
                            this.handleScriptsModal(rawInteraction)
                        },
                    },
                    {
                        commandName: Admin.continuousModalId,
                        command: (rawInteraction: ModalInteraction) => {
                            this.handleContinuousModal(rawInteraction)
                        },
                    },
                ],
                selectMenuInteractionCommands: [
                    {
                        commandName: Admin.eventTriggerSelectId,
                        command: (rawInteraction: SelectStringInteraction) => {
                            this.handleEventTriggerSelect(rawInteraction)
                        },
                    },
                ],
            },
        }
    }

    static isAuthorAdmin(member: GuildMember | APIInteractionGuildMember | null | undefined) {
        if (environment === 'dev') return true
        if (!member || !member?.roles) return false
        const cache = (member as GuildMember).roles.cache
        if (!cache) return false
        else return cache.has('821709203470680117')
    }
    static isAuthorTrustedAdmin(member: GuildMember | null | undefined) {
        if (!member || !member.roles) return false
        if (member) return member.roles.cache.has('963017545647030272')
        return false
    }

    static adminSendModalID = 'adminSendModal'
}

const claimRewardBtn = (rewardId: string, type: string) =>
    new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder({
            custom_id: `ADMIN_CLAIM_REWARD;${rewardId};${type}`,
            style: ButtonStyle.Success,
            label: `Claim reward`,
            disabled: false,
            type: 2,
        })
    )
