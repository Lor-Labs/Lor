import { useId } from "react"

// The little guy's outline, centred on 0,0 and 200 wide (brand/mark.svg).
const BODY =
  "M100 0C100 15.1 99.7 34.8 99 45.4C98.4 56 97.4 58.4 96.1 63.6C94.8 68.8 93.2 72.8 91.2 76.6C89.2 80.4 86.9 83.6 84.1 86.4C81.3 89.3 78.2 91.7 74.5 93.7C70.8 95.8 66.9 97.5 61.9 98.8C56.8 100.2 54.5 101.1 44.2 101.8C33.9 102.5 14.7 102.8 0 102.8C-14.7 102.8 -33.9 102.5 -44.2 101.8C-54.5 101.1 -56.8 100.2 -61.9 98.8C-66.9 97.5 -70.8 95.8 -74.5 93.7C-78.2 91.7 -81.3 89.3 -84.1 86.4C-86.9 83.6 -89.2 80.4 -91.2 76.6C-93.2 72.8 -94.8 68.8 -96.1 63.6C-97.4 58.4 -98.4 56 -99 45.4C-99.7 34.8 -100 15.1 -100 0C-100 -15.1 -99.7 -34.8 -99 -45.4C-98.4 -56 -97.4 -58.4 -96.1 -63.6C-94.8 -68.8 -93.2 -72.8 -91.2 -76.6C-89.2 -80.4 -86.9 -83.6 -84.1 -86.4C-81.3 -89.3 -78.2 -91.7 -74.5 -93.7C-70.8 -95.8 -66.9 -97.5 -61.9 -98.8C-56.8 -100.2 -54.5 -101.1 -44.2 -101.8C-33.9 -102.5 -14.7 -102.8 0 -102.8C14.7 -102.8 33.9 -102.5 44.2 -101.8C54.5 -101.1 56.8 -100.2 61.9 -98.8C66.9 -97.5 70.8 -95.8 74.5 -93.7C78.2 -91.7 81.3 -89.3 84.1 -86.4C86.9 -83.6 89.2 -80.4 91.2 -76.6C93.2 -72.8 94.8 -68.8 96.1 -63.6C97.4 -58.4 98.4 -56 99 -45.4C99.7 -34.8 100 -15.1 100 0Z"

// Lor's mark: one of the little guys in the logo (brand/mark.svg).
export function LorMark({ className }: { className?: string }) {
  const gradientId = useId()
  return (
    <svg
      viewBox="-100 -102.8 200 205.6"
      aria-hidden="true"
      className={className}
    >
      <defs>
        <linearGradient id={gradientId} x1="0.1" y1="0" x2="0.9" y2="1">
          <stop offset="0" stopColor="#bea4ff" />
          <stop offset="1" stopColor="#6431ee" />
        </linearGradient>
      </defs>
      <path d={BODY} fill={`url(#${gradientId})`} />
      <rect
        x="-35"
        y="-55.3"
        width="29.2"
        height="61.1"
        rx="14.6"
        fill="#07060f"
      />
      <rect
        x="29"
        y="-53.1"
        width="26.1"
        height="56.6"
        rx="13.1"
        fill="#07060f"
      />
    </svg>
  )
}

// The three together, as in the app icon but with no tile (brand/huddle.svg):
// back to front, each in its own tone of Lor's violet.
const HUDDLE = [
  {
    transform: "translate(296 236) rotate(-16) scale(2.14)",
    slant: [0.1, 0.9],
    stops: ["#3a12bd", "#9f7ff8"],
    eyes: [
      { x: -44.4, y: -44.9, width: 30.8, height: 57.9, rx: 15.4 },
      { x: 15, y: -42.1, width: 28, height: 54.2, rx: 14 },
    ],
  },
  {
    transform: "translate(640 470) rotate(-10) scale(3)",
    slant: [0.1, 0.9],
    stops: ["#bea4ff", "#6431ee"],
    eyes: [
      { x: -37.3, y: -62.3, width: 30.7, height: 63.3, rx: 15.3 },
      { x: 27, y: -59.7, width: 27.3, height: 58, rx: 13.7 },
    ],
  },
  {
    transform: "translate(300 600) rotate(10) scale(1.88)",
    slant: [0.9, 0.1],
    stops: ["#f4ebff", "#bb97f5"],
    eyes: [
      { x: -35.1, y: -56.4, width: 29.8, height: 57.4, rx: 14.9 },
      { x: 20.7, y: -56.9, width: 33, height: 60.6, rx: 16.5 },
    ],
  },
]

export function LorHuddle({ className }: { className?: string }) {
  const id = useId()
  return (
    <svg viewBox="60 0 920 820" aria-hidden="true" className={className}>
      <defs>
        {HUDDLE.map((guy, index) => (
          <linearGradient
            key={guy.transform}
            id={`${id}-${index}`}
            x1={guy.slant[0]}
            y1="0"
            x2={guy.slant[1]}
            y2="1"
          >
            <stop offset="0" stopColor={guy.stops[0]} />
            <stop offset="1" stopColor={guy.stops[1]} />
          </linearGradient>
        ))}
      </defs>
      {HUDDLE.map((guy, index) => (
        <g key={guy.transform} transform={guy.transform}>
          <path d={BODY} fill={`url(#${id}-${index})`} />
          {guy.eyes.map((eye) => (
            <rect key={eye.x} {...eye} fill="#07060f" />
          ))}
        </g>
      ))}
    </svg>
  )
}
