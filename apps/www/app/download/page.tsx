import { redirect } from "next/navigation"
import { SIGNUP_OPEN } from "@/app/lib/signup"
import { MACOS_DMG_URL } from "@/app/lib/urls"

export default function DownloadPage() {
  redirect(SIGNUP_OPEN ? MACOS_DMG_URL : "/#early-access")
}
