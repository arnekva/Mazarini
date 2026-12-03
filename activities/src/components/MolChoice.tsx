"use client"

import { callApi } from "@/lib/apiClient"
import { useEffect, useState } from "react"
import type { MolSlot } from "./MoreOrLessGame"
import styles from "./MolChoice.module.css"

interface SlotChoice {
  slot: MolSlot
  label: string
  lockedBy: { id: string; name: string } | null
  /** This person picked today's category of this kind - tomorrow's is for someone else. */
  chosenToday?: boolean
  categories: { slug: string; title: string; items?: number }[]
}

interface ChoiceStatus {
  tokens: number
  /** Two categories a day (moreOrLessValues.twoMOLCategories) - each gets its own pick. */
  twoCategories: boolean
  slots: SlotChoice[]
}

/** Set to false (here and in lib/dondItems.ts) to hide Velg MOL from the More or Less page. */
export const MOL_CHOICE_ENABLED = true

/** "Velg MOL" (lib/molChoice.ts): spend a token to pick tomorrow's More or Less category. Shown only to someone holding a token, at
 * the bottom of the More or Less page. With two categories a day each is picked on its own, one token each - two tokens can pick both.
 * Once anyone has picked a category, it's locked for everyone - and whoever picked today's can't pick tomorrow's of the same kind. */
export function MolChoice({ accessToken }: { accessToken: string }) {
  const [status, setStatus] = useState<ChoiceStatus | null>(null)
  // What this person picked while the page was open, per category
  const [chosen, setChosen] = useState<Partial<Record<MolSlot, string>>>({})

  function reload() {
    callApi<ChoiceStatus>("/api/games/more-or-less/choose", accessToken)
      .then(setStatus)
      .catch(() => {})
  }

  useEffect(() => {
    callApi<ChoiceStatus>("/api/games/more-or-less/choose", accessToken)
      .then(setStatus)
      .catch(() => setStatus(null))
  }, [accessToken])

  const anyChosen = Object.keys(chosen).length > 0
  if (!status || (status.tokens <= 0 && !anyChosen)) return null

  return (
    <div className={styles.box}>
      <p className={styles.title}>Velg MOL</p>
      {status.twoCategories && (
        <p className={styles.text}>
          Ett token velger én kategori. Du har {status.tokens} token{status.tokens === 1 ? "" : "s"}.
        </p>
      )}
      {status.slots.map((s) => (
        <SlotPick
          key={s.slot}
          choice={s}
          two={status.twoCategories}
          tokens={status.tokens}
          chosenTitle={chosen[s.slot]}
          accessToken={accessToken}
          onChosen={(title, tokens) => {
            setChosen((c) => ({ ...c, [s.slot]: title }))
            setStatus((st) => (st ? { ...st, tokens } : st))
          }}
          onFailed={reload}
        />
      ))}
    </div>
  )
}

function SlotPick({
  choice,
  two,
  tokens,
  chosenTitle,
  accessToken,
  onChosen,
  onFailed,
}: {
  choice: SlotChoice
  two: boolean
  tokens: number
  chosenTitle?: string
  accessToken: string
  onChosen: (title: string, tokens: number) => void
  onFailed: () => void
}) {
  const [slug, setSlug] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // "morgendagens kategori" / "morgendagens korte kategori"
  const which = two ? `morgendagens ${choice.slot === "long" ? "lange" : "korte"} kategori` : "morgendagens kategori"
  const Which = which.charAt(0).toUpperCase() + which.slice(1)

  async function confirm() {
    if (!slug || busy) return
    setBusy(true)
    setError(null)
    try {
      const res = await callApi<{ chosen: { slug: string; title: string }; tokens: number }>("/api/games/more-or-less/choose", accessToken, {
        method: "POST",
        body: JSON.stringify({ slug, slot: choice.slot }),
      })
      onChosen(res.chosen.title, res.tokens)
    } catch (err) {
      setError(err instanceof Error ? err.message : "Noe gikk galt")
      // Someone else may have taken the day while this page was open - show it as locked.
      onFailed()
    } finally {
      setBusy(false)
    }
  }

  let body: React.ReactNode
  if (chosenTitle) body = <p className={styles.text}>{Which} er satt til {chosenTitle}.</p>
  else if (choice.lockedBy) body = <p className={styles.text}>{Which} har blitt bestemt av {choice.lockedBy.name}.{tokens > 0 ? " Tokenet ditt er ikke brukt." : ""}</p>
  else if (choice.chosenToday)
    body = <p className={styles.text}>Du valgte dagens{two ? (choice.slot === "long" ? " lange" : " korte") : ""} kategori, så {which} er opp til andre.</p>
  else if (tokens <= 0) body = <p className={styles.text}>Du har ingen flere tokens.</p>
  else
    body = (
      <>
        <p className={styles.text}>Velg {which}. Du kan velge fritt blant alle{two ? " av riktig lengde" : ""}, til og med blacklistede kategorier.</p>
        <select className={styles.select} value={slug} onChange={(e) => setSlug(e.target.value)} disabled={busy} aria-label={Which}>
          <option value="">Velg kategori...</option>
          {choice.categories.map((c) => (
            <option key={c.slug} value={c.slug}>
              {c.title}
              {two && c.items ? ` (${c.items})` : ""}
            </option>
          ))}
        </select>
        <button className={styles.confirmBtn} type="button" disabled={!slug || busy} onClick={confirm}>
          Bekreft
        </button>
        {error && <p className={styles.error}>{error}</p>}
      </>
    )

  if (!two) return body
  return (
    <div className={styles.slot}>
      <p className={styles.slotTitle}>{choice.label}</p>
      {body}
    </div>
  )
}
