import type { LegendListRef } from "@legendapp/list/react-native"
import { LOR_USER_ID } from "@repo/db/constants"
import { formatDateDivider } from "@repo/utils/date"
import { Spinner } from "heroui-native/spinner"
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { Alert, Pressable, Text, View } from "react-native"
import Animated, { FadeInUp, FadeOutUp } from "react-native-reanimated"
import {
  ChannelEventRow,
  type ResolveUserName,
} from "@/components/channel-event-row"
import type { ChatMessageListKeyboardProps } from "@/components/chat-keyboard-layout"
import { canForwardMessage } from "@/components/forward-sheet"
import { LorReplyActions } from "@/components/lor-reply-actions"
import { MessageActionMenu } from "@/components/message-action-menu"
import {
  areMessagesOnSameDay,
  DatePill,
  MESSAGE_GROUP_WINDOW_MS,
  MessageDateDivider,
  MessageRow,
  messageDisplayName,
  ThreadRootMessage,
} from "@/components/message-row"
import { MobileMessageScroller } from "@/components/mobile-message-scroller"
import {
  type RewoundGroup,
  RewoundTurnsRow,
  rewoundGroups,
} from "@/components/rewound-turns"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useMessageActionPress } from "@/hooks/use-message-action-press"
import type { Message } from "@/lib/api-types"
import { isOptimisticMessage, messageKey } from "@/lib/messages"

type ThreadListItem =
  | {
      kind: "reply"
      message: Message
      replyIndex: number
      // An unfolded rewind's set-aside message, on the fold's surface.
      history?: "middle" | "last"
    }
  | { kind: "rewound"; group: RewoundGroup; open: boolean }
  | { kind: "pagination" }
  | { kind: "count" }
  | { kind: "root"; message: Message }
  | { kind: "heading" }

