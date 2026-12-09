import { authClient } from "@repo/auth/client"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { createFileRoute } from "@tanstack/react-router"
import { useCallback, useEffect, useMemo } from "react"
import { useDropzone } from "react-dropzone"
import { ChatDock } from "@/components/chat/chat-dock"
import { ChatSkeleton } from "@/components/chat/chat-skeleton"
import { MessageInput } from "@/components/chat/composer/message-input"
import { DropZoneOverlay } from "@/components/chat/drop-zone-overlay"
import { ChatHeader } from "@/components/chat/header"
import { CHAT_DOCK_COLUMN, MessageList } from "@/components/chat/message-list"
import { useSocket } from "@/context/socket-context"
import { useAutoMarkRead } from "@/hooks/use-auto-mark-read"
import { useChannelMessages } from "@/hooks/use-channel-messages"
import { useFileUpload } from "@/hooks/use-file-upload"
import { useMessageDeletion } from "@/hooks/use-message-deletion"
import { useMessageEditing } from "@/hooks/use-message-editing"
import { useMessageReactions } from "@/hooks/use-message-reactions"
import { useMessageSending } from "@/hooks/use-message-sending"
import { useRealtimeRoom } from "@/hooks/use-realtime-room"
import { useReplyState } from "@/hooks/use-reply-state"
import { useTypingIndicator } from "@/hooks/use-typing-indicator"
import { apiClient } from "@/lib/api-client"
import type { ListDMsResponse } from "@/lib/api-types"

type DMSearchParams = {
  msgId?: string
}

export const Route = createFileRoute("/_authenticated/dms/$dmId")({
  component: DMConversation,
  validateSearch: (search: Record<string, unknown>): DMSearchParams => ({
    msgId: typeof search.msgId === "string" ? search.msgId : undefined,
  }),
})

