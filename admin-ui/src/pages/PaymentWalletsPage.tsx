import { useCallback, useEffect, useState } from 'react'
import type { FormEvent } from 'react'
import { Wallet } from 'lucide-react'

type WalletSlot = {
  slot: number
  wallet: string
  active: boolean
  enabled: boolean
  awaiting_test: boolean
  managed: boolean
}

type WalletSettings = {
  wallets: WalletSlot[]
  notification_url: string
  relay_sync_configured: boolean
}

const endpoint = '/api/admin/settings/yumoney-wallets'
const providerEndpoint = '/api/admin/settings/payment-provider'
const agreementEndpoint = '/api/admin/settings/payment-agreement'
const notificationSettings = 'https://yoomoney.ru/transfer/myservices/http-notification'
type Provider = 'yumoney' | 'rollypay' | 'mixed'

export default function PaymentWalletsPage({ token }: { token: string }) {
  const [settings, setSettings] = useState<WalletSettings | null>(null)
  const [provider, setProvider] = useState<Provider>('yumoney')
  const [agreement, setAgreement] = useState<Provider>('yumoney')
  const [slot, setSlot] = useState<number | null>(null)
  const [wallet, setWallet] = useState('')
  const [secret, setSecret] = useState('')
  const [saving, setSaving] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [publishing, setPublishing] = useState(false)
  const [toggling, setToggling] = useState<number | null>(null)
  const [error, setError] = useState('')

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch(endpoint, { headers: { Authorization: `Bearer ${token}` }, signal })
      if (!response.ok) throw new Error('request failed')
      setSettings(await response.json())
      setError('')
    } catch {
      if (!signal?.aborted) setError('Не удалось загрузить кошельки.')
    }
  }, [token])

  const loadProvider = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch(providerEndpoint, { headers: { Authorization: `Bearer ${token}` }, signal })
      if (!response.ok) throw new Error('request failed')
      const data = await response.json()
      setProvider(data.provider === 'rollypay' || data.provider === 'mixed' ? data.provider : 'yumoney')
    } catch {
      if (!signal?.aborted) setError('Не удалось загрузить способ оплаты.')
    }
  }, [token])

  const choose = async (next: Provider) => {
    if (next === provider || switching) return
    setSwitching(true)
    setError('')
    try {
      const response = await fetch(providerEndpoint, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ provider: next }),
      })
      const data = await response.json()
      if (!response.ok) {
        setError(typeof data.detail === 'string' ? data.detail : 'Не удалось сменить способ оплаты.')
        return
      }
      setProvider(data.provider === 'rollypay' || data.provider === 'mixed' ? data.provider : 'yumoney')
    } catch {
      setError('Не удалось сменить способ оплаты.')
    } finally {
      setSwitching(false)
    }
  }

  const loadAgreement = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch(agreementEndpoint, { headers: { Authorization: `Bearer ${token}` }, signal })
      if (!response.ok) throw new Error('request failed')
      const data = await response.json()
      setAgreement(data.agreement === 'rollypay' ? 'rollypay' : 'yumoney')
    } catch {
      if (!signal?.aborted) setError('Не удалось загрузить соглашение.')
    }
  }, [token])

  const publishAgreement = async (next: Provider) => {
    if (publishing) return
    setPublishing(true)
    setError('')
    try {
      const response = await fetch(agreementEndpoint, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ agreement: next }),
      })
      const data = await response.json()
      if (!response.ok) {
        setError(typeof data.detail === 'string' ? data.detail : 'Соглашение не опубликовалось. Нажмите ещё раз.')
        return
      }
      setAgreement(data.agreement === 'rollypay' ? 'rollypay' : 'yumoney')
    } catch {
      setError('Соглашение не опубликовалось. Нажмите ещё раз.')
    } finally {
      setPublishing(false)
    }
  }

  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    void loadProvider(controller.signal)
    void loadAgreement(controller.signal)
    return () => controller.abort()
  }, [load, loadProvider, loadAgreement])

  const awaitingTest = settings?.wallets.some(item => item.awaiting_test) ?? false
  useEffect(() => {
    if (!awaitingTest || slot !== null || toggling !== null) return
    const controller = new AbortController()
    const timer = window.setInterval(() => void load(controller.signal), 5000)
    return () => {
      window.clearInterval(timer)
      controller.abort()
    }
  }, [awaitingTest, slot, toggling, load])

  function edit(item: WalletSlot) {
    setSlot(item.slot)
    setWallet(item.wallet)
    setSecret('')
    setError('')
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (slot === null || saving) return
    setSaving(true)
    setError('')
    try {
      const response = await fetch(endpoint, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ slot, wallet, secret }),
      })
      const data = await response.json()
      if (!response.ok) {
        setError(typeof data.detail === 'string' ? data.detail : 'Не удалось сохранить кошелёк.')
        return
      }
      setSettings(data)
      setSecret('')
      setSlot(null)
    } catch {
      setError('Не удалось сохранить кошелёк.')
    } finally {
      setSaving(false)
    }
  }

  async function toggle(item: WalletSlot) {
    setToggling(item.slot)
    setError('')
    try {
      const response = await fetch(`${endpoint}/${item.slot}`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: !item.enabled }),
      })
      const data = await response.json()
      if (!response.ok) {
        setError(typeof data.detail === 'string' ? data.detail : 'Не удалось изменить состояние кошелька.')
        return
      }
      setSettings(data)
    } catch {
      setError('Не удалось изменить состояние кошелька.')
    } finally {
      setToggling(null)
    }
  }

  const button = 'rounded-lg border border-[#333] px-3 py-2 text-sm text-white hover:bg-[#242424] disabled:opacity-50'
  const input = 'w-full rounded-lg border border-[#333] bg-[#111] px-3 py-2 text-white'
  const empty = settings?.wallets.find(item => item.managed && !item.wallet)
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <h1 className="flex items-center gap-3 text-2xl font-semibold text-white">
        <Wallet className="h-6 w-6" /> Платежи
      </h1>
      <p className="text-sm text-[#aaa]">Способ оплаты и текст соглашения на сайте меняются отдельно. Можно оставить соглашение ЮMoney и выбрать RollyPay.</p>
      {error && <p role="alert" className="text-sm text-red-400">{error}</p>}
      <div role="radiogroup" aria-label="Способ оплаты" className="grid gap-3 sm:grid-cols-3">
        <button type="button" role="radio" aria-checked={provider === 'yumoney'} disabled={switching}
          onClick={() => void choose('yumoney')}
          className={`rounded-xl border p-4 text-left ${provider === 'yumoney' ? 'border-blue-500 bg-[#171717]' : 'border-[#292929] bg-[#111]'} disabled:opacity-50`}>
          <span className="block font-medium text-white">ЮMoney</span>
          <span className="mt-1 block text-sm text-[#aaa]">Текущие кошельки, секрет и HTTP-уведомления.</span>
        </button>
        <button type="button" role="radio" aria-checked={provider === 'rollypay'} disabled={switching}
          onClick={() => void choose('rollypay')}
          className={`rounded-xl border p-4 text-left ${provider === 'rollypay' ? 'border-blue-500 bg-[#171717]' : 'border-[#292929] bg-[#111]'} disabled:opacity-50`}>
          <span className="block font-medium text-white">RollyPay</span>
          <span className="mt-1 block text-sm text-[#aaa]">Заглушка на приёмнике. Соглашение на сайте не меняется.</span>
        </button>
        <button type="button" role="radio" aria-checked={provider === 'mixed'} disabled={switching}
          onClick={() => void choose('mixed')}
          className={`rounded-xl border p-4 text-left ${provider === 'mixed' ? 'border-blue-500 bg-[#171717]' : 'border-[#292929] bg-[#111]'} disabled:opacity-50`}>
          <span className="block font-medium text-white">Совместный режим</span>
          <span className="mt-1 block text-sm text-[#aaa]">До 1.0.178 включительно — ЮMoney, в 1.0.179 — RollyPay. С версии 1.0.180 доступен выбор способа оплаты.</span>
        </button>
      </div>
      <section aria-label="Пользовательское соглашение" className="space-y-3">
        <h2 className="font-medium text-white">Пользовательское соглашение</h2>
        <p className="text-sm text-[#aaa]">Кнопка публикует пункт 4 на сайт. Повторное нажатие отправляет тот же текст ещё раз.</p>
        <div className="grid gap-3 sm:grid-cols-2">
          <button type="button" disabled={publishing} onClick={() => void publishAgreement('yumoney')}
            className={`rounded-xl border p-4 text-left disabled:opacity-50 ${agreement === 'yumoney' ? 'border-blue-500 bg-[#171717]' : 'border-[#292929] bg-[#111]'}`}>
            <span className="block font-medium text-white">Соглашение ЮMoney</span>
            <span className="mt-1 block text-sm text-[#aaa]">Пункт 4: платежи и пожертвования.</span>
          </button>
          <button type="button" disabled={publishing} onClick={() => void publishAgreement('rollypay')}
            className={`rounded-xl border p-4 text-left disabled:opacity-50 ${agreement === 'rollypay' ? 'border-blue-500 bg-[#171717]' : 'border-[#292929] bg-[#111]'}`}>
            <span className="block font-medium text-white">Соглашение RollyPay</span>
            <span className="mt-1 block text-sm text-[#aaa]">Пункт 4: пробный период и подписки.</span>
          </button>
        </div>
      </section>
      {provider === 'rollypay' && (
        <section role="status" className="space-y-2 rounded-xl border border-dashed border-[#444] bg-[#171717] p-4">
          <h2 className="font-medium text-white">RollyPay ещё не подключён</h2>
          <p className="text-sm text-[#aaa]">Оплата через RollyPay появится позже. Заглушка с логотипом: https://153-52-117-159.nip.io/rollypay/ . Приёмник проксирует на Улей.</p>
        </section>
      )}
      {provider !== 'rollypay' && !settings && <button className={button} onClick={() => void load()}>Обновить</button>}
      {provider !== 'rollypay' && settings && (
        <>
          <section className="space-y-2 rounded-xl border border-[#292929] bg-[#171717] p-4">
            <h2 className="font-medium text-white">HTTP-уведомления</h2>
            <input className={input} aria-label="Адрес HTTP-уведомлений" value={settings.notification_url} readOnly />
            <a href={notificationSettings} target="_blank" rel="noopener noreferrer" className="inline-block text-sm text-blue-400">
              Открыть настройки ЮMoney
            </a>
            {!settings.relay_sync_configured && (
              <p role="status" className="text-sm text-amber-400">Синхронизация новых секретов с приёмником ещё не подключена.</p>
            )}
            {awaitingTest && settings.relay_sync_configured && (
              <p role="status" className="text-sm text-[#aaa]">Нажмите «Протестировать» в ЮMoney. После получения уведомления кошелёк автоматически войдёт в очередь.</p>
            )}
          </section>

          <section aria-label="Очередь кошельков" className="divide-y divide-[#292929] rounded-xl border border-[#292929] bg-[#171717]">
            {settings.wallets.filter(item => item.wallet).map(item => (
              <div key={item.slot} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                <p className="min-w-0 break-all text-sm text-white">{item.slot}. {item.wallet}</p>
                <div className="flex items-center gap-3">
                  <span className={item.enabled ? 'text-sm text-emerald-400' : 'text-sm text-amber-400'}>
                    {item.enabled ? 'Принимает оплату' : item.active ? 'На паузе' : item.awaiting_test ? 'Ждёт теста ЮMoney' : 'Нужен секрет'}
                  </span>
                  <button type="button" role="switch" aria-checked={item.enabled}
                    aria-label={`Новые оплаты на кошелёк №${item.slot}`}
                    disabled={!item.active || toggling !== null || slot !== null}
                    onClick={() => void toggle(item)}
                    className={`relative h-6 w-11 shrink-0 rounded-full border border-[#444] transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-400 disabled:opacity-50 ${item.enabled ? 'bg-blue-600' : 'bg-[#303030]'}`}>
                    <span className={`absolute top-0.5 h-4 w-4 rounded-full bg-white transition-[left] ${item.enabled ? 'left-6' : 'left-0.5'}`} />
                  </button>
                  {item.managed && !item.active && <button className={button} onClick={() => edit(item)}>Настроить</button>}
                </div>
              </div>
            ))}
          </section>
          {empty && slot === null && <button className={button} onClick={() => edit(empty)}>Добавить кошелёк</button>}

          {slot !== null && (
            <form onSubmit={save} className="space-y-4 rounded-xl border border-[#292929] bg-[#171717] p-4">
              <h2 className="font-medium text-white">Кошелёк №{slot}</h2>
              <label className="block space-y-1 text-sm text-[#aaa]">
                <span>Номер кошелька</span>
                <input className={input} inputMode="numeric" pattern="[0-9]{10,25}" required
                  value={wallet} onChange={event => setWallet(event.target.value)} />
              </label>
              <label className="block space-y-1 text-sm text-[#aaa]">
                <span>Секретное слово HTTP-уведомлений</span>
                <input className={input} type="password" autoComplete="new-password" maxLength={512} required
                  value={secret} onChange={event => setSecret(event.target.value)} />
              </label>
              <div className="flex gap-2">
                <button className={button} disabled={saving} type="submit">{saving ? 'Сохраняю…' : 'Сохранить'}</button>
                <button className={button} disabled={saving} type="button" onClick={() => { setSlot(null); setSecret(''); setError('') }}>
                  Отмена
                </button>
              </div>
            </form>
          )}
        </>
      )}
    </div>
  )
}
