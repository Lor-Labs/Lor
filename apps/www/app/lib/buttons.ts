// The site's two button styles (no height: each use sets its own).
const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-agent focus-visible:outline-offset-4"

export const PRIMARY_BUTTON = `group inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full bg-[#F2F0EC] pr-4 pl-5 font-medium text-[#0B0A09] text-[15px] tracking-[-0.01em] shadow-[inset_0_1px_0_rgba(255,255,255,0.5),0_1px_2px_rgba(0,0,0,0.4)] transition-[background-color,scale] duration-200 ease-out hover:bg-white active:scale-[0.97] disabled:pointer-events-none disabled:opacity-60 ${FOCUS}`

export const SECONDARY_BUTTON = `inline-flex shrink-0 items-center justify-center rounded-full border border-[#2E2C29] px-5 font-medium text-[#E4E1DB] text-[15px] tracking-[-0.01em] transition-colors duration-200 hover:border-[#45423E] hover:bg-white/[0.04] hover:text-[#F8F6F2] ${FOCUS}`

export const BUTTON_ARROW =
  "transition-transform duration-200 ease-out group-hover:translate-x-0.5"
