import en from './en.json'
import ja from './ja.json'

const messages = { en, ja }
export const translate = (locale: keyof typeof messages, key: keyof typeof en) =>
  messages[locale][key]
export const brand = () => 'Mojilint'
export const displayName = (user: { name: string }) => user.name
