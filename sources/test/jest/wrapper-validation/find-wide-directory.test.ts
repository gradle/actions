import * as realFs from 'fs'
import * as path from 'path'
import {expect, jest, test} from '@jest/globals'

// A directory with more entries than V8 accepts as call arguments
// (about 125k with the default stack size), such as a cache directory
// inside a persistent workspace. The file system is faked, so that the
// test doesn't need to create 150k files.
const root = path.resolve('/wide-directory-test')
const tree: Record<string, string[]> = {
  [root]: ['gradle', 'wide'],
  [path.join(root, 'gradle')]: ['wrapper'],
  [path.join(root, 'gradle', 'wrapper')]: ['gradle-wrapper.jar'],
  [path.join(root, 'wide')]: Array.from({length: 150_000}, (_, i) => `entry-${i}`)
}

jest.unstable_mockModule('fs', () => ({
  ...realFs,
  readdir: (dir: string, callback: (err: Error | null, names?: string[]) => void) => callback(null, tree[dir]),
  lstatSync: (file: string) => ({isDirectory: () => file in tree})
}))

const find = await import('../../../src/wrapper-validation/find')

test('finds wrapper jars next to a very wide directory', async () => {
  const wrapperJars = await find.findWrapperJars(root)
  expect(wrapperJars).toEqual([path.join('gradle', 'wrapper', 'gradle-wrapper.jar')])
})
