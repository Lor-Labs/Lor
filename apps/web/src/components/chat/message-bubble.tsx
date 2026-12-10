import {
  ArrowDown01Icon,
  ArrowUp01Icon,
  Pin02Icon,
} from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { LOR_USER_ID } from "@repo/db/constants"
import { cn } from "@repo/ui/lib/utils"
import { getAvatarColorStyle } from "@repo/utils/avatar-colors"
import { faceColor } from "@repo/utils/faces"
import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import { useMessageAgent } from "@/components/agent/channel-agent"
import { BUBBLE_FOLD_OPEN } from "@/components/chat/message-scroller-controls"
import type { Message } from "@/lib/api-types"

// A chat message as a bubble (the chat thread's layout; sessions stay
// documents). Others sit on the left behind a 28px face lane, yours on the
// right a step stronger. A sender's messages inside five minutes are one
// group: the name once above it, the face beside its last surface, 2px
// between its bubbles and a tighter corner where two of them meet. Talk goes
// in the bubble; cards (files, previews, approvals) hang under it.

// The widest a bubble gets: about 62 characters a line at 15px.
const BUBBLE_MAX = "max-w-[520px]"
// The face lane and the gap to the bubble.
const LANE = "pl-[38px]"

// The surface of a card hung under a bubble (a session, a preview, an ask):
// the bubble's radius, tight at the corners where it meets the rest of its
// sender's group. BubbleRow sets the corner variables; anywhere else every
// corner is round.
export const BUBBLE_CARD =
  "rounded-tl-[var(--card-tl,18px)] rounded-tr-[var(--card-tr,18px)] rounded-br-[var(--card-br,18px)] rounded-bl-[var(--card-bl,18px)] border border-border/70 bg-card mt-1 in-data-[slot=bubble-cards]:mt-0.5"

