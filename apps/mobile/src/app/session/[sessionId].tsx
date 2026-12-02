import { router, useLocalSearchParams } from "expo-router"
import { View } from "react-native"
import { ThreadView } from "@/components/thread-view"
import { Screen } from "@/components/ui/screen"
import { ScreenHeader } from "@/components/ui/screen-header"
import { Skeleton } from "@/components/ui/skeleton"
import { StatePanel } from "@/components/ui/state-panel"
import { useWorkspace } from "@/context/workspace-context"
import {
  useAgentSession,
  useAgentSessionUpdates,
} from "@/hooks/use-agent-session"
import { WorkspaceAgentsProvider } from "@/hooks/use-channel-agent"

export default function SessionScreen() {
  // `focusMessageId`: a forward, search result or pin lands on its message.
  const { sessionId, focusMessageId } = useLocalSearchParams<{
    sessionId: string
    focusMessageId?: string
  }>()
  const { workspace } = useWorkspace()
  const { data, error } = useAgentSession(sessionId ?? "")
  useAgentSessionUpdates(sessionId ?? "")
  const goBack = () => {
    if (router.canGoBack()) router.back()
    else router.replace("/")
  }

  return (
    <Screen className="bg-background" edges={["top", "bottom"]}>
      {data ? (
        <WorkspaceAgentsProvider
          channelId={data.session.channelId}
          workspaceSlug={workspace?.slug}
        >
          <ThreadView
            channelId={data.session.channelId}
            focusMessageId={focusMessageId}
            session={data.session}
            sessionPending={data.pending === true}
            startedByAgentId={data.startedByAgentId}
            threadRootId={data.session.threadRootId}
          />
        </WorkspaceAgentsProvider>
      ) : error ? (
        <>
          <ScreenHeader title="" />
          <StatePanel
            action={{ label: "Go back", onPress: goBack }}
            className="flex-1"
            detail="It may have been deleted, or it didn't start."
            status="danger"
            title="Session unavailable"
          />
        </>
      ) : (
        // The session's bar and the shape of its transcript at once, not a
        // spinner on a bare screen.
        <>
          <ScreenHeader title="" />
          <View
            accessibilityLabel="Loading session"
            className="flex-1 gap-five px-four pt-five"
          >
            <View className="gap-two">
              <Skeleton className="h-6 w-[64%] rounded-full" />
              <Skeleton className="h-3 w-[40%] rounded-full" />
            </View>
            {[0, 1, 2].map((item) => (
              <View className="flex-row gap-three" key={item}>
                <Skeleton className="size-7 rounded-full" />
                <View className="flex-1 gap-two pt-[2px]">
                  <Skeleton
                    className={`${item % 2 ? "w-[58%]" : "w-[86%]"} h-3 rounded-full`}
                  />
                  <Skeleton
                    className={`${item % 2 ? "w-[36%]" : "w-[70%]"} h-3 rounded-full`}
                  />
                </View>
              </View>
            ))}
          </View>
        </>
      )}
    </Screen>
  )
}
