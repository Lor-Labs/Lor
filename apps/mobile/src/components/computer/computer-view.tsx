import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon"
import ArrowDown02Icon from "@hugeicons/core-free-icons/ArrowDown02Icon"
import ArrowLeft02Icon from "@hugeicons/core-free-icons/ArrowLeft02Icon"
import ArrowRight02Icon from "@hugeicons/core-free-icons/ArrowRight02Icon"
import ArrowUp02Icon from "@hugeicons/core-free-icons/ArrowUp02Icon"
import BrowserIcon from "@hugeicons/core-free-icons/BrowserIcon"
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon"
import Globe02Icon from "@hugeicons/core-free-icons/Globe02Icon"
import KeyboardIcon from "@hugeicons/core-free-icons/KeyboardIcon"
import OrientationLandscapeToPotraitIcon from "@hugeicons/core-free-icons/OrientationLandscapeToPotraitIcon"
import OrientationPotraitToLandscapeIcon from "@hugeicons/core-free-icons/OrientationPotraitToLandscapeIcon"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react-native"
import type { ComputerViewEnd, ComputerViewState } from "@repo/realtime-types"
import { faceColor } from "@repo/utils/faces"
import { useQueryClient } from "@tanstack/react-query"
import * as Clipboard from "expo-clipboard"
import { Image } from "expo-image"
import * as Network from "expo-network"
import * as ScreenOrientation from "expo-screen-orientation"
import * as SecureStore from "expo-secure-store"
import { StatusBar } from "expo-status-bar"
import { useToast } from "heroui-native/toast"
import { memo, useCallback, useEffect, useRef, useState } from "react"
import {
  AppState,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native"
import {
  KeyboardAvoidingView,
  KeyboardEvents,
} from "react-native-keyboard-controller"
import Animated, {
  type CSSStyle,
  cancelAnimation,
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated"
import { useSafeAreaInsets } from "react-native-safe-area-context"
import { AgentCreature } from "@/components/agent-creature"
import ComputerScreen, {
  type ComputerScreenRef,
  type ScreenStage,
} from "@/components/computer/computer-screen"
import { ViewerPointers } from "@/components/computer/viewer-pointers"
import { Avatar } from "@/components/ui/avatar"
import { triggerHaptic } from "@/components/ui/haptics"
import { PressableScale } from "@/components/ui/pressable-scale"
import { useSocket, useSocketConnected } from "@/context/socket-context"
import { agentCreature, type WorkspaceAgent } from "@/hooks/use-agents"
import { chatComputersKey } from "@/hooks/use-chat-computers"
import { useWorkspaceMembers } from "@/hooks/use-workspace-members"
import { authClient } from "@/lib/auth-client"
import { CSS_EASE_OUT, SWAP_ENTER, SWAP_EXIT } from "@/lib/motion"
import {
  base64ToBytes,
  bytesToBase64,
  concatBytes,
  KEYSYM,
  keyEvent,
  keyPress,
  plainText,
  typeText,
} from "@/lib/rfb-input"
import wallpaper from "../../../assets/images/computer-wallpaper.jpg"

// An agent's computer across the whole phone (LOR-175, the Paper file "Agent
// computer view", page Mobile; web's is computer-overlay): the live screen
// in a frame, with the control on a tab that hangs from it. The frame and
// tab take the agent's colour while this person has control. Opening it
// wakes a sleeping computer. Always dark, like the photo viewer.

const BG = "#0A0909"
const SURFACE = "#161514"
const LINE = "#222120"
const PICKED = "#2B2A28"
const INK = "#ECEBE9"
const MUTED = "#9A9895"
// A control on the agent's colour.
const ON_COLOR = "rgba(0, 0, 0, 0.22)"
const RING = 4
const RAIL = 120
// Until the screen reports its own size.
const DEFAULT_ASPECT = 16 / 9
// The screen Chrome is on, shown first.
const BROWSER_SCREEN = "default"
const HINT_KEY = "lor.computer-touch-hint"
const HINT_FOR_MS = 9_000
const PASTE_MAX = 4_000

type Phase =
  // `switching`: to another screen of a computer already on show.
  | { at: "opening"; switching: boolean }
  | { at: "live" }
  | { at: "ended"; reason: ComputerViewEnd }
  | { at: "failed"; message: string }

// The screen's bytes for the page, until it is ready for them.
type Feed = {
  session: number
  ready: boolean
  queue: Uint8Array[]
  timer: ReturnType<typeof setTimeout> | null
}

let sessions = 0

const COLOR_CHANGE: CSSStyle<ViewStyle> = {
  transitionProperty: "backgroundColor",
  transitionDuration: 200,
  transitionTimingFunction: CSS_EASE_OUT,
}

const SCREEN_DOM = {
  style: { flex: 1 },
  scrollEnabled: false,
  bounces: false,
  contentInsetAdjustmentBehavior: "never",
  automaticallyAdjustContentInsets: false,
  showsHorizontalScrollIndicator: false,
  showsVerticalScrollIndicator: false,
  hideKeyboardAccessoryView: true,
} as const

// Its props reach the page each time it renders, so it renders only when
// one of them changes.
const Screen = memo(ComputerScreen)

function seenHint() {
  try {
    return SecureStore.getItem(HINT_KEY) === "1"
  } catch {
    return true
  }
}

// Where the tab meets the frame: a square with a quarter circle cut from one
// corner, so the two read as one piece.
function Fillet({
  color,
  cut,
  size = 18,
  style,
}: {
  color: string
  cut: "tl" | "tr" | "bl" | "br"
  size?: number
  style?: ViewStyle
}) {
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        { width: size, height: size, overflow: "hidden" },
        COLOR_CHANGE,
        { backgroundColor: color },
        style,
      ]}
    >
      <View
        style={{
          position: "absolute",
          width: size * 2,
          height: size * 2,
          borderRadius: size,
          backgroundColor: BG,
          left: cut === "tl" || cut === "bl" ? -size : 0,
          top: cut === "tl" || cut === "tr" ? -size : 0,
        }}
      />
    </Animated.View>
  )
}

