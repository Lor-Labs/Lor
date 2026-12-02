import { Redirect, router } from "expo-router"
import { useRef, useState } from "react"
import { ActivityIndicator, Image, Text, TextInput, View } from "react-native"
import { KeyboardAwareScrollView } from "react-native-keyboard-controller"
import { PressableScale } from "@/components/ui/pressable-scale"
import { Screen } from "@/components/ui/screen"
import { useBetaAvailability } from "@/hooks/use-beta"
import { useTheme } from "@/hooks/use-theme"
import { authClient } from "@/lib/auth-client"
import { markEmailVerificationPending } from "@/lib/email-verification"
import { consumePendingInviteCode } from "@/lib/invites"
import lorMark from "../../assets/images/splash-icon.png"

const MIN_PASSWORD_LENGTH = 8

export default function SignupRoute() {
  const { data: beta, isPending } = useBetaAvailability()
  if (isPending)
    return (
      <Screen>
        <ActivityIndicator />
      </Screen>
    )
  if (beta?.open) return <SignUpScreen />
  return (
    <Screen className="bg-lor-bg dark:bg-lor-bg-dark">
      <View className="flex-1 justify-center gap-four px-seven">
        <Text className="text-2xl font-bold text-lor-text dark:text-lor-text-dark">
          Signups are temporarily closed
        </Text>
        <Text className="text-base text-lor-text-secondary dark:text-lor-text-secondary-dark">
          {beta?.enabled
            ? "All available beta places are taken or enrollment is paused. Existing teams can still invite members. Join the waitlist on the Lor website."
            : "Ask your workspace admin for an email invitation to join Lor."}
        </Text>
        <PressableScale
          accessibilityRole="button"
          className="min-h-11 justify-center"
          feedback="dim"
          onPress={() => router.replace("/sign-in")}
        >
          <Text className="font-semibold text-lor-accent dark:text-lor-accent-dark">
            Sign in
          </Text>
        </PressableScale>
      </View>
    </Screen>
  )
}

