// Writes every logo and app icon file from the masters in brand/ (LOR-179),
// so the art is edited in one place: `pnpm brand:icons`.
//
//   brand/icon.svg        the app icon: three of them on black, full bleed
//   brand/icon-small.svg  larger heads for 48 px and under; not used for now:
//                         its heads sit too close, so every size takes icon.svg
//   brand/icon-mono.svg   one colour, for themed and tinted icons
//   brand/mark.svg        one of them: Lor as one agent, wherever the apps
//                         show who is talking or being talked to
//   brand/huddle.svg      the three with no tile: decoration that stands for
//                         Lor the product (Lor credits, a brand icon, a
//                         watermark), and sign-in and splash screens
//
// Not read here: brand/icon-white.svg and brand/huddle-white.svg, the same art
// for white backgrounds (print and marketing).
//
// Not written here: the macOS Liquid Glass icon. Its source is
// apps/desktop/src-tauri/icons/AppIcon.icon (the layer is copied from the
// masters below), compiled on a Mac with `pnpm --filter desktop icon:mac`.

import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
// sharp is @repo/lor's dependency (it draws the Discord avatars).
const sharp = createRequire(join(root, "packages/lor/package.json"))("sharp")

const master = (name) => readFileSync(join(root, "brand", name), "utf8")
const icon = master("icon.svg")
const mono = master("icon-mono.svg")
const mark = master("mark.svg")
const huddle = master("huddle.svg")

// The corner radius the web and desktop tiles have always had.
const TILE = `<clipPath id="tile"><rect width="1024" height="1024" rx="228"/></clipPath>`
const tile = (svg) =>
  svg
    .replace("</defs>", `  ${TILE}\n</defs>`)
    .replace('<g id="art">', '<g id="art" clip-path="url(#tile)">')
const noGround = (svg) => svg.replace(/\s*<rect id="ground"[^>]*\/>/, "")
// The colour behind the three, where a platform takes it apart from the art.
const GROUND = icon.match(/<rect id="ground"[^>]*fill="(#[0-9a-f]{6})"/)?.[1]
if (!GROUND) throw new Error("brand/icon.svg has no ground colour")
// Android's adaptive icon shows the middle two thirds of its layers, so the
// scene sits there and the bodies run on past it.
const padded = (svg) =>
  svg.replace('viewBox="0 0 1024 1024"', 'viewBox="-256 -256 1536 1536"')

const CLEAR = { r: 0, g: 0, b: 0, alpha: 0 }

// Drawn large once, then scaled down: small sizes come out cleaner than
// drawing the vector at 16 px.
const drawn = new Map()
async function large(svg) {
  let buffer = drawn.get(svg)
  if (!buffer) {
    buffer = await sharp(Buffer.from(svg), { density: 144 }).png().toBuffer()
    drawn.set(svg, buffer)
  }
  return buffer
}

async function png(svg, width, height = width) {
  return sharp(await large(svg))
    .resize(width, height, { fit: "contain", background: CLEAR })
    .png()
    .toBuffer()
}

function write(path, data) {
  const file = join(root, path)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, data)
}

// An .ico holding PNGs.
function ico(images) {
  const header = Buffer.alloc(6)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(images.length, 4)
  let offset = 6 + 16 * images.length
  const entries = images.map(({ size, data }) => {
    const entry = Buffer.alloc(16)
    entry.writeUInt8(size >= 256 ? 0 : size, 0)
    entry.writeUInt8(size >= 256 ? 0 : size, 1)
    entry.writeUInt16LE(1, 4)
    entry.writeUInt16LE(32, 6)
    entry.writeUInt32LE(data.length, 8)
    entry.writeUInt32LE(offset, 12)
    offset += data.length
    return entry
  })
  return Buffer.concat([header, ...entries, ...images.map(({ data }) => data)])
}

const tileAt = (size) => png(tile(icon), size)
const icoOf = async (sizes) =>
  ico(
    await Promise.all(
      sizes.map(async (size) => ({ size, data: await tileAt(size) }))
    )
  )

