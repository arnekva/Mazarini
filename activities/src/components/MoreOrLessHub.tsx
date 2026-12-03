"use client"

import { callApi } from "@/lib/apiClient"
import { moreOrLessValues } from "@/lib/gameValues"
import { useEffect, useState } from "react"
import contentStyles from "./GameContent.module.css"
import { MOL_CHOICE_ENABLED, MolChoice } from "./MolChoice"
import { MolSlot, MoreOrLessGame } from "./MoreOrLessGame"
import styles from "./MoreOrLessModal.module.css"

const SLOTS: { slot: MolSlot; label: string }[] = [
  { slot: "short", label: "Kort kategori" },
  { slot: "long", label: "Lang kategori" },
]

interface SlotOverview {
  title?: string
  best?: number
  error?: string
}

/** The More or Less page. With two categories a day (moreOrLessValues.twoMOLCategories) it starts by asking which one to play,
 * and the game has a way back to that choice; with one, it goes straight to the game as it always did. Velg MOL sits underneath either way. */
export function MoreOrLessHub({ accessToken }: { accessToken: string }) {
  const two = moreOrLessValues.twoMOLCategories
  const [slot, setSlot] = useState<MolSlot | null>(two ? null : "short")

  return (
    <>
      {slot ? (
        <>
          {two && (
            <div className={styles.slotBar}>
              <button className={styles.backBtn} type="button" onClick={() => setSlot(null)}>
                ← Bytt kategori
              </button>
              <span className={styles.slotTag}>{SLOTS.find((s) => s.slot === slot)?.label}</span>
            </div>
          )}
          {/* keyed, so switching category starts that one's game from scratch */}
          <MoreOrLessGame key={slot} accessToken={accessToken} slot={slot} />
        </>
      ) : (
        <SlotPicker accessToken={accessToken} onPick={setSlot} />
      )}
      {MOL_CHOICE_ENABLED && <MolChoice accessToken={accessToken} />}
    </>
  )
}

function SlotPicker({ accessToken, onPick }: { accessToken: string; onPick: (slot: MolSlot) => void }) {
  const [overview, setOverview] = useState<Partial<Record<MolSlot, SlotOverview>>>({})

  useEffect(() => {
    for (const { slot } of SLOTS) {
      callApi<{ category: { title: string }; stats: { bestAttempt?: number; attempted?: boolean } }>(
        `/api/games/more-or-less/status?slot=${slot}`,
        accessToken
      )
        .then((s) =>
          setOverview((o) => ({ ...o, [slot]: { title: s.category.title, best: s.stats.attempted ? s.stats.bestAttempt ?? 0 : undefined } }))
        )
        .catch((err) => setOverview((o) => ({ ...o, [slot]: { error: err instanceof Error ? err.message : "Ikke tilgjengelig" } })))
    }
  }, [accessToken])

  return (
    <>
      <p className={contentStyles.status}>Hvilken kategori vil du gjøre?</p>
      <div className={styles.slotRow}>
        {SLOTS.map(({ slot, label }) => {
          const o = overview[slot]
          return (
            <button key={slot} className={styles.slotBtn} type="button" disabled={!!o?.error} onClick={() => onPick(slot)}>
              <span className={styles.slotLabel}>{label}</span>
              <span className={styles.slotTitle}>{o ? (o.error ?? o.title) : "Laster..."}</span>
              <span className={styles.slotSub}>
                {slot === "short" ? `Under ${moreOrLessValues.longCategoryThreshold} elementer` : `${moreOrLessValues.longCategoryThreshold}+ elementer`}
                {o?.best !== undefined ? ` · Din beste: ${o.best}` : ""}
              </span>
            </button>
          )
        })}
      </div>
      <p className={styles.slotHelp}>Du kan konkurrere i begge to, og vinnerne er uavhengige av hverandre.</p>
    </>
  )
}
