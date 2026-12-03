"use client"

import { callApi } from "@/lib/apiClient"
import { DondTier, dondTierLabel, moreOrLessValues } from "@/lib/gameValues"
import { proxyImageUrl } from "@/lib/imgProxy"
import { useEffect, useState } from "react"
import contentStyles from "./GameContent.module.css"
import styles from "./MoreOrLessModal.module.css"

/** Which of the day's categories - see MolSlot in lib/moreOrLessHandler.ts (a server-only file, so not imported here). */
export type MolSlot = "short" | "long"

interface Item {
  subject: string
  answer?: number
  image: string
  /** Ready-made text for the value ("776 BC", "2 g") in the categories that have one - shown instead of the number. */
  display?: string
}

interface MolStrings {
  verb: string
  valueTitle: string
  valuePrefix?: string
  valueSuffix?: string
  buttonMore?: string
  buttonLess?: string
}

interface StatusResponse {
  category: { title: string; description: string; image: string; strings?: MolStrings; totalEntries?: number; isYear?: boolean }
  unsupported: boolean
  stats: { bestAttempt?: number; numAttempts?: number; completed?: boolean }
  hasActiveSession: boolean
  active?: { current: Item; next: Item; correctAnswers: number }
  error?: string
}

interface GuessResponse {
  correct?: boolean
  finished?: boolean
  current?: Item
  next?: Item
  correctAnswers?: number
  reward?: number
  chips?: number
  revealedNext?: Item
  completedNow?: boolean
  /** First completion today - `reward` includes the flat completion bonus. */
  completionBonus?: boolean
  /** The Deal or No Deal token that came with finishing the category, if it did. */
  dondTier?: DondTier
  bestAttempt?: number
  numAttempts?: number
  liveReward?: number
}

/** A value as it's shown: the category's own text for it when there is one, else the number - without a thousands separator if it's a year -
 * with the category's prefix ("$") and suffix ("B", " years") around it. */
function formatValue(item: Item, strings: MolStrings | undefined, isYear: boolean) {
  if (item.display) return item.display
  if (item.answer === undefined) return ""
  const number = isYear ? String(item.answer) : item.answer.toLocaleString("no-NO")
  return `${strings?.valuePrefix ?? ""}${number}${strings?.valueSuffix ?? ""}`
}

function relevantValueTitle(verb: string | undefined, valueTitle: string | undefined) {
  if (!valueTitle) return undefined
  if (verb && verb.toLowerCase().includes(valueTitle.toLowerCase())) return undefined
  return valueTitle
}

/** "<value> <valueTitle>" for an item - what goes after the verb ("Norge har | 5 400 000 innbyggere"). */
function valueText(item: Item, strings: MolStrings | undefined, isYear: boolean) {
  const valueTitle = relevantValueTitle(strings?.verb, strings?.valueTitle)
  return `${formatValue(item, strings, isYear)}${valueTitle ? ` ${valueTitle}` : ""}`
}

interface RoundResult {
  correct: boolean
  completed: boolean
  completionBonus: boolean
  dondTier?: DondTier
  reward: number
  /** How many were right in the round that just ended. */
  score: number
  /** The item that was being guessed, now with its value - and the one it was up against. */
  revealed?: Item
  previous?: Item
}

