import { useState, useEffect } from 'react'
import api, { getDeviceFingerprint, isLoggedIn, setServerUrl } from './api'
import LoginScreen from './pages/LoginScreen'
import MainScreen from './pages/MainScreen'
import LaunchSplash from './components/LaunchSplash'
import { AppErrorBoundary } from './components/AppErrorBoundary'
import type { ClientTheme } from './clientTheme'
import { getCachedTheme, saveCachedTheme } from './themeStore'
import { runAppStateMigrationIfNeeded } from './appStateMigration'
import { checkForUpdate, getAppVersion, type UpdateInfo } from './updateCheck'
import { useVpnLogSubscription } from './useVpnLogSubscription'
import { captureBuiltinLog } from './debugBuild'
import { getVkAccessToken, saveDeviceCallSet, saveVkAccessToken } from './vkConfig'
import { ensureBootstrapVpn, disconnectBootstrapVpn, waitUntilTunnelDown } from './bootstrapVpn'
import { prefetchServerSlotsViaTunnel } from './slotPrefetch'
import { runLaunchHandoff } from './launchHandoff'

const SERVER_URL = 'https://89-125-188-100.nip.io'

type Screen = 'login' | 'main'

async function loadThemeFromServer(): Promise<ClientTheme | null> {
  try {
    const res = await api.get('/api/vpn/theme')
    if (res.data) {
      saveCachedTheme(res.data)
      return res.data as ClientTheme
    }
  } catch {
    /* offline — cached/default */
  }
  return getCachedTheme()
}

export default function App() {
  const [screen, setScreen] = useState<Screen>(() => (isLoggedIn() ? 'main' : 'login'))
  const [booting, setBooting] = useState(true)
  const [bootDone, setBootDone] = useState(false)
  const [theme, setTheme] = useState<ClientTheme | null>(() => getCachedTheme())
  const [updateInfo, setUpdateInfo] = useState<UpdateInfo | null>(null)
  const [pendingReferralCode, setPendingReferralCode] = useState('')

  useVpnLogSubscription(captureBuiltinLog)

  useEffect(() => {
    runAppStateMigrationIfNeeded()
    const api_ = (window as any).electronAPI
    api_?.onVkAccessToken?.((token: string) => {
      if (token) saveVkAccessToken(token)
    })
    void api_?.vkAccountSaved?.()?.then((saved: { access_token?: string; bootstrap_hash?: string; main_hashes?: string[] } | null) => {
      if (!saved?.access_token || getVkAccessToken()) return
      saveVkAccessToken(saved.access_token)
      const hashes = [saved.bootstrap_hash, ...(saved.main_hashes || [])].filter(Boolean) as string[]
      if (hashes.length >= 6) saveDeviceCallSet(hashes)
    }).catch(() => null)
    setServerUrl(SERVER_URL)
    void checkForUpdate().then(info => {
      if (info?.available) setUpdateInfo(info)
    })
    let cancelled = false
    void runLaunchHandoff({
      loggedIn: isLoggedIn(),
      startTemporary: () => ensureBootstrapVpn(),
      pullConfigs: async (onProgress) => {
        try {
          const fresh = await loadThemeFromServer()
          if (!cancelled && fresh) setTheme(fresh)
          await prefetchServerSlotsViaTunnel(getDeviceFingerprint(), onProgress)
        } catch {
          /* конфиг доберётся тумблером, если полоска не успела */
        }
      },
      stopTunnel: () => disconnectBootstrapVpn(),
      waitDown: () => waitUntilTunnelDown(),
      onProgress: () => {},
    }).catch(() => (isLoggedIn() ? 'main' : 'login')).then(async next => {
      if (cancelled) return
      setBootDone(true)
      await new Promise(resolve => setTimeout(resolve, 480))
      if (cancelled) return
      setScreen(next)
      setBooting(false)
    })
    return () => {
      cancelled = true
    }
  }, [])

  useEffect(() => {
    const api_ = (window as any).electronAPI
    if (!api_?.onRefDeepLink) return
    const onRef = (payload: { code?: string }) => {
      const code = String(payload?.code || '').trim()
      if (!code) return
      if (isLoggedIn()) return
      setPendingReferralCode(code)
      setScreen('login')
    }
    api_.onRefDeepLink(onRef)
    return () => {
      api_.removeRefDeepLinkListeners?.()
    }
  }, [])

  const handleLoginDone = (themeData: ClientTheme | null) => {
    if (themeData) {
      setTheme(themeData)
      saveCachedTheme(themeData)
    }
    setPendingReferralCode('')
    setScreen('main')
  }

  const handleLogout = () => {
    setScreen('login')
    const cached = getCachedTheme()
    if (cached) setTheme(cached)
  }

  return (
    <AppErrorBoundary key={getAppVersion()}>
      <div className="w-full h-full">
        {booting ? (
          <LaunchSplash theme={theme} done={bootDone} />
        ) : null}
        {!booting && screen === 'login' && (
          <LoginScreen
            theme={theme}
            onLogin={handleLoginDone}
            initialReferralCode={pendingReferralCode}
          />
        )}
        {!booting && screen === 'main' && (
          <MainScreen
            theme={theme}
            initialUpdateInfo={updateInfo}
            onLogout={handleLogout}
          />
        )}
      </div>
    </AppErrorBoundary>
  )
}
