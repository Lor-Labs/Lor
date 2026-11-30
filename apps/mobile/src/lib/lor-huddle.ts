// The huddle of three from the logo (brand/huddle.svg), as react-native-svg
// draws it. Lor's mark (LorMark) and the animated splash share this art.

export const HUDDLE_VIEW_BOX = "60 0 920 820"
// Its height for a width of 1.
export const HUDDLE_ASPECT = 820 / 920
export const HUDDLE_EYE = "#07060f"
export const HUDDLE_BODY =
  "M100 0C100 15.1 99.7 34.8 99 45.4C98.4 56 97.4 58.4 96.1 63.6C94.8 68.8 93.2 72.8 91.2 76.6C89.2 80.4 86.9 83.6 84.1 86.4C81.3 89.3 78.2 91.7 74.5 93.7C70.8 95.8 66.9 97.5 61.9 98.8C56.8 100.2 54.5 101.1 44.2 101.8C33.9 102.5 14.7 102.8 0 102.8C-14.7 102.8 -33.9 102.5 -44.2 101.8C-54.5 101.1 -56.8 100.2 -61.9 98.8C-66.9 97.5 -70.8 95.8 -74.5 93.7C-78.2 91.7 -81.3 89.3 -84.1 86.4C-86.9 83.6 -89.2 80.4 -91.2 76.6C-93.2 72.8 -94.8 68.8 -96.1 63.6C-97.4 58.4 -98.4 56 -99 45.4C-99.7 34.8 -100 15.1 -100 0C-100 -15.1 -99.7 -34.8 -99 -45.4C-98.4 -56 -97.4 -58.4 -96.1 -63.6C-94.8 -68.8 -93.2 -72.8 -91.2 -76.6C-89.2 -80.4 -86.9 -83.6 -84.1 -86.4C-81.3 -89.3 -78.2 -91.7 -74.5 -93.7C-70.8 -95.8 -66.9 -97.5 -61.9 -98.8C-56.8 -100.2 -54.5 -101.1 -44.2 -101.8C-33.9 -102.5 -14.7 -102.8 0 -102.8C14.7 -102.8 33.9 -102.5 44.2 -101.8C54.5 -101.1 56.8 -100.2 61.9 -98.8C66.9 -97.5 70.8 -95.8 74.5 -93.7C78.2 -91.7 81.3 -89.3 84.1 -86.4C86.9 -83.6 89.2 -80.4 91.2 -76.6C93.2 -72.8 94.8 -68.8 96.1 -63.6C97.4 -58.4 98.4 -56 99 -45.4C99.7 -34.8 100 -15.1 100 0Z"

export type HuddleGuyArt = {
  id: "deep" | "mid" | "pale"
  transform: string
  // Gradient: its direction and two colours.
  from: [string, string]
  to: [string, string]
  colors: [string, string]
  eyes: { x: number; y: number; width: number; height: number; rx: number }[]
}

// Back to front, as the huddle is drawn.
export const HUDDLE_GUYS: HuddleGuyArt[] = [
  {
    id: "deep",
    transform: "translate(296 236) rotate(-16) scale(2.14)",
    from: ["0.1", "0"],
    to: ["0.9", "1"],
    colors: ["#3a12bd", "#9f7ff8"],
    eyes: [
      { x: -44.4, y: -44.9, width: 30.8, height: 57.9, rx: 15.4 },
      { x: 15, y: -42.1, width: 28, height: 54.2, rx: 14 },
    ],
  },
  {
    id: "mid",
    transform: "translate(640 470) rotate(-10) scale(3)",
    from: ["0.1", "0"],
    to: ["0.9", "1"],
    colors: ["#bea4ff", "#6431ee"],
    eyes: [
      { x: -37.3, y: -62.3, width: 30.7, height: 63.3, rx: 15.3 },
      { x: 27, y: -59.7, width: 27.3, height: 58, rx: 13.7 },
    ],
  },
  {
    id: "pale",
    transform: "translate(300 600) rotate(10) scale(1.88)",
    from: ["0.9", "0"],
    to: ["0.1", "1"],
    colors: ["#f4ebff", "#bb97f5"],
    eyes: [
      { x: -35.1, y: -56.4, width: 29.8, height: 57.4, rx: 14.9 },
      { x: 20.7, y: -56.9, width: 33, height: 60.6, rx: 16.5 },
    ],
  },
]
