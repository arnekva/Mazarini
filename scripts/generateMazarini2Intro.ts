/**
 * Builds the Mazarini Loot 2.0 reveal assets:
 *   res/loot/mazarini2/gifs/intro.webp      - every motive for 0.1s each, then a radial reveal that opens to transparent
 *   res/loot/mazarini2/reveal/background.png - the neutral card the item is drawn on (shows through the reveal)
 *
 *   npx ts-node scripts/generateMazarini2Intro.ts
 *
 * sharp 0.33 can't write an animation from separate frames, so each frame is encoded as a still WebP by sharp
 * and the frames are put together in an animated WebP container here.
 */
import fs from 'fs'
import path from 'path'
import sharp from 'sharp'

const ROOT = 'res/loot/mazarini2'
const WIDTH = 480
const HEIGHT = 360
const CYCLE_MS = 100
const REVEAL_FRAMES = 10
const REVEAL_MS = 45
const EMOJI_SIZE = 190
const FONT = { path: 'res/fonts/Marcellus-Regular.ttf', family: 'Marcellus' }

const centre = { x: WIDTH / 2, y: HEIGHT / 2 + 15 }

async function main() {
    const motives = fs
        .readdirSync(path.join(ROOT, 'motives'))
        .filter((f) => /_n\.(png|webp)$/.test(f))
        .sort()
    // same order every run, but mixed so the cycle doesn't go through the rarities in order
    const order = seededShuffle(motives, 2026)

    const base = await buildBase()
    const frames: { image: Buffer; duration: number }[] = []
    let last = base
    for (const file of order) {
        last = await withEmoji(base, fs.readFileSync(path.join(ROOT, 'motives', file)))
        frames.push({ image: last, duration: CYCLE_MS })
    }

    const maxRadius = Math.hypot(WIDTH / 2, HEIGHT / 2) + 40
    for (let i = 1; i <= REVEAL_FRAMES; i++) {
        const t = i / REVEAL_FRAMES
        const radius = maxRadius * t * t // eases in: starts as a pinhole, rushes out to the corners
        frames.push({ image: await cutHole(last, radius), duration: REVEAL_MS })
    }
    // ends fully transparent - LootRevealGenerator relies on it to leave the card showing
    frames.push({ image: await sharp({ create: { width: WIDTH, height: HEIGHT, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } }).png().toBuffer(), duration: 100 })

    fs.mkdirSync(path.join(ROOT, 'gifs'), { recursive: true })
    fs.mkdirSync(path.join(ROOT, 'reveal'), { recursive: true })
    fs.writeFileSync(path.join(ROOT, 'gifs', 'intro.webp'), await encodeAnimatedWebp(frames))
    fs.writeFileSync(path.join(ROOT, 'reveal', 'background.png'), await buildCardBackground())
    console.log(`intro.webp: ${frames.length} frames, ${frames.reduce((sum, f) => sum + f.duration, 0)} ms`)
}

