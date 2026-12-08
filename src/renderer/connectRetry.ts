/**
 * Первый vpnConnect иногда отменяется: анимация ещё снимает временный туннель
 * и увеличивает номер сессии. Клиент (wdtt) при этом не появляется.
 * Один повтор, пока тумблер ещё включён. Второй раз — как раньше, сброс.
 */
export function afterCancelledConnect(
  retriesUsed: number,
  userStillWantsVpn: boolean,
): 'retry' | 'reset' {
  if (userStillWantsVpn && retriesUsed < 1) return 'retry'
  return 'reset'
}
