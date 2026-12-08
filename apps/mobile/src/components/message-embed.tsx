import ExternalLinkIcon from "@hugeicons/core-free-icons/ExternalLinkIcon"
import { HugeiconsIcon } from "@hugeicons/react-native"
import { Image } from "expo-image"
import { useThemeColor } from "heroui-native/hooks"
import { Text, View } from "react-native"
import { PressableScale } from "@/components/ui/pressable-scale"
import type { Message } from "@/lib/api-types"
import { openExternalUrl } from "@/lib/open-url"
import { openSessionBrowser } from "@/lib/session-browser"

// Link previews and webhook cards (Discord embeds / Slack attachments).
// Rich cards may have no url (not tappable), sender-chosen accent colors,
// author lines, field pairs, and a footer.
function formatTimestamp(value: string): string | null {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return null
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  })
}

export function MessageEmbed({ embed }: { embed: Message["embeds"][number] }) {
  const accent = useThemeColor("accent")
  const timestamp = embed.timestamp ? formatTimestamp(embed.timestamp) : null
  // All present metadata, not just the first: site attribution, the sender's
  // footer text, then the event time.
  const footer = [embed.siteName, embed.footer, timestamp]
    .filter(Boolean)
    .join(" · ")
  // A shared session preview shows its picture from when it was shared.
  const picture = embed.image ?? embed.thumbnail ?? embed.preview?.picture?.url
  const body = (
    <>
      <View className="gap-one p-three">
        {embed.author?.name ? (
          <Text className="text-xs font-semibold text-foreground">
            {embed.author.name}
          </Text>
        ) : null}
        {embed.title ? (
          <Text
            className={
              embed.url
                ? "text-sm font-semibold text-accent"
                : "text-sm font-semibold text-foreground"
            }
            numberOfLines={2}
          >
            {embed.title}
          </Text>
        ) : null}
        {embed.description ? (
          <Text className="text-[13px] leading-[18px] text-muted">
            {embed.description}
          </Text>
        ) : null}
        {embed.fields?.length
          ? embed.fields.map((field, index) => (
              <View key={`${field.name}-${index}`}>
                {field.name ? (
                  <Text className="text-xs font-semibold text-foreground">
                    {field.name}
                  </Text>
                ) : null}
                {field.value ? (
                  <Text className="text-[13px] leading-[18px] text-muted">
                    {field.value}
                  </Text>
                ) : null}
              </View>
            ))
          : null}
        {!embed.title &&
        !embed.description &&
        !embed.fields?.length &&
        embed.url ? (
          <View className="flex-row items-center gap-two">
            <HugeiconsIcon color={accent} icon={ExternalLinkIcon} size={14} />
            <Text
              className="min-w-0 flex-1 text-sm text-accent"
              numberOfLines={2}
            >
              {embed.url}
            </Text>
          </View>
        ) : null}
      </View>
      {picture ? (
        <Image
          accessibilityLabel={embed.title ?? "Embed image"}
          cachePolicy="memory-disk"
          contentFit="cover"
          contentPosition="top"
          source={{ uri: picture }}
          // A style, not a class: expo-image takes no className, so the
          // picture had no height and never showed.
          style={{ height: embed.preview ? 220 : 180, width: "100%" }}
        />
      ) : null}
      {footer ? (
        <View className="border-t border-border px-three py-two">
          <Text className="text-xs text-muted">{footer}</Text>
        </View>
      ) : null}
    </>
  )

  const className =
    "mt-one max-w-[480px] overflow-hidden rounded-lor-sm border border-border border-l-[3px] bg-surface-secondary"
  const accentStyle = embed.color
    ? { borderLeftColor: embed.color }
    : { borderLeftColor: accent }

  if (!embed.url) {
    return (
      <View className={className} style={accentStyle}>
        {body}
      </View>
    )
  }
  return (
    <PressableScale
      scale={0.98}
      hitSlop={0}
      accessibilityHint={
        embed.preview ? "Opens the live preview" : "Opens the link"
      }
      accessibilityLabel={embed.title ?? embed.url}
      accessibilityRole="link"
      className={className}
      style={accentStyle}
      onPress={() => {
        // A session preview an agent shared (share_preview): watch it here.
        if (embed.preview) {
          const url = embed.url
          void openSessionBrowser(
            embed.preview.sessionId,
            false,
            url ? () => openExternalUrl(url) : undefined
          )
        } else if (embed.url) openExternalUrl(embed.url)
      }}
    >
      {body}
    </PressableScale>
  )
}
