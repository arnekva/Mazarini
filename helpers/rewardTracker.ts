import { randomUUID } from 'crypto'
import { GameValues } from '../general/values'

export type RewardType = 'chest' | 'chips' | 'box' | 'dealornodeal' | 'pack'

/** 'claimed': has an Open loot button but hasn't opened it yet. 'done': has the whole reward (chips/DonD paid out, or the loot opened). */
export type RewardClaimState = 'claimed' | 'done'

export interface ITrackedReward {
    id: string
    type: RewardType
    reason: string
    chipsAmount?: number
    quality?: string
    series?: string
    /** ms since epoch */
    createdAt: number
    /** Set when the reward was given to one person - then only they have it, and it's only tracked until they open it */
    userId?: string
    /** By user id. Someone who isn't in here hasn't claimed the reward. */
    claims?: Record<string, RewardClaimState>
}

/**
 * The /reward rewards that someone may still claim or open, so /recap loot can line them up again - #loot gets so many messages that
 * the original buttons are hard to find.
 *
 * Kept in memory, and written to the database on save/restart and hourly (see Admin.onSave / onReady), not on every claim: a crash
 * loses at most the last hour's claims, and those people could then claim once more.
 *
 * A reward is dropped once it's finished - a shared one when every main user (GameValues.rewards.mainUsers) has it, a personal one
 * when its owner has opened it - but never while someone has loot from it they haven't opened, or that Open button would stop
 * working. Everything is dropped after GameValues.rewards.trackedDays.
 */
export class RewardTracker {
    private static rewards = new Map<string, ITrackedReward>()

    /** Short, because it goes into button ids (100 characters at most) along with a user id, quality, type and series. */
    static newId(): string {
        return randomUUID().replace(/-/g, '').slice(0, 10)
    }

    static isLoot(type: RewardType): boolean {
        return type === 'box' || type === 'chest' || type === 'pack'
    }

    static add(reward: ITrackedReward) {
        RewardTracker.rewards.set(reward.id, reward)
    }

    static get(id: string): ITrackedReward | undefined {
        RewardTracker.prune()
        return RewardTracker.rewards.get(id)
    }

    static setClaim(id: string, userId: string, state: RewardClaimState) {
        const reward = RewardTracker.rewards.get(id)
        if (!reward) return
        reward.claims = { ...reward.claims, [userId]: state }
        RewardTracker.prune()
    }

    /** What a user still has waiting: shared rewards they haven't claimed, and loot they've claimed (or been given) but not opened. Oldest first. */
    static forUser(userId: string): { claimable: ITrackedReward[]; unopened: ITrackedReward[] } {
        RewardTracker.prune()
        const all = [...RewardTracker.rewards.values()].sort((a, b) => a.createdAt - b.createdAt)
        return {
            claimable: all.filter((r) => !r.userId && !r.claims?.[userId]),
            unopened: all.filter((r) => r.claims?.[userId] === 'claimed'),
        }
    }

    static isExpired(reward: ITrackedReward): boolean {
        return Date.now() - reward.createdAt > GameValues.rewards.trackedDays * 24 * 60 * 60 * 1000
    }

    private static isFinished(reward: ITrackedReward): boolean {
        const claims = reward.claims ?? {}
        if (Object.values(claims).includes('claimed')) return false
        if (reward.userId) return claims[reward.userId] === 'done'
        return GameValues.rewards.mainUsers.every((id) => claims[id] === 'done')
    }

    static prune() {
        for (const [id, reward] of RewardTracker.rewards) {
            if (RewardTracker.isExpired(reward) || RewardTracker.isFinished(reward)) RewardTracker.rewards.delete(id)
        }
    }

    static all(): ITrackedReward[] {
        RewardTracker.prune()
        return [...RewardTracker.rewards.values()]
    }

    /** Adds the rewards saved before a restart. One already in memory wins - it's newer than the saved copy. */
    static load(saved: ITrackedReward[]) {
        saved.forEach((reward) => {
            if (reward?.id && !RewardTracker.rewards.has(reward.id)) RewardTracker.rewards.set(reward.id, reward)
        })
        RewardTracker.prune()
    }

    /** For tests */
    static clear() {
        RewardTracker.rewards.clear()
    }
}
