import Image from "next/image"
import type { CSSProperties, ReactNode } from "react"

// A scene drawn at a fixed design size and scaled to fit its column. CSS
// only, so it renders on the server with no layout shift: container units
// with tan(atan2()) give the unitless ratio. Below `min` it stops
// shrinking and is cropped around its centre instead.
export function Stage({
  width,
  height,
  min = 0.5,
  className = "",
  children,
}: {
  width: number
  height: number
  min?: number
  className?: string
  children: ReactNode
}) {
  return (
    <div className="w-full [container-type:inline-size]">
      <div
        className={`relative overflow-hidden ${className}`}
        style={
          {
            "--s": `max(${min}, min(1, tan(atan2(100cqw, ${width}px))))`,
            height: `calc(${height}px * var(--s))`,
          } as CSSProperties
        }
      >
        <div
          className="absolute top-0 left-1/2 origin-top"
          style={{
            width,
            height,
            transform: "translateX(-50%) scale(var(--s))",
          }}
        >
          {children}
        </div>
      </div>
    </div>
  )
}

// The painting from the old hero (public/hero-landscape.jpg, 1672 × 941),
// cropped by size and offset in design pixels, under a dark wash so the
// windows on it read.
export function Painting({
  width,
  height,
  left,
  top,
  wash,
  priority = false,
}: {
  width: number
  height: number
  left: number
  top: number
  wash: string
  priority?: boolean
}) {
  return (
    <>
      <Image
        src="/hero-landscape.jpg"
        alt=""
        width={width}
        height={height}
        priority={priority}
        sizes={`${width}px`}
        className="pointer-events-none absolute max-w-none select-none"
        style={{ left, top, width, height }}
      />
      <div
        aria-hidden="true"
        className="absolute inset-0"
        style={{ backgroundImage: wash }}
      />
    </>
  )
}

// A painted stage: the scene's frame, its painting and a faint inner ring.
export function PaintedStage({
  width,
  height,
  min,
  painting,
  className = "",
  children,
}: {
  width: number
  height: number
  min?: number
  painting: Omit<Parameters<typeof Painting>[0], "priority"> & {
    priority?: boolean
  }
  className?: string
  children: ReactNode
}) {
  return (
    <div className={`relative isolate overflow-hidden ${className}`}>
      <Stage width={width} height={height} min={min} className="bg-[#0B1026]">
        <Painting {...painting} />
        {children}
      </Stage>
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 rounded-[inherit] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.1)]"
      />
    </div>
  )
}
