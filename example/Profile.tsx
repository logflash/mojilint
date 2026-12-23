import { brand, displayName, translate as t } from './messages'

export function Profile({ user, locale }: { user: { name: string }; locale: 'en' | 'ja' }) {
  const welcome = t(locale, 'welcome')
  return (
    <section aria-label={t(locale, 'profile')}>
      <h1>{brand()}</h1>
      <p>
        {welcome}, {displayName(user)}!
      </p>
    </section>
  )
}
