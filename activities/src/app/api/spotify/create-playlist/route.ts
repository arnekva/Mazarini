import { NextRequest, NextResponse } from "next/server"
import { getUserAuth } from "@/lib/spotifyUserAuth"

// Creates a private playlist on the logged-in user's account and fills it with the given tracks, in order.
export async function POST(req: NextRequest) {
  const auth = await getUserAuth(req)
  if (!auth) return NextResponse.json({ error: "Ikke logget inn" }, { status: 401 })

  const { name, description, trackIds } = (await req.json()) as { name?: string; description?: string; trackIds?: string[] }
  if (!name || !Array.isArray(trackIds) || trackIds.length === 0) {
    return NextResponse.json({ error: "Mangler name eller trackIds" }, { status: 400 })
  }

  const headers = { Authorization: `Bearer ${auth.accessToken}`, "Content-Type": "application/json" }

  const createRes = await fetch("https://api.spotify.com/v1/me/playlists", {
    method: "POST",
    headers,
    body: JSON.stringify({ name, description: description ?? "", public: false }),
  })
  if (!createRes.ok) {
    return NextResponse.json({ error: `Klarte ikke å lage spillelisten (${createRes.status}): ${await createRes.text()}` }, { status: 502 })
  }
  const playlist = (await createRes.json()) as { id: string; external_urls?: { spotify?: string } }

  // Spotify accepts at most 100 tracks per request; batches append in order.
  for (let i = 0; i < trackIds.length; i += 100) {
    const body = JSON.stringify({ uris: trackIds.slice(i, i + 100).map((id) => `spotify:track:${id}`) })
    let addRes = await fetch(`https://api.spotify.com/v1/playlists/${playlist.id}/items`, { method: "POST", headers, body })
    if (addRes.status === 404) {
      addRes = await fetch(`https://api.spotify.com/v1/playlists/${playlist.id}/tracks`, { method: "POST", headers, body })
    }
    if (!addRes.ok) {
      return NextResponse.json(
        { error: `Spillelisten ble laget, men klarte ikke å legge til låter (${addRes.status}): ${await addRes.text()}`, playlistId: playlist.id },
        { status: 502 },
      )
    }
  }

  const res = NextResponse.json({ ok: true, playlistId: playlist.id, url: playlist.external_urls?.spotify, added: trackIds.length })
  auth.applyCookies(res)
  return res
}
