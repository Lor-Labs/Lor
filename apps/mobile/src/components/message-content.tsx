import { LOR_USER_ID } from "@repo/db/constants"
import { useThemeColor } from "heroui-native/hooks"
import { createContext, useCallback, useContext, useMemo } from "react"
import { useColorScheme } from "react-native"
import {
  EnrichedMarkdownText,
  type MarkdownStyle,
} from "react-native-enriched-markdown"
import { StreamdownText } from "react-native-streamdown"
import { Fonts } from "@/constants/theme"
import { useChannelAgent, useChannelAgents } from "@/hooks/use-channel-agent"
import { useOpenCallTranscript } from "@/hooks/use-open-call-transcript"
import type { Message } from "@/lib/api-types"
import { BROADCAST_MENTION_IDS } from "@/lib/mentions"
import {
  CALL_SCHEME,
  MENTION_SCHEME,
  MSG_SCHEME,
  SRC_SCHEME,
  toDisplayMarkdown,
} from "@/lib/message-markdown"
import { openExternalUrl } from "@/lib/open-url"

type MessageTheme = {
  text: string
  accent: string
  accentMuted: string
  backgroundSelected: string
  border: string
  backgroundElement: string
  surface: string
  // Web's table frame: muted in light, the page background in dark.
  tableFrame: string
  textSecondary: string
  textTertiary: string
}

// A session transcript reads as a document: roomier leading, and a turn for
// the session's subscribers only (Lor left out) reads as a muted aside.
// Compact is Markdown inside a card in the feed (a review comment), a size
// down from the messages around it.
type MessageProse = { document: boolean; muted: boolean; compact?: boolean }

export const MessageProseContext = createContext<MessageProse>({
  document: false,
  muted: false,
})

function buildMarkdownStyle(
  theme: MessageTheme,
  document: boolean,
  compact: boolean
): MarkdownStyle {
  const chip = { color: theme.accent, backgroundColor: theme.accentMuted }
  const fontSize = compact ? 14 : 16
  const lineHeight = compact ? 20 : document ? 24 : 22
  const codeSize = compact ? 13 : 14
  const heading = (size: number, compactSize: number) =>
    compact
      ? { color: theme.text, fontSize: compactSize, lineHeight: 22 }
      : { color: theme.text, fontSize: size }
  return {
    paragraph: {
      color: theme.text,
      fontSize,
      lineHeight,
      marginTop: 0,
      marginBottom: 4,
    },
    strong: { color: theme.text },
    em: { color: theme.text },
    link: { color: theme.accent, underline: true },
    // Per-scheme chip styling (regex tested against the full URL). Mentions and
    // citations get muted-accent chips; real URLs fall back to the base link.
    linkVariants: {
      "^lor://mention/": { ...chip, underline: false },
      "^lor://msg/": { ...chip, underline: false },
      "^lor://src/": { ...chip, underline: false },
    },
    code: {
      color: theme.text,
      backgroundColor: theme.backgroundSelected,
      // `CodeStyle` takes borderColor but not borderWidth — the renderer owns the
      // edge, so this is as close to web's outlined chip as the library allows.
      borderColor: theme.border,
      fontFamily: Fonts?.mono,
      fontSize: codeSize,
    },
    codeBlock: {
      color: theme.text,
      backgroundColor: theme.backgroundElement,
      borderColor: theme.border,
      borderWidth: 1,
      borderRadius: 8,
      padding: 10,
      fontFamily: Fonts?.mono,
      fontSize: codeSize,
      ...(compact ? { lineHeight: 18, marginBottom: 8 } : null),
    },
    blockquote: {
      color: theme.textSecondary,
      borderColor: theme.border,
      backgroundColor: theme.backgroundElement,
      ...(compact ? { fontSize, lineHeight, marginBottom: 8 } : null),
    },
    list: {
      color: theme.text,
      bulletColor: theme.textTertiary,
      markerColor: theme.textTertiary,
      ...(compact ? { fontSize, lineHeight, marginBottom: 8 } : null),
    },
    // The renderer's rule, task list and h4 to h6 defaults are fixed light
    // colors, unreadable on the dark theme.
    thematicBreak: {
      color: theme.border,
      ...(compact ? { marginTop: 8, marginBottom: 8 } : null),
    },
    taskList: {
      borderColor: theme.textTertiary,
      checkedColor: theme.accent,
      checkedTextColor: theme.text,
    },
    // Web's message table: muted header text on the frame color, every body
    // row on the card color, quiet lines. The renderer's defaults are fixed
    // light colors, so each one is set. It always bolds the header and draws
    // a full grid, so those two differ from web.
    table: {
      color: theme.text,
      fontSize: 13,
      lineHeight: 19,
      headerTextColor: theme.textSecondary,
      headerBackgroundColor: theme.tableFrame,
      rowEvenBackgroundColor: theme.surface,
      rowOddBackgroundColor: theme.surface,
      borderColor: theme.backgroundSelected,
      borderWidth: 1,
      borderRadius: 12,
      cellPaddingHorizontal: 10,
      cellPaddingVertical: 6,
      marginTop: 4,
      marginBottom: 8,
    },
    h1: heading(22, 16),
    h2: heading(20, 16),
    h3: heading(18, 15),
    h4: heading(16, 14),
    h5: heading(16, 14),
    h6: heading(14, 14),
  }
}

