import {
  getAvatarColorStyle,
  getAvatarInitials,
} from "@repo/utils/avatar-colors"
import { Image } from "expo-image"
import {
  type AvatarColor,
  type AvatarRootProps,
  Avatar as HeroAvatar,
  type AvatarSize as HeroAvatarSize,
} from "heroui-native/avatar"
import { cn } from "heroui-native/utils"
import type { ReactNode } from "react"
import { StyleSheet } from "react-native"

export type AvatarSize = "xs" | HeroAvatarSize

export type AvatarProps = Omit<AvatarRootProps, "children" | "size"> & {
  fallback?: ReactNode
  image?: string | null
  name: string
  size?: AvatarSize
  color?: AvatarColor
  avatarColor?: string | null
  shape?: "circle" | "square"
}

// A person's or workspace's picture over their coloured initials. The
// initials are always drawn and the photo is laid over them from expo-image's
// memory and disk cache, so an avatar already seen is there in its row's
// first frame. HeroUI's own image hid the initials while it loaded and faded
// the photo in on every mount: each row scrolled into view blinked.
export function Avatar({
  className,
  avatarColor,
  color = "default",
  fallback,
  image,
  name,
  shape = "circle",
  size = "sm",
  variant = "soft",
  ...props
}: AvatarProps) {
  const heroSize: HeroAvatarSize = size === "xs" ? "sm" : size
  const initial = fallback ?? getAvatarInitials(name)
  const fallbackColors = getAvatarColorStyle(avatarColor, name)

  return (
    <HeroAvatar
      {...props}
      animation="disable-all"
      className={cn(
        shape === "circle" ? "rounded-full" : "rounded-lor-sm",
        size === "xs" && "size-8",
        className
      )}
      color={color}
      size={heroSize}
      variant={variant}
    >
      <HeroAvatar.Fallback
        classNames={{
          container: shape === "circle" ? "rounded-full" : "rounded-lor-sm",
        }}
        styles={{
          container: { backgroundColor: fallbackColors.backgroundColor },
          text: { color: fallbackColors.foregroundColor },
        }}
      >
        {initial}
      </HeroAvatar.Fallback>
      {image ? (
        <Image
          accessibilityIgnoresInvertColors
          cachePolicy="memory-disk"
          contentFit="cover"
          recyclingKey={image}
          source={{ uri: image }}
          style={StyleSheet.absoluteFill}
        />
      ) : null}
    </HeroAvatar>
  )
}