/** One category's game. `slot` picks the short or long category; with only one category a day it's always "short". */
export function MoreOrLessGame({ accessToken, slot = "short" }: { accessToken: string; slot?: MolSlot }) {
  const [status, setStatus] = useState<StatusResponse | null>(null)
  const [liveStats, setLiveStats] = useState({ bestAttempt: 0, numAttempts: 0 })
  const [totalEntries, setTotalEntries] = useState<number | undefined>(undefined)
  const [current, setCurrent] = useState<Item | null>(null)
  const [next, setNext] = useState<Item | null>(null)
  const [correctAnswers, setCorrectAnswers] = useState(0)
  const [liveReward, setLiveReward] = useState(0)
  const [busy, setBusy] = useState(false)
  const [startError, setStartError] = useState<string | null>(null)
  const [result, setResult] = useState<RoundResult | null>(null)
  const [roundOver, setRoundOver] = useState(false)
  // The values are calendar years - shown without digit grouping (1996, not 1 996). Known once a round exists: from the round in progress, or from starting one.
  const [isYear, setIsYear] = useState(false)

  async function loadStatus() {
    let s: StatusResponse
    try {
      s = await callApi<StatusResponse>(`/api/games/more-or-less/status?slot=${slot}`, accessToken)
    } catch (err) {
      // No category set yet (the first morning of a new one) and the like - shown in place of the game
      setStatus({ error: err instanceof Error ? err.message : "Noe gikk galt" } as StatusResponse)
      return
    }
    setStatus(s)
    setLiveStats({ bestAttempt: s.stats.bestAttempt ?? 0, numAttempts: s.stats.numAttempts ?? 0 })
    setTotalEntries(s.category.totalEntries)
    setIsYear(!!s.category.isYear)
    if (s.active) {
      setCurrent(s.active.current)
      setNext(s.active.next)
      setCorrectAnswers(s.active.correctAnswers)
    } else if (!s.unsupported) {
      start()
    }
  }

  useEffect(() => {
    loadStatus()
    function onVisible() {
      if (document.visibilityState === "visible") loadStatus()
    }
    document.addEventListener("visibilitychange", onVisible)
    window.addEventListener("focus", onVisible)
    return () => {
      document.removeEventListener("visibilitychange", onVisible)
      window.removeEventListener("focus", onVisible)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [accessToken, slot])

  async function start() {
    setBusy(true)
    try {
      const res = await callApi<{ current: Item; next: Item; correctAnswers: number; totalEntries?: number; isYear?: boolean; error?: string }>(
        "/api/games/more-or-less/start",
        accessToken,
        { method: "POST", body: JSON.stringify({ slot }) }
      )
      if (res.error) {
        setStartError(res.error)
        return
      }
      setCurrent(res.current)
      setNext(res.next)
      setCorrectAnswers(0)
      setLiveReward(0)
      setRoundOver(false)
      setStartError(null)
      setResult(null)
      if (res.totalEntries !== undefined) setTotalEntries(res.totalEntries)
      setIsYear(!!res.isYear)
    } catch (err) {
      setStartError(err instanceof Error ? err.message : "Klarte ikke å starte spillet")
    } finally {
      setBusy(false)
    }
  }

  async function guess(more: boolean) {
    if (busy) return
    const previousItem = current
    setBusy(true)
    try {
      const res = await callApi<GuessResponse>("/api/games/more-or-less/guess", accessToken, {
        method: "POST",
        body: JSON.stringify({ more, slot }),
      })

      if (res.finished) {
        setRoundOver(true)
        setCurrent(null)
        setNext(null)
        setCorrectAnswers(res.correctAnswers ?? correctAnswers)
        setLiveStats((s) => ({ bestAttempt: res.bestAttempt ?? s.bestAttempt, numAttempts: res.numAttempts ?? s.numAttempts }))
        setResult({
          correct: !!res.correct,
          completed: !!res.completedNow,
          completionBonus: !!res.completionBonus,
          dondTier: res.dondTier,
          reward: res.reward ?? 0,
          score: res.correctAnswers ?? correctAnswers,
          revealed: res.revealedNext,
          previous: previousItem ?? undefined,
        })
      } else {
        setCurrent(res.current ?? null)
        setNext(res.next ?? null)
        setCorrectAnswers(res.correctAnswers ?? correctAnswers)
        setLiveReward(res.liveReward ?? 0)
      }
    } finally {
      setBusy(false)
    }
  }

  if (!status) return <p className={contentStyles.status}>Laster...</p>
  if (status.error) return <p className={contentStyles.status}>{status.error}</p>

  const showTotal = liveStats.numAttempts >= 2
  const totalDisplay = showTotal && totalEntries !== undefined ? totalEntries : "?"
  const beatingBest = liveStats.bestAttempt > 0 && correctAnswers > liveStats.bestAttempt

  return (
    <>
      <p className={contentStyles.status}>{status.category.title}</p>
      {status.unsupported && <p className={contentStyles.status}>Denne kategorien støttes ikke i appen ennå - prøv /moreorless i chat.</p>}
      {startError && <p className={contentStyles.status}>{startError}</p>}
      {!status.unsupported && !current && !roundOver && !startError && <p className={contentStyles.status}>Laster spill...</p>}

      {current && next && !roundOver && (
        <>
          <div className={styles.itemBox}>
            {current.image && <img className={styles.itemImg} src={proxyImageUrl(current.image)} alt="" />}
            <div className={styles.itemText}>
              <div className={styles.itemSubject}>{current.subject}</div>
              <div className={styles.itemValue}>
                {status.category.strings?.verb} {formatValue(current, status.category.strings, isYear)} {relevantValueTitle(status.category.strings?.verb, status.category.strings?.valueTitle)}
              </div>
            </div>
          </div>
          <div className={styles.vs}>VS</div>
          <div className={styles.itemBox}>
            {next.image && <img className={styles.itemImg} src={proxyImageUrl(next.image)} alt="" />}
            <div className={styles.itemText}><div className={styles.itemSubject}>{next.subject}</div></div>
          </div>
          <div className={styles.guessRow}>
            <button className={`${styles.guessBtn} ${styles.lessBtn}`} type="button" disabled={busy} onClick={() => guess(false)}>{status.category.strings?.buttonLess ?? "Mindre"}</button>
            <button className={`${styles.guessBtn} ${styles.moreBtn}`} type="button" disabled={busy} onClick={() => guess(true)}>{status.category.strings?.buttonMore ?? "Mer"}</button>
          </div>
          <div className={styles.score}>
            {correctAnswers}/{totalDisplay}
            {liveStats.bestAttempt > 0 && (beatingBest ? <> (+<span className={styles.textGreen}>{liveReward}</span> chips)</> : ` (score: ${liveStats.bestAttempt})`)}
          </div>
        </>
      )}

      {result && <RoundResultCard result={result} strings={status.category.strings} isYear={isYear} best={liveStats.bestAttempt} />}

      {roundOver && <button className={styles.startBtn} type="button" disabled={busy} onClick={start}>Prøv igjen</button>}
    </>
  )
}

/** The end of a round at a glance: right or wrong, what the answer was, and what the round was worth. */
function RoundResultCard({ result, strings, isYear, best }: { result: RoundResult; strings: MolStrings | undefined; isYear: boolean; best: number }) {
  const { revealed, previous } = result
  const won = result.correct
  const verb = strings?.verb ?? "var"
  const relation =
    revealed?.answer !== undefined && previous?.answer !== undefined
      ? revealed.answer > previous.answer
        ? "Mer enn"
        : revealed.answer < previous.answer
          ? "Mindre enn"
          : "Det samme som"
      : null

  return (
    <div className={`${styles.resultCard} ${won ? styles.resultCardWin : styles.resultCardLose}`}>
      <div className={styles.resultTitle}>{result.completed ? "Dagens kategori fullført!" : won ? "Hele kategorien fullført!" : "Feil!"}</div>

      {revealed && (
        <div className={styles.resultReveal}>
          <strong>{revealed.subject}</strong> {verb} <span className={styles.resultValue}>{valueText(revealed, strings, isYear)}</span>
        </div>
      )}
      {relation && previous && (
        <div className={styles.resultCompare}>
          {relation} {previous.subject} ({valueText(previous, strings, isYear)})
        </div>
      )}
      {result.completionBonus && (
        <div className={styles.resultCompare}>
          Fullført! Inkludert {moreOrLessValues.rewards.completed} chips i bonus{result.dondTier ? <>, og du fikk en <strong>{dondTierLabel(result.dondTier)}</strong></> : null}.
        </div>
      )}

      <div className={styles.resultStats}>
        <div className={styles.resultStat}>
          <span className={styles.resultStatValue}>{result.score}</span>
          <span className={styles.resultStatLabel}>riktige</span>
        </div>
        <div className={styles.resultStat}>
          <span className={styles.resultStatValue}>{best}</span>
          <span className={styles.resultStatLabel}>beste</span>
        </div>
        <div className={styles.resultStat}>
          <span className={`${styles.resultStatValue} ${result.reward > 0 ? styles.textGreen : ""}`}>{result.reward > 0 ? `+${result.reward}` : "0"}</span>
          <span className={styles.resultStatLabel}>{result.reward > 0 ? "chips" : "chips - slo ikke din beste"}</span>
        </div>
      </div>
    </div>
  )
}
