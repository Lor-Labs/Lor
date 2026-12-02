// A tap on the messages puts the keyboard away (mobile-message-scroller).
// A tap that asks for the keyboard (Reply, Edit, a mention) lands on the
// messages too: it holds the keyboard for a moment, so the same tap doesn't
// drop it before the composer takes focus.
let heldUntil = 0

export function holdKeyboard(ms = 600) {
  heldUntil = Date.now() + ms
}

export function isKeyboardHeld() {
  return Date.now() < heldUntil
}
