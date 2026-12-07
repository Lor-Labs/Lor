import * as WebBrowser from "expo-web-browser"
import { Alert } from "react-native"
import { api, responseMessage } from "@/lib/api"

// A code session's browser on the phone (reference/planned/sandbox-browser-runbook.md
// §4): the live view's page from the sandbox in an in-app browser. Driving takes
// control first and hands it back when the browser closes. iOS reports the
// close; elsewhere the sandbox's gateway hands control back 2 minutes after
// the view goes away.
export async function openSessionBrowser(
  sessionId: string,
  drive: boolean,
  // What to do instead of an alert when the preview can't be opened (no
  // access to drive it, an archived session): a shared card opens its link.
  otherwise?: () => void
) {
  try {
    if (drive) {
      const taken = await api.v1.sessions[":sessionId"].browser.control.$post({
        param: { sessionId },
        json: { take: true },
      })
      if (!taken.ok) {
        throw new Error(await responseMessage(taken, "Couldn't take control"))
      }
    }
    const res = await api.v1.sessions[":sessionId"].browser.$post({
      param: { sessionId },
      // Watching is a watch-only view: it never counts as the controller.
      query: drive ? {} : { watch: "true" },
    })
    if (!res.ok) {
      throw new Error(await responseMessage(res, "The preview didn't start"))
    }
    const view = await res.json()
    if (view.status === "unavailable") {
      if (otherwise) return otherwise()
      Alert.alert(
        "No preview in this session",
        "This session's sandbox predates the preview. Start a new session to use it."
      )
      return
    }
    const result = await WebBrowser.openBrowserAsync(view.url)
    // iOS: "cancel" when the person closes it, "dismiss" when code does.
    if (drive && (result.type === "cancel" || result.type === "dismiss")) {
      await api.v1.sessions[":sessionId"].browser.control
        .$post({ param: { sessionId }, json: { take: false } })
        .catch(() => {})
    }
  } catch (err) {
    if (otherwise) return otherwise()
    Alert.alert(
      "Couldn't open the preview",
      err instanceof Error ? err.message : "Please try again in a moment."
    )
  }
}