function BarButton({
  icon,
  label,
  onPress,
}: {
  icon: IconSvgElement
  label: string
  onPress: () => void
}) {
  return (
    <PressableScale
      accessibilityLabel={label}
      accessibilityRole="button"
      className="size-11 items-center justify-center rounded-[14px]"
      onPress={onPress}
      scale={0.94}
      style={styles.surface}
    >
      <HugeiconsIcon color={INK} icon={icon} size={20} strokeWidth={2} />
    </PressableScale>
  )
}

// The bar that slides along while the computer wakes.
function WakingBar() {
  const reduced = useReducedMotion()
  const at = useSharedValue(0)
  useEffect(() => {
    if (reduced) return
    at.value = withRepeat(
      withTiming(1, { duration: 1400, easing: Easing.inOut(Easing.ease) }),
      -1
    )
    return () => cancelAnimation(at)
  }, [reduced, at])
  const style = useAnimatedStyle(() => ({
    transform: [{ translateX: -56 + at.value * 196 }],
  }))
  return (
    <View style={styles.wakingTrack}>
      <Animated.View style={[styles.wakingBar, style]} />
    </View>
  )
}

function HintLine({
  fingers,
  title,
  detail,
}: {
  fingers: 1 | 2
  title: string
  detail: string
}) {
  return (
    <View className="flex-row items-start gap-three">
      <View
        className="size-8 flex-row items-center justify-center gap-one rounded-[10px]"
        style={{ backgroundColor: PICKED }}
      >
        <View style={styles.finger} />
        {fingers === 2 ? <View style={styles.finger} /> : null}
      </View>
      <View className="min-w-0 flex-1 gap-[2px]">
        <Text className="text-[15px] font-semibold" style={{ color: INK }}>
          {title}
        </Text>
        <Text className="text-[13px] leading-[18px]" style={{ color: MUTED }}>
          {detail}
        </Text>
      </View>
    </View>
  )
}