// Web app and marketing site.
write("apps/web/public/favicon.svg", tile(icon))
write("apps/web/public/favicon.ico", await icoOf([16, 32, 48]))
write("apps/web/public/lor-icon.png", await tileAt(1024))
write("apps/web/public/lor-mark.svg", mark)
write("apps/web/public/lor-mark.png", await png(mark, 1024))
write("apps/web/public/lor-huddle.svg", huddle)
write("apps/www/public/lor-icon.svg", tile(icon))
write("apps/www/public/lor-icon.png", await tileAt(1024))

// Mobile (Expo): iOS masks the icon itself, so these are full bleed.
const images = "apps/mobile/assets/images"
const fullBleed = await sharp(await png(icon, 1024))
  .flatten({ background: GROUND })
  .png()
  .toBuffer()
write(`${images}/icon.png`, fullBleed)
write(`${images}/icon-light.png`, fullBleed)
// iOS draws its own dark background behind this one, and tints the grey one.
write(`${images}/icon-dark.png`, await png(noGround(icon), 1024))
write(
  `${images}/icon-tinted.png`,
  await sharp(await png(noGround(icon), 1024))
    .grayscale()
    .linear(1.25, 24)
    .png()
    .toBuffer()
)
write(
  `${images}/android-icon-foreground.png`,
  await png(padded(noGround(icon)), 512)
)
write(
  `${images}/android-icon-background.png`,
  await sharp({
    create: { width: 512, height: 512, channels: 3, background: GROUND },
  })
    .png()
    .toBuffer()
)
write(`${images}/android-icon-monochrome.png`, await png(padded(mono), 432))
write(`${images}/favicon.png`, await tileAt(48))
// 92 x 82 pt at 6x: the size app.json and the splash overlay show it at.
write(`${images}/splash-icon.png`, await png(huddle, 552, 492))

// Desktop (Tauri): its CLI writes the whole icons folder from one PNG.
const icons = "apps/desktop/src-tauri/icons"
const source = join(tmpdir(), "lor-icon-1024.png")
writeFileSync(source, await tileAt(1024))
execFileSync(
  "pnpm",
  [
    "--filter",
    "desktop",
    "exec",
    "tauri",
    "icon",
    source,
    "--ios-color",
    GROUND,
  ],
  { cwd: root, stdio: "inherit" }
)
// Then the small ones again, drawn from the vector, not scaled by the CLI.
for (const [name, size] of [
  ["32x32.png", 32],
  ["Square30x30Logo.png", 30],
  ["Square44x44Logo.png", 44],
]) {
  write(`${icons}/${name}`, await tileAt(size))
}
write(`${icons}/icon.ico`, await icoOf([16, 24, 32, 48, 64, 256]))
// macOS draws an .icns as it is, with no mask: the tile sits on Apple's
// grid (824 of 1024, clear margin) or it shows larger than every other Dock
// icon. `tauri dev` and macOS before 26 use this file; a bundle on 26 uses
// the Liquid Glass icon instead.
const macSource = join(tmpdir(), "lor-icon-mac-1024.png")
const macIcons = join(tmpdir(), "lor-icon-mac")
writeFileSync(
  macSource,
  await sharp(await tileAt(824))
    .extend({ top: 100, bottom: 100, left: 100, right: 100, background: CLEAR })
    .png()
    .toBuffer()
)
execFileSync(
  "pnpm",
  ["--filter", "desktop", "exec", "tauri", "icon", macSource, "-o", macIcons],
  { cwd: root, stdio: "ignore" }
)
write(`${icons}/icon.icns`, readFileSync(join(macIcons, "icon.icns")))
// The Liquid Glass source: the three as its one layer, as
// plain paths in case Icon Composer's SVG import does not follow <use>.
const body = icon.match(/<path id="body" d="([^"]+)"\/>/)?.[1]
write(
  `${icons}/AppIcon.icon/Assets/lor-three.svg`,
  noGround(icon)
    .replace(/\s*<path id="body"[^>]*\/>/, "")
    .replace(
      /<use href="#body" fill="([^"]+)"\/>/g,
      `<path d="${body}" fill="$1"/>`
    )
)
