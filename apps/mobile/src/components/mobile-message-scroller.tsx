import { KeyboardAwareLegendList } from "@legendapp/list/keyboard"
import type {
  LegendListProps,
  LegendListRef,
} from "@legendapp/list/react-native"
import { SymbolView } from "expo-symbols"
import { useThemeColor } from "heroui-native/hooks"
import { Spinner } from "heroui-native/spinner"
import {
  type Ref,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { Keyboard, Text, View } from "react-native"
import { KeyboardController } from "react-native-keyboard-controller"
import Animated, {
  useAnimatedReaction,
  useSharedValue,
} from "react-native-reanimated"
import { scheduleOnRN } from "react-native-worklets"
import { withUniwind } from "uniwind"
import type { ChatMessageListKeyboardProps } from "@/components/chat-keyboard-layout"
import { PressableScale } from "@/components/ui/pressable-scale"
import { isKeyboardHeld } from "@/lib/keyboard-hold"
import { POP_ENTER, POP_EXIT } from "@/lib/motion"

type MobileMessageScrollerProps<ItemT> = Omit<
  LegendListProps<ItemT>,
  "inverted" | "refScrollView" | "renderScrollComponent" | "sharedValues"
> & {
  isLorResponding?: boolean
  keyboardProps: ChatMessageListKeyboardProps
  newestItemKey?: string | null
  ref?: Ref<LegendListRef>
}

const CHAT_MAINTAIN_SCROLL_AT_END = { animated: false } as const
const CHAT_MAINTAIN_VISIBLE_CONTENT = { data: true } as const
const JUMP_TO_LATEST_REVEAL_DISTANCE = 160
// A touch that moves further than this is a scroll, not a tap.
const TAP_SLOP = 10
const TAP_DISMISS_DELAY_MS = 80

export function MobileMessageScroller<ItemT>({
  alignItemsAtEnd = true,
  isLorResponding = false,
  keyboardProps,
  maintainScrollAtEnd = CHAT_MAINTAIN_SCROLL_AT_END,
  maintainScrollAtEndThreshold = 0.08,
  maintainVisibleContentPosition = CHAT_MAINTAIN_VISIBLE_CONTENT,
  newestItemKey,
  onScroll,
  onScrollBeginDrag,
  onScrollEndDrag,
  onTouchStart,
  onTouchEnd,
  onTouchCancel,
  ref,
  // Message rows own local UI state (reasoning disclosure, image viewer,
  // stop controls), so view reuse stays opt-in until those use recycling state.
  recycleItems = false,
  ...props
}: MobileMessageScrollerProps<ItemT>) {
  const UniwindKeyboardAwareLegendList = useMemo(
    () => withUniwind(KeyboardAwareLegendList<ItemT>),
    []
  )
  const internalRef = useRef<LegendListRef>(null)
  const combinedRef = useCallback(
    (value: LegendListRef | null) => {
      internalRef.current = value
      if (typeof ref === "function") ref(value)
      else if (ref) ref.current = value
    },
    [ref]
  )
  const isAtEnd = useSharedValue(true)
  const [isAwayFromEnd, setIsAwayFromEnd] = useState(false)
  const [isMeaningfullyScrolledUp, setIsMeaningfullyScrolledUp] =
    useState(false)
  const [hasNewActivity, setHasNewActivity] = useState(false)
  // While a finger is on the list it is not pinned to the end: a reply
  // streaming in would pull a slow scroll up back down on every chunk.
  const [isDragging, setIsDragging] = useState(false)
  const previousNewestItemKeyRef = useRef(newestItemKey)
  const foreground = useThemeColor("foreground")

  useAnimatedReaction(
    () => isAtEnd.value,
    (atEnd, wasAtEnd) => {
      if (atEnd !== wasAtEnd) scheduleOnRN(setIsAwayFromEnd, !atEnd)
    },
    [isAtEnd]
  )

  const handleScroll = useCallback<
    NonNullable<LegendListProps<ItemT>["onScroll"]>
  >(
    (event) => {
      const { contentOffset, contentSize, layoutMeasurement } =
        event.nativeEvent
      const distanceFromEnd = Math.max(
        0,
        contentSize.height - layoutMeasurement.height - contentOffset.y
      )
      setIsMeaningfullyScrolledUp(
        distanceFromEnd >= JUMP_TO_LATEST_REVEAL_DISTANCE
      )
      onScroll?.(event)
    },
    [onScroll]
  )

  const showJumpButton =
    isAwayFromEnd && (isLorResponding || isMeaningfullyScrolledUp)

  useEffect(() => {
    const previousKey = previousNewestItemKeyRef.current
    if (
      previousKey &&
      newestItemKey &&
      previousKey !== newestItemKey &&
      isAwayFromEnd
    ) {
      setHasNewActivity(true)
    }
    previousNewestItemKeyRef.current = newestItemKey
  }, [newestItemKey, isAwayFromEnd])

  useEffect(() => {
    if (!isAwayFromEnd) setHasNewActivity(false)
  }, [isAwayFromEnd])

  // A tap on the messages puts the keyboard away. Only a tap: a touch that
  // becomes a scroll is cancelled by the list, so dragging down pulls the
  // keyboard with the finger (keyboardDismissMode "interactive") and
  // scrolling up through history leaves it where it is. Dismissing on touch
  // start dropped the keyboard under every scroll and long press.
  const touchStartRef = useRef<{ x: number; y: number } | null>(null)
  const dismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(
    () => () => {
      if (dismissTimerRef.current) clearTimeout(dismissTimerRef.current)
    },
    []
  )
  const handleTouchStart = useCallback<
    NonNullable<LegendListProps<ItemT>["onTouchStart"]>
  >(
    (event) => {
      const { pageX, pageY } = event.nativeEvent
      touchStartRef.current = { x: pageX, y: pageY }
      onTouchStart?.(event)
    },
    [onTouchStart]
  )
  const handleTouchEnd = useCallback<
    NonNullable<LegendListProps<ItemT>["onTouchEnd"]>
  >(
    (event) => {
      const start = touchStartRef.current
      touchStartRef.current = null
      const { pageX, pageY } = event.nativeEvent
      if (
        start &&
        Math.abs(pageX - start.x) < TAP_SLOP &&
        Math.abs(pageY - start.y) < TAP_SLOP
      ) {
        // A beat later, so a tap on Reply or Edit can hold the keyboard.
        if (dismissTimerRef.current) clearTimeout(dismissTimerRef.current)
        dismissTimerRef.current = setTimeout(() => {
          dismissTimerRef.current = null
          if (isKeyboardHeld()) return
          Keyboard.dismiss()
          void KeyboardController.dismiss().catch(() => undefined)
        }, TAP_DISMISS_DELAY_MS)
      }
      onTouchEnd?.(event)
    },
    [onTouchEnd]
  )
  const handleTouchCancel = useCallback<
    NonNullable<LegendListProps<ItemT>["onTouchCancel"]>
  >(
    (event) => {
      touchStartRef.current = null
      onTouchCancel?.(event)
    },
    [onTouchCancel]
  )

  const jumpToLatest = useCallback(() => {
    setHasNewActivity(false)
    setIsAwayFromEnd(false)
    setIsMeaningfullyScrolledUp(false)
    void internalRef.current?.scrollToEnd({ animated: true })
  }, [])

  const jumpLabel = isLorResponding
    ? "Lor is responding"
    : hasNewActivity
      ? "New messages"
      : "Jump to latest"

  return (
    <View className="relative flex-1">
      <UniwindKeyboardAwareLegendList
        {...props}
        ref={combinedRef}
        alignItemsAtEnd={alignItemsAtEnd}
        automaticallyAdjustContentInsets={false}
        contentInsetAdjustmentBehavior="never"
        freeze={keyboardProps.freeze}
        keyboardDismissMode="interactive"
        keyboardLiftBehavior="whenAtEnd"
        keyboardOffset={keyboardProps.bottomOffset}
        keyboardShouldPersistTaps="handled"
        maintainScrollAtEnd={isDragging ? false : maintainScrollAtEnd}
        maintainScrollAtEndThreshold={maintainScrollAtEndThreshold}
        maintainVisibleContentPosition={maintainVisibleContentPosition}
        onScroll={handleScroll}
        onScrollBeginDrag={(event) => {
          setIsDragging(true)
          onScrollBeginDrag?.(event)
        }}
        onScrollEndDrag={(event) => {
          setIsDragging(false)
          onScrollEndDrag?.(event)
        }}
        onTouchCancel={handleTouchCancel}
        onTouchEnd={handleTouchEnd}
        onTouchStart={handleTouchStart}
        recycleItems={recycleItems}
        sharedValues={{ isAtEnd }}
      />
      {showJumpButton ? (
        <Animated.View
          className="absolute inset-x-0 bottom-three items-center"
          entering={POP_ENTER}
          exiting={POP_EXIT}
          pointerEvents="box-none"
        >
          <PressableScale
            accessibilityLabel={jumpLabel}
            accessibilityRole="button"
            className="min-h-9 flex-row items-center gap-two rounded-full border border-separator bg-background px-four shadow-sm"
            onPress={jumpToLatest}
            scale={0.95}
          >
            {isLorResponding ? (
              <Spinner accessibilityLabel="Lor is responding" size="sm" />
            ) : null}
            <Text className="text-[13px] font-medium text-foreground">
              {jumpLabel}
            </Text>
            <SymbolView
              name={{
                ios: "arrow.down",
                android: "arrow_downward",
                web: "arrow_downward",
              }}
              size={13}
              tintColor={foreground}
            />
          </PressableScale>
        </Animated.View>
      ) : null}
    </View>
  )
}