export function ComputerView({
  channelId,
  workspaceSlug,
  agents,
  agentId,
  onAgentChange,
  onClose,
}: {
  channelId: string
  workspaceSlug: string
  // The chat's agents that have a computer.
  agents: WorkspaceAgent[]
  agentId: string
  onAgentChange: (agentId: string) => void
  onClose: () => void
}) {
  const socket = useSocket()
  const connected = useSocketConnected()
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const { data: auth } = authClient.useSession()
  const me = auth?.user.id
  const { members } = useWorkspaceMembers(workspaceSlug)
  const frame = useWindowDimensions()
  const insets = useSafeAreaInsets()
  const landscape = frame.width > frame.height
  const agent = agents.find((item) => item.id === agentId) ?? agents[0]

  const [phase, setPhase] = useState<Phase>({ at: "opening", switching: false })
  const [view, setView] = useState<ComputerViewState | null>(null)
  // The screen picked, for the agent it was picked on: another agent's
  // computer opens at its browser.
  const [picked, setPicked] = useState<{ agentId: string; screen: string }>()
  const screenId =
    picked && picked.agentId === agent?.id ? picked.screen : BROWSER_SCREEN
  // The agent whose computer is on show, and whether its screen has come.
  const shown = useRef<{ agentId: string; live: boolean } | null>(null)
  const [aspect, setAspect] = useState(DEFAULT_ASPECT)
  // Raised to open the view again (after it went to sleep, or a lost link).
  const [attempt, setAttempt] = useState(0)
  // A dropped link is opened again once, quietly, until a screen shows.
  const retried = useRef(false)
  // The view the page shows: 0 while there is none.
  const [session, setSession] = useState(0)
  // How many times the server has said who has control and which screens
  // there are: a refused take only undoes itself when nothing newer came.
  const serverStates = useRef(0)
  const screenRef = useRef<ComputerScreenRef>(null)
  const feed = useRef<Feed | null>(null)
  // Leaving the app closes the view, which hands control back.
  const [here, setHere] = useState(AppState.currentState !== "background")
  const [quality, setQuality] = useState(6)
  const [forcedLandscape, setForcedLandscape] = useState(false)
  const [typing, setTyping] = useState(false)
  const [ctrl, setCtrl] = useState(false)
  const [hint, setHint] = useState(false)
  const inputRef = useRef<TextInput>(null)
  const typed = useRef("")

  const mine = Boolean(me && view?.controller?.userId === me)
  const live = phase.at === "live"
  const driving = mine && live
  const drivingRef = useRef(driving)
  drivingRef.current = driving

  // Only this view turns with the phone; the button forces it sideways for
  // people who keep rotation lock on. As the call screen share viewer.
  useEffect(() => {
    void ScreenOrientation.unlockAsync()
    return () => {
      void ScreenOrientation.lockAsync(
        ScreenOrientation.OrientationLock.PORTRAIT_UP
      )
    }
  }, [])
  const toggleLandscape = () => {
    triggerHaptic("selection")
    if (forcedLandscape) void ScreenOrientation.unlockAsync()
    else {
      void ScreenOrientation.lockAsync(
        ScreenOrientation.OrientationLock.LANDSCAPE
      )
    }
    setForcedLandscape(!forcedLandscape)
  }

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") setHere(false)
      else if (state === "active") setHere(true)
    })
    return () => subscription.remove()
  }, [])

  // A smaller picture over mobile data.
  useEffect(() => {
    let stopped = false
    const read = (state: Network.NetworkState) => {
      if (stopped) return
      setQuality(state.type === Network.NetworkStateType.CELLULAR ? 4 : 6)
    }
    void Network.getNetworkStateAsync()
      .then(read)
      .catch(() => undefined)
    const subscription = Network.addNetworkStateListener(read)
    return () => {
      stopped = true
      subscription.remove()
    }
  }, [])

  const flush = useCallback(() => {
    const current = feed.current
    if (!current) return
    current.timer = null
    if (!current.ready || current.queue.length === 0) return
    const push = screenRef.current?.push
    if (typeof push !== "function") {
      // The page has not said what it answers to yet.
      current.timer = setTimeout(flush, 30)
      return
    }
    push(current.session, bytesToBase64(concatBytes(current.queue.splice(0))))
  }, [])

  // Another computer or screen gets a quiet retry of its own.
  const showing = `${agent?.id}:${screenId}`
  useEffect(() => {
    if (showing) retried.current = false
  }, [showing])

  // `attempt` is here to open the view again.
  useEffect(() => {
    if (!socket || !agent) return
    // No connection, or the app left: the server has closed the view, and
    // it opens again from here when they are back.
    if (!connected || !here) {
      setPhase({ at: "opening", switching: true })
      return
    }
    let closed = false
    let acked = false
    sessions += 1
    const id = sessions
    // Who has control and the screens stay up through a change of screen.
    const sameAgent = shown.current?.agentId === agent.id
    if (!sameAgent) {
      shown.current = { agentId: agent.id, live: false }
      setView(null)
    }
    setPhase({ at: "opening", switching: Boolean(shown.current?.live) })
    const current: Feed = { session: id, ready: false, queue: [], timer: null }
    feed.current = current
    const onData = (data: ArrayBuffer | Uint8Array) => {
      // Before the answer the bytes are a view just closed (another screen).
      if (closed || !acked) return
      current.queue.push(
        data instanceof Uint8Array ? data : new Uint8Array(data)
      )
      // Everything that came in one go crosses to the page as one message.
      current.timer ??= setTimeout(flush, 0)
    }
    const onState = (state: ComputerViewState) => {
      // Before the answer it is the view just closed, as with the bytes.
      if (closed || !acked) return
      serverStates.current += 1
      setView(state)
    }
    const onEnded = ({ reason }: { reason: ComputerViewEnd }) => {
      if (closed) return
      if (reason !== "asleep" && !retried.current) {
        retried.current = true
        setAttempt((n) => n + 1)
        return
      }
      if (shown.current) shown.current.live = false
      // Over: its page is taken down, and nothing late from it (a screen
      // that came just now) brings the view back.
      feed.current = null
      setSession(0)
      setPhase({ at: "ended", reason })
    }
    socket.on("computer:view:data", onData)
    socket.on("computer:view:state", onState)
    socket.on("computer:view:ended", onEnded)
    socket.emit(
      "computer:view:open",
      {
        channelId,
        agentId: agent.id,
        ...(screenId === BROWSER_SCREEN ? {} : { screen: screenId }),
      },
      (result) => {
        if (closed) return
        void queryClient.invalidateQueries({
          queryKey: chatComputersKey(channelId),
        })
        if (!result.ok) {
          if (shown.current) shown.current.live = false
          setPhase({ at: "failed", message: result.error })
          return
        }
        acked = true
        setView(result.state)
        setSession(id)
      }
    )
    return () => {
      closed = true
      socket.off("computer:view:data", onData)
      socket.off("computer:view:state", onState)
      socket.off("computer:view:ended", onEnded)
      if (socket.connected) socket.emit("computer:view:close")
      if (current.timer) clearTimeout(current.timer)
      feed.current = null
      setSession(0)
    }
  }, [
    socket,
    connected,
    here,
    channelId,
    agent?.id,
    screenId,
    attempt,
    queryClient,
    flush,
  ])

  const onReady = useCallback(
    async (id: number) => {
      const current = feed.current
      if (!current || current.session !== id) return
      // The page started over (the phone took its memory back): its client
      // is new, and the computer's greeting went to the old one.
      if (current.ready) {
        setAttempt((n) => n + 1)
        return
      }
      current.ready = true
      flush()
    },
    [flush]
  )
  const onSend = useCallback(
    async (id: number, data: string) => {
      if (feed.current?.session !== id || !socket?.connected) return
      socket.emit("computer:view:data", base64ToBytes(data))
    },
    [socket]
  )
  const onLive = useCallback(
    async (id: number, width: number, height: number) => {
      if (feed.current?.session !== id) return
      if (width > 0 && height > 0) setAspect(width / height)
      if (shown.current) shown.current.live = true
      retried.current = false
      setPhase({ at: "live" })
    },
    []
  )
  const [stage, setStage] = useState<ScreenStage | null>(null)
  const onStage = useCallback(async (next: ScreenStage) => setStage(next), [])
  const onLost = useCallback(async (id: number) => {
    if (feed.current?.session !== id) return
    if (!retried.current) {
      retried.current = true
      setAttempt((n) => n + 1)
      return
    }
    if (shown.current) shown.current.live = false
    feed.current = null
    setSession(0)
    setPhase({ at: "ended", reason: "lost" })
  }, [])
  const onFeel = useCallback(async () => triggerHaptic("medium"), [])
  const onDismiss = useCallback(async () => onClose(), [onClose])

  // Keys go straight to the computer's stream; the page only draws.
  const send = useCallback(
    (bytes: Uint8Array) => {
      if (!drivingRef.current || !socket?.connected || bytes.length === 0) {
        return
      }
      socket.emit("computer:view:data", bytes)
    },
    [socket]
  )

  const stopTyping = useCallback(() => {
    inputRef.current?.blur()
    inputRef.current?.clear()
    typed.current = ""
    setTyping(false)
    setCtrl(false)
  }, [])

  // The keyboard put away by the phone (Android's back) ends typing too.
  useEffect(() => {
    const subscription = KeyboardEvents.addListener("keyboardDidHide", () => {
      stopTyping()
    })
    return () => subscription.remove()
  }, [stopTyping])

  // A light tap from the phone when control changes hands, and the keyboard
  // goes when it is no longer this person's.
  const wasMine = useRef(mine)
  useEffect(() => {
    if (wasMine.current === mine) return
    wasMine.current = mine
    triggerHaptic("light")
    if (!mine) {
      stopTyping()
      setHint(false)
      return
    }
    if (seenHint()) return
    setHint(true)
    void SecureStore.setItemAsync(HINT_KEY, "1").catch(() => undefined)
  }, [mine, stopTyping])
  useEffect(() => {
    if (!hint) return
    const timer = setTimeout(() => setHint(false), HINT_FOR_MS)
    return () => clearTimeout(timer)
  }, [hint])
  useEffect(() => {
    if (!driving) stopTyping()
  }, [driving, stopTyping])

  if (!agent) return null
  const color = faceColor(agentCreature(agent))
  const tone = mine ? color : LINE
  const controller = view?.controller ?? null
  const others = (view?.viewers ?? []).filter((person) => person.userId !== me)
  const screens = view?.screens ?? []
  const switching = phase.at === "opening" && phase.switching
  const asleep = phase.at === "ended" && phase.reason === "asleep"
  const keys = typing && driving

  const control = (take: boolean) => {
    const asked = view?.computerId
    const heard = serverStates.current
    socket?.emit("computer:control", { take }, (result) => {
      if (result.ok) return
      toast.show({ variant: "danger", label: result.error })
      // Not theirs after all. The server says who has it before it refuses;
      // when it said nothing (its view was gone), back to who had it, on the
      // computer it was asked of.
      if (serverStates.current !== heard) return
      setView((state) =>
        state && state.computerId === asked ? { ...state, controller } : state
      )
    })
    // Shown at once; the server's word follows.
    setView((state) =>
      state && auth
        ? {
            ...state,
            controller: take
              ? { userId: auth.user.id, name: auth.user.name }
              : null,
          }
        : state
    )
  }

  // Whatever the phone's keyboard did to the hidden field, as keys: what was
  // taken away as backspaces, then what was added.
  const onText = (next: string) => {
    const before = typed.current
    let same = 0
    while (
      same < before.length &&
      same < next.length &&
      before[same] === next[same]
    ) {
      same += 1
    }
    // As the computer got them: a long dash went there as two hyphens.
    const parts: Uint8Array[] = Array.from(plainText(before.slice(same)), () =>
      keyPress(KEYSYM.backspace)
    )
    const added = next.slice(same)
    if (added) {
      parts.push(typeText(added, ctrl))
      if (ctrl) setCtrl(false)
    }
    send(concatBytes(parts))
    // The field is emptied only once the keyboard is away: emptied while
    // keys are still arriving, a late one would read as all of it retyped.
    typed.current = next
  }
  // A key the phone lacks, with Ctrl held when it is armed.
  const press = (keysym: number) => {
    triggerHaptic("selection")
    send(
      ctrl
        ? concatBytes([
            keyEvent(KEYSYM.control, true),
            keyPress(keysym),
            keyEvent(KEYSYM.control, false),
          ])
        : keyPress(keysym)
    )
    if (ctrl) setCtrl(false)
  }
  const paste = async () => {
    triggerHaptic("selection")
    // For the view it was started on: reading the clipboard can wait on the
    // phone's own prompt, and the view may be another computer's by then.
    const started = feed.current?.session
    if (!started) return
    const text = await Clipboard.getStringAsync().catch(() => "")
    // By character, so a piece never ends inside one (an emoji, a line end).
    const chars = Array.from(text.replace(/\r\n?/g, "\n")).slice(0, PASTE_MAX)
    // In pieces, so a long paste is not one burst of keys.
    for (let at = 0; at < chars.length; at += 64) {
      if (!drivingRef.current || feed.current?.session !== started) return
      send(typeText(chars.slice(at, at + 64).join("")))
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
  }

  // The room the screen has, and the size it takes in it.
  const sideLeft = Math.max(insets.left, 12)
  const sideRight = Math.max(insets.right, 12)
  const below = Math.max(insets.bottom, 12)
  const room = landscape
    ? {
        width: frame.width - sideLeft - sideRight - RAIL - RING * 2,
        height: frame.height - 12 - below - RING * 2,
      }
    : { width: frame.width - 24, height: frame.height }
  const screenWidth = Math.floor(Math.min(room.width, room.height * aspect))
  const screenHeight = Math.floor(screenWidth / aspect)

  const tabLabel = !connected
    ? "Reconnecting"
    : switching
      ? "Opening"
      : phase.at === "opening"
        ? "Waking up, about a minute"
        : asleep
          ? "Asleep"
          : "Not connected"

  const tab = (side: "below" | "beside") => {
    const beside = side === "beside"
    const who = controller ? controller.name : agent.name
    const what = controller ? "has control" : "is driving"
    return (
      <Animated.View
        style={[
          COLOR_CHANGE,
          { backgroundColor: tone },
          beside
            ? styles.tabBeside
            : [styles.tabBelow, { maxWidth: screenWidth - 56 }],
          !live && !beside ? styles.tabQuiet : null,
        ]}
      >
        {!live ? (
          <Text
            className="text-[15px] font-medium"
            numberOfLines={2}
            style={{ color: mine ? "rgba(255,255,255,0.8)" : MUTED }}
          >
            {tabLabel}
          </Text>
        ) : mine ? (
          <>
            <Text
              adjustsFontSizeToFit={!beside}
              className={
                beside
                  ? "px-one text-[13px] font-semibold leading-4"
                  : "min-w-0 shrink text-[15px] font-semibold"
              }
              minimumFontScale={0.8}
              numberOfLines={beside ? 2 : 1}
              style={{ color: "#fff" }}
            >
              You have control
            </Text>
            <View className={beside ? "gap-[6px]" : "flex-row gap-[6px]"}>
              <PressableScale
                accessibilityLabel="Keyboard"
                accessibilityRole="button"
                className={`h-11 items-center justify-center rounded-full ${
                  beside ? "" : "w-11"
                }`}
                onPress={() => {
                  triggerHaptic("selection")
                  setTyping(true)
                  inputRef.current?.focus()
                }}
                scale={0.95}
                style={{ backgroundColor: ON_COLOR }}
              >
                <HugeiconsIcon
                  color="#fff"
                  icon={KeyboardIcon}
                  size={21}
                  strokeWidth={1.9}
                />
              </PressableScale>
              <PressableScale
                accessibilityRole="button"
                className={`h-11 items-center justify-center rounded-full ${
                  beside ? "" : "px-[18px]"
                }`}
                onPress={() => control(false)}
                scale={0.96}
                style={{ backgroundColor: ON_COLOR }}
              >
                <Text
                  className={`font-semibold ${beside ? "text-[13px]" : "text-[15px]"}`}
                  style={{ color: "#fff" }}
                >
                  Hand back
                </Text>
              </PressableScale>
            </View>
          </>
        ) : (
          <>
            <View className="min-w-0 shrink flex-row items-center gap-two">
              {controller ? (
                <PersonFace
                  member={members.find(
                    (item) => item.userId === controller.userId
                  )}
                  name={controller.name}
                  size={24}
                />
              ) : (
                <AgentCreature
                  creature={agentCreature(agent)}
                  size={beside ? 24 : 22}
                  still
                />
              )}
              {beside ? (
                <View className="min-w-0 flex-1">
                  <Text
                    className="text-[13px] font-semibold leading-4"
                    numberOfLines={1}
                    style={{ color: INK }}
                  >
                    {who}
                  </Text>
                  <Text
                    className="text-xs leading-[15px]"
                    style={{ color: MUTED }}
                  >
                    {what}
                  </Text>
                </View>
              ) : (
                <Text
                  className="min-w-0 shrink text-[15px] font-medium"
                  numberOfLines={1}
                  style={{ color: INK }}
                >
                  {who} {what}
                </Text>
              )}
            </View>
            <PressableScale
              accessibilityRole="button"
              className={`h-11 items-center justify-center rounded-full ${
                beside ? "" : "px-[18px]"
              }`}
              onPress={() => control(true)}
              scale={0.96}
              style={{ backgroundColor: INK }}
            >
              <Text
                className={`font-semibold ${beside ? "text-[13px]" : "text-[15px]"}`}
                style={{ color: BG }}
              >
                {controller ? "Take over" : "Take control"}
              </Text>
            </PressableScale>
          </>
        )}
      </Animated.View>
    )
  }

  const agentSwitcher = (facesOnly: boolean) => (
    <ScrollView
      className="grow-0 rounded-2xl"
      contentContainerClassName="gap-[2px] p-one"
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.surface}
    >
      {agents.map((item) => {
        const open = item.id === agent.id
        return (
          <PressableScale
            accessibilityLabel={`${item.name}'s computer`}
            accessibilityRole="button"
            accessibilityState={{ selected: open }}
            className={`h-9 flex-row items-center gap-two rounded-xl ${
              facesOnly ? "w-11 justify-center" : "pl-two pr-three"
            }`}
            hitSlop={4}
            key={item.id}
            onPress={() => {
              if (open) return
              triggerHaptic("selection")
              onAgentChange(item.id)
            }}
            scale={0.96}
            style={open ? { backgroundColor: PICKED } : null}
          >
            <View style={{ opacity: open ? 1 : 0.75 }}>
              <AgentCreature
                creature={agentCreature(item)}
                size={22}
                state={open ? "idle" : "asleep"}
                still
              />
            </View>
            {facesOnly ? null : (
              <Text
                className={`text-[15px] ${open ? "font-semibold" : "font-medium"}`}
                numberOfLines={1}
                style={{ color: open ? INK : MUTED }}
              >
                {item.name}
              </Text>
            )}
          </PressableScale>
        )
      })}
    </ScrollView>
  )

  // The browser's screen, and one per chat with desktop apps open.
  const screenSwitcher = (column: boolean) =>
    screens.length > 1 ? (
      <ScrollView
        className="grow-0 rounded-[13px]"
        contentContainerClassName="gap-[2px] p-[3px]"
        horizontal={!column}
        key="screens"
        showsHorizontalScrollIndicator={false}
        showsVerticalScrollIndicator={false}
        style={[styles.surface, column ? null : styles.screensRow]}
      >
        {screens.map((item) => {
          const open = item.id === screenId
          return (
            <PressableScale
              accessibilityRole="button"
              accessibilityState={{ selected: open }}
              className="h-8 max-w-40 flex-row items-center gap-[6px] rounded-[10px] pl-[10px] pr-three"
              hitSlop={6}
              key={item.id}
              onPress={() => {
                if (open) return
                triggerHaptic("selection")
                setPicked({ agentId: agent.id, screen: item.id })
              }}
              scale={0.96}
              style={open ? { backgroundColor: PICKED } : null}
            >
              <HugeiconsIcon
                color={open ? INK : MUTED}
                icon={item.id === BROWSER_SCREEN ? Globe02Icon : BrowserIcon}
                size={14}
                strokeWidth={2}
              />
              <Text
                className={`min-w-0 shrink text-[13px] ${
                  open ? "font-semibold" : "font-medium"
                }`}
                numberOfLines={1}
                style={{ color: open ? INK : MUTED }}
              >
                {item.label}
              </Text>
            </PressableScale>
          )
        })}
      </ScrollView>
    ) : null

  const rotate = (
    <BarButton
      icon={
        forcedLandscape
          ? OrientationLandscapeToPotraitIcon
          : OrientationPotraitToLandscapeIcon
      }
      label={forcedLandscape ? "Rotate automatically" : "Turn sideways"}
      onPress={toggleLandscape}
    />
  )
  const close = (
    <BarButton icon={Cancel01Icon} label="Close" onPress={onClose} />
  )

  // Sideways the keyboard leaves no room for anything but the screen.
  const chrome =
    landscape && keys ? null : landscape ? (
      <View
        key="chrome"
        style={{ width: RAIL, height: screenHeight + RING * 2 }}
      >
        <ScrollView
          className="shrink"
          contentContainerClassName="gap-[10px] pr-[10px]"
          showsVerticalScrollIndicator={false}
        >
          <View className="flex-row gap-[6px]">
            {close}
            {rotate}
          </View>
          {agentSwitcher(true)}
          {screenSwitcher(true)}
        </ScrollView>
        <View className="mt-auto items-end">
          <Fillet color={tone} cut="tl" size={14} />
          {tab("beside")}
        </View>
      </View>
    ) : (
      <View
        className="flex-row items-center gap-two px-three py-one"
        key="chrome"
        style={{ paddingTop: insets.top + 4 }}
      >
        <View className="min-w-0 flex-1 flex-row">{agentSwitcher(false)}</View>
        {others.length > 0 ? (
          <View
            accessibilityLabel={
              others.length === 1
                ? `${others[0]?.name} is watching`
                : `${others.length} others are watching`
            }
            accessible
            className="flex-row items-center"
          >
            {others.slice(0, 2).map((person, index) => (
              <View
                key={person.userId}
                style={[styles.watcher, index > 0 ? { marginLeft: -8 } : null]}
              >
                <PersonFace
                  member={members.find((item) => item.userId === person.userId)}
                  name={person.name}
                  size={28}
                />
              </View>
            ))}
          </View>
        ) : null}
        {rotate}
        {close}
      </View>
    )

  return (
    <KeyboardAvoidingView
      accessibilityViewIsModal
      behavior="padding"
      style={[
        styles.root,
        landscape && !keys
          ? {
              flexDirection: "row",
              justifyContent: "center",
              paddingTop: 12,
              paddingLeft: sideLeft,
              paddingRight: sideRight,
            }
          : null,
      ]}
    >
      <StatusBar hidden={landscape} style="light" />
      {chrome}
      <View
        key="stage"
        style={
          keys
            ? [
                styles.stageKeys,
                landscape
                  ? { paddingLeft: insets.left, paddingRight: insets.right }
                  : null,
              ]
            : landscape
              ? null
              : [styles.stage, { paddingBottom: insets.bottom + 24 }]
        }
      >
        {keys || landscape ? null : (
          <View className="mb-[22px]" key="screens">
            {screenSwitcher(false)}
          </View>
        )}
        <Animated.View
          key="frame"
          style={[
            COLOR_CHANGE,
            { backgroundColor: tone },
            keys ? styles.frameKeys : styles.frame,
            // Sideways the tab meets this corner.
            landscape && !keys ? styles.frameBeside : null,
          ]}
        >
          <View
            style={
              keys
                ? styles.clipKeys
                : [styles.clip, { width: screenWidth, height: screenHeight }]
            }
          >
            <Screen
              control={driving}
              dom={SCREEN_DOM}
              onDismiss={onDismiss}
              onFeel={onFeel}
              onLive={onLive}
              onLost={onLost}
              onReady={onReady}
              onSend={onSend}
              onStage={onStage}
              quality={quality}
              ref={screenRef}
              session={session}
            />
            <ViewerPointers active={live} stage={stage} />
            {live ? null : (
              <Animated.View
                entering={SWAP_ENTER}
                exiting={SWAP_EXIT}
                style={StyleSheet.absoluteFill}
              >
                <Image
                  contentFit="cover"
                  source={wallpaper}
                  style={StyleSheet.absoluteFill}
                />
                <View
                  className="items-center justify-center"
                  style={styles.dim}
                >
                  {switching || !connected ? null : (
                    <>
                      <AgentCreature
                        creature={agentCreature(agent)}
                        size={40}
                        state={asleep ? "asleep" : "working"}
                      />
                      <Text
                        className="mt-three px-four text-center text-[19px] font-semibold tracking-[-0.4px]"
                        style={{ color: "#fff" }}
                      >
                        {phase.at === "failed"
                          ? `${agent.name}'s computer can't be shown`
                          : asleep
                            ? `${agent.name}'s computer went to sleep`
                            : phase.at === "ended"
                              ? "The view was lost"
                              : `Waking ${agent.name}'s computer`}
                      </Text>
                      <Text
                        className="mt-[2px] px-five text-center text-[13px] leading-[18px]"
                        numberOfLines={2}
                        style={{ color: "rgba(255,255,255,0.65)" }}
                      >
                        {phase.at === "failed"
                          ? phase.message
                          : phase.at === "ended"
                            ? "Open it again to carry on."
                            : `Everything is where ${agent.name} left it.`}
                      </Text>
                      {phase.at === "opening" ? (
                        <WakingBar />
                      ) : (
                        <PressableScale
                          accessibilityRole="button"
                          className="mt-three h-9 items-center justify-center rounded-full px-four"
                          hitSlop={8}
                          onPress={() => {
                            retried.current = false
                            setAttempt((n) => n + 1)
                          }}
                          scale={0.96}
                          style={{ backgroundColor: "#fff" }}
                        >
                          <Text
                            className="text-sm font-semibold"
                            style={{ color: BG }}
                          >
                            {asleep ? "Wake it" : "Try again"}
                          </Text>
                        </PressableScale>
                      )}
                    </>
                  )}
                </View>
              </Animated.View>
            )}
          </View>
        </Animated.View>
        {keys || landscape ? null : (
          <View className="-mt-px flex-row items-start" key="tab">
            <Fillet color={tone} cut="bl" />
            {tab("below")}
            <Fillet color={tone} cut="br" />
          </View>
        )}
      </View>
      {keys ? (
        <KeyRow
          color={color}
          ctrl={ctrl}
          inset={landscape ? { left: insets.left, right: insets.right } : null}
          onCtrl={() => {
            triggerHaptic("selection")
            setCtrl((on) => !on)
          }}
          onHide={() => {
            triggerHaptic("selection")
            stopTyping()
          }}
          onKey={press}
          onPaste={() => void paste()}
        />
      ) : null}
      {hint && driving && !keys ? (
        <Animated.View
          entering={SWAP_ENTER}
          exiting={SWAP_EXIT}
          style={[
            styles.hint,
            landscape
              ? {
                  bottom: below + 16,
                  width: 366,
                  left: (frame.width - 366) / 2,
                }
              : { left: 12, right: 12, bottom: insets.bottom + 16 },
          ]}
        >
          <PressableScale
            accessibilityHint="Hides this"
            accessibilityRole="button"
            className="gap-[14px] rounded-[18px] p-four pl-[14px]"
            onPress={() => setHint(false)}
            scale={0.98}
            style={styles.surface}
          >
            <HintLine
              detail="Tap to click, drag to scroll, hold for a right click."
              fingers={1}
              title="One finger works the computer"
            />
            <HintLine
              detail="Pinch to zoom in, drag to look around."
              fingers={2}
              title="Two fingers move your view"
            />
          </PressableScale>
        </Animated.View>
      ) : null}
      {/* What the phone's keyboard types into: never seen, read as keys. */}
      <TextInput
        accessibilityElementsHidden
        autoCapitalize="none"
        autoComplete="off"
        autoCorrect={false}
        caretHidden
        contextMenuHidden
        importantForAccessibility="no-hide-descendants"
        importantForAutofill="no"
        keyboardAppearance="dark"
        onChangeText={onText}
        onFocus={() => setTyping(true)}
        onKeyPress={({ nativeEvent }) => {
          // Backspace in an empty field changes no text.
          if (nativeEvent.key === "Backspace" && typed.current === "") {
            send(keyPress(KEYSYM.backspace))
          }
        }}
        onSubmitEditing={() => send(keyPress(KEYSYM.enter))}
        ref={inputRef}
        spellCheck={false}
        style={styles.input}
        submitBehavior="submit"
        textContentType="none"
      />
    </KeyboardAvoidingView>
  )
}