export function ThreadMessageList({
  avatarColorByUserId,
  heading,
  onHeadingVisibleChange,
  resolveUserName,
  layout = "chat",
  footer,
  root,
  messages,
  totalReplyCount,
  hasOlder,
  isRefreshing,
  isLoadingOlder,
  paginationError,
  onLoadOlder,
  onReply,
  onForward,
  onLoadAround,
  onEdit,
  onDelete,
  onPressAuthor,
  onToggleReaction,
  onTogglePin,
  onRemoveEmbed,
  canRemoveOthersEmbeds = false,
  onFork,
  forkingMessageId = null,
  onRewind,
  rewindRestoresFiles = false,
  pausedLorMessageId = null,
  currentUserId,
  editingMessageId,
  replyingToId,
  focusMessageId,
  keyboardProps,
  listKey,
}: {
  avatarColorByUserId?: ReadonlyMap<string, string>
  // A session's title block, the transcript's first item.
  heading?: ReactNode
  onHeadingVisibleChange?: (visible: boolean) => void
  resolveUserName?: ResolveUserName
  // "document" in a session (see MessageRow).
  layout?: "chat" | "document"
  // After the last reply: a session's queued turns.
  footer?: ReactNode
  // Null in a Lor session, whose root is a hidden anchor.
  root: Message | null
  messages: Message[]
  totalReplyCount: number
  hasOlder: boolean
  isRefreshing: boolean
  isLoadingOlder: boolean
  paginationError: string | null
  onLoadOlder: () => void
  // Unset where nothing can be sent (an archived session).
  onReply?: (message: Message) => void
  // Sessions only.
  onForward?: (message: Message) => void
  onLoadAround: (messageId: string) => Promise<boolean>
  onEdit?: (message: Message) => void
  onDelete?: (message: Message) => void
  onPressAuthor?: (message: Message) => void
  onToggleReaction?: (messageId: string, emoji: string) => void
  onTogglePin?: (message: Message) => void
  onRemoveEmbed?: (message: Message, url: string) => void
  // "Delete others' messages" also removes others' link previews.
  canRemoveOthersEmbeds?: boolean
  // Session: a new session from one of Lor's finished replies. The reply
  // being forked shows a spinner on its Fork button.
  onFork?: (message: Message) => void
  forkingMessageId?: string | null
  // Session: Lor goes back to one of its earlier replies; unset where the
  // session can't rewind (archived). A code session's rewind also puts back
  // that turn's files.
  onRewind?: (message: Message) => void
  rewindRestoresFiles?: boolean
  // Session: Lor's reply whose turn waits on approvals.
  pausedLorMessageId?: string | null
  currentUserId?: string
  editingMessageId?: string | null
  replyingToId?: string | null
  focusMessageId?: string | null
  keyboardProps: ChatMessageListKeyboardProps
  listKey: string
}) {
  const [selectedMessage, setSelectedMessage] = useState<Message | null>(null)
  const [jumpTargetId, setJumpTargetId] = useState<string | null>(null)
  const [stickyDate, setStickyDate] = useState<string | null>(null)
  const listRef = useRef<LegendListRef>(null)
  const externalFocusRef = useRef<string | null>(null)
  const { handleLongPress, highlightedMessageId } =
    useMessageActionPress(setSelectedMessage)

  const orderedMessages = useMemo(() => [...messages].reverse(), [messages])
  const newest = orderedMessages.at(-1)
  const newestKey = newest ? messageKey(newest) : undefined
  // Sessions fold the turns a rewind set aside (rewound-turns.tsx).
  const groups = useMemo(
    () => (layout === "document" ? rewoundGroups(orderedMessages) : []),
    [layout, orderedMessages]
  )
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(new Set())
  const toggleGroup = useCallback(
    (id: string) =>
      setUnfolded((current) => {
        const next = new Set(current)
        if (!next.delete(id)) next.add(id)
        return next
      }),
    []
  )
  const items = useMemo<ThreadListItem[]>(() => {
    // A call chat's root is the session itself, with nothing to read.
    const next: ThreadListItem[] =
      !root || root.type === "voice_session"
        ? []
        : [{ kind: "root", message: root }, { kind: "count" }]
    if (heading) next.unshift({ kind: "heading" })
    if (hasOlder || isLoadingOlder || paginationError) {
      next.push({ kind: "pagination" })
    }
    for (const [replyIndex, message] of orderedMessages.entries()) {
      const group = groups.find(
        (g) => replyIndex >= g.start && replyIndex <= g.end
      )
      if (!group) {
        next.push({ kind: "reply", message, replyIndex })
        continue
      }
      // The fold's row sits under the reply rewound to; the rewind event
      // itself is that row.
      const open = group.count > 0 && unfolded.has(group.event.id)
      if (replyIndex === group.start) {
        next.push({ kind: "rewound", group, open })
      }
      if (open && replyIndex < group.end) {
        next.push({
          kind: "reply",
          message,
          replyIndex,
          history: replyIndex === group.end - 1 ? "last" : "middle",
        })
      }
    }
    return next
  }, [
    orderedMessages,
    groups,
    unfolded,
    hasOlder,
    isLoadingOlder,
    paginationError,
    root,
    heading,
  ])

  // What a session's Lor replies offer, as on web's conversation-messages:
  // an approval resume answers Lor's paused reply with a new one, and both
  // are one turn, so only its last reply gets the action row; any earlier
  // finished reply on the current line can be rewound to while Lor is idle.
  const lorTurns = useMemo(() => {
    const isDocument = layout === "document"
    const isLorReply = (message: Message) =>
      message.authorId === LOR_USER_ID &&
      (message.type === "default" || message.type === "reply")
    const lorReplyIds = new Set(
      isDocument
        ? orderedMessages.filter(isLorReply).map((message) => message.id)
        : []
    )
    const resumedIds = new Set(
      orderedMessages.flatMap((message) =>
        isLorReply(message) &&
        message.lorTriggerMessageId &&
        lorReplyIds.has(message.lorTriggerMessageId)
          ? [message.lorTriggerMessageId]
          : []
      )
    )
    const setAside = (index: number) =>
      groups.some((group) => index >= group.start && index <= group.end)
    let latestLorIndex = -1
    for (let index = orderedMessages.length - 1; index >= 0; index -= 1) {
      const message = orderedMessages[index]
      if (message && isLorReply(message) && !setAside(index)) {
        latestLorIndex = index
        break
      }
    }
    const lorBusy = orderedMessages.some(
      (message) =>
        message.authorId === LOR_USER_ID && message.status === "pending"
    )
    const finished = (message: Message) =>
      isDocument &&
      isLorReply(message) &&
      message.status !== "pending" &&
      !resumedIds.has(message.id) &&
      message.id !== pausedLorMessageId
    return {
      // The reply closes its turn: it gets the action row.
      finished,
      // A reply paused on (or resumed after) an approval can't be forked
      // from; the server refuses it.
      canFork: (message: Message) =>
        isDocument &&
        isLorReply(message) &&
        message.status === "complete" &&
        !resumedIds.has(message.id) &&
        message.id !== pausedLorMessageId,
      canRewind: (message: Message) => {
        const index = orderedMessages.findIndex(
          (candidate) => candidate.id === message.id
        )
        return (
          finished(message) &&
          message.status === "complete" &&
          // Refused while a turn waits on an approval, like a running one.
          !lorBusy &&
          !pausedLorMessageId &&
          index >= 0 &&
          index < latestLorIndex &&
          !setAside(index)
        )
      },
    }
  }, [layout, orderedMessages, groups, pausedLorMessageId])

  // Both ask first: a fork makes a new session, a rewind moves everyone.
  const confirmFork = (message: Message) =>
    Alert.alert(
      "Fork from this reply?",
      "Starts a new session from here. This one won't change.",
      [
        { style: "cancel", text: "Cancel" },
        { text: "Fork", onPress: () => onFork?.(message) },
      ]
    )
  const confirmRewind = (message: Message) =>
    Alert.alert(
      "Rewind to here?",
      rewindRestoresFiles
        ? "Lor and the files go back to this reply for everyone. Later messages fold away."
        : "Lor goes back to this reply for everyone. Later messages fold away.",
      [
        { style: "cancel", text: "Cancel" },
        { text: "Rewind", onPress: () => onRewind?.(message) },
      ]
    )

  const handleFirstVisibleItemChanged = useCallback(
    ({ item }: { item: ThreadListItem }) => {
      setStickyDate(
        item.kind === "reply" ? formatDateDivider(item.message.createdAt) : null
      )
      onHeadingVisibleChange?.(item.kind === "heading")
    },
    [onHeadingVisibleChange]
  )

  const openingPositionRef = useRef<{
    listKey: string
    position?: { index: number; viewOffset: number; viewPosition: number }
    resolved: boolean
  } | null>(null)
  if (openingPositionRef.current?.listKey !== listKey) {
    openingPositionRef.current = { listKey, resolved: false }
  }
  if (!openingPositionRef.current.resolved) {
    let latestCompletedLorReply: Message | undefined
    for (let index = orderedMessages.length - 1; index >= 0; index -= 1) {
      const message = orderedMessages[index]
      if (
        message &&
        message.status !== "pending" &&
        message.lorTriggerMessageId
      ) {
        latestCompletedLorReply = message
        break
      }
    }
    const triggerId = latestCompletedLorReply?.lorTriggerMessageId
    const anchorIndex = triggerId
      ? items.findIndex(
          (item) =>
            (item.kind === "root" || item.kind === "reply") &&
            item.message.id === triggerId
        )
      : -1
    openingPositionRef.current = {
      listKey,
      position:
        anchorIndex >= 0
          ? { index: anchorIndex, viewOffset: 64, viewPosition: 0 }
          : undefined,
      resolved: anchorIndex >= 0 || !isRefreshing,
    }
  }
  const openingPosition = openingPositionRef.current?.position
  const openingScrollerKey = openingPosition
    ? `${listKey}:anchor-${openingPosition.index}`
    : `${listKey}:end`

  useEffect(() => {
    if (!jumpTargetId) return
    const index = items.findIndex(
      (item) =>
        (item.kind === "reply" || item.kind === "root") &&
        item.message.id === jumpTargetId
    )
    if (index < 0) return
    void listRef.current?.scrollToIndex({
      animated: true,
      index,
      viewPosition: 0.5,
    })
    const timeout = setTimeout(() => setJumpTargetId(null), 3500)
    return () => clearTimeout(timeout)
  }, [items, jumpTargetId])

  const replyToSelectedMessage = () => {
    if (!selectedMessage) return
    const message = selectedMessage
    setSelectedMessage(null)
    onReply?.(message)
  }

  const forwardSelectedMessage = () => {
    if (!selectedMessage) return
    const message = selectedMessage
    setSelectedMessage(null)
    onForward?.(message)
  }

  const jumpToMessage = useCallback(
    async (messageId: string) => {
      setJumpTargetId(messageId)
      const alreadyLoaded = items.some(
        (item) =>
          (item.kind === "reply" || item.kind === "root") &&
          item.message.id === messageId
      )
      if (alreadyLoaded) return
      const loaded = await onLoadAround(messageId)
      if (!loaded) setJumpTargetId(null)
    },
    [items, onLoadAround]
  )

  useEffect(() => {
    if (!focusMessageId || externalFocusRef.current === focusMessageId) return
    externalFocusRef.current = focusMessageId
    void jumpToMessage(focusMessageId)
  }, [focusMessageId, jumpToMessage])

  return (
    <>
      <View className="relative flex-1">
        <MobileMessageScroller
          // A session reads from the top like a document. Bottom-aligned,
          // a short one started above the composer and climbed a line at a
          // time while the reply streamed.
          alignItemsAtEnd={layout !== "document"}
          key={openingScrollerKey}
          ref={listRef}
          className="flex-1 bg-background"
          data={items}
          estimatedItemSize={96}
          getItemType={(item) => item.kind}
          initialScrollAtEnd={!openingPosition}
          initialScrollIndex={openingPosition}
          isLorResponding={
            root?.status === "pending" ||
            messages.some((message) => message.status === "pending")
          }
          keyboardProps={keyboardProps}
          keyExtractor={(item) => {
            if (item.kind === "reply" || item.kind === "root") {
              return `${item.kind}-${messageKey(item.message)}`
            }
            if (item.kind === "rewound") return `rewound-${item.group.event.id}`
            return item.kind
          }}
          newestItemKey={newestKey ?? `root-${root?.id}`}
          onFirstVisibleItemChanged={handleFirstVisibleItemChanged}
          onStartReached={() => {
            // Don't auto-retry after a failed page — that's the Try again button.
            if (hasOlder && !isLoadingOlder && !paginationError) onLoadOlder()
          }}
          onStartReachedThreshold={0.25}
          renderItem={({ item }) => {
            if (item.kind === "heading") return <View>{heading}</View>
            if (item.kind === "rewound") {
              return (
                <RewoundTurnsRow
                  expanded={item.open}
                  group={item.group}
                  onToggle={() => toggleGroup(item.group.event.id)}
                />
              )
            }
            if (item.kind === "root") {
              const canManageMessage =
                Boolean(currentUserId) &&
                item.message.authorId === currentUserId &&
                !isOptimisticMessage(item.message)
              const accessibilityActions = onReply
                ? [{ label: "Reply", name: "reply" }]
                : []
              if (canManageMessage && item.message.content?.trim() && onEdit) {
                accessibilityActions.push({
                  label: "Edit message",
                  name: "edit",
                })
              }
              if (canManageMessage && onDelete) {
                accessibilityActions.push({
                  label: "Delete message",
                  name: "delete",
                })
              }
              return (
                <Pressable
                  accessibilityActions={accessibilityActions}
                  accessibilityHint="Opens message actions"
                  accessibilityLabel={`Message from ${messageDisplayName(item.message)}`}
                  delayLongPress={350}
                  onAccessibilityAction={(event) => {
                    if (event.nativeEvent.actionName === "reply") {
                      onReply?.(item.message)
                      return
                    }
                    if (event.nativeEvent.actionName === "edit") {
                      onEdit?.(item.message)
                      return
                    }
                    if (event.nativeEvent.actionName === "delete") {
                      onDelete?.(item.message)
                    }
                  }}
                  onLongPress={() => handleLongPress(item.message)}
                >
                  <ThreadRootMessage
                    avatarColorByUserId={avatarColorByUserId}
                    isActionHighlighted={
                      highlightedMessageId === item.message.id
                    }
                    isHighlighted={
                      jumpTargetId === item.message.id ||
                      replyingToId === item.message.id ||
                      editingMessageId === item.message.id
                    }
                    message={item.message}
                    onJumpToMessage={(messageId) =>
                      void jumpToMessage(messageId)
                    }
                    onPressAuthor={onPressAuthor}
                    onToggleReaction={(message, emoji) =>
                      onToggleReaction?.(message.id, emoji)
                    }
                  />
                </Pressable>
              )
            }
            if (item.kind === "count") {
              const label = `${totalReplyCount} ${
                totalReplyCount === 1 ? "reply" : "replies"
              }`
              return (
                <View className="flex-row items-center gap-three px-four pb-two pt-three">
                  <Text className="text-xs font-medium text-muted">
                    {label}
                  </Text>
                  <View className="h-px flex-1 bg-separator" />
                </View>
              )
            }
            if (item.kind === "pagination") {
              return (
                <View className="min-h-14 items-center justify-center px-four py-two">
                  {isLoadingOlder ? (
                    <Spinner
                      accessibilityLabel="Loading older replies"
                      size="sm"
                    />
                  ) : paginationError ? (
                    <View className="items-center gap-two">
                      <Text className="text-center text-sm text-danger">
                        {paginationError}
                      </Text>
                      <Button onPress={onLoadOlder} size="sm" variant="ghost">
                        Try again
                      </Button>
                    </View>
                  ) : null}
                </View>
              )
            }

            const { message, replyIndex, history } = item
            const historyClassName = history
              ? `mx-four border-x border-border bg-surface-secondary ${
                  history === "last"
                    ? "mb-three rounded-b-xl border-b pb-three"
                    : ""
                }`
              : ""
            const older = orderedMessages[replyIndex - 1]
            // The oldest loaded reply compares against the root only once all
            // older replies are loaded — unloaded days may sit in between. A
            // session has no root; its heading shows when it started.
            const showDate = older
              ? !areMessagesOnSameDay(message.createdAt, older.createdAt)
              : !hasOlder &&
                root !== null &&
                !areMessagesOnSameDay(message.createdAt, root.createdAt)
            // A loop or automation run in a session: a muted line, not a
            // message (its content is the payload Lor reads).
            if (message.type === "event") {
              return (
                <View className={historyClassName}>
                  {showDate ? (
                    <MessageDateDivider date={message.createdAt} />
                  ) : null}
                  <ChannelEventRow
                    events={[message]}
                    layout={layout}
                    resolveUserName={resolveUserName}
                  />
                </View>
              )
            }
            const showHeader =
              !older ||
              message.type === "reply" ||
              older.authorId !== message.authorId ||
              older.type === "event" ||
              new Date(message.createdAt).getTime() -
                new Date(older.createdAt).getTime() >
                MESSAGE_GROUP_WINDOW_MS
            const canManageMessage =
              Boolean(currentUserId) &&
              message.authorId === currentUserId &&
              !isOptimisticMessage(message)
            const accessibilityActions = onReply
              ? [{ label: "Reply", name: "reply" }]
              : []
            if (canManageMessage && message.content?.trim() && onEdit) {
              accessibilityActions.push({
                label: "Edit message",
                name: "edit",
              })
            }
            if (canManageMessage && onDelete) {
              accessibilityActions.push({
                label: "Delete message",
                name: "delete",
              })
            }
            // The reply's action row sits inside this element, which VoiceOver
            // reads as one: its actions are offered here too.
            const lorActions = lorTurns.finished(message)
            if (
              lorActions &&
              onFork &&
              !forkingMessageId &&
              lorTurns.canFork(message)
            ) {
              accessibilityActions.push({
                label: "Fork from here",
                name: "fork",
              })
            }
            if (lorActions && onRewind && lorTurns.canRewind(message)) {
              accessibilityActions.push({
                label: "Rewind to here",
                name: "rewind",
              })
            }
            if (lorActions) {
              accessibilityActions.push({ label: "More actions", name: "more" })
            }

            return (
              <Pressable
                accessibilityActions={accessibilityActions}
                accessibilityHint="Opens message actions"
                accessibilityLabel={`Message from ${messageDisplayName(message)}`}
                delayLongPress={350}
                onAccessibilityAction={(event) => {
                  if (event.nativeEvent.actionName === "reply") {
                    onReply?.(message)
                    return
                  }
                  if (event.nativeEvent.actionName === "edit") {
                    onEdit?.(message)
                    return
                  }
                  if (event.nativeEvent.actionName === "delete") {
                    onDelete?.(message)
                    return
                  }
                  if (event.nativeEvent.actionName === "fork") {
                    confirmFork(message)
                    return
                  }
                  if (event.nativeEvent.actionName === "rewind") {
                    confirmRewind(message)
                    return
                  }
                  if (event.nativeEvent.actionName === "more") {
                    setSelectedMessage(message)
                  }
                }}
                onLongPress={() => handleLongPress(message)}
              >
                <View className={historyClassName}>
                  {showDate ? (
                    <MessageDateDivider date={message.createdAt} />
                  ) : null}
                  <MessageRow
                    avatarColorByUserId={avatarColorByUserId}
                    isActionHighlighted={highlightedMessageId === message.id}
                    isHighlighted={
                      jumpTargetId === message.id ||
                      replyingToId === message.id ||
                      editingMessageId === message.id
                    }
                    message={message}
                    onJumpToMessage={(messageId) =>
                      void jumpToMessage(messageId)
                    }
                    onPressAuthor={onPressAuthor}
                    onToggleReaction={(message, emoji) =>
                      onToggleReaction?.(message.id, emoji)
                    }
                    layout={layout}
                    showHeader={showHeader}
                    footer={
                      lorTurns.finished(message) ? (
                        <LorReplyActions
                          forking={forkingMessageId === message.id}
                          message={message}
                          onFork={
                            onFork &&
                            lorTurns.canFork(message) &&
                            !forkingMessageId
                              ? () => confirmFork(message)
                              : undefined
                          }
                          onForward={
                            onForward && canForwardMessage(message)
                              ? () => onForward(message)
                              : undefined
                          }
                          onMore={() => setSelectedMessage(message)}
                          onReply={onReply ? () => onReply(message) : undefined}
                        />
                      ) : undefined
                    }
                  />
                </View>
              </Pressable>
            )
          }}
          // Always mounted: LegendList keeps a removed footer's last size, which
          // left a gap under the first reply.
          ListFooterComponent={
            <View>
              {messages.length === 0 && !heading ? (
                <View className="items-center px-five py-eight">
                  <Text className="text-sm font-medium text-muted">
                    No replies yet
                  </Text>
                </View>
              ) : null}
              {footer}
            </View>
          }
          showsVerticalScrollIndicator={false}
        />
        {stickyDate ? (
          <Animated.View
            className="absolute inset-x-0 top-two items-center"
            entering={FadeInUp.duration(200)}
            exiting={FadeOutUp.duration(200)}
            pointerEvents="none"
          >
            <DatePill className="shadow-sm" label={stickyDate} />
          </Animated.View>
        ) : null}
      </View>
      <MessageActionMenu
        message={selectedMessage}
        onOpenChange={(isOpen) => {
          if (!isOpen) setSelectedMessage(null)
        }}
        onReply={onReply ? replyToSelectedMessage : undefined}
        onForward={
          onForward && selectedMessage && canForwardMessage(selectedMessage)
            ? forwardSelectedMessage
            : undefined
        }
        onEdit={
          selectedMessage &&
          currentUserId === selectedMessage.authorId &&
          !isOptimisticMessage(selectedMessage) &&
          selectedMessage.content?.trim()
            ? onEdit
            : undefined
        }
        onDelete={
          selectedMessage &&
          currentUserId === selectedMessage.authorId &&
          !isOptimisticMessage(selectedMessage)
            ? onDelete
            : undefined
        }
        onToggleReaction={(message, emoji) =>
          onToggleReaction?.(message.id, emoji)
        }
        onTogglePin={onTogglePin}
        onFork={
          onFork &&
          !forkingMessageId &&
          selectedMessage &&
          lorTurns.canFork(selectedMessage)
            ? () => {
                const message = selectedMessage
                setSelectedMessage(null)
                confirmFork(message)
              }
            : undefined
        }
        onRewind={
          onRewind && selectedMessage && lorTurns.canRewind(selectedMessage)
            ? () => {
                const message = selectedMessage
                setSelectedMessage(null)
                confirmRewind(message)
              }
            : undefined
        }
        onRemoveEmbed={
          selectedMessage &&
          !isOptimisticMessage(selectedMessage) &&
          (canRemoveOthersEmbeds || currentUserId === selectedMessage.authorId)
            ? onRemoveEmbed
            : undefined
        }
      />
    </>
  )
}