export function BubbleRow({
  messageId,
  own,
  first,
  last,
  name,
  avatar,
  time,
  pinned,
  work,
  bubble,
  edit,
  cards,
  meta,
  actions,
  actionsOpen,
  tone,
}: {
  messageId: string
  own: boolean
  // First and last of the sender's group.
  first: boolean
  last: boolean
  // Others only: said once, above the group.
  name?: ReactNode
  avatar?: ReactNode
  time: string
  pinned?: boolean
  // An agent's post: the fold of what it did first, above the bubble.
  work?: ReactNode
  // What was said. Absent for a message that is only cards.
  bubble?: ReactNode
  // The edit box, in the bubble's place.
  edit?: ReactNode
  // Surfaces under the bubble.
  cards?: ReactNode
  // Reactions, the thread chip, an ask's pill.
  meta?: ReactNode
  actions?: ReactNode
  // A menu of the action bar is open: it stays while the pointer is away.
  actionsOpen?: boolean
  tone?: "reply-target" | "broadcast"
}) {
  const lead = Boolean(bubble || edit)
  // Which corners of a card under it are tight (BUBBLE_CARD): the top one
  // on the sender's side under a bubble or an earlier message of the group,
  // the bottom one above a later message.
  const cardCorners = {
    [own ? "--card-tr" : "--card-tl"]: lead || !first ? "6px" : undefined,
    [own ? "--card-br" : "--card-bl"]: last ? undefined : "6px",
  } as CSSProperties
  // The open side of the first surface: the action bar and the minute sit
  // there on hover, absolutely placed so nothing moves. With no room beside
  // a wide bubble they ride its top corner instead.
  const controls = (
    <div className="@container relative min-w-0 flex-1 self-stretch">
      <div
        className={cn(
          "pointer-events-none absolute top-1 z-20 flex items-center gap-2 opacity-0 transition-opacity duration-100 ease-out",
          // Keyboard focus shows them too; a mouse press leaves no bar behind.
          "group-hover/msg:pointer-events-auto group-hover/msg:opacity-100 has-[:focus-visible]:pointer-events-auto has-[:focus-visible]:opacity-100",
          "@max-[200px]:top-0 @max-[200px]:-translate-y-1/2",
          own
            ? "right-2 @max-[200px]:right-auto @max-[200px]:left-0 flex-row-reverse"
            : "left-2 @max-[200px]:right-0 @max-[200px]:left-auto",
          actionsOpen && "pointer-events-auto opacity-100"
        )}
      >
        {actions}
        <span className="select-none whitespace-nowrap text-[11px] text-muted-foreground tabular-nums">
          {time}
        </span>
      </div>
    </div>
  )
  return (
    <div
      data-message-id={messageId}
      className={cn(
        "group/msg relative rounded-xl px-4",
        first ? "mt-4" : "mt-0.5"
      )}
    >
      {first && name && (
        <div className="flex items-baseline gap-1.5 pb-1 pl-[51px] text-[12.5px] text-muted-foreground leading-4">
          {name}
        </div>
      )}
      {pinned && (
        <div
          className={cn(
            "flex items-center gap-1 pb-0.5 text-[11px] text-muted-foreground leading-4",
            own ? "justify-end pr-[13px]" : "pl-[51px]"
          )}
        >
          <HugeiconsIcon icon={Pin02Icon} size={11} />
          <span>Pinned</span>
        </div>
      )}
      <div
        className={cn(
          "group/stack relative flex flex-col",
          own ? "items-end" : cn("items-start", LANE)
        )}
      >
        {!own && last && avatar && (
          <div className="absolute bottom-0 left-0 flex size-7 items-center justify-center">
            {avatar}
          </div>
        )}
        {work && (
          <div className={cn("w-full min-w-0 px-[13px]", BUBBLE_MAX)}>
            {work}
          </div>
        )}
        {lead && (
          <div className={cn("flex w-full min-w-0", own && "flex-row-reverse")}>
            {edit ? (
              <div className={cn("w-full min-w-0", BUBBLE_MAX)}>{edit}</div>
            ) : (
              <div
                className={cn(
                  "min-w-0 px-[13px] py-2 text-[15px] text-foreground leading-[22px]",
                  // The markdown inside sets its own size and line height.
                  "[--chat-leading:22px] [&_.message-markdown]:text-[15px] [&_.message-markdown_.prose]:text-[15px]",
                  BUBBLE_MAX,
                  own
                    ? "bg-bubble-own [--bubble-surface:var(--bubble-own)]"
                    : "bg-bubble [--bubble-surface:var(--bubble)]",
                  "rounded-[18px]",
                  // Tighter where it meets the same sender's next bubble, or
                  // a card that did render under it.
                  own
                    ? [
                        !first && "rounded-tr-[6px]",
                        !last && "rounded-br-[6px]",
                        "group-has-[[data-slot=bubble-cards]:not(:empty)]/stack:rounded-br-[6px]",
                      ]
                    : [
                        !first && "rounded-tl-[6px]",
                        !last && "rounded-bl-[6px]",
                        "group-has-[[data-slot=bubble-cards]:not(:empty)]/stack:rounded-bl-[6px]",
                      ],
                  tone === "reply-target" && "ring-2 ring-primary/45",
                  tone === "broadcast" && "ring-1 ring-gold/55 ring-inset"
                )}
              >
                {bubble}
              </div>
            )}
            {controls}
          </div>
        )}
        {cards && (
          <div className={cn("flex w-full min-w-0", own && "flex-row-reverse")}>
            <div
              data-slot="bubble-cards"
              style={cardCorners}
              className={cn(
                "flex w-full min-w-0 flex-col",
                // A card under another card meets it too.
                own
                  ? "[&>*+*]:[--card-tr:6px] [&>*:not(:last-child)]:[--card-br:6px]"
                  : "[&>*+*]:[--card-tl:6px] [&>*:not(:last-child)]:[--card-bl:6px]",
                BUBBLE_MAX,
                own ? "items-end" : "items-start"
              )}
            >
              {cards}
            </div>
            {!lead && controls}
          </div>
        )}
      </div>
      {meta && (
        <div
          className={cn(
            "flex flex-col",
            own ? "items-end" : cn("items-start", LANE)
          )}
        >
          {meta}
        </div>
      )}
    </div>
  )
}

// A card's answers, as pills: the one that goes on, and the quieter one.
const CARD_ACTION_BASE =
  "flex h-8 shrink-0 cursor-pointer items-center rounded-full px-3.5 font-medium text-[13px] outline-none transition-[background-color,scale] duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ring/50 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50"
export const CARD_ACTION = `${CARD_ACTION_BASE} bg-foreground text-background hover:bg-foreground/90`
export const CARD_ACTION_QUIET = `${CARD_ACTION_BASE} border border-border text-foreground hover:bg-foreground/[0.06]`

// A bubble's text line, and where a long one folds: past twelve lines it
// shows its first eight behind "Show more". Twelve and eight, so opening
// always brings at least four lines.
const LINE_PX = 22
const FOLD_PAST_LINES = 12
const FOLDED_LINES = 8
const FOLDED_PX = FOLDED_LINES * LINE_PX

// One observer for every bubble in the thread.
const foldSizes = new Map<Element, (height: number) => void>()
let foldObserver: ResizeObserver | undefined

function watchHeight(element: Element, onHeight: (height: number) => void) {
  foldObserver ??= new ResizeObserver((entries) => {
    for (const entry of entries) {
      foldSizes.get(entry.target)?.(entry.contentRect.height)
    }
  })
  foldSizes.set(element, onHeight)
  foldObserver.observe(element)
  return () => {
    foldSizes.delete(element)
    foldObserver?.unobserve(element)
  }
}

