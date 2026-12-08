import ArrowTurnBackwardIcon from "@hugeicons/core-free-icons/ArrowTurnBackwardIcon"
import AtSignIcon from "@hugeicons/core-free-icons/AtSignIcon"
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon"
import CommandLineIcon from "@hugeicons/core-free-icons/CommandLineIcon"
import LaughingIcon from "@hugeicons/core-free-icons/LaughingIcon"
import PencilEdit02Icon from "@hugeicons/core-free-icons/PencilEdit02Icon"
import PlusSignIcon from "@hugeicons/core-free-icons/PlusSignIcon"
import SentIcon from "@hugeicons/core-free-icons/SentIcon"
import TextFontIcon from "@hugeicons/core-free-icons/TextFontIcon"
import Tick02Icon from "@hugeicons/core-free-icons/Tick02Icon"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react-native"
import { LOR_USER_ID } from "@repo/db/constants"
import {
  MESSAGE_CONTENT_MAX_LENGTH,
  type RealtimeHarnessCommandList,
} from "@repo/realtime-types"
import { Alert } from "heroui-native/alert"
import { useThemeColor } from "heroui-native/hooks"
import { Spinner } from "heroui-native/spinner"
import { cn } from "heroui-native/utils"
import {
  type ReactNode,
  type Ref,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react"
import {
  Keyboard,
  Text,
  useColorScheme,
  useWindowDimensions,
  View,
} from "react-native"
import {
  EnrichedMarkdownTextInput,
  type EnrichedMarkdownTextInputInstance,
} from "react-native-enriched-markdown"
import { KeyboardController } from "react-native-keyboard-controller"
import Animated, { FadeIn, FadeOut } from "react-native-reanimated"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { AttachmentPickerPanel } from "@/components/attachment-picker-panel"
import {
  applyHarnessCommand,
  CommandSuggestionMenu,
  type HarnessCommandItem,
  harnessCommandQuery,
} from "@/components/command-suggestion-menu"
import { ComposerAttachmentPreview } from "@/components/composer-attachment-preview"
import {
  type ComposerDestination,
  composerRouting,
  DestinationBar,
  type PingedPerson,
} from "@/components/composer-destination"
import {
  type AttachedRecord,
  ConnectorAttachSheet,
} from "@/components/connector-attach-sheet"
import { HintCard } from "@/components/hint-card"
import { MentionSuggestionMenu } from "@/components/mention-suggestion-menu"
import { messageDisplayName } from "@/components/message-row"
import { triggerHaptic } from "@/components/ui/haptics"
import { IconButton } from "@/components/ui/icon-button"
import { useConnectionLost, useSocket } from "@/context/socket-context"
import {
  type AttachableConnector,
  useAttachableConnectors,
} from "@/hooks/use-attachable-connectors"
import {
  useChannelAgent,
  useChannelHasNoAgent,
} from "@/hooks/use-channel-agent"
import { useHint } from "@/hooks/use-hints"
import { useMessageAttachments } from "@/hooks/use-message-attachments"
import type { RecentPhoto } from "@/hooks/use-recent-photos"
import type { Message } from "@/lib/api-types"
import { holdKeyboard } from "@/lib/keyboard-hold"
import { filterMentionCandidates, type MentionCandidate } from "@/lib/mentions"
import {
  draftMentionIds,
  MENTION_SCHEME,
  toDisplayMarkdown,
  toStoredMessageMarkdown,
} from "@/lib/message-markdown"
import { whenSocketConnected } from "@/lib/socket"

const attachmentPanelGap = 8
// How long a send waits for a socket that is a moment from reconnecting.
const SEND_RECONNECT_WAIT_MS = 6_000
const toolbarSwapIn = FadeIn.duration(160)
const toolbarSwapOut = FadeOut.duration(120)
// Roughly the bottom sheet's closing animation.
const SHEET_CLOSE_MS = 300

// The composer card's depth (matches web's COMPOSER_CARD): a long soft shadow,
// a top highlight in dark, and a 4px focus halo whose colour is the state's.
const CARD_SHADOW = {
  dark: "inset 0 1px 0 rgba(255,255,255,0.04), 0 1px 2px rgba(0,0,0,0.4), 0 12px 32px -14px rgba(0,0,0,0.55)",
  light: "0 1px 2px rgba(0,0,0,0.05), 0 10px 28px -14px rgba(40,30,20,0.22)",
}
const CARD_HALO = {
  dark: { focus: "rgba(255,255,255,0.04)", agent: "rgba(129,86,232,0.16)" },
  light: { focus: "rgba(0,0,0,0.04)", agent: "rgba(91,51,196,0.12)" },
}

export type MessageComposerMentionHandle = {
  insertMention: (mention: { id: string; label: string }) => void
  // Replaces the draft, e.g. a review card's Fix with Lor.
  replaceDraft: (markdown: string) => void
  // Adds to the draft after what is already typed: a queued message taken
  // back to edit.
  appendDraft: (markdown: string) => Promise<void>
}

export function MessageComposer({
  channelId,
  channelName,
  isSending,
  sendBlocked = false,
  isConnected,
  onSend,
  onStop,
  isStopping = false,
  placeholder,
  accessibilityLabel,
  initialDraft = "",
  replyingTo,
  onCancelReply,
  editingMessage,
  onCancelEdit,
  onEdit,
  mentionCandidates = [],
  isMentionCandidatesLoading = false,
  mentionCandidatesError = null,
  mentionRef,
  onTyping,
  inputNativeID,
  onCustomInputViewChange,
  topAccessory,
  lorIntro = false,
  destination,
  peopleOnly,
  subscribers,
  currentUserId,
  harnessCommands,
  attachFromTools = true,
}: {
  channelId: string
  channelName: string
  isSending: boolean
  isConnected: boolean
  onSend: (
    content: string,
    attachments: NonNullable<Message["attachments"]>,
    // A session's "To subscribers": Lor doesn't run.
    options: { toPeople: boolean }
  ) => Promise<void>
  onStop?: () => Promise<void> | void
  isStopping?: boolean
  placeholder?: string
  accessibilityLabel?: string
  initialDraft?: string
  replyingTo?: Message | null
  onCancelReply?: () => void
  editingMessage?: Message | null
  onCancelEdit?: () => void
  onEdit?: (messageId: string, content: string) => Promise<void>
  mentionCandidates?: MentionCandidate[]
  isMentionCandidatesLoading?: boolean
  mentionCandidatesError?: string | null
  mentionRef?: Ref<MessageComposerMentionHandle>
  onTyping?: () => void
  inputNativeID?: string
  onCustomInputViewChange?: (isOpen: boolean) => void
  // The message can't go yet (a new code session without its repo, or
  // Claude Code or Codex without the person's own plan).
  sendBlocked?: boolean
  // Rendered flush above the input card so accessories (run queue) can tuck
  // behind its top edge.
  topAccessory?: ReactNode
  // Main channel composer only: teaches mentioning the channel's agent
  // through the placeholder and the lor_intro hint. Nothing is taught in a
  // channel with no agent.
  lorIntro?: boolean
  // Chat, where @Lor wakes the channel agent; human threads, where @Lor
  // starts a session instead of posting here; and sessions, where a message
  // goes to Lor or its subscribers.
  destination?: ComposerDestination
  // Session only: every message goes to people, with no switch to Lor.
  peopleOnly?: boolean
  // Session only: the other subscribers, shown as faces when a message goes
  // to people.
  subscribers?: PingedPerson[]
  // A reply to your own message addresses no one.
  currentUserId?: string
  // Session only, when its agent answers this person: the harness's own "/"
  // commands and "$" skills, for the menu that opens as one is typed.
  harnessCommands?: RealtimeHarnessCommandList | null
  // Attach records from the chat's connectors (off in DMs, which have no
  // workspace connectors).
  attachFromTools?: boolean
}) {
  const lorHint = useHint("lor_intro")
  const lorLabel = useChannelAgent()?.name ?? "Lor"
  const noAgent = useChannelHasNoAgent()
  const showLorIntro = lorIntro && !noAgent && !lorHint.dismissed
  const { bottom: bottomInset } = useSafeAreaInsets()
  const { height: windowHeight } = useWindowDimensions()
  const [accent, foreground, muted, placeholderColor] = useThemeColor([
    "accent",
    "foreground",
    "muted",
    "field-placeholder",
  ])
  const inputRef = useRef<EnrichedMarkdownTextInputInstance>(null)
  const focusStateFrameRef = useRef<number | null>(null)
  const onTypingRef = useRef(onTyping)
  onTypingRef.current = onTyping
  const activeEditingMessageIdRef = useRef<string | null>(null)
  const draftBeforeEditRef = useRef<{
    content: string
    plainText: string
  } | null>(null)
  const attachmentUpload = useMessageAttachments(channelId)
  const attachableConnectors = useAttachableConnectors(
    channelId,
    attachFromTools
  )
  // Connector records waiting to send, and the source being searched.
  const [records, setRecords] = useState<AttachedRecord[]>([])
  const [attachSource, setAttachSource] = useState<AttachableConnector | null>(
    null
  )
  const mentionMenuOpenRef = useRef(false)
  const [content, setContent] = useState(initialDraft)
  const [plainText, setPlainText] = useState(initialDraft)
  const [appendRequest, setAppendRequest] = useState<{
    markdown: string
    resolve: () => void
    reject: (error: unknown) => void
  } | null>(null)
  const appendQueueRef = useRef(Promise.resolve())
  const startedAppendRef = useRef<typeof appendRequest>(null)
  const contentRef = useRef(content)
  const plainTextRef = useRef(plainText)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [isFocused, setIsFocused] = useState(false)
  const [isMentionMenuOpen, setIsMentionMenuOpen] = useState(false)
  const [isAttachmentPickerOpen, setIsAttachmentPickerOpen] = useState(false)
  const [attachmentPickerHeight, setAttachmentPickerHeight] = useState(320)
  const [pickerOpenedOverKeyboard, setPickerOpenedOverKeyboard] =
    useState(false)
  const [mentionQuery, setMentionQuery] = useState("")
  contentRef.current = content
  plainTextRef.current = plainText
  const isEditing = Boolean(editingMessage)
  const hasMessage = plainText.trim().length > 0
  const hasUploadedAttachments = attachmentUpload.uploadedAttachments.length > 0
  const hasRecords = records.length > 0
  const pendingStoredContent = toStoredMessageMarkdown(content).trim()
  const canSaveEdit =
    isEditing &&
    Boolean(onEdit) &&
    hasMessage &&
    pendingStoredContent !== editingMessage?.content?.trim()
  const readyToSend =
    (isEditing
      ? canSaveEdit
      : (hasMessage || hasUploadedAttachments || hasRecords) &&
        !attachmentUpload.hasError &&
        !attachmentUpload.isUploading &&
        !sendBlocked) &&
    !isSending &&
    !appendRequest
  // Offline is said on the send button itself, only once it has lasted and
  // only when there is something to send: no banner above the keyboard, and
  // the field stays editable so a draft is never interrupted. Through a
  // blip (every return from the background reopens the socket) the button
  // stays live, and a send waits for the connection.
  const socket = useSocket()
  const connectionLost = useConnectionLost()
  const [isAwaitingConnection, setIsAwaitingConnection] = useState(false)
  const canSend =
    readyToSend && !isAwaitingConnection && (isConnected || !connectionLost)
  const isWaitingToSend =
    isAwaitingConnection || (readyToSend && !isConnected && connectionLost)
  const isStopMode =
    Boolean(onStop) &&
    !isEditing &&
    !hasMessage &&
    !hasRecords &&
    attachmentUpload.attachments.length === 0
  const canActivateSubmit = isStopMode ? !isStopping : canSend
  const [manualToPeople, setManualToPeople] = useState(false)
  const mentionedIds = useMemo(() => draftMentionIds(content), [content])
  const routing = composerRouting({
    destination,
    mentionedIds,
    replyingTo,
    currentUserId,
    candidates: mentionCandidates,
    manualToPeople,
    peopleOnly,
  })
  const isSession = destination === "session"
  // Taught once the person types in a session, when the destination button
  // decides who gets the message.
  const sessionReplyHint = useHint("session_reply")
  const showSessionReplyHint =
    !sessionReplyHint.dismissed &&
    !isEditing &&
    routing.canSwitch &&
    routing.toLor &&
    hasMessage
  // Only a session shows where the message goes; in chat a mention speaks
  // for itself.
  const showDestination = isSession && !isEditing
  // As on web, the card goes accent only for a send that runs the session's
  // coding agent; a mention in chat is just a mention.
  const toAgent = showDestination && routing.toLor
  const scheme = useColorScheme() === "light" ? "light" : "dark"
  const cardHalo = toAgent
    ? CARD_HALO[scheme].agent
    : isFocused
      ? CARD_HALO[scheme].focus
      : null
  // A command reaches the harness only in a message that goes to Lor.
  const commandMenu =
    !isEditing && isSession && routing.toLor
      ? harnessCommandQuery(plainText, harnessCommands)
      : null
  const isExpanded =
    isEditing ||
    isFocused ||
    isAttachmentPickerOpen ||
    plainText.length > 0 ||
    hasRecords ||
    attachmentUpload.attachments.length > 0

  // Avoid committing React state in the same frame that starts the native
  // keyboard animation; that can suppress Reanimated's first iOS update.
  const scheduleFocusState = useCallback((isInputFocused: boolean) => {
    if (focusStateFrameRef.current !== null) {
      cancelAnimationFrame(focusStateFrameRef.current)
    }
    focusStateFrameRef.current = requestAnimationFrame(() => {
      focusStateFrameRef.current = null
      setIsFocused(isInputFocused)
    })
  }, [])

  const filteredMentionCandidates = useMemo(
    () => filterMentionCandidates(mentionCandidates, mentionQuery),
    [mentionCandidates, mentionQuery]
  )

  const markdownStyle = useMemo(
    () => ({
      strong: { color: foreground },
      em: { color: foreground },
      link: { color: accent, backgroundColor: "transparent", underline: false },
      linkVariants: {
        "^lor://mention/": {
          color: accent,
          backgroundColor: "transparent",
          underline: false,
        },
      },
    }),
    [accent, foreground]
  )

  const inputStyle = useMemo(
    () => ({
      width: "100%" as const,
      minHeight: isExpanded ? 56 : 48,
      maxHeight: 120,
      paddingLeft: isExpanded ? 16 : 52,
      paddingRight: isExpanded ? 16 : 52,
      paddingTop: 12,
      paddingBottom: isExpanded ? 8 : 12,
      backgroundColor: "transparent",
      color: foreground,
      fontSize: 16,
      lineHeight: 21,
      textAlignVertical: "top" as const,
    }),
    [foreground, isExpanded]
  )

  const closeMentionMenu = useCallback(() => {
    mentionMenuOpenRef.current = false
    setIsMentionMenuOpen(false)
    setMentionQuery("")
  }, [])

  const openMentionMenu = useCallback(() => {
    if (!mentionMenuOpenRef.current) {
      mentionMenuOpenRef.current = true
      triggerHaptic("soft")
    }
    setIsMentionMenuOpen(true)
  }, [])

  useEffect(() => {
    const editingMessageId = editingMessage?.id ?? null
    const activeEditingMessageId = activeEditingMessageIdRef.current

    if (
      editingMessage &&
      editingMessageId &&
      editingMessageId !== activeEditingMessageId
    ) {
      if (!activeEditingMessageId) {
        draftBeforeEditRef.current = {
          content: contentRef.current,
          plainText: plainTextRef.current,
        }
      }

      const editContent = toDisplayMarkdown(
        editingMessage.content,
        editingMessage.mentions
      )
      activeEditingMessageIdRef.current = editingMessageId
      setContent(editContent)
      setPlainText(editContent)
      setSubmitError(null)
      setIsAttachmentPickerOpen(false)
      onCustomInputViewChange?.(false)
      closeMentionMenu()
      inputRef.current?.setValue(editContent)

      holdKeyboard()
      const timeout = setTimeout(() => inputRef.current?.focus(), 220)
      return () => clearTimeout(timeout)
    }

    if (!editingMessageId && activeEditingMessageId) {
      const draft = draftBeforeEditRef.current ?? {
        content: "",
        plainText: "",
      }
      activeEditingMessageIdRef.current = null
      draftBeforeEditRef.current = null
      setContent(draft.content)
      setPlainText(draft.plainText)
      setSubmitError(null)
      inputRef.current?.setValue(draft.content)
    }
  }, [closeMentionMenu, editingMessage, onCustomInputViewChange])

  // Choosing Reply is asking to type: the field takes focus, as it does for
  // an edit, once the menu the choice came from has closed.
  const replyingToId = replyingTo?.id
  useEffect(() => {
    if (!replyingToId) return
    holdKeyboard()
    const timeout = setTimeout(() => inputRef.current?.focus(), 220)
    return () => clearTimeout(timeout)
  }, [replyingToId])

  const startMention = useCallback(() => {
    inputRef.current?.focus()
    inputRef.current?.startMention("@")
  }, [])

  const closeAttachmentPicker = useCallback(() => {
    setIsAttachmentPickerOpen(false)
    onCustomInputViewChange?.(false)
  }, [onCustomInputViewChange])

  const returnToKeyboard = useCallback(() => {
    inputRef.current?.focus()
  }, [])

  useEffect(() => {
    if (!(isAttachmentPickerOpen && isFocused)) return

    const subscription = Keyboard.addListener(
      "keyboardDidShow",
      closeAttachmentPicker
    )
    const timeout = setTimeout(closeAttachmentPicker, 650)

    return () => {
      subscription.remove()
      clearTimeout(timeout)
    }
  }, [closeAttachmentPicker, isAttachmentPickerOpen, isFocused])

  const openAttachmentPicker = useCallback(() => {
    closeMentionMenu()
    const keyboardHeight = KeyboardController.state().height
    const fallbackHeight = Math.min(Math.max(windowHeight * 0.36, 260), 340)
    const nextHeight =
      keyboardHeight > 0
        ? keyboardHeight - bottomInset - attachmentPanelGap
        : fallbackHeight - attachmentPanelGap

    onCustomInputViewChange?.(true)
    setPickerOpenedOverKeyboard(keyboardHeight > 0)
    setAttachmentPickerHeight(Math.min(Math.max(nextHeight, 250), 360))
    setIsAttachmentPickerOpen(true)

    requestAnimationFrame(() => {
      inputRef.current?.blur()
      Keyboard.dismiss()
      void KeyboardController.dismiss().catch(() => undefined)
    })
  }, [bottomInset, closeMentionMenu, onCustomInputViewChange, windowHeight])

  useEffect(
    () => () => {
      if (focusStateFrameRef.current !== null) {
        cancelAnimationFrame(focusStateFrameRef.current)
      }
      onCustomInputViewChange?.(false)
    },
    [onCustomInputViewChange]
  )

  const selectRecentPhoto = useCallback(
    (photo: RecentPhoto) => {
      void attachmentUpload.addPhotoAssets([photo])
    },
    [attachmentUpload]
  )

  const selectedPhotoUris = useMemo(
    () =>
      new Set(
        attachmentUpload.attachments.map((item) => item.sourceUri ?? item.uri)
      ),
    [attachmentUpload.attachments]
  )

  const insertMention = useCallback(
    (candidate: MentionCandidate) => {
      inputRef.current?.insertMention(
        `@${candidate.label}`,
        `${MENTION_SCHEME}${candidate.id}`
      )
      closeMentionMenu()
    },
    [closeMentionMenu]
  )

  const writeDraft = useCallback((markdown: string) => {
    holdKeyboard()
    contentRef.current = markdown
    setContent(markdown)
    setPlainText(markdown)
    setSubmitError(null)
    inputRef.current?.setValue(markdown)
    inputRef.current?.focus()
  }, [])

  useEffect(() => {
    if (!appendRequest || startedAppendRef.current === appendRequest) return
    startedAppendRef.current = appendRequest
    // Native editable=false is committed before this snapshot command. A
    // person cannot type between its snapshot and the replacement.
    void (async () => {
      try {
        const current =
          (await inputRef.current?.getMarkdown()) ?? contentRef.current
        writeDraft(
          current.trim()
            ? `${current.trimEnd()}\n\n${appendRequest.markdown}`
            : appendRequest.markdown
        )
        appendRequest.resolve()
      } catch (err) {
        appendRequest.reject(err)
      } finally {
        setAppendRequest(null)
      }
    })()
  }, [appendRequest, writeDraft])

  // Replaces only the command being typed in the Markdown draft, so the
  // draft's mentions and formatting stay.
  const pickCommand = async (item: HarnessCommandItem) => {
    triggerHaptic("selection")
    const markdown =
      (await inputRef.current?.getMarkdown()) ?? contentRef.current
    writeDraft(applyHarnessCommand(markdown, plainTextRef.current, item))
  }

  useImperativeHandle(
    mentionRef,
    () => ({
      // insertMention is a native no-op without an active mention session,
      // so start one (inserts the "@") and immediately complete it.
      insertMention: ({ id, label }) => {
        holdKeyboard()
        inputRef.current?.focus()
        inputRef.current?.startMention("@")
        inputRef.current?.insertMention(`@${label}`, `${MENTION_SCHEME}${id}`)
      },
      replaceDraft: writeDraft,
      appendDraft: (markdown) => {
        const pending = appendQueueRef.current
          .catch(() => {})
          .then(
            () =>
              new Promise<void>((resolve, reject) =>
                setAppendRequest({ markdown, resolve, reject })
              )
          )
        appendQueueRef.current = pending
        return pending
      },
    }),
    [writeDraft]
  )

  const reconnected = async () => {
    if (!socket || socket.connected) return
    setIsAwaitingConnection(true)
    try {
      await whenSocketConnected(socket, SEND_RECONNECT_WAIT_MS)
    } finally {
      setIsAwaitingConnection(false)
    }
  }

  const sendNow = async () => {
    const next = (await inputRef.current?.getMarkdown()) ?? content
    const nextPlainText = plainText
    const storedContent = toStoredMessageMarkdown(next).trim()
    if (isEditing && editingMessage && onEdit) {
      if (!storedContent || storedContent === editingMessage.content?.trim()) {
        return
      }

      setSubmitError(null)
      try {
        await reconnected()
        await onEdit(editingMessage.id, storedContent)
      } catch (cause) {
        setSubmitError(
          cause instanceof Error
            ? cause.message
            : "Could not edit this message. Please try again."
        )
        inputRef.current?.focus()
      }
      return
    }

    if (!storedContent && !hasUploadedAttachments && !hasRecords) return
    // Records go after the text, as the Markdown web's connector chips and
    // Linear cards serialize to. Those sent leave the composer once the send
    // lands; any picked meanwhile stay.
    const sentRecords = records
    const sentContent = [storedContent, ...sentRecords.map((r) => r.markdown)]
      .filter(Boolean)
      .join("\n\n")
    // Over the send limit, nothing is cleared or sent: name the selection that
    // tips it over so it can be removed (a Linear issue carries its whole
    // description).
    if (sentContent.length > MESSAGE_CONTENT_MAX_LENGTH) {
      let length = storedContent.length
      const tipping = sentRecords.find((record) => {
        length += (length > 0 ? 2 : 0) + record.markdown.length
        return length > MESSAGE_CONTENT_MAX_LENGTH
      })
      const limit = MESSAGE_CONTENT_MAX_LENGTH.toLocaleString()
      setSubmitError(
        tipping && storedContent.length <= MESSAGE_CONTENT_MAX_LENGTH
          ? `"${tipping.title}" makes this message longer than ${limit} characters. Remove it or shorten your text.`
          : `This message is longer than ${limit} characters. Shorten it to send.`
      )
      return
    }

    setContent("")
    setPlainText("")
    inputRef.current?.setValue("")
    closeMentionMenu()
    setSubmitError(null)
    try {
      await reconnected()
      await onSend(sentContent, attachmentUpload.uploadedAttachments, {
        toPeople: isSession && !routing.toLor,
      })
      attachmentUpload.clearAttachments()
      setRecords((current) =>
        current.filter((record) => !sentRecords.includes(record))
      )
      setManualToPeople(false)
      // Asking Lor is what the lor_intro hint teaches, from any composer.
      if (storedContent.includes(`<@${LOR_USER_ID}>`)) lorHint.dismiss()
    } catch (cause) {
      // What was typed while it was sending stays, after the message that
      // comes back.
      const typed = (
        (await inputRef.current?.getMarkdown().catch(() => "")) ?? ""
      ).trim()
      const typedPlainText = plainTextRef.current.trim()
      const restored = typed ? `${next}\n\n${typed}` : next
      setContent(restored)
      setPlainText(
        typed ? `${nextPlainText}\n\n${typedPlainText}` : nextPlainText
      )
      inputRef.current?.setValue(restored)
      inputRef.current?.focus()
      setSubmitError(
        cause instanceof Error
          ? cause.message
          : "Could not send this message. Please try again."
      )
    }
  }
  // One send at a time, held from before the first wait: a second press
  // while the text is still being read would send it twice.
  const sendingRef = useRef(false)
  const send = async () => {
    if (!canSend || sendingRef.current) return
    sendingRef.current = true
    try {
      await sendNow()
    } finally {
      sendingRef.current = false
    }
  }

  return (
    <View className="bg-background px-three pb-three pt-two">
      {attachmentUpload.error ? (
        <Alert
          className="mb-two rounded-lor-sm bg-danger-soft p-two shadow-none"
          status="danger"
        >
          <Alert.Indicator className="pt-px" iconProps={{ size: 16 }} />
          <Alert.Content>
            <Alert.Title className="text-sm">
              {attachmentUpload.error}
            </Alert.Title>
          </Alert.Content>
        </Alert>
      ) : null}
      {submitError ? (
        <Alert
          className="mb-two rounded-lor-sm bg-danger-soft p-two shadow-none"
          status="danger"
        >
          <Alert.Indicator className="pt-px" iconProps={{ size: 16 }} />
          <Alert.Content>
            <Alert.Title className="text-sm">{submitError}</Alert.Title>
          </Alert.Content>
        </Alert>
      ) : null}
      {commandMenu && !isMentionMenuOpen ? (
        <CommandSuggestionMenu
          items={commandMenu.items}
          onSelect={(item) => void pickCommand(item)}
        />
      ) : null}
      {isMentionMenuOpen ? (
        <MentionSuggestionMenu
          candidates={filteredMentionCandidates}
          error={mentionCandidatesError}
          isLoading={isMentionCandidatesLoading}
          onSelect={insertMention}
        />
      ) : null}
      {showLorIntro && !isEditing ? (
        <HintCard onDismiss={lorHint.dismiss}>
          Mention @{lorLabel} and it answers here in the chat.
        </HintCard>
      ) : null}
      {showSessionReplyHint ? (
        <HintCard onDismiss={sessionReplyHint.dismiss}>
          Replies go to Lor by default. Tap To Lor to talk only to the session's
          subscribers, without Lor answering.
        </HintCard>
      ) : null}
      {topAccessory}
      {/* No layout transition on the input card: under the keyboard-sticky
          view it could stick at an old height, clipping the draft and leaving
          a blank band above the keyboard. */}
      {/* The shadow sits on an outer view: the card clips its content, and
          a clipping view can clip its own shadow. */}
      <View
        className="rounded-[22px]"
        style={{
          boxShadow: `${CARD_SHADOW[scheme]}${
            cardHalo ? `, 0 0 0 4px ${cardHalo}` : ""
          }`,
        }}
      >
        <View
          className={cn(
            "relative overflow-hidden rounded-[22px] border bg-surface",
            toAgent
              ? "border-accent/50"
              : isFocused
                ? "border-foreground/20"
                : "border-foreground/10"
          )}
        >
          {editingMessage ? (
            <ComposerContextLine
              cancelLabel="Cancel editing"
              icon={PencilEdit02Icon}
              muted={muted}
              onCancel={onCancelEdit}
            >
              <Text className="font-medium text-foreground">
                Editing message
              </Text>
            </ComposerContextLine>
          ) : replyingTo ? (
            <ComposerContextLine
              accessibilityLabel={`Replying to ${messageDisplayName(replyingTo)}: ${replyingTo.content ?? "Message"}`}
              cancelLabel="Cancel reply"
              icon={ArrowTurnBackwardIcon}
              muted={muted}
              onCancel={onCancelReply}
            >
              <Text className="font-medium text-foreground">
                {messageDisplayName(replyingTo)}
              </Text>{" "}
              {replyingTo.content ?? "Message"}
            </ComposerContextLine>
          ) : null}
          {!isEditing ? (
            <ComposerAttachmentPreview
              attachments={attachmentUpload.attachments}
              onRemove={attachmentUpload.removeAttachment}
              onRemoveRecord={(key) =>
                setRecords((current) =>
                  current.filter((record) => record.key !== key)
                )
              }
              onRetry={attachmentUpload.retryAttachment}
              records={records}
            />
          ) : null}
          <EnrichedMarkdownTextInput
            accessibilityLabel={
              isEditing
                ? "Edit message"
                : (accessibilityLabel ?? `Message ${channelName}`)
            }
            autoCapitalize="sentences"
            cursorColor={accent}
            // Never locked while a new message sends or the connection is
            // down: that drops keystrokes typed straight after Send. An edit
            // locks while it saves, since leaving edit mode restores the draft
            // and would drop what was typed meanwhile.
            editable={
              !appendRequest &&
              !(isEditing && (isSending || isAwaitingConnection))
            }
            markdownStyle={markdownStyle}
            mentionIndicators={["@"]}
            multiline
            nativeID={inputNativeID}
            onBlur={() => {
              scheduleFocusState(false)
              closeMentionMenu()
            }}
            onChangeMarkdown={(markdown) => {
              setContent(markdown)
              if (submitError) setSubmitError(null)
            }}
            onChangeMention={({ text }) => {
              setMentionQuery(text)
              openMentionMenu()
            }}
            onChangeText={(text) => {
              setPlainText(text)
              if (text.length > 0 && !isEditing) onTypingRef.current?.()
            }}
            onEndMention={closeMentionMenu}
            onFocus={() => {
              scheduleFocusState(true)
            }}
            onStartMention={() => {
              setMentionQuery("")
              openMentionMenu()
            }}
            placeholder={
              isEditing
                ? "Edit message"
                : (placeholder ??
                  (showLorIntro
                    ? `Message #${channelName}, or ask @${lorLabel}`
                    : `Message #${channelName}`))
            }
            placeholderTextColor={placeholderColor}
            ref={inputRef}
            defaultValue={initialDraft}
            scrollEnabled
            selectionColor={accent}
            style={inputStyle}
          />
          {isExpanded ? (
            <View className="min-h-10 flex-row items-center gap-[2px] px-[6px] pb-[6px]">
              {!isEditing ? (
                <ComposerShortcut
                  accessibilityLabel={
                    isAttachmentPickerOpen ? "Show keyboard" : "Add attachment"
                  }
                  color={isAttachmentPickerOpen ? foreground : muted}
                  emphasized
                  icon={isAttachmentPickerOpen ? Cancel01Icon : PlusSignIcon}
                  pressed={isAttachmentPickerOpen}
                  onPress={
                    isAttachmentPickerOpen
                      ? returnToKeyboard
                      : openAttachmentPicker
                  }
                />
              ) : null}
              {/* Where the message goes replaces the shortcuts, under the
                text so the field never moves. */}
              {showDestination ? (
                <Animated.View
                  className="min-w-0 flex-1 flex-row items-center gap-one"
                  entering={toolbarSwapIn}
                  exiting={toolbarSwapOut}
                  key="destination"
                >
                  <ComposerShortcut
                    accessibilityLabel="Mention someone"
                    color={muted}
                    icon={AtSignIcon}
                    onPress={startMention}
                  />
                  {/* Starts a command: the menu opens on the "/" it types. */}
                  {routing.toLor &&
                  !hasMessage &&
                  (harnessCommands?.slash.length ?? 0) > 0 ? (
                    <ComposerShortcut
                      accessibilityLabel="Run a command"
                      color={muted}
                      icon={CommandLineIcon}
                      onPress={() => writeDraft("/")}
                    />
                  ) : null}
                  <DestinationBar
                    onSwitch={
                      routing.canSwitch
                        ? () => {
                            setManualToPeople((current) => !current)
                            sessionReplyHint.dismiss()
                          }
                        : undefined
                    }
                    pinged={routing.pinged}
                    subscribers={subscribers}
                    toLor={routing.toLor}
                  />
                </Animated.View>
              ) : (
                <Animated.View
                  className="flex-row items-center gap-one"
                  entering={toolbarSwapIn}
                  exiting={toolbarSwapOut}
                  key="shortcuts"
                >
                  <ComposerShortcut color={muted} icon={TextFontIcon} />
                  <ComposerShortcut color={muted} icon={LaughingIcon} />
                  <ComposerShortcut
                    accessibilityLabel="Mention someone"
                    color={muted}
                    icon={AtSignIcon}
                    onPress={startMention}
                  />
                  <ComposerShortcut color={muted} icon={CommandLineIcon} />
                </Animated.View>
              )}
              <ComposerSendButton
                accessibilityLabel={
                  isStopMode
                    ? isStopping
                      ? "Stopping Lor"
                      : "Stop Lor"
                    : isWaitingToSend
                      ? "Reconnecting, can't send yet"
                      : isEditing
                        ? "Save message changes"
                        : "Send message"
                }
                accent={accent}
                canSend={canActivateSubmit}
                className="ml-auto"
                foreground={foreground}
                icon={isEditing ? Tick02Icon : SentIcon}
                isStopMode={isStopMode}
                isSending={isStopMode ? isStopping : isSending}
                isWaiting={!isStopMode && isWaitingToSend}
                muted={muted}
                onPress={() => {
                  if (isStopMode) void onStop?.()
                  else void send()
                }}
              />
            </View>
          ) : (
            <>
              <View className="absolute bottom-[6px] left-[6px]">
                <ComposerShortcut
                  accessibilityLabel="Add attachment"
                  color={muted}
                  emphasized
                  icon={PlusSignIcon}
                  onPress={openAttachmentPicker}
                />
              </View>
              <ComposerSendButton
                accessibilityLabel={
                  isStopMode
                    ? isStopping
                      ? "Stopping Lor"
                      : "Stop Lor"
                    : "Send message"
                }
                accent={accent}
                canSend={canActivateSubmit}
                className="absolute bottom-[6px] right-[6px]"
                foreground={foreground}
                icon={SentIcon}
                isStopMode={isStopMode}
                isSending={isStopMode ? isStopping : isSending}
                muted={muted}
                onPress={() => {
                  if (isStopMode) void onStop?.()
                  else void send()
                }}
              />
            </>
          )}
        </View>
      </View>
      {isAttachmentPickerOpen && !isEditing ? (
        <AttachmentPickerPanel
          animateOpen={!pickerOpenedOverKeyboard}
          connectors={attachableConnectors}
          height={attachmentPickerHeight}
          onPickConnector={(connector) => {
            closeAttachmentPicker()
            setAttachSource(connector)
          }}
          onPickFiles={attachmentUpload.pickFiles}
          onPickMedia={attachmentUpload.pickMedia}
          onSelectPhoto={selectRecentPhoto}
          onTakeMedia={attachmentUpload.takeMedia}
          selectedPhotoUris={selectedPhotoUris}
        />
      ) : null}
      <ConnectorAttachSheet
        channelId={channelId}
        connector={attachSource}
        onAttach={(record) => {
          // Picked again while its earlier send is still going: the new
          // one takes its place, so that send's cleanup leaves it.
          setRecords((current) =>
            current.some((item) => item.key === record.key)
              ? current.map((item) => (item.key === record.key ? record : item))
              : [...current, record]
          )
          setAttachSource(null)
          // Back to typing once the sheet is down.
          setTimeout(returnToKeyboard, SHEET_CLOSE_MS)
        }}
        onBack={() => {
          setAttachSource(null)
          setTimeout(openAttachmentPicker, SHEET_CLOSE_MS)
        }}
        onClose={() => setAttachSource(null)}
      />
    </View>
  )
}

// The reply or edit line along the card's top: an icon, one line of text
// (name, then the start of the message), and a round cancel.
function ComposerContextLine({
  accessibilityLabel,
  cancelLabel,
  children,
  icon,
  muted,
  onCancel,
}: {
  accessibilityLabel?: string
  cancelLabel: string
  children: ReactNode
  icon: IconSvgElement
  muted: string
  onCancel?: () => void
}) {
  return (
    <View className="min-h-11 flex-row items-center gap-[10px] border-b border-foreground/[0.07] py-two pl-four pr-two">
      <HugeiconsIcon color={muted} icon={icon} size={15} strokeWidth={1.75} />
      <Text
        accessibilityLabel={accessibilityLabel}
        className="min-w-0 flex-1 text-[13.5px] text-muted"
        numberOfLines={1}
      >
        {children}
      </Text>
      <IconButton
        accessibilityLabel={cancelLabel}
        className="size-7 rounded-full"
        onPress={onCancel}
        size="sm"
        variant="ghost"
      >
        <HugeiconsIcon color={muted} icon={Cancel01Icon} size={14} />
      </IconButton>
    </View>
  )
}

function ComposerShortcut({
  accessibilityLabel,
  color,
  emphasized = false,
  icon,
  onPress,
  pressed = false,
}: {
  accessibilityLabel?: string
  color: string
  // The plus: a round button with a hairline, filled while its panel is open.
  emphasized?: boolean
  icon: IconSvgElement
  onPress?: () => void
  pressed?: boolean
}) {
  const shape = cn(
    "size-9 items-center justify-center rounded-full",
    emphasized && "border border-foreground/10",
    pressed && "border-foreground/15 bg-foreground/10"
  )
  if (onPress && accessibilityLabel) {
    return (
      <IconButton
        accessibilityLabel={accessibilityLabel}
        className={shape}
        onPress={onPress}
        size="sm"
        variant="ghost"
      >
        <HugeiconsIcon color={color} icon={icon} size={18} />
      </IconButton>
    )
  }

  return (
    <View
      accessibilityElementsHidden
      className={shape}
      importantForAccessibility="no-hide-descendants"
    >
      <HugeiconsIcon color={color} icon={icon} size={18} />
    </View>
  )
}

// Round, like web: the accent plane on an accent tint when it can send, the
// plain muted plane when it can't, and a neutral circle with a filled square
// to stop (red is kept for errors).
function ComposerSendButton({
  accent,
  accessibilityLabel,
  canSend,
  className,
  foreground,
  icon,
  isSending,
  isStopMode = false,
  isWaiting = false,
  muted,
  onPress,
}: {
  accent: string
  accessibilityLabel: string
  canSend: boolean
  className?: string
  foreground: string
  icon: IconSvgElement
  isSending: boolean
  isStopMode?: boolean
  // Something to send and no connection: a quiet spinner in place of the icon.
  isWaiting?: boolean
  muted: string
  onPress: () => void
}) {
  const activeColor = isStopMode ? foreground : accent
  return (
    <IconButton
      accessibilityLabel={accessibilityLabel}
      className={cn(
        "size-9 rounded-full",
        isStopMode
          ? "bg-foreground/10 active:bg-foreground/15"
          : canSend
            ? "bg-accent/15 active:bg-accent/25"
            : "bg-transparent",
        className
      )}
      feedbackVariant="scale"
      isDisabled={!canSend}
      onPress={onPress}
      variant="ghost"
    >
      {isSending ? (
        <Spinner color={activeColor} size="sm" />
      ) : isWaiting ? (
        <Spinner color={muted} size="sm" />
      ) : isStopMode ? (
        <View
          className="size-[11px] rounded-[3px]"
          style={{ backgroundColor: foreground }}
        />
      ) : (
        <HugeiconsIcon
          color={canSend ? activeColor : muted}
          icon={icon}
          size={18}
        />
      )}
    </IconButton>
  )
}