function PersonFace({
  member,
  name,
  size,
}: {
  member?: { image?: string | null; avatarColor?: string | null }
  name: string
  size: number
}) {
  return (
    <Avatar
      avatarColor={member?.avatarColor}
      image={member?.image}
      name={name}
      size="xs"
      style={{ width: size, height: size }}
    />
  )
}

function Key({
  label,
  icon,
  wide = false,
  on = false,
  onPress,
}: {
  label: string
  icon?: IconSvgElement
  wide?: boolean
  on?: boolean
  onPress: () => void
}) {
  return (
    <PressableScale
      accessibilityLabel={label}
      accessibilityRole="button"
      accessibilityState={{ selected: on }}
      className="h-9 items-center justify-center rounded-[9px]"
      hitSlop={{ top: 8, bottom: 8, left: 2, right: 2 }}
      onPress={onPress}
      scale={0.93}
      style={{
        width: wide ? 36 : 30,
        backgroundColor: on ? "#fff" : ON_COLOR,
      }}
    >
      {icon ? (
        <HugeiconsIcon color="#fff" icon={icon} size={15} strokeWidth={2.4} />
      ) : (
        <Text
          className="text-[13px] font-semibold"
          style={{ color: on ? BG : "#fff" }}
        >
          {label}
        </Text>
      )}
    </PressableScale>
  )
}

