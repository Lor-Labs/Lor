import { registerGlobals } from "@livekit/react-native"
import { features } from "@repo/utils/features"
import { QueryClientProvider } from "@tanstack/react-query"
import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from "expo-router"
import * as ScreenOrientation from "expo-screen-orientation"
import * as SplashScreen from "expo-splash-screen"
import { StatusBar } from "expo-status-bar"
import { HeroUINativeProvider } from "heroui-native/provider"
import { useEffect } from "react"
import { useColorScheme, View } from "react-native"
import { GestureHandlerRootView } from "react-native-gesture-handler"
import { KeyboardProvider } from "react-native-keyboard-controller"

import "../global.css"
import { AnimatedSplashOverlay } from "@/components/animated-icon"
import { AppUpdates } from "@/components/app-updates"
import { PushNotifications } from "@/components/push-notifications"
import { CallTile } from "@/components/voice/call-tile"
import { SocketProvider } from "@/context/socket-context"
import { UnreadProvider } from "@/context/unread-context"
import { VoiceCallProvider } from "@/context/voice-call-context"
import { WorkspaceProvider } from "@/context/workspace-context"
import { queryClient, subscribeQueryFocus } from "@/lib/query-client"
import { restoreThemePreference } from "@/lib/theme-preference"

SplashScreen.preventAutoHideAsync()
if (features.voiceChannels) registerGlobals()
restoreThemePreference()

// The navigator paints its own background behind every screen: during a
// push, under a modal's corners, while a screen has nothing to draw yet. On
// React Navigation's grey (or pure black) that shows as a flash, so it is
// Lor's page colour (--color-lor-bg, the splash's too).
const LIGHT_THEME = {
  ...DefaultTheme,
  colors: { ...DefaultTheme.colors, background: "#fdfcf9", card: "#fdfcf9" },
}
const DARK_THEME = {
  ...DarkTheme,
  colors: { ...DarkTheme.colors, background: "#0e0d0b", card: "#0e0d0b" },
}

export default function RootLayout() {
  const colorScheme = useColorScheme()

  // The app is portrait; only the screen share viewer turns with the phone.
  useEffect(() => {
    void ScreenOrientation.lockAsync(
      ScreenOrientation.OrientationLock.PORTRAIT_UP
    )
  }, [])
  useEffect(() => subscribeQueryFocus(), [])
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <QueryClientProvider client={queryClient}>
        <HeroUINativeProvider>
          <KeyboardProvider>
            <ThemeProvider
              value={colorScheme === "dark" ? DARK_THEME : LIGHT_THEME}
            >
              <StatusBar style={colorScheme === "dark" ? "light" : "dark"} />
              <SocketProvider>
                <UnreadProvider>
                  <WorkspaceProvider>
                    <VoiceCallProvider>
                      <PushNotifications />
                      <View style={{ flex: 1 }}>
                        <Stack screenOptions={{ headerShown: false }}>
                          <Stack.Screen
                            name="file"
                            options={{ presentation: "modal" }}
                          />
                          <Stack.Screen
                            name="chat/new"
                            options={{ presentation: "modal" }}
                          />
                        </Stack>
                        {features.voiceChannels && <CallTile />}
                        <AppUpdates />
                      </View>
                      <AnimatedSplashOverlay />
                    </VoiceCallProvider>
                  </WorkspaceProvider>
                </UnreadProvider>
              </SocketProvider>
            </ThemeProvider>
          </KeyboardProvider>
        </HeroUINativeProvider>
      </QueryClientProvider>
    </GestureHandlerRootView>
  )
}
