import Camera01Icon from "@hugeicons/core-free-icons/Camera01Icon"
import FileAttachmentIcon from "@hugeicons/core-free-icons/FileAttachmentIcon"
import Image01Icon from "@hugeicons/core-free-icons/Image01Icon"
import Tick02Icon from "@hugeicons/core-free-icons/Tick02Icon"
import { HugeiconsIcon, type IconSvgElement } from "@hugeicons/react-native"
import { Image } from "expo-image"
import { useThemeColor } from "heroui-native/hooks"
import { useEffect } from "react"
import {
  ActivityIndicator,
  Linking,
  Pressable,
  ScrollView,
  Text,
  useWindowDimensions,
  View,
} from "react-native"
import { useReanimatedKeyboardAnimation } from "react-native-keyboard-controller"
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated"
import { ConnectorIcon } from "@/components/connector-icon"
import type { AttachableConnector } from "@/hooks/use-attachable-connectors"
import { type RecentPhoto, useRecentPhotos } from "@/hooks/use-recent-photos"
import { EASE_OUT, REFLOW_MS } from "@/lib/motion"

const gridGap = 3
const gridPadding = 12

export function AttachmentPickerPanel({
  animateOpen,
  connectors = [],
  height,
  onPickConnector,
  onPickFiles,
  onPickMedia,
  onSelectPhoto,
  onTakeMedia,
  selectedPhotoUris,
}: {
  // No keyboard was up for the panel to take the place of.
  animateOpen: boolean
  // The chat's attachable connectors, under "Add from"; none hides the row.
  connectors?: AttachableConnector[]
  height: number
  onPickConnector?: (connector: AttachableConnector) => void
  onPickFiles: () => Promise<void>
  onPickMedia: () => Promise<void>
  onSelectPhoto: (photo: RecentPhoto) => void
  onTakeMedia: () => Promise<void>
  selectedPhotoUris: Set<string>
}) {
  const { width: windowWidth } = useWindowDimensions()
  const [foreground, muted, accent, accentForeground] = useThemeColor([
    "foreground",
    "muted",
    "accent",
    "accent-foreground",
  ])
  const {
    canAskAgain,
    error,
    isLoading,
    permission,
    photos,
    reload,
    requestPermission,
  } = useRecentPhotos()
  const { progress } = useReanimatedKeyboardAnimation()
  const tileSize = Math.floor((windowWidth - gridPadding * 2 - gridGap * 2) / 3)
  // Opened over the keyboard, the panel grows as the keyboard leaves, so
  // the composer stays where it is. With no keyboard to follow it grows on
  // its own: at full height at once, the composer jumped up in one frame.
  const open = useSharedValue(animateOpen ? 0 : 1)
  useEffect(() => {
    open.set(withTiming(1, { duration: REFLOW_MS, easing: EASE_OUT }))
  }, [open])
  const containerStyle = useAnimatedStyle(
    () => ({ height: height * (1 - progress.value) * open.value }),
    [height]
  )

  return (
    <Animated.View
      className="-mx-three mt-two overflow-hidden rounded-t-[22px] border-t border-foreground/10 bg-surface-secondary"
      style={containerStyle}
    >
      <View className="flex-1">
        <View className="h-5 items-center justify-center">
          <View className="h-1 w-8 rounded-full bg-surface-tertiary" />
        </View>
        <View className="flex-row gap-two px-three pb-three">
          <AccessoryAction
            color={foreground}
            icon={Image01Icon}
            label="Camera roll"
            onPress={() => void onPickMedia()}
          />
          <AccessoryAction
            color={foreground}
            icon={FileAttachmentIcon}
            label="Files"
            onPress={() => void onPickFiles()}
          />
        </View>
        {connectors.length > 0 && onPickConnector ? (
          <View className="gap-two px-three pb-[14px]">
            <Text className="pl-one text-xs font-medium text-muted">
              Add from
            </Text>
            {/* Four fit across; more scroll sideways. */}
            {connectors.length > 4 ? (
              <ScrollView
                contentContainerClassName="gap-two"
                horizontal
                keyboardShouldPersistTaps="handled"
                showsHorizontalScrollIndicator={false}
              >
                {connectors.map((connector) => (
                  <SourceButton
                    className="w-[82px]"
                    color={foreground}
                    connector={connector}
                    key={connector.id}
                    onPress={() => onPickConnector(connector)}
                  />
                ))}
              </ScrollView>
            ) : (
              <View className="flex-row gap-two">
                {connectors.map((connector) => (
                  <SourceButton
                    className="flex-1"
                    color={foreground}
                    connector={connector}
                    key={connector.id}
                    onPress={() => onPickConnector(connector)}
                  />
                ))}
              </View>
            )}
          </View>
        ) : null}

        {isLoading ? (
          <View className="flex-1 items-center justify-center">
            <ActivityIndicator color={accent} />
          </View>
        ) : permission === "denied" ? (
          <View className="flex-1 items-center justify-center gap-three px-six">
            <View className="size-11 items-center justify-center rounded-lor-sm bg-default">
              <HugeiconsIcon color={muted} icon={Image01Icon} size={22} />
            </View>
            <View className="items-center gap-one">
              <Text className="text-center text-sm font-semibold text-foreground">
                Show recent photos
              </Text>
              <Text className="text-center text-xs text-muted">
                Allow photo access to choose images without leaving the
                composer.
              </Text>
            </View>
            <Pressable
              accessibilityLabel={
                canAskAgain ? "Allow photo access" : "Open photo settings"
              }
              accessibilityRole="button"
              className="rounded-lor-sm bg-accent px-four py-two active:opacity-80"
              onPress={() => {
                if (canAskAgain) void requestPermission()
                else void Linking.openSettings()
              }}
            >
              <Text className="text-sm font-semibold text-accent-foreground">
                {canAskAgain ? "Allow access" : "Open Settings"}
              </Text>
            </Pressable>
          </View>
        ) : error ? (
          <View className="flex-1 items-center justify-center gap-three px-six">
            <Text className="text-center text-sm text-muted">{error}</Text>
            <Pressable
              accessibilityLabel="Reload recent photos"
              accessibilityRole="button"
              className="rounded-lor-sm bg-default px-four py-two active:bg-surface-tertiary"
              onPress={() => void reload()}
            >
              <Text className="text-sm font-semibold text-foreground">
                Try again
              </Text>
            </Pressable>
          </View>
        ) : (
          <ScrollView
            contentContainerClassName="flex-row flex-wrap"
            contentContainerStyle={{
              columnGap: gridGap,
              paddingHorizontal: gridPadding,
              rowGap: gridGap,
            }}
            showsVerticalScrollIndicator={false}
          >
            <PhotoTile
              accessibilityLabel="Take a photo or video"
              onPress={() => void onTakeMedia()}
              size={tileSize}
            >
              <HugeiconsIcon color={foreground} icon={Camera01Icon} size={28} />
              <Text className="text-xs font-medium text-foreground">
                Camera
              </Text>
            </PhotoTile>
            {photos.map((photo) => {
              const isSelected = selectedPhotoUris.has(photo.uri)
              return (
                <PhotoTile
                  accessibilityLabel={`Attach ${photo.filename}`}
                  isSelected={isSelected}
                  key={photo.id}
                  onPress={() => onSelectPhoto(photo)}
                  size={tileSize}
                >
                  <Image
                    accessibilityIgnoresInvertColors
                    contentFit="cover"
                    source={{ uri: photo.uri }}
                    style={{ height: "100%", width: "100%" }}
                    transition={80}
                  />
                  {isSelected ? (
                    <View
                      className="absolute right-two top-two size-6 items-center justify-center rounded-full"
                      style={{ backgroundColor: accent }}
                    >
                      <HugeiconsIcon
                        color={accentForeground}
                        icon={Tick02Icon}
                        size={14}
                        strokeWidth={2.5}
                      />
                    </View>
                  ) : null}
                </PhotoTile>
              )
            })}
          </ScrollView>
        )}

        {permission === "limited" ? (
          <Pressable
            accessibilityLabel="Choose more from camera roll"
            accessibilityRole="button"
            className="absolute bottom-two right-three rounded-lor-sm bg-surface px-three py-two shadow-sm"
            onPress={() => void onPickMedia()}
          >
            <Text className="text-xs font-semibold text-accent">
              Choose more
            </Text>
          </Pressable>
        ) : null}
      </View>
    </Animated.View>
  )
}