function SignUpScreen() {
  const theme = useTheme()
  const { data: session } = authClient.useSession()
  const [name, setName] = useState("")
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const pendingInviteCodeRef = useRef<string | null | undefined>(undefined)
  const emailRef = useRef<TextInput>(null)
  const passwordRef = useRef<TextInput>(null)

  if (session) {
    if (pendingInviteCodeRef.current === undefined) {
      pendingInviteCodeRef.current = consumePendingInviteCode()
    }
    const pendingInviteCode = pendingInviteCodeRef.current
    if (pendingInviteCode) {
      return (
        <Redirect
          href={{
            pathname: "/invite/[code]",
            params: { code: pendingInviteCode },
          }}
        />
      )
    }
    return <Redirect href="/" />
  }

  const canSubmit =
    name.trim().length > 0 &&
    email.trim().length > 0 &&
    password.length >= MIN_PASSWORD_LENGTH &&
    !submitting

  const signUp = async () => {
    if (!canSubmit) return
    setError(null)
    setSubmitting(true)
    try {
      const result = await authClient.signUp.email({
        name: name.trim(),
        email: email.trim(),
        password,
        // The verification email link lands on this deep link after
        // verifying, carrying the session across (expo plugin).
        callbackURL: "/verify-email",
      })
      if (result.error) {
        setError(result.error.message ?? "Could not create your account")
        return
      }
      markEmailVerificationPending()
      router.replace({
        pathname: "/check-email",
        params: { email: email.trim() },
      })
    } catch {
      setError("Sign up failed. Check your connection and try again.")
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Screen className="bg-lor-bg dark:bg-lor-bg-dark">
      <KeyboardAwareScrollView
        bottomOffset={96}
        contentContainerClassName="flex-grow justify-center px-seven py-six"
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <Image
          source={lorMark}
          className="mb-seven"
          style={{ width: 54, height: 48 }}
        />
        <View className="mb-eight gap-two">
          <Text className="text-[28px] font-bold tracking-[-0.6px] text-lor-text dark:text-lor-text-dark">
            Create your account
          </Text>
          <Text className="text-base leading-[22px] text-lor-text-secondary dark:text-lor-text-secondary-dark">
            Enter your information below to get started.
          </Text>
        </View>
        <View className="gap-four">
          <View className="gap-two">
            <Text className="text-[13px] font-semibold text-lor-text-secondary dark:text-lor-text-secondary-dark">
              Display name
            </Text>
            <TextInput
              autoCapitalize="words"
              autoComplete="name"
              className="min-h-[52px] rounded-lor-md border border-lor-border bg-lor-surface px-three text-base text-lor-text dark:border-lor-border-dark dark:bg-lor-surface-dark dark:text-lor-text-dark"
              onChangeText={setName}
              onSubmitEditing={() => emailRef.current?.focus()}
              placeholder="Your name"
              returnKeyType="next"
              submitBehavior="submit"
              placeholderTextColor={theme.textTertiary}
              textContentType="name"
              value={name}
            />
          </View>
          <View className="gap-two">
            <Text className="text-[13px] font-semibold text-lor-text-secondary dark:text-lor-text-secondary-dark">
              Email
            </Text>
            <TextInput
              autoCapitalize="none"
              autoComplete="email"
              autoCorrect={false}
              className="min-h-[52px] rounded-lor-md border border-lor-border bg-lor-surface px-three text-base text-lor-text dark:border-lor-border-dark dark:bg-lor-surface-dark dark:text-lor-text-dark"
              keyboardType="email-address"
              onChangeText={setEmail}
              onSubmitEditing={() => passwordRef.current?.focus()}
              placeholder="you@company.com"
              ref={emailRef}
              returnKeyType="next"
              submitBehavior="submit"
              placeholderTextColor={theme.textTertiary}
              textContentType="emailAddress"
              value={email}
            />
          </View>
          <View className="gap-two">
            <Text className="text-[13px] font-semibold text-lor-text-secondary dark:text-lor-text-secondary-dark">
              Password
            </Text>
            <TextInput
              autoComplete="new-password"
              className="min-h-[52px] rounded-lor-md border border-lor-border bg-lor-surface px-three text-base text-lor-text dark:border-lor-border-dark dark:bg-lor-surface-dark dark:text-lor-text-dark"
              onChangeText={setPassword}
              onSubmitEditing={() => void signUp()}
              placeholder="At least 8 characters"
              placeholderTextColor={theme.textTertiary}
              ref={passwordRef}
              returnKeyType="go"
              secureTextEntry
              textContentType="newPassword"
              value={password}
            />
            <Text className="text-xs text-lor-text-tertiary dark:text-lor-text-tertiary-dark">
              Must be at least 8 characters long.
            </Text>
          </View>
          {error ? (
            <Text className="text-[13px] leading-[18px] text-lor-danger dark:text-lor-danger-dark">
              {error}
            </Text>
          ) : null}
          <PressableScale
            accessibilityRole="button"
            accessibilityState={{ busy: submitting, disabled: !canSubmit }}
            className={`mt-two min-h-[52px] items-center justify-center rounded-lor-md ${
              canSubmit
                ? "bg-lor-accent dark:bg-lor-accent-dark"
                : "bg-lor-divider dark:bg-lor-divider-dark"
            }`}
            hitSlop={0}
            onPress={() => void signUp()}
            scale={canSubmit ? 0.98 : 1}
          >
            {submitting ? (
              <ActivityIndicator color={theme.accentForeground} />
            ) : (
              <Text
                className={
                  canSubmit
                    ? "text-base font-semibold text-lor-accent-fg dark:text-lor-accent-fg-dark"
                    : "text-base font-semibold text-lor-text-tertiary dark:text-lor-text-tertiary-dark"
                }
              >
                Create account
              </Text>
            )}
          </PressableScale>
          <PressableScale
            accessibilityRole="button"
            className="min-h-11 items-center justify-center"
            feedback="dim"
            hitSlop={0}
            onPress={() => router.replace("/sign-in")}
          >
            <Text className="text-sm font-medium text-lor-text-secondary dark:text-lor-text-secondary-dark">
              Already have an account?{" "}
              <Text className="font-semibold text-lor-accent dark:text-lor-accent-dark">
                Sign in
              </Text>
            </Text>
          </PressableScale>
        </View>
      </KeyboardAwareScrollView>
    </Screen>
  )
}
