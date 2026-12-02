import { Image } from "expo-image"
import { useState } from "react"
import { View } from "react-native"
import { FileChip } from "@/components/file-chip"
import { ImageViewer } from "@/components/image-viewer"
import { PressableScale } from "@/components/ui/pressable-scale"
import type { Message } from "@/lib/api-types"
import { openFile } from "@/lib/open-file"

type Attachments = NonNullable<Message["attachments"]>
type Attachment = Attachments[number]

export function formatFileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const PORTRAIT_HEIGHT = 300
const UNKNOWN_HEIGHT = 220

// A lone image takes its own shape when the upload recorded its size, so
// its box is right before it loads and it is never letterboxed. Wide ones
// fill the row; tall ones are capped by height.
function soloImageStyle(image: Attachment | undefined) {
  const ratio = image?.width && image.height ? image.width / image.height : null
  if (!ratio) return { height: UNKNOWN_HEIGHT, width: "100%" as const }
  // Clamped: a panorama or a long screenshot would otherwise be a sliver.
  const shown = Math.min(Math.max(ratio, 0.5), 3)
  return shown >= 1
    ? { aspectRatio: shown, width: "100%" as const }
    : { aspectRatio: shown, height: PORTRAIT_HEIGHT }
}

export function MessageAttachments({
  messageId,
  attachments,
}: {
  messageId: string
  attachments: Attachments
}) {
  const [viewerIndex, setViewerIndex] = useState<number | null>(null)
  const images = attachments.filter((attachment) =>
    attachment.contentType.startsWith("image/")
  )
  // Each keeps its position in the message: the viewer finds it by that.
  const files = attachments
    .map((attachment, index) => ({ attachment, index }))
    .filter(({ attachment }) => !attachment.contentType.startsWith("image/"))
  const solo = images.length === 1 ? images[0] : undefined
  const soloStyle = soloImageStyle(solo)

  return (
    <View className="mt-one gap-one">
      {solo ? (
        <PressableScale
          accessibilityHint="Opens the image"
          accessibilityLabel={solo.filename}
          accessibilityRole="imagebutton"
          className={`max-w-[360px] overflow-hidden rounded-lor-sm bg-surface-secondary ${
            "height" in soloStyle && "aspectRatio" in soloStyle
              ? "self-start"
              : ""
          }`}
          hitSlop={0}
          onPress={() => setViewerIndex(0)}
          scale={0.98}
        >
          {/* From expo-image's cache: a picture seen before is there when
              its row scrolls back, with no reload. */}
          <Image
            accessibilityLabel={solo.filename}
            cachePolicy="memory-disk"
            contentFit={"aspectRatio" in soloStyle ? "cover" : "contain"}
            recyclingKey={solo.url}
            source={{ uri: solo.url }}
            style={soloStyle}
          />
        </PressableScale>
      ) : images.length > 1 ? (
        <View className="max-w-[360px] flex-row flex-wrap gap-one">
          {images.map((image, index) => (
            <PressableScale
              accessibilityHint="Opens the image"
              accessibilityLabel={image.filename}
              accessibilityRole="imagebutton"
              className="aspect-square w-[49%] overflow-hidden rounded-lor-sm bg-surface-secondary"
              hitSlop={0}
              key={image.url}
              onPress={() => setViewerIndex(index)}
              scale={0.98}
            >
              <Image
                accessibilityLabel={image.filename}
                cachePolicy="memory-disk"
                contentFit="cover"
                recyclingKey={image.url}
                source={{ uri: image.url }}
                style={{ height: "100%", width: "100%" }}
              />
            </PressableScale>
          ))}
        </View>
      ) : null}
      {files.length > 0 ? (
        <View className="max-w-[420px] gap-one">
          {files.map(({ attachment, index }) => (
            <FileChip
              key={attachment.url}
              name={attachment.filename}
              onPress={() => openFile({ messageId, index })}
              size={attachment.size}
            />
          ))}
        </View>
      ) : null}
      {viewerIndex !== null ? (
        <ImageViewer
          images={images}
          initialIndex={viewerIndex}
          onClose={() => setViewerIndex(null)}
        />
      ) : null}
    </View>
  )
}