function AccessoryAction({
  color,
  icon,
  label,
  onPress,
}: {
  color: string
  icon: IconSvgElement
  label: string
  onPress: () => void
}) {
  return (
    <Pressable
      accessibilityLabel={label}
      accessibilityRole="button"
      className="min-h-12 flex-1 flex-row items-center gap-[10px] rounded-[14px] bg-foreground/5 pl-two pr-three active:bg-surface-tertiary"
      onPress={onPress}
    >
      {/* The icon on its own tile, as in web's attach menu. */}
      <View className="size-8 items-center justify-center rounded-[9px] bg-foreground/[0.07]">
        <HugeiconsIcon color={color} icon={icon} size={17} />
      </View>
      <Text className="text-[15px] font-medium text-foreground">{label}</Text>
    </Pressable>
  )
}

function PhotoTile({
  accessibilityLabel,
  children,
  isSelected = false,
  onPress,
  size,
}: {
  accessibilityLabel: string
  children: React.ReactNode
  isSelected?: boolean
  onPress: () => void
  size: number
}) {
  return (
    <Pressable
      accessibilityLabel={accessibilityLabel}
      accessibilityRole="button"
      accessibilityState={{ disabled: isSelected, selected: isSelected }}
      className={`items-center justify-center gap-two overflow-hidden rounded-[4px] bg-default active:opacity-80 ${
        isSelected ? "border-[3px] border-accent" : ""
      }`}
      disabled={isSelected}
      onPress={onPress}
      style={{
        height: size,
        width: size,
      }}
    >
      {children}
    </Pressable>
  )
}

// A connector under "Add from": its mark on a tile, like web's attach menu.
function SourceButton({
  className,
  color,
  connector,
  onPress,
}: {
  className: string
  color: string
  connector: AttachableConnector
  onPress: () => void
}) {
  return (
    <Pressable
      accessibilityLabel={`Add from ${connector.label}`}
      accessibilityRole="button"
      className={`items-center gap-[6px] rounded-[14px] bg-foreground/5 pb-two pt-[10px] active:bg-surface-tertiary ${className}`}
      onPress={onPress}
    >
      <View className="size-8 items-center justify-center rounded-[9px] bg-foreground/[0.07]">
        <ConnectorIcon color={color} connector={connector.id} size={17} />
      </View>
      <Text
        className="text-[12.5px] font-medium text-foreground"
        numberOfLines={1}
      >
        {connector.label}
      </Text>
    </Pressable>
  )
}
