import { useEffect, useRef, useState } from 'react'
import SilentLogo from './SilentLogo'
import { themeToUi, type ClientTheme } from '../clientTheme'
import { useAppearanceMode } from '../appearanceStore'

/** Полоса короче названия и ползёт непрерывно, без скачков по слотам. */
function useSmoothFill(done: boolean): number {
  const value = useRef(0.02)
  const [shown, setShown] = useState(0.02)
  useEffect(() => {
    let frame = 0
    let last = performance.now()
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000)
      last = now
      const target = done ? 1 : 0.92
      const rate = done ? 3.2 : 0.55
      value.current += (target - value.current) * (1 - Math.exp(-rate * dt))
      setShown(value.current)
      if (!done || value.current < 0.997) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [done])
  return shown
}

/** Экран запуска: логотип и полоса, пока поднимается временный VPN. Цвета полосы — из темы. */
export default function LaunchSplash({
  theme,
  done,
}: {
  theme: ClientTheme | null
  done: boolean
}) {
  const [mode] = useAppearanceMode()
  const ui = themeToUi(theme, mode)
  const titleRef = useRef<HTMLParagraphElement>(null)
  const [track, setTrack] = useState(56)
  const fill = useSmoothFill(done)
  useEffect(() => {
    const width = titleRef.current?.offsetWidth ?? 96
    setTrack(Math.max(48, width))
  }, [ui.appTitle, ui.fontFamily])
  return (
    <div
      className="flex h-full w-full flex-col items-center justify-center"
      style={{ background: ui.bg, color: ui.fg, fontFamily: ui.fontFamily }}
    >
      <SilentLogo size={72} />
      <p ref={titleRef} className="mt-4 text-sm font-bold tracking-[0.22em]" style={{ color: ui.fg }}>
        {ui.appTitle}
      </p>
      <div
        className="mt-3 h-0.5 overflow-hidden rounded-full"
        style={{ width: track, background: ui.updateBarBg }}
      >
        <div className="h-full" style={{ width: `${fill * 100}%`, background: ui.updateBarProgress }} />
      </div>
    </div>
  )
}
