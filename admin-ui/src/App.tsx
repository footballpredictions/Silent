import { useState, useEffect, useCallback } from 'react'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import LoginPage from './pages/LoginPage'
import DashboardPage from './pages/DashboardPage'
import UsersPage from './pages/UsersPage'
import SubscriptionsPage from './pages/SubscriptionsPage'
import PaymentWalletsPage from './pages/PaymentWalletsPage'
import BypassPage from './pages/BypassPage'
import BonusesPage from './pages/BonusesPage'
import ThemePage from './pages/ThemePage'
import UpdatesPage from './pages/UpdatesPage'
import HivePage from './pages/HivePage'
import ProxyPage from './pages/ProxyPage'
import ExtraSettingsPage from './pages/ExtraSettingsPage'
import Layout from './components/Layout'
import { ErrorBoundary } from './components/ErrorBoundary'

async function validateAdminToken(token: string): Promise<boolean> {
  try {
    const res = await fetch('/api/admin/sessions', {
      headers: { Authorization: `Bearer ${token}` },
    })
    return res.ok
  } catch {
    return false
  }
}

function App() {
  const [token, setToken] = useState<string | null>(null)
  const [booting, setBooting] = useState(true)

  useEffect(() => {
    const stored = localStorage.getItem('admin_token')
    if (!stored) {
      setBooting(false)
      return
    }
    validateAdminToken(stored).then(ok => {
      if (ok) setToken(stored)
      else localStorage.removeItem('admin_token')
    }).finally(() => setBooting(false))
  }, [])

  const handleLogin = (t: string) => {
    localStorage.setItem('admin_token', t)
    setToken(t)
  }

  const handleLogout = useCallback(() => {
    const t = localStorage.getItem('admin_token')
    // Закрыть сессию на сервере; admin_device_token не трогаем — то же устройство
    if (t) {
      fetch('/api/admin/logout', {
        method: 'POST',
        headers: { Authorization: `Bearer ${t}` },
      }).catch(() => {})
    }
    localStorage.removeItem('admin_token')
    setToken(null)
  }, [])

  if (booting) {
    return (
      <div className="min-h-screen bg-[#0a0a0a] flex items-center justify-center">
        <p className="text-[#888] text-sm">Загрузка...</p>
      </div>
    )
  }

  return (
    <ErrorBoundary>
      <div className="admin-theme">
        <BrowserRouter>
          {!token ? (
            <LoginPage onLogin={handleLogin} />
          ) : (
            <Layout token={token} onLogout={handleLogout}>
              <Routes>
                <Route path="/" element={<Navigate to="/dashboard" replace />} />
                <Route path="/dashboard" element={<DashboardPage token={token} onUnauthorized={handleLogout} />} />
                <Route path="/users" element={<UsersPage token={token} />} />
                <Route path="/subscriptions" element={<SubscriptionsPage token={token} />} />
                <Route path="/payment-wallets" element={<PaymentWalletsPage token={token} />} />
                <Route path="/bypass" element={<BypassPage token={token} />} />
                <Route path="/vk" element={<Navigate to="/bypass" replace />} />
                <Route path="/promo" element={<BonusesPage token={token} />} />
                <Route path="/bonuses" element={<BonusesPage token={token} />} />
                <Route path="/theme" element={<ThemePage token={token} />} />
                <Route path="/updates" element={<UpdatesPage token={token} />} />
                <Route path="/hive" element={<HivePage token={token} />} />
                <Route path="/proxy" element={<ProxyPage token={token} />} />
                <Route path="/extra-settings" element={<ExtraSettingsPage token={token} />} />
                <Route path="*" element={<Navigate to="/dashboard" replace />} />
              </Routes>
            </Layout>
          )}
        </BrowserRouter>
      </div>
    </ErrorBoundary>
  )
}

export default App
