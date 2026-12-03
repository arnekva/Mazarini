"use client"

import { MoreOrLessHub } from "@/components/MoreOrLessHub"
import { PageShell } from "@/components/PageShell"
import { useDiscord } from "@/providers/discordProvider"

export default function MoreOrLessPage() {
  const { accessToken } = useDiscord()
  return <PageShell title="More or Less">{accessToken ? <MoreOrLessHub accessToken={accessToken} /> : <p>Laster...</p>}</PageShell>
}