// The control tab while the phone's keyboard is up: the keys a phone lacks,
// riding on the keyboard, in the agent's colour.
function KeyRow({
  color,
  ctrl,
  inset,
  onKey,
  onCtrl,
  onPaste,
  onHide,
}: {
  color: string
  ctrl: boolean
  inset: { left: number; right: number } | null
  onKey: (keysym: number) => void
  onCtrl: () => void
  onPaste: () => void
  onHide: () => void
}) {
  return (
    <View
      className="h-[52px] flex-row items-center gap-two px-two"
      style={[
        { backgroundColor: color },
        inset
          ? { paddingLeft: inset.left + 8, paddingRight: inset.right + 8 }
          : null,
      ]}
    >
      <Fillet
        color={color}
        cut="tl"
        size={8}
        style={{ position: "absolute", left: inset?.left ?? 0, top: -8 }}
      />
      <Fillet
        color={color}
        cut="tr"
        size={8}
        style={{ position: "absolute", right: inset?.right ?? 0, top: -8 }}
      />
      {/* On a narrow phone the keys scroll under Paste. */}
      <ScrollView
        className="min-w-0 flex-1"
        contentContainerClassName="items-center gap-one"
        horizontal
        keyboardShouldPersistTaps="always"
        showsHorizontalScrollIndicator={false}
      >
        <Key label="esc" onPress={() => onKey(KEYSYM.escape)} wide />
        <Key label="tab" onPress={() => onKey(KEYSYM.tab)} wide />
        <Key label="ctrl" on={ctrl} onPress={onCtrl} wide />
        <Key
          icon={ArrowLeft02Icon}
          label="Left"
          onPress={() => onKey(KEYSYM.left)}
        />
        <Key icon={ArrowUp02Icon} label="Up" onPress={() => onKey(KEYSYM.up)} />
        <Key
          icon={ArrowDown02Icon}
          label="Down"
          onPress={() => onKey(KEYSYM.down)}
        />
        <Key
          icon={ArrowRight02Icon}
          label="Right"
          onPress={() => onKey(KEYSYM.right)}
        />
      </ScrollView>
      <PressableScale
        accessibilityHint="Types what is on the clipboard into the computer"
        accessibilityRole="button"
        className="h-9 items-center justify-center rounded-full px-[14px]"
        onPress={onPaste}
        scale={0.95}
        style={{ backgroundColor: "#fff" }}
      >
        <Text className="text-sm font-semibold" style={{ color: BG }}>
          Paste
        </Text>
      </PressableScale>
      <PressableScale
        accessibilityLabel="Hide keyboard"
        accessibilityRole="button"
        className="size-9 items-center justify-center rounded-full"
        onPress={onHide}
        scale={0.93}
        style={{ backgroundColor: ON_COLOR }}
      >
        <HugeiconsIcon
          color="#fff"
          icon={ArrowDown01Icon}
          size={17}
          strokeWidth={2.4}
        />
      </PressableScale>
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: BG },
  surface: {
    backgroundColor: SURFACE,
    borderWidth: StyleSheet.hairlineWidth * 2,
    borderColor: LINE,
  },
  stage: { flex: 1, alignItems: "center", justifyContent: "center" },
  stageKeys: { flex: 1, paddingTop: 6 },
  screensRow: { maxWidth: 320 },
  frame: { padding: RING, borderRadius: 14 },
  frameBeside: { borderBottomLeftRadius: 0 },
  frameKeys: {
    flex: 1,
    marginHorizontal: 8,
    padding: RING,
    paddingBottom: 0,
    borderTopLeftRadius: 14,
    borderTopRightRadius: 14,
  },
  clip: { borderRadius: 10, overflow: "hidden", backgroundColor: "#000" },
  clipKeys: {
    flex: 1,
    borderTopLeftRadius: 10,
    borderTopRightRadius: 10,
    overflow: "hidden",
    backgroundColor: "#000",
  },
  dim: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: "rgba(10,9,9,0.74)",
  },
  tabBelow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    height: 62,
    paddingBottom: 5,
    paddingLeft: 18,
    paddingRight: 9,
    borderBottomLeftRadius: 26,
    borderBottomRightRadius: 26,
  },
  tabQuiet: { height: 50, paddingHorizontal: 22, paddingBottom: 4 },
  tabBeside: {
    alignSelf: "stretch",
    gap: 8,
    paddingVertical: 10,
    paddingLeft: 12,
    paddingRight: 10,
    borderTopLeftRadius: 24,
    borderBottomLeftRadius: 24,
  },
  wakingTrack: {
    width: 140,
    height: 3,
    marginTop: 14,
    borderRadius: 2,
    overflow: "hidden",
    backgroundColor: "rgba(255,255,255,0.15)",
  },
  wakingBar: {
    width: 56,
    height: 3,
    borderRadius: 2,
    backgroundColor: "#fff",
  },
  finger: { width: 9, height: 9, borderRadius: 5, backgroundColor: INK },
  watcher: { borderRadius: 16, borderWidth: 2, borderColor: BG },
  hint: { position: "absolute" },
  input: {
    position: "absolute",
    left: 0,
    top: 0,
    width: 1,
    height: 1,
    opacity: 0,
  },
})