export function ThreadMessageListSkeleton() {
  return (
    <View className="flex-1 gap-five bg-background px-four pt-five">
      <View className="gap-three">
        <View className="flex-row items-center gap-three">
          <Skeleton className="h-12 w-12" />
          <View className="gap-two">
            <Skeleton className="h-[14px] w-[110px] rounded-full" />
            <Skeleton className="h-3 w-[130px] rounded-full" />
          </View>
        </View>
        <View className="gap-two">
          <Skeleton className="h-3 w-[88%] rounded-full" />
          <Skeleton className="h-3 w-[54%] rounded-full" />
        </View>
      </View>
      <View className="flex-row items-center gap-three py-two">
        <Skeleton className="h-3 w-14 rounded-full" />
        <Skeleton className="h-px flex-1 rounded-full" />
      </View>
      {[0, 1, 2].map((item) => (
        <View className="flex-row gap-three" key={item}>
          <Skeleton className="h-10 w-10" />
          <View className="flex-1 gap-two pt-[2px]">
            <Skeleton className="h-[14px] w-[96px] rounded-full" />
            <Skeleton
              className={`${item % 2 ? "w-[58%]" : "w-[78%]"} h-3 rounded-full`}
            />
          </View>
        </View>
      ))}
    </View>
  )
}
