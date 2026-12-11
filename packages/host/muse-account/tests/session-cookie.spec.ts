import { expect, it } from 'vitest'
import { issuedMuseSessionCookie, isMuseSessionCookieName, museSessionToken, parseMuseSessionCookie } from '../src/session-cookie.ts'

it('reads the release gateway cookie and the development site cookie, and no other name', () => {
  expect(parseMuseSessionCookie('__Host-muse=release-value')).toEqual({ name: '__Host-muse', value: 'release-value' })
  expect(parseMuseSessionCookie('__Host-muse-dev=dev-value')).toEqual({ name: '__Host-muse-dev', value: 'dev-value' })
  for (const cookie of ['__Host-muse-staging=value', 'muse=value', '__Host-muse=', '__Host-muse=two words', '__Host-muse=a; Path=/']) {
    expect(parseMuseSessionCookie(cookie)).toBeNull()
  }
  expect(isMuseSessionCookieName('__Host-muse-dev')).toBe(true)
  expect(isMuseSessionCookieName('__host-muse')).toBe(false)
})

it('takes the first sign-in cookie a response sets, without its attributes', () => {
  expect(issuedMuseSessionCookie(['theme=dark; Path=/', '__Host-muse-dev=dev-value; Secure; Path=/; HttpOnly'])).toBe('__Host-muse-dev=dev-value')
  expect(issuedMuseSessionCookie(['__Host-muse=release-value; Secure; Path=/'])).toBe('__Host-muse=release-value')
  expect(issuedMuseSessionCookie(['__Host-muse-other=value; Path=/', 'theme=dark'])).toBeUndefined()
})

it('gives the value the other services take as the account token', () => {
  expect(museSessionToken('__Host-muse=release-value')).toBe('release-value')
  expect(museSessionToken('__Host-muse-dev=dev-value')).toBe('dev-value')
  expect(museSessionToken('other=value')).toBe('')
})