export function MessageContent({
  content,
  mentions,
  streaming = false,
  onMentionPress,
  onCitationJump,
}: {
  content: string | null
  mentions: Message["mentions"]
  streaming?: boolean
  onMentionPress?: (id: string) => void
  onCitationJump?: (messageId: string) => void
}) {
  const [
    text,
    accent,
    accentMuted,
    backgroundSelected,
    border,
    backgroundElement,
    surface,
    background,
    textSecondary,
  ] = useThemeColor([
    "foreground",
    "accent",
    "accent-soft",
    "surface-tertiary",
    "border",
    "surface-secondary",
    "surface",
    "background",
    "muted",
  ])
  const dark = useColorScheme() === "dark"
  const prose = useContext(MessageProseContext)
  const theme = useMemo<MessageTheme>(
    () => ({
      text: prose.muted ? textSecondary : text,
      accent,
      accentMuted,
      backgroundSelected,
      border,
      backgroundElement,
      surface,
      tableFrame: dark ? background : backgroundElement,
      textSecondary,
      textTertiary: textSecondary,
    }),
    [
      prose.muted,
      text,
      accent,
      accentMuted,
      backgroundSelected,
      border,
      backgroundElement,
      surface,
      dark,
      background,
      textSecondary,
    ]
  )
  // @Lor in a channel reads as its agent's name, outside session transcripts.
  // Each agent in a chat is also mentioned by its own id, which the server
  // doesn't resolve: only people are in `mentions`.
  const channelAgent = useChannelAgent()
  const channelAgents = useChannelAgents()
  const agentName = prose.document ? undefined : channelAgent?.name
  const markdown = useMemo(
    () =>
      toDisplayMarkdown(
        content,
        agentName
          ? [
              ...mentions.map((mention) =>
                mention.id === LOR_USER_ID
                  ? { ...mention, name: agentName }
                  : mention
              ),
              ...channelAgents.map((agent) => ({
                id: agent.id,
                name: agent.name,
                image: null,
              })),
            ]
          : mentions
      ),
    [content, mentions, agentName, channelAgents]
  )
  const compact = prose.compact ?? false
  const markdownStyle = useMemo(
    () => buildMarkdownStyle(theme, prose.document, compact),
    [theme, prose.document, compact]
  )
  const openCallTranscript = useOpenCallTranscript()

  const onLinkPress = useCallback(
    ({ url }: { url: string }) => {
      if (url.startsWith(MENTION_SCHEME)) {
        const id = url.slice(MENTION_SCHEME.length)
        if (id && !BROADCAST_MENTION_IDS.has(id)) onMentionPress?.(id)
        return
      }
      if (url.startsWith(MSG_SCHEME)) {
        onCitationJump?.(decodeURIComponent(url.slice(MSG_SCHEME.length)))
        return
      }
      if (url.startsWith(SRC_SCHEME)) {
        const target = decodeURIComponent(url.slice(SRC_SCHEME.length))
        if (/^https?:\/\//i.test(target)) openExternalUrl(target)
        return
      }
      if (url.startsWith(CALL_SCHEME)) {
        // lor://call/<sessionId>?at=<ms into the call>
        const [id = "", query = ""] = url.slice(CALL_SCHEME.length).split("?")
        const at = /(?:^|&)at=(\d+)/.exec(query)?.[1]
        const sessionId = decodeURIComponent(id)
        if (sessionId) {
          void openCallTranscript(sessionId, at ? Number(at) : undefined)
        }
        return
      }
      if (/^https?:\/\//i.test(url)) openExternalUrl(url)
    },
    [onMentionPress, onCitationJump, openCallTranscript]
  )

  if (markdown.trim().length === 0) return null

  // Complete messages render directly through the native renderer. StreamdownText
  // routes through remend on a worklet thread to repair partial markdown — only
  // needed while a Lor reply is actively streaming.
  if (streaming) {
    return (
      <StreamdownText
        flavor="github"
        markdown={markdown}
        markdownStyle={markdownStyle}
        md4cFlags={{ latexMath: false }}
        onLinkPress={onLinkPress}
        selectable={false}
      />
    )
  }

  return (
    <EnrichedMarkdownText
      flavor="github"
      markdown={markdown}
      markdownStyle={markdownStyle}
      md4cFlags={{ latexMath: false }}
      onLinkPress={onLinkPress}
      selectable={false}
    />
  )
}
