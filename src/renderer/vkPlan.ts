/** Слоты VK Teams. Временный VPN берёт только первый, основной — все шесть. */
export const TEAMS_BOOTSTRAP_SLOT = 'vkteams'
export const TEAMS_MAIN_SLOTS = [
  'vkteams-2',
  'vkteams-3',
  'vkteams-4',
  'vkteams-5',
  'vkteams-6',
  'vkteams-7',
] as const

/** CALL IN: шесть звонков, первый же слот годится и для временного VPN. */
export const ACCOUNT_CALL_TARGET = 6
export const MAIN_WORKER_TARGET = 63
export const BOOTSTRAP_WORKER_TARGET = 9
