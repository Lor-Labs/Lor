import Svg, {
  Defs,
  G,
  LinearGradient,
  Path,
  Rect,
  Stop,
} from "react-native-svg"
import {
  HUDDLE_ASPECT,
  HUDDLE_BODY,
  HUDDLE_EYE,
  HUDDLE_GUYS,
  HUDDLE_VIEW_BOX,
} from "@/lib/lor-huddle"

// The huddle of three from the logo (brand/huddle.svg), for decoration that
// stands for Lor the product: a watermark, a row's brand icon. Wherever the
// app shows one agent talking or being talked to, it stays the single guy,
// LorMark (Jacob, 11-30). `size` is its width.
export function LorHuddle({ size }: { size: number }) {
  return (
    <Svg height={size * HUDDLE_ASPECT} viewBox={HUDDLE_VIEW_BOX} width={size}>
      <Defs>
        {HUDDLE_GUYS.map((guy) => (
          <LinearGradient
            id={`huddle-${guy.id}`}
            key={guy.id}
            x1={guy.from[0]}
            x2={guy.to[0]}
            y1={guy.from[1]}
            y2={guy.to[1]}
          >
            <Stop offset="0" stopColor={guy.colors[0]} />
            <Stop offset="1" stopColor={guy.colors[1]} />
          </LinearGradient>
        ))}
      </Defs>
      {HUDDLE_GUYS.map((guy) => (
        <G key={guy.id} transform={guy.transform}>
          <Path d={HUDDLE_BODY} fill={`url(#huddle-${guy.id})`} />
          {guy.eyes.map((eye) => (
            <Rect fill={HUDDLE_EYE} key={eye.x} {...eye} />
          ))}
        </G>
      ))}
    </Svg>
  )
}