// What a bubble says, folded when it runs long (the "Show more" fold).
// Agents are told to keep chat messages to a line or two; this is the
// backstop, and it holds for people's messages too. The quote above it and
// the cards under the bubble never fold.
export function BubbleFold({
  children,
  disabled = false,
}: {
  children: ReactNode
  // Still being written: its height isn't settled.
  disabled?: boolean
}) {
  const clip = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  // Whole lines the content runs to, as far as folding cares.
  const [lines, setLines] = useState(0)
  const [open, setOpen] = useState(false)
  // Just opened: the lines that were hidden fade in.
  const [revealing, setRevealing] = useState(false)

  // Measured before the first paint, so a long message arrives folded.
  useLayoutEffect(() => {
    const element = content.current
    if (!element) return
    const measure = (height: number) => setLines(Math.round(height / LINE_PX))
    measure(element.offsetHeight)
    return watchHeight(element, measure)
  }, [])

  useEffect(() => {
    const element = clip.current
    if (!element) return
    const onOpen = () => setOpen(true)
    element.addEventListener(BUBBLE_FOLD_OPEN, onOpen)
    return () => element.removeEventListener(BUBBLE_FOLD_OPEN, onOpen)
  }, [])

  const folds = !disabled && lines > FOLD_PAST_LINES
  const folded = folds && !open
  return (
    <>
      <div
        ref={clip}
        data-bubble-fold={folds ? (open ? "open" : "closed") : undefined}
        className={cn(
          "relative",
          // The last line it shows fades out.
          folded &&
            "overflow-hidden [mask-image:linear-gradient(to_bottom,black_calc(100%-30px),transparent)]"
        )}
        style={folded ? { maxHeight: FOLDED_PX } : undefined}
      >
        <div ref={content}>{children}</div>
        {revealing && (
          <div
            aria-hidden
            onAnimationEnd={() => setRevealing(false)}
            className="fade-out-0 pointer-events-none absolute inset-x-0 bottom-0 animate-out bg-[var(--bubble-surface)] fill-mode-forwards duration-150 ease-out motion-reduce:hidden"
            style={{ top: FOLDED_PX - LINE_PX }}
          />
        )}
      </div>
      {folds && (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => {
            setRevealing(!open)
            setOpen(!open)
          }}
          className="group/fold -mx-1.5 mt-1 flex w-[calc(100%+12px)] cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-left text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <span className="font-medium text-foreground/85 transition-colors duration-150 ease-out group-hover/fold:text-foreground">
            {open ? "Show less" : "Show more"}
          </span>
          <HugeiconsIcon
            icon={open ? ArrowUp01Icon : ArrowDown01Icon}
            className="size-3.5 text-muted-foreground"
            strokeWidth={2}
          />
          {!open && (
            <span className="ml-auto text-[12px] text-muted-foreground tabular-nums">
              {lines - FOLDED_LINES} more lines
            </span>
          )}
        </button>
      )}
    </>
  )
}

// The message a reply answers, quoted at the top of its bubble: a bar in the
// sender's colour, who said it and how it began. Pressing it jumps there.
export function ReplyQuote({
  referencedMessage,
  excerpt,
  onJumpToMessage,
}: {
  referencedMessage: Message["referencedMessage"]
  // The quoted text, cut short, mentions already written out.
  excerpt: string
  onJumpToMessage?: (messageId: string) => void
}) {
  const repliedAgent = useMessageAgent(referencedMessage?.agentId)
  if (!referencedMessage) {
    return (
      <div className="-mx-[7px] -mt-0.5 mb-1.5 rounded-[13px] bg-foreground/[0.05] px-3 py-1.5 text-[13px] text-muted-foreground italic leading-[19px]">
        Original message was deleted
      </div>
    )
  }
  const author = referencedMessage.author
  const agent =
    author.id === LOR_USER_ID || referencedMessage.agentId ? repliedAgent : null
  const name = agent?.name ?? referencedMessage.overrideName ?? author.name
  const color = agent
    ? faceColor(agent.creature)
    : getAvatarColorStyle(author.avatarColor, name).backgroundColor
  return (
    <button
      type="button"
      onClick={() => onJumpToMessage?.(referencedMessage.id)}
      // Sized by the bubble, not by the quoted text: it asks for 180px and
      // otherwise takes the width the reply itself needs.
      className="-mx-[7px] -mt-0.5 mb-1.5 flex w-[calc(100%+14px)] min-w-[180px] cursor-pointer gap-2 rounded-[13px] bg-foreground/[0.05] py-1.5 pr-3 pl-1.5 text-left outline-none transition-colors duration-150 ease-out [contain:inline-size] hover:bg-foreground/[0.08] focus-visible:ring-2 focus-visible:ring-ring/50"
    >
      <span
        aria-hidden
        className="w-[3px] shrink-0 rounded-full"
        style={{ backgroundColor: color }}
      />
      <span className="min-w-0">
        <span className="block truncate font-medium text-[12.5px] text-foreground/85 leading-4">
          {name}
        </span>
        {excerpt && (
          <span className="block truncate text-[13.5px] text-muted-foreground leading-[19px]">
            {excerpt}
          </span>
        )}
      </span>
    </button>
  )
}
