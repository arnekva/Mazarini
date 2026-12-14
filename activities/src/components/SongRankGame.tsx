"use client"

import { useEffect, useRef, useState } from "react"
import { RankTrack } from "@/app/api/spotify/playlist/route"
import { isAdminUser } from "@/lib/admin"
import { RankState, answer, currentCandidate, currentComparison, dedupe, init, keep, replace, skip, undoChain, undoLabel } from "@/lib/songRanker"
import { CompactProgress, fromCompact, loadCloudProgress, saveCloudProgress, toCompact } from "@/lib/songRankCloud"
import { extractPlaylistId } from "@/lib/spotifyIds"
import { clearProgress, loadProgress, saveProgress } from "@/lib/songRankStorage"
import { useDiscord } from "@/providers/discordProvider"
import styles from "./SongRankGame.module.css"

type Screen = "input" | "playing"

// Coalesces a burst of quick keep/skip/compare clicks into one Firebase write.
const CLOUD_SAVE_DELAY_MS = 800

export function SongRankGame({ accessToken }: { accessToken: string | null }) {
  const { discordUser } = useDiscord()
  const isAdmin = isAdminUser(discordUser?.id)

  const [screen, setScreen] = useState<Screen>("input")
  const [playlistInput, setPlaylistInput] = useState("")
  const [targetInput, setTargetInput] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [state, setState] = useState<RankState | null>(null)
  const [saved, setSaved] = useState<RankState | null>(null)
  const [showRanked, setShowRanked] = useState(false)
  const [spotifyUser, setSpotifyUser] = useState<string | null>(null)
  const [addTrackError, setAddTrackError] = useState<string | null>(null)
  const [showAdminPanel, setShowAdminPanel] = useState(false)
  const [confirmOverwrite, setConfirmOverwrite] = useState(false)
  const [cloud, setCloud] = useState<CompactProgress | null>(null)
  const cloudTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Songs already added to the target playlist this session - undoing a "Behold" and keeping the song again mustn't add it twice.
  const addedToTarget = useRef(new Set<string>())
  // `?list=<name>` on the page picks a separate ranking with its own local and cloud save, so ranking
  // another playlist leaves the main one alone. undefined until the URL has been read on the client.
  const [slot, setSlot] = useState<string | null | undefined>(undefined)

  useEffect(() => {
    const fromUrl = new URLSearchParams(window.location.search).get("list")
    const next = fromUrl && /^[A-Za-z0-9_-]{1,40}$/.test(fromUrl) ? fromUrl : null
    setSlot(next)
    setSaved(loadProgress(next))
  }, [])

  useEffect(() => {
    if (!isAdmin || !accessToken || slot === undefined) return
    loadCloudProgress(accessToken, slot)
      .then(setCloud)
      .catch(() => {})
  }, [isAdmin, accessToken, slot])

  function scheduleCloudSave(next: RankState) {
    if (!isAdmin || !accessToken) return
    if (cloudTimer.current) clearTimeout(cloudTimer.current)
    cloudTimer.current = setTimeout(() => {
      const compact = toCompact(next)
      saveCloudProgress(accessToken, compact, slot)
        .then(() => setCloud(compact))
        .catch(() => {})
    }, CLOUD_SAVE_DELAY_MS)
  }

  useEffect(() => {
    if (!isAdmin) return
    fetch("/api/spotify/me")
      .then((r) => r.json())
      .then((d) => setSpotifyUser(d.loggedIn ? d.displayName : null))
      .catch(() => {})
  }, [isAdmin])

  function update(next: RankState) {
    setState(next)
    saveProgress(next, slot)
    scheduleCloudSave(next)
  }

  async function loadPlaylist() {
    if (!playlistInput.trim()) return
    // Starting fresh replaces the one saved ranking outright - never do that silently once there's
    // real progress in it (a stray click here is what wiped a ~60-song run).
    const hasProgress = (!!saved && (saved.ranked.length > 0 || saved.skippedCount > 0)) || (cloud?.processed ?? 0) > 0
    if (hasProgress && !confirmOverwrite) {
      setConfirmOverwrite(true)
      return
    }
    setConfirmOverwrite(false)
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/spotify/playlist?playlist=${encodeURIComponent(playlistInput)}`)
      const data = await res.json()
      if (!res.ok) {
        setError(data.error ?? "Noe gikk galt")
        return
      }
      const tracks: RankTrack[] = data.tracks
      const targetPlaylistId = targetInput.trim() ? (extractPlaylistId(targetInput) ?? undefined) : undefined
      update(init(playlistInput.trim(), tracks, targetPlaylistId))
      setScreen("playing")
    } catch {
      setError("Klarte ikke å hente spillelisten")
    } finally {
      setLoading(false)
    }
  }

  async function resume() {
    if (!saved) return
    // A ranking saved before duplicate editions were collapsed can have the same song in it twice - clean that up on the way in, against
    // the playlist as it is now when it can be fetched (offline it still removes plain repeats).
    let current: RankTrack[] | undefined
    try {
      const res = await fetch(`/api/spotify/playlist?playlist=${encodeURIComponent(saved.playlistId)}`)
      if (res.ok) current = ((await res.json()) as { tracks: RankTrack[] }).tracks
    } catch {
      // keep going without it
    }
    const cleaned = dedupe(saved, current)
    if (cleaned === saved) setState(saved)
    else update(cleaned)
    setScreen("playing")
  }

  async function resumeFromCloud() {
    if (!cloud) return
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/spotify/playlist?playlist=${encodeURIComponent(cloud.playlistId)}`)
      const data = await res.json()
      if (!res.ok) {
        setError(data.error ?? "Noe gikk galt")
        return
      }
      update(dedupe(fromCompact(cloud, data.tracks as RankTrack[]), data.tracks as RankTrack[]))
      setScreen("playing")
    } catch {
      setError("Klarte ikke å hente spillelisten")
    } finally {
      setLoading(false)
    }
  }

  function doSkip() {
    if (!state) return
    update(skip(state))
  }

  async function doKeep() {
    if (!state) return
    const track = currentCandidate(state)
    if (track && state.targetPlaylistId && !addedToTarget.current.has(track.id)) {
      setAddTrackError(null)
      try {
        const res = await fetch("/api/spotify/add-track", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ playlistId: state.targetPlaylistId, trackId: track.id }),
        })
        if (res.ok) addedToTarget.current.add(track.id)
        else {
          const data = await res.json().catch(() => ({}))
          setAddTrackError(data.error ?? "Klarte ikke å legge til låten i spillelisten")
        }
      } catch {
        setAddTrackError("Klarte ikke å legge til låten i spillelisten")
      }
    }
    update(keep(state))
  }

  function pick(candidateIsBetter: boolean) {
    if (!state) return
    update(answer(state, candidateIsBetter))
  }

  /** Throws away the whole chain of answers for a song - see undoChain. */
  function undo() {
    if (!state) return
    update(undoChain(state))
  }

  function restart() {
    clearProgress(slot)
    setSaved(null)
    setState(null)
    setScreen("input")
    setPlaylistInput("")
    setTargetInput("")
    setError(null)
  }

  async function logout() {
    await fetch("/api/spotify/logout", { method: "POST" })
    setSpotifyUser(null)
  }

  if (screen === "input") {
    return (
      <div className={styles.intro}>
        {isAdmin && (
          <button className={styles.authLink} type="button" onClick={() => setShowAdminPanel((v) => !v)}>
            Admin {showAdminPanel ? "▲" : "▼"}
          </button>
        )}
        {isAdmin && showAdminPanel && (
          <div className={styles.authRow}>
            {spotifyUser ? (
              <>
                <span className={styles.authStatus}>Logget inn som {spotifyUser}</span>
                <button className={styles.authLink} type="button" onClick={logout}>
                  Logg ut
                </button>
              </>
            ) : (
              <a className={styles.authLink} href="/api/spotify/login">
                Logg inn med Spotify
              </a>
            )}
          </div>
        )}

        {slot && <p className={styles.progress}>Egen rangering: {slot}</p>}

        <p>Lim inn lenken til en offentlig Spotify-spilleliste. For hver låt velger du hopp over eller behold - beholder du den, plasserer du den med det samme opp mot de du allerede har rangert.</p>
        {saved && (
          <button className={styles.resumeBtn} type="button" onClick={resume}>
            Fortsett forrige rangering ({saved.allTracks.length - saved.queue.length}/{saved.allTracks.length} vurdert, {saved.ranked.length} rangert)
          </button>
        )}
        {cloud && cloud.processed > 0 && (!saved || saved.allTracks.length - saved.queue.length !== cloud.processed) && (
          <button className={styles.resumeBtn} type="button" disabled={loading} onClick={resumeFromCloud}>
            Fortsett fra sky ({cloud.processed}/{cloud.order.split(",").length} vurdert, {cloud.rankedIds ? cloud.rankedIds.split(",").length : 0} rangert)
          </button>
        )}
        <input
          className={styles.input}
          placeholder="https://open.spotify.com/playlist/..."
          value={playlistInput}
          onChange={(e) => setPlaylistInput(e.target.value)}
        />
        {isAdmin && spotifyUser && (
          <input
            className={styles.input}
            placeholder="Valgfritt: lenke til en tom spilleliste for godkjente låter"
            value={targetInput}
            onChange={(e) => setTargetInput(e.target.value)}
          />
        )}
        {error && <p className={styles.error}>{error}</p>}
        <button className={styles.startBtn} type="button" disabled={loading || !playlistInput.trim()} onClick={loadPlaylist}>
          {loading ? "Henter..." : confirmOverwrite ? "Ja, overskriv lagret rangering" : "Start ny rangering"}
        </button>
        {confirmOverwrite && (
          <p className={styles.error}>
            Du har en påbegynt rangering ({saved?.ranked.length} rangert, {saved?.skippedCount} hoppet over). Å starte ny sletter den. Trykk igjen for å bekrefte, eller bruk «Fortsett» over.
          </p>
        )}
      </div>
    )
  }

  if (!state) return null

  if (state.queue.length === 0) {
    return (
      <>
        <p className={styles.progress}>
          {state.ranked.length} rangert · {state.skippedCount} hoppet over
        </p>
        <div className={styles.resultList}>
          {state.ranked.map((t, i) => (
            <div className={styles.resultRow} key={t.id}>
              <span className={styles.rank}>{i + 1}</span>
              {t.image && <img className={styles.resultImg} src={t.image} alt="" />}
              <div className={styles.resultText}>
                <div className={styles.resultName}>{t.name}</div>
                <div className={styles.resultArtist}>{t.artists}</div>
              </div>
            </div>
          ))}
        </div>
        {undoLabel(state) && (
          <button className={styles.undoBtn} type="button" onClick={undo}>
            ↶ Angre: {undoLabel(state)}
          </button>
        )}
        <button className={styles.restartBtn} type="button" onClick={restart}>
          Rangér en ny spilleliste
        </button>
      </>
    )
  }

  const processed = state.allTracks.length - state.queue.length
  const candidate = state.queue[0]
  const comparison = currentComparison(state)
  const mid = Math.floor((state.lo + state.hi) / 2)

  // The candidate card below is the same element (same key) whether we're still asking
  // skip/keep or already comparing it against ranked songs - keeping it mounted in place
  // stops its Spotify embed from reloading (and losing playback) on that transition. It only
  // actually remounts once `candidate` itself changes to a different track.
  return (
    <>
      <p className={styles.progress}>
        {state.pendingDecision
          ? `Låt ${processed + 1} av ${state.allTracks.length} · ${state.ranked.length} rangert · ${state.skippedCount} hoppet over`
          : `Låt ${processed + 1} av ${state.allTracks.length} · plasserer mellom rangering ${state.lo + 1} og ${state.hi}`}
      </p>
      <div className={styles.vsRow}>
        <TrackCard key={candidate.id} track={candidate} onBetter={state.pendingDecision ? undefined : () => pick(true)} />
        {!state.pendingDecision && comparison && (
          <>
            <div className={styles.vsDivider}>VS</div>
            <TrackCard key={comparison.opponent.id} track={comparison.opponent} onBetter={() => pick(false)} />
          </>
        )}
      </div>
      {state.pendingDecision && (
        <div className={styles.filterRow}>
          <button className={styles.skipBtn} type="button" onClick={doSkip}>
            Hopp over
          </button>
          <button className={styles.keepBtn} type="button" onClick={doKeep}>
            Behold
          </button>
        </div>
      )}
      {undoLabel(state) && (
        <button className={styles.undoBtn} type="button" onClick={undo}>
          ↶ Angre: {undoLabel(state)}
        </button>
      )}
      {addTrackError && <p className={styles.error}>{addTrackError}</p>}
      {state.ranked.length > 0 && (
        <>
          <button className={styles.keptToggle} type="button" onClick={() => setShowRanked((v) => !v)}>
            Vis rangering så langt ({state.ranked.length}) {showRanked ? "▲" : "▼"}
          </button>
          {showRanked && (
            <ul className={styles.keptList}>
              {state.ranked.map((t, i) => (
                <li key={t.id} className={!state.pendingDecision && i === mid ? styles.keptListActive : undefined}>
                  {i + 1}. {t.name}
                  {/* Only between songs - re-placing in the middle of another song's comparisons would pull the ranking out from under it. */}
                  {state.pendingDecision && state.ranked.length > 1 && (
                    <button className={styles.replaceBtn} type="button" title="Ta den ut og plasser den på nytt" onClick={() => update(replace(state, t.id))}>
                      Plasser på nytt
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </>
  )
}

function TrackCard({ track, onBetter }: { track: RankTrack; onBetter?: () => void }) {
  // Spotify's embed sometimes gets stuck and won't play - a new key gives it a fresh iframe, without reloading the page and resuming.
  const [embedLoads, setEmbedLoads] = useState(0)
  return (
    <div className={styles.trackCard}>
      <div className={styles.trackHeader}>
        {track.image && <img className={styles.trackImg} src={track.image} alt="" />}
        <div className={styles.trackText}>
          <div className={styles.trackName}>{track.name}</div>
          <div className={styles.trackArtist}>{track.artists}</div>
        </div>
      </div>
      <iframe
        key={embedLoads}
        className={styles.embed}
        src={`https://open.spotify.com/embed/track/${track.id}?utm_source=generator`}
        height="80"
        allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
        loading="lazy"
      />
      <button className={styles.reloadEmbedBtn} type="button" onClick={() => setEmbedLoads((n) => n + 1)}>
        Spilleren virker ikke? Last inn på nytt
      </button>
      {onBetter && (
        <button className={styles.betterBtn} type="button" onClick={onBetter}>
          Denne er best
        </button>
      )}
    </div>
  )
}