function DMConversation() {
  const { dmId } = Route.useParams()
  const { msgId } = Route.useSearch()
  const navigate = Route.useNavigate()
  const socket = useSocket()
  useAutoMarkRead(dmId)
  const queryClient = useQueryClient()
  const { data: session } = authClient.useSession()
  const currentUserId = session?.user.id

  const { data: dm, isPending } = useQuery({
    queryKey: ["dms", dmId],
    queryFn: async () => {
      const res = await apiClient.v1.dms[":dmId"].$get({ param: { dmId } })
      if (!res.ok) throw new Error("Failed to fetch DM")
      return res.json()
    },
  })

  const fetchMessagesPage = useCallback(
    async (params: {
      around?: string
      before?: string
      after?: string
      limit: number
    }) => {
      const query: Record<string, string> = { limit: String(params.limit) }
      if (params.around) query.around = params.around
      if (params.before) query.before = params.before
      if (params.after) query.after = params.after
      const res = await apiClient.v1.dms[":dmId"].messages.$get({
        param: { dmId },
        query,
      })
      if (!res.ok) throw new Error("Failed to fetch messages")
      return res.json()
    },
    [dmId]
  )

  const { handleSend, pendingNonces } = useMessageSending({
    socket,
    queryClient,
    channelId: dmId,
    currentUser: session?.user,
  })
  // Your send moves this DM to the top of the DM list with its preview
  // before the server answers; other people's messages refresh the list
  // from the socket (DMList).
  const sessionUser = session?.user
  const sendAndPreview = useCallback(
    (content: string, options?: Parameters<typeof handleSend>[1]) => {
      const nonce = handleSend(content, options)
      if (!nonce || !sessionUser || !content) return nonce
      queryClient.setQueryData<ListDMsResponse>(["dms"], (list) => {
        const dm = list?.data.find((item) => item.id === dmId)
        if (!list || !dm) return list
        const lastMessage = {
          id: nonce,
          content,
          createdAt: new Date().toISOString(),
          author: {
            id: sessionUser.id,
            name: sessionUser.name,
            image: sessionUser.image ?? null,
          },
        }
        return {
          ...list,
          data: [
            { ...dm, lastMessage },
            ...list.data.filter((item) => item.id !== dmId),
          ],
        }
      })
      return nonce
    },
    [handleSend, sessionUser, queryClient, dmId]
  )

  const {
    messages,
    isLoading: messagesLoading,
    fetchOlder,
    fetchNewer,
    hasOlder,
    hasNewer,
    isFetchingOlder,
    isFetchingNewer,
    isAtPresent,
    pendingCount,
    clearPending,
  } = useChannelMessages({
    channelId: dmId,
    anchor: msgId,
    // A DM is always a conversation: its messages load alongside its details.
    fetchPage: fetchMessagesPage,
    socket,
    pendingNoncesRef: pendingNonces,
  })

  const handleJumpToPresent = useCallback(() => {
    clearPending()
    void navigate({ search: {}, replace: true })
  }, [clearPending, navigate])

  const handleJumpToMessage = useCallback(
    (messageId: string) => {
      void navigate({ search: { msgId: messageId } })
    },
    [navigate]
  )

  useRealtimeRoom(socket, "channel", dmId)

  const { handleReact } = useMessageReactions({
    socket,
    queryClient,
    channelId: dmId,
    currentUserId,
    currentUserName: session?.user.name,
  })

  const { handleDelete } = useMessageDeletion({
    socket,
    queryClient,
    channelId: dmId,
  })

  const { handleEdit, editLastOwnMessage } = useMessageEditing({
    socket,
    queryClient,
    channelId: dmId,
  })

  const { replyingTo, setReplyingTo, clearReply } = useReplyState()

  const { typingUsers, emitTyping } = useTypingIndicator({
    socket,
    channelId: dmId,
    currentUserId,
  })

  // Clear reply state when switching DMs
  useEffect(() => {
    clearReply()
  }, [dmId, clearReply])

  const fileUpload = useFileUpload(dmId)

  const onDrop = useCallback(
    (acceptedFiles: File[]) => {
      if (acceptedFiles.length > 0) {
        void fileUpload.addFiles(acceptedFiles)
      }
    },
    [fileUpload.addFiles]
  )

  const { getRootProps, isDragActive } = useDropzone({
    onDrop,
    noClick: true,
    noKeyboard: true,
  })

  // MessageItem is memoized — keep this array referentially stable so route
  // re-renders (typing indicators, new messages) don't re-render every row.
  const mentionCandidates = useMemo(
    () =>
      (dm?.members ?? []).map((member) => ({
        id: member.id,
        label: member.name,
        name: member.name,
        image: member.image,
        search: member.name,
      })),
    [dm?.members]
  )
  const typingPersonOf = useCallback(
    (userId: string) => {
      const person = mentionCandidates.find((item) => item.id === userId)
      return person
        ? { name: person.name, image: person.image ?? null }
        : undefined
    },
    [mentionCandidates]
  )

  // Stable for the memoized composer, so typing indicators and new messages
  // don't re-render it.
  const context = useMemo(() => {
    if (!dm) return null
    return dm.type === "group_dm"
      ? {
          type: "group_dm" as const,
          name:
            dm.name ??
            (dm.members
              .map((m) => m.name?.trim() ?? "")
              .filter((name) => name.length > 0)
              .join(", ") ||
              "Unknown group"),
          memberCount: dm.members.length,
        }
      : {
          type: "dm" as const,
          name: dm.members[0]?.name ?? "Unknown",
          avatarUrl: dm.members[0]?.image ?? undefined,
        }
  }, [dm])

  if (isPending) {
    return <ChatSkeleton />
  }

  if (!context) {
    return (
      <div className="flex flex-1 items-center justify-center">
        <span className="text-sm text-muted-foreground">
          Conversation not found
        </span>
      </div>
    )
  }

  return (
    <div
      {...getRootProps()}
      className="relative flex h-full flex-col overflow-hidden"
    >
      <DropZoneOverlay isDragActive={isDragActive} />
      <ChatHeader context={context} channelId={dmId} />
      <MessageList
        key={dmId}
        context={context}
        messages={messages}
        hasOlder={hasOlder}
        onLoadOlder={() => fetchOlder()}
        isFetchingOlder={isFetchingOlder}
        hasNewer={hasNewer}
        onLoadNewer={() => fetchNewer()}
        isFetchingNewer={isFetchingNewer}
        pendingCount={pendingCount}
        onJumpToPresent={isAtPresent ? undefined : handleJumpToPresent}
        scrollTargetId={msgId}
        onJumpToMessage={handleJumpToMessage}
        replyingToId={replyingTo?.id ?? null}
        currentUserId={currentUserId}
        onReact={handleReact}
        onReply={setReplyingTo}
        onDelete={handleDelete}
        onEdit={handleEdit}
        mentionCandidates={mentionCandidates}
        isLoading={messagesLoading}
      />
      <div className={CHAT_DOCK_COLUMN}>
        <ChatDock typers={typingUsers} personOf={typingPersonOf} />
        <MessageInput
          // One editor, draft and undo history per DM. Prefixed: the
          // sibling MessageList is keyed by the same id, and duplicate keys
          // leave every visited DM's message list mounted.
          key={`composer:${dmId}`}
          draftKey={`dm:${dmId}`}
          context={context}
          onSend={sendAndPreview}
          currentUserId={currentUserId}
          mentionCandidates={mentionCandidates}
          replyingTo={replyingTo}
          onCancelReply={clearReply}
          pendingAttachments={fileUpload.attachments}
          addFiles={fileUpload.addFiles}
          removeAttachment={fileUpload.removeAttachment}
          clearAttachments={fileUpload.clearAttachments}
          getUploadedAttachments={fileUpload.getUploadedAttachments}
          isUploading={fileUpload.isUploading}
          onTyping={emitTyping}
          onEditLast={editLastOwnMessage}
        />
      </div>
    </div>
  )
}
