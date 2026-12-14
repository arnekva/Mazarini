import { ButtonBuilder, ButtonStyle, SectionBuilder, TextDisplayBuilder } from 'discord.js'
import { AbstractCommands } from '../../Abstracts/AbstractCommand'
import { ChatInteraction } from '../../Abstracts/MazariniInteraction'
import { SimpleContainer } from '../../Abstracts/SimpleContainer'
import { MazariniClient } from '../../client/MazariniClient'
import { GameValues } from '../../general/values'
import { ITrackedReward, RewardTracker } from '../../helpers/rewardTracker'
import { IInteractionElement } from '../../interfaces/interactionInterface'
import { LootboxCommands, LootType } from '../store/lootboxCommands'
import { SpecialChests } from '../store/specialChests'

/** /recap - catch up on things that got buried in busy channels. */
export class RecapCommands extends AbstractCommands {
    /** A message holds 40 components: each reward is a section with a text and a button (3), plus the container and the headings */
    private static readonly maxRewardsShown = 10

    constructor(client: MazariniClient) {
        super(client)
    }

    static rewardLabel(reward: ITrackedReward): string {
        if (reward.type === 'chips') return `${reward.chipsAmount} chips`
        if (reward.type === 'dealornodeal') return `${reward.quality}K Deal or No Deal-token`
        return `${SpecialChests.displayName(reward.quality ?? 'basic')} loot ${reward.type}`
    }

    private static rewardText(reward: ITrackedReward): string {
        return `**${RecapCommands.rewardLabel(reward)}**${reward.series ? ` (${reward.series})` : ''}\n*${reward.reason}* · <t:${Math.floor(reward.createdAt / 1000)}:R>`
    }

    private static row(reward: ITrackedReward, button: ButtonBuilder): SectionBuilder {
        return new SectionBuilder().addTextDisplayComponents(new TextDisplayBuilder().setContent(RecapCommands.rewardText(reward))).setButtonAccessory(button)
    }

    /** Lists, publicly, the rewards the user hasn't claimed and the loot they haven't opened - with the same buttons as in #loot, so
     * claiming or opening here and there count as the same thing. Anyone may press a claim button (it claims for them); an Open button only works for its owner. */
    private recapLoot(interaction: ChatInteraction) {
        const userId = interaction.user.id
        const { claimable, unopened } = RewardTracker.forUser(userId)
        const container = new SimpleContainer()
        container.addComponent(
            new TextDisplayBuilder().setContent(`# Recap: loot\n-# Rewards til ${interaction.user.username} fra de siste ${GameValues.rewards.trackedDays} dagene`),
            'header'
        )

        if (claimable.length === 0 && unopened.length === 0) {
            container.addComponent(new TextDisplayBuilder().setContent('Du har claimet og åpnet alt.'), 'empty')
            return this.messageHelper.replyToInteraction(interaction, '', undefined, [container.container])
        }

        let shown = 0
        const take = (list: ITrackedReward[]) => {
            const room = Math.max(0, RecapCommands.maxRewardsShown - shown)
            shown += Math.min(room, list.length)
            return list.slice(0, room)
        }
        // Loot that's already theirs first - only a click away
        const toOpen = take(unopened)
        const toClaim = take(claimable)

        if (toOpen.length > 0) {
            container.addComponent(new TextDisplayBuilder().setContent('### Ikke åpnet'), 'open-header')
            toOpen.forEach((reward) =>
                container.addComponent(
                    RecapCommands.row(
                        reward,
                        LootboxCommands.getLootRewardButtonComponent(userId, reward.quality ?? 'basic', reward.type as LootType, 'Åpne', reward.series ?? '', reward.id)
                    ),
                    `open-${reward.id}`
                )
            )
        }
        if (toClaim.length > 0) {
            container.addComponent(new TextDisplayBuilder().setContent('### Ikke claimet'), 'claim-header')
            toClaim.forEach((reward) =>
                container.addComponent(
                    RecapCommands.row(
                        reward,
                        new ButtonBuilder({ custom_id: `ADMIN_CLAIM_REWARD;${reward.id};${reward.type}`, style: ButtonStyle.Success, label: 'Claim', type: 2 })
                    ),
                    `claim-${reward.id}`
                )
            )
        }
        const hidden = claimable.length + unopened.length - shown
        if (hidden > 0) {
            container.addComponent(new TextDisplayBuilder().setContent(`-# + ${hidden} til - claim eller åpne noen, og kjør /recap loot igjen`), 'more')
        }
        this.messageHelper.replyToInteraction(interaction, '', undefined, [container.container])
    }

    getAllInteractions(): IInteractionElement {
        return {
            commands: {
                interactionCommands: [
                    {
                        commandName: 'recap',
                        command: (rawInteraction: ChatInteraction) => {
                            const cmd = rawInteraction.options.getSubcommand()
                            if (cmd === 'loot') this.recapLoot(rawInteraction)
                        },
                    },
                ],
            },
        }
    }
}
