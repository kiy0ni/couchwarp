import { expect, describe as group, it } from 'vitest'
import { describe, withoutSecrets } from './error-reports'

group('error reports', () => {
  it('cut every address before its query and fragment', () => {
    expect(
      withoutSecrets('at https://site.test/ABC123/console#key=s3cret:4:2 and https://a.b/?t=1'),
    ).toBe('at https://site.test/ABC123/console and https://a.b/')
  })

  it('describe errors and anything else thrown', () => {
    expect(describe(new TypeError('x is undefined')).message).toBe('TypeError: x is undefined')
    expect(describe('plain text')).toEqual({ message: 'plain text' })
  })
})