/** Dark neutral backdrop with the series name - what the emojis cycle on */
async function buildBase(): Promise<Buffer> {
    const bg = Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}">
            <defs><radialGradient id="g" cx="50%" cy="55%" r="70%">
                <stop offset="0" stop-color="#3a3e46"/>
                <stop offset=".55" stop-color="#1c1e23"/>
                <stop offset="1" stop-color="#08090b"/>
            </radialGradient></defs>
            <rect width="100%" height="100%" fill="url(#g)"/>
            <circle cx="${centre.x}" cy="${centre.y}" r="${EMOJI_SIZE * 0.62}" fill="none" stroke="#ffffff" stroke-opacity=".12" stroke-width="2"/>
        </svg>`
    )
    const title = await renderText('MAZARINI LOOT 2.0', 34, '#e9e9ec')
    const titleInfo = await sharp(title).metadata()
    return sharp(bg)
        .composite([{ input: title, top: 14, left: Math.round((WIDTH - titleInfo.width) / 2) }])
        .png()
        .toBuffer()
}

async function withEmoji(base: Buffer, motive: Buffer): Promise<Buffer> {
    const emoji = await sharp(motive)
        .resize({ width: EMOJI_SIZE, height: EMOJI_SIZE, fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .png()
        .toBuffer()
    const pad = 20
    const shadow = await sharp(emoji)
        .extend({ top: pad, bottom: pad, left: pad, right: pad, background: { r: 0, g: 0, b: 0, alpha: 0 } })
        .modulate({ brightness: 0 })
        .blur(8)
        .png()
        .toBuffer()
    const left = Math.round(centre.x - EMOJI_SIZE / 2)
    const top = Math.round(centre.y - EMOJI_SIZE / 2)
    return sharp(base)
        .composite([
            { input: shadow, left: left - pad + 4, top: top - pad + 8 },
            { input: emoji, left, top },
        ])
        .png()
        .toBuffer()
}

/** The frame with a soft-edged transparent circle in the middle, rimmed with light */
async function cutHole(frame: Buffer, radius: number): Promise<Buffer> {
    const feather = 28
    const inner = Math.max(0, radius - feather)
    const hole = Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}">
            <defs><radialGradient id="h" gradientUnits="userSpaceOnUse" cx="${centre.x}" cy="${centre.y}" r="${Math.max(radius, 1)}">
                <stop offset="${inner / Math.max(radius, 1)}" stop-color="#000" stop-opacity="1"/>
                <stop offset="1" stop-color="#000" stop-opacity="0"/>
            </radialGradient></defs>
            <rect width="100%" height="100%" fill="url(#h)"/>
        </svg>`
    )
    const rim = Buffer.from(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}">
            <circle cx="${centre.x}" cy="${centre.y}" r="${radius}" fill="none" stroke="#ffffff" stroke-opacity=".55" stroke-width="5"/>
            <circle cx="${centre.x}" cy="${centre.y}" r="${radius}" fill="none" stroke="#ffffff" stroke-opacity=".9" stroke-width="1.5"/>
        </svg>`
    )
    const cut = await sharp(frame)
        .ensureAlpha()
        .composite([{ input: hole, blend: 'dest-out' }])
        .png()
        .toBuffer()
    return sharp(cut)
        .composite([{ input: rim, blend: 'over' }])
        .png()
        .toBuffer()
}

/** The card the item sits on: plain and neutral, a little lighter than the intro so the reveal reads as opening up */
async function buildCardBackground(): Promise<Buffer> {
    return sharp(
        Buffer.from(
            `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}">
                <defs><radialGradient id="g" cx="50%" cy="45%" r="75%">
                    <stop offset="0" stop-color="#4a4f58"/>
                    <stop offset=".6" stop-color="#25282e"/>
                    <stop offset="1" stop-color="#0e0f12"/>
                </radialGradient></defs>
                <rect width="100%" height="100%" fill="url(#g)"/>
            </svg>`
        )
    )
        .png()
        .toBuffer()
}

async function renderText(text: string, fontSize: number, color: string): Promise<Buffer> {
    return sharp({
        text: {
            text: `<span foreground="${color}" letter_spacing="${fontSize * 150}">${text}</span>`,
            font: `${FONT.family} ${fontSize}`,
            fontfile: path.resolve(FONT.path),
            rgba: true,
            dpi: 72,
        },
    })
        .png()
        .toBuffer()
}

function seededShuffle<T>(list: T[], seed: number): T[] {
    const result = [...list]
    let state = seed
    const random = () => ((state = (state * 1103515245 + 12345) % 2147483648) / 2147483648)
    for (let i = result.length - 1; i > 0; i--) {
        const j = Math.floor(random() * (i + 1))
        ;[result[i], result[j]] = [result[j], result[i]]
    }
    return result
}

/** RIFF/WEBP with VP8X + ANIM + one ANMF per frame. Frames replace the canvas (no blending) so transparency stays transparent */
async function encodeAnimatedWebp(frames: { image: Buffer; duration: number }[]): Promise<Buffer> {
    const chunk = (fourCC: string, data: Buffer) => {
        const header = Buffer.alloc(8)
        header.write(fourCC, 0, 'ascii')
        header.writeUInt32LE(data.length, 4)
        return Buffer.concat([header, data, data.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)])
    }
    const uint24 = (value: number) => {
        const b = Buffer.alloc(3)
        b.writeUIntLE(value, 0, 3)
        return b
    }

    const anmfs: Buffer[] = []
    for (const frame of frames) {
        const still = await sharp(frame.image).webp({ quality: 85, alphaQuality: 100 }).toBuffer()
        // the frame's own image chunks (ALPH + VP8, or VP8L), without the RIFF header and any VP8X
        const parts: Buffer[] = []
        for (let offset = 12; offset < still.length; ) {
            const fourCC = still.toString('ascii', offset, offset + 4)
            const size = still.readUInt32LE(offset + 4)
            const end = offset + 8 + size + (size % 2)
            if (['ALPH', 'VP8 ', 'VP8L'].includes(fourCC)) parts.push(still.subarray(offset, end))
            offset = end
        }
        const header = Buffer.concat([uint24(0), uint24(0), uint24(WIDTH - 1), uint24(HEIGHT - 1), uint24(frame.duration), Buffer.from([0b10])])
        anmfs.push(chunk('ANMF', Buffer.concat([header, ...parts])))
    }

    const vp8x = Buffer.concat([Buffer.from([0x10 | 0x02, 0, 0, 0]), uint24(WIDTH - 1), uint24(HEIGHT - 1)]) // alpha + animation
    const anim = Buffer.alloc(6) // transparent background, loop count 1 (plays once)
    anim.writeUInt16LE(1, 4)
    const body = Buffer.concat([Buffer.from('WEBP', 'ascii'), chunk('VP8X', vp8x), chunk('ANIM', anim), ...anmfs])
    const riff = Buffer.alloc(8)
    riff.write('RIFF', 0, 'ascii')
    riff.writeUInt32LE(body.length, 4)
    return Buffer.concat([riff, body])
}

main().catch((e) => {
    console.error(e)
    process.exit(1)
})
