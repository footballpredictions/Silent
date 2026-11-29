import cityNames from '../assets/ruCityNames.json'

const aliases: Readonly<Record<string, string>> = cityNames

export function cityLabel(name: string): string {
  const key = name.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
  return Object.prototype.hasOwnProperty.call(aliases, key) ? aliases[key] : name
}
