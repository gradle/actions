import * as crypto from 'crypto'
import * as fs from 'fs'
import * as path from 'path'
import nock from 'nock'
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test} from '@jest/globals'

import * as validate from '../../../src/wrapper-validation/validate'
import {WrapperChecksums} from '../../../src/wrapper-validation/checksums'
import {findWrapperMajorVersion, parseMajorVersion, wrapperMajorVersions} from '../../../src/wrapper-validation/wrapper-properties'

const SERVICES = 'https://services.gradle.org'
const tmpDir = path.resolve('./test/jest/tmp/wrapper-validation-per-major')

// All requests are mocked: a request that is not expected by a test fails, and so does the test
// unless it declares to expect failures. Interceptors are single use, so the same goes for
// an endpoint requested more often than declared.
let stdout: jest.SpiedFunction<typeof process.stdout.write>
let failuresExpected: boolean

function loggedOutput(): string {
    return stdout.mock.calls.map(call => String(call[0])).join('')
}

function expectFetchFailures(): void {
    failuresExpected = true
}

beforeAll(() => {
    if (!nock.isActive()) nock.activate()
    nock.disableNetConnect()
})

beforeEach(() => {
    fs.rmSync(tmpDir, {recursive: true, force: true})
    failuresExpected = false
    stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true)
})

afterEach(() => {
    const logged = loggedOutput()
    stdout.mockRestore()
    nock.cleanAll()
    if (!failuresExpected) {
        expect(logged).not.toMatch(/::warning::|Could not fetch/)
    }
})

afterAll(() => {
    nock.enableNetConnect()
    nock.restore()
})

interface Wrapper {
    jar: validate.WrapperJar
}

/**
 * Creates a project with a (fake) wrapper jar, declaring the given distribution URL when there is one.
 */
function createWrapper(project: string, distributionUrl?: string, content = `wrapper jar of ${project}`): Wrapper {
    const wrapperDir = path.join(tmpDir, project, 'gradle', 'wrapper')
    fs.mkdirSync(wrapperDir, {recursive: true})
    fs.writeFileSync(path.join(wrapperDir, 'gradle-wrapper.jar'), content)
    if (distributionUrl !== undefined) {
        fs.writeFileSync(
            path.join(wrapperDir, 'gradle-wrapper.properties'),
            `distributionBase=GRADLE_USER_HOME\ndistributionUrl=${distributionUrl.replace(':', '\\:')}\n`
        )
    }
    return {
        jar: new validate.WrapperJar(
            path.join(project, 'gradle', 'wrapper', 'gradle-wrapper.jar'),
            crypto.createHash('sha256').update(content).digest('hex')
        )
    }
}

function distributionUrl(version: string): string {
    return `${SERVICES}/distributions/gradle-${version}-bin.zip`
}

interface Version {
    version: string
    checksum: string
    snapshot?: boolean
}

/**
 * Mocks a versions endpoint, which provides the checksum of each of its versions.
 */
function mockVersions(endpoint: string, versions: Version[]): nock.Scope {
    return nock(SERVICES)
        .get(`/versions/${endpoint}`)
        .reply(
            200,
            versions.map(v => ({
                version: v.version,
                snapshot: v.snapshot ?? false,
                wrapperChecksum: v.checksum
            }))
        )
}

async function validateWrappers(allowSnapshots = false): Promise<validate.ValidationResult> {
    return validate.findInvalidWrapperJars(tmpDir, allowSnapshots, [], [], new WrapperChecksums())
}

const OTHER_9 = {version: '9.0.0', checksum: '9'.repeat(64)}
const OTHER_8 = {version: '8.0', checksum: '8'.repeat(64)}

describe('fetching checksums per major version', () => {
    test('only fetches the versions of the major version in use', async () => {
        const wrapper = createWrapper('project', distributionUrl('9.9.3'))
        const major = mockVersions('9', [OTHER_9, {version: '9.9.3', checksum: wrapper.jar.checksum}])

        const result = await validateWrappers()

        expect(result.valid).toEqual([wrapper.jar])
        expect(result.invalid).toEqual([])
        expect(result.fetchedChecksums).toBe(true)
        expect(major.isDone()).toBe(true)
    })

    test('falls back to all versions when the wrapper jar is from another major version', async () => {
        // The distributionUrl was updated without regenerating the wrapper jar
        const wrapper = createWrapper('project', distributionUrl('9.9.3'))
        const major = mockVersions('9', [OTHER_9])
        const all = mockVersions('all', [OTHER_9, OTHER_8, {version: '8.14', checksum: wrapper.jar.checksum}])

        const result = await validateWrappers()

        expect(result.valid).toEqual([wrapper.jar])
        expect(result.invalid).toEqual([])
        expect(major.isDone()).toBe(true)
        expect(all.isDone()).toBe(true)
    })

    test('reports a wrapper jar as invalid only after considering all versions', async () => {
        const wrapper = createWrapper('project', distributionUrl('9.9.3'))
        const major = mockVersions('9', [OTHER_9])
        const all = mockVersions('all', [OTHER_9, OTHER_8])

        const result = await validateWrappers()

        expect(result.valid).toEqual([])
        expect(result.invalid).toEqual([wrapper.jar])
        expect(major.isDone()).toBe(true)
        expect(all.isDone()).toBe(true)
    })

    test.each([
        ['is missing', undefined],
        ['has a custom distribution', 'https://example.com/distributions/custom-gradle.zip']
    ])('goes straight to all versions when the distribution URL %s', async (_description, url) => {
        const wrapper = createWrapper('project', url)
        const all = mockVersions('all', [OTHER_9, {version: '8.14', checksum: wrapper.jar.checksum}])

        const result = await validateWrappers()

        expect(result.valid).toEqual([wrapper.jar])
        expect(all.isDone()).toBe(true)
    })

    test.each([
        ['is not published', 404, 'Not found'],
        ['fails', 500, 'Internal error'],
        ['is not a list of versions', 200, '{"version": "9.9.3"}']
    ])('falls back to all versions when the major version %s', async (_description, status, body) => {
        expectFetchFailures()
        const wrapper = createWrapper('project', distributionUrl('99.0'))
        const major = nock(SERVICES).get('/versions/99').reply(status, body)
        const all = mockVersions('all', [{version: '8.14', checksum: wrapper.jar.checksum}])

        const result = await validateWrappers()

        expect(result.valid).toEqual([wrapper.jar])
        expect(major.isDone()).toBe(true)
        expect(all.isDone()).toBe(true)
    })

    test('fetches each major version once for several wrapper jars', async () => {
        const first9 = createWrapper('a-first-9', distributionUrl('9.9.3'))
        const second9 = createWrapper('b-second-9', distributionUrl('9.0.0'))
        const only8 = createWrapper('c-only-8', distributionUrl('8.14'))
        const major9 = mockVersions('9', [
            {version: '9.9.3', checksum: first9.jar.checksum},
            {version: '9.0.0', checksum: second9.jar.checksum}
        ])
        const major8 = mockVersions('8', [{version: '8.14', checksum: only8.jar.checksum}])

        const result = await validateWrappers()

        expect(result.valid).toEqual([first9.jar, second9.jar, only8.jar])
        expect(result.invalid).toEqual([])
        expect(major9.isDone()).toBe(true)
        expect(major8.isDone()).toBe(true)
    })

    test('fetches all versions once for several wrapper jars that need them', async () => {
        const valid9 = createWrapper('a-valid-9', distributionUrl('9.9.3'))
        const outdated = createWrapper('b-outdated', distributionUrl('9.9.3'))
        const unknown = createWrapper('c-unknown')
        const invalid = createWrapper('d-invalid', distributionUrl('8.14'))
        const major9 = mockVersions('9', [{version: '9.9.3', checksum: valid9.jar.checksum}])
        const major8 = mockVersions('8', [OTHER_8])
        const all = mockVersions('all', [
            OTHER_8,
            {version: '9.9.3', checksum: valid9.jar.checksum},
            {version: '7.6', checksum: outdated.jar.checksum},
            {version: '6.9', checksum: unknown.jar.checksum}
        ])

        const result = await validateWrappers()

        expect(result.valid).toEqual([valid9.jar, outdated.jar, unknown.jar])
        expect(result.invalid).toEqual([invalid.jar])
        expect(major9.isDone()).toBe(true)
        expect(major8.isDone()).toBe(true)
        expect(all.isDone()).toBe(true)
    })

    test('stops fetching major versions once all wrapper jars are valid', async () => {
        const first = createWrapper('a-first', distributionUrl('9.9.3'), 'same wrapper jar')
        const second = createWrapper('b-second', distributionUrl('8.14'), 'same wrapper jar')
        const major9 = mockVersions('9', [{version: '9.9.3', checksum: first.jar.checksum}])

        const result = await validateWrappers()

        expect(result.valid).toEqual([first.jar, second.jar])
        expect(major9.isDone()).toBe(true)
    })

    test('goes straight to all versions when wrapper jars declare many major versions', async () => {
        const wrappers = ['9.9.3', '8.14', '7.6', '6.9'].map(version => createWrapper(`gradle-${version}`, distributionUrl(version)))
        const all = mockVersions('all', [{version: '5.0', checksum: wrappers[0].jar.checksum}])

        const result = await validateWrappers()

        expect(result.valid).toEqual([wrappers[0].jar])
        expect(result.invalid).toEqual(wrappers.slice(1).map(wrapper => wrapper.jar).sort((a, b) => a.path.localeCompare(b.path)))
        expect(all.isDone()).toBe(true)
    })

    test('ignores a version listed without a wrapper checksum', async () => {
        const wrapper = createWrapper('project', distributionUrl('3.5'))
        const major = nock(SERVICES).get('/versions/3').reply(200, [{version: '3.5'}])
        const all = nock(SERVICES).get('/versions/all').reply(200, [{version: '3.5'}, 'not a version', null])

        const result = await validateWrappers()

        expect(result.invalid).toEqual([wrapper.jar])
        expect(result.toDisplayString()).not.toContain('may be valid')
        expect(major.isDone()).toBe(true)
        expect(all.isDone()).toBe(true)
    })

    test('logs the endpoints that were queried', async () => {
        const wrapper = createWrapper('project', distributionUrl('9.9.3'))
        mockVersions('9', [OTHER_9])
        mockVersions('all', [OTHER_9, OTHER_8])

        const result = await validateWrappers()

        const logged = loggedOutput()
        expect(result.invalid).toEqual([wrapper.jar])
        expect(logged).toContain(`Fetched the wrapper checksums of 1 Gradle versions from ${SERVICES}/versions/9`)
        expect(logged).toContain(`Fetched the wrapper checksums of 1 Gradle versions from ${SERVICES}/versions/all`)
    })

    describe('for snapshots', () => {
        const SNAPSHOT = '9.10.0-20261209025237+0000'
        const snapshotUrl = `${SERVICES}/distributions-snapshots/gradle-${SNAPSHOT}-bin.zip`

        test('accepts a snapshot of the major version when snapshots are allowed', async () => {
            const wrapper = createWrapper('project', snapshotUrl)
            const major = mockVersions('9', [OTHER_9, {version: SNAPSHOT, checksum: wrapper.jar.checksum, snapshot: true}])

            const result = await validateWrappers(true)

            expect(result.valid).toEqual([wrapper.jar])
            expect(major.isDone()).toBe(true)
        })

        test('rejects a snapshot when snapshots are not allowed', async () => {
            const wrapper = createWrapper('project', snapshotUrl)
            const snapshot = {version: SNAPSHOT, checksum: wrapper.jar.checksum, snapshot: true}
            const major = mockVersions('9', [OTHER_9, snapshot])
            const all = mockVersions('all', [OTHER_9, OTHER_8, snapshot])

            const result = await validateWrappers(false)

            expect(result.invalid).toEqual([wrapper.jar])
            expect(major.isDone()).toBe(true)
            expect(all.isDone()).toBe(true)
        })

        test('still accepts a snapshot that is only listed in the snapshot distributions', async () => {
            const wrapper = createWrapper('project', snapshotUrl)
            const checksumFile = `/distributions-snapshots/gradle-${SNAPSHOT}-wrapper.jar.sha256`
            const major = mockVersions('9', [OTHER_9])
            const all = mockVersions('all', [OTHER_9, OTHER_8])
            const snapshots = nock(SERVICES)
                .get('/distributions-snapshots/')
                .reply(200, `<html><body><a href="${checksumFile}">checksum</a></body></html>`)
                .get(checksumFile)
                .reply(200, wrapper.jar.checksum)

            const result = await validateWrappers(true)

            expect(result.valid).toEqual([wrapper.jar])
            expect(major.isDone()).toBe(true)
            expect(all.isDone()).toBe(true)
            expect(snapshots.isDone()).toBe(true)
        })

        describe('when the checksum of a snapshot distribution cannot be fetched', () => {
            const checksumFile = `/distributions-snapshots/gradle-${SNAPSHOT}-wrapper.jar.sha256`

            function mockSnapshotDistribution(): nock.Interceptor {
                mockVersions('all', [OTHER_8])
                return nock(SERVICES)
                    .get('/distributions-snapshots/')
                    .reply(200, `<html><body><a href="${checksumFile}">checksum</a></body></html>`)
                    .get(checksumFile)
            }

            test.each([
                ['an error page', 403, '<html><body>Blocked by proxy</body></html>'],
                ['not a checksum', 200, '<html><body>Please log in</body></html>']
            ])('reports that a wrapper jar may be valid when the response is %s', async (_description, status, body) => {
                expectFetchFailures()
                const wrapper = createWrapper('project')
                const snapshots = mockSnapshotDistribution().reply(status, body)

                const result = await validateWrappers(true)

                const logged = loggedOutput()
                expect(result.invalid).toEqual([wrapper.jar])
                expect(result.failedDownloads).toBe(1)
                expect(result.toDisplayString()).toContain('These may be valid: 1 download(s) of official checksums failed')
                expect(logged).toContain(`::warning::Could not fetch the wrapper checksum of Gradle ${SNAPSHOT}`)
                expect(logged).toContain(checksumFile)
                expect(logged).toContain('Fetched 0 of 1 snapshot checksums')
                expect(snapshots.isDone()).toBe(true)
            })

            test('reports that a wrapper jar may be valid when the connection fails', async () => {
                expectFetchFailures()
                const wrapper = createWrapper('project')
                const snapshots = mockSnapshotDistribution()
                    .times(4)
                    .replyWithError(Object.assign(new Error('Connection refused'), {code: 'ECONNREFUSED'}))

                const result = await validateWrappers(true)

                expect(result.invalid).toEqual([wrapper.jar])
                expect(result.failedDownloads).toBe(1)
                expect(loggedOutput()).toContain(`::warning::Could not fetch the wrapper checksum of Gradle ${SNAPSHOT}`)
                expect(snapshots.isDone()).toBe(true)
            })

            test('accepts a checksum file ending with a line break', async () => {
                const wrapper = createWrapper('project')
                const snapshots = mockSnapshotDistribution().reply(200, `${wrapper.jar.checksum}\n`)

                const result = await validateWrappers(true)

                expect(result.valid).toEqual([wrapper.jar])
                expect(snapshots.isDone()).toBe(true)
            })
        })

        test('does not fetch the checksum file of a snapshot listed with all versions', async () => {
            const wrapper = createWrapper('project')
            const all = mockVersions('all', [{version: SNAPSHOT, checksum: '5'.repeat(64), snapshot: true}])
            const snapshots = nock(SERVICES)
                .get('/distributions-snapshots/')
                .reply(200, `<html><body><a href="/distributions-snapshots/gradle-${SNAPSHOT}-wrapper.jar.sha256">checksum</a></body></html>`)

            const result = await validateWrappers(true)

            expect(result.invalid).toEqual([wrapper.jar])
            expect(result.toDisplayString()).not.toContain('may be valid')
            expect(all.isDone()).toBe(true)
            expect(snapshots.isDone()).toBe(true)
        })

        test('still validates against all versions when the snapshot distributions cannot be listed', async () => {
            expectFetchFailures()
            const valid = createWrapper('a-valid')
            const snapshot = createWrapper('b-snapshot', snapshotUrl)
            const major = mockVersions('9', [OTHER_9])
            const all = mockVersions('all', [OTHER_9, {version: '8.14', checksum: valid.jar.checksum}])
            const snapshots = nock(SERVICES).get('/distributions-snapshots/').reply(403, 'Forbidden')

            const result = await validateWrappers(true)

            expect(result.valid).toEqual([valid.jar])
            expect(result.invalid).toEqual([snapshot.jar])
            expect(result.toDisplayString()).toContain('These may be valid: 1 download(s)')
            expect(loggedOutput()).toContain('::warning::Could not list the snapshot distributions of Gradle')
            expect(major.isDone()).toBe(true)
            expect(all.isDone()).toBe(true)
            expect(snapshots.isDone()).toBe(true)
        })
    })
})

describe('finding the major version of a wrapper', () => {
    test.each([
        ['distributionUrl=https\\://services.gradle.org/distributions/gradle-9.9.3-bin.zip', 9],
        ['distributionUrl=https://services.gradle.org/distributions/gradle-8.14-all.zip', 8],
        ['distributionUrl=https\\://services.gradle.org/distributions/gradle-10.0-rc-1-bin.zip', 10],
        ['distributionUrl=https\\://services.gradle.org/distributions-snapshots/gradle-9.10.0-20261209025237+0000-bin.zip', 9],
        ['  distributionUrl : https://mirror.example.com/gradle/gradle-7.6.4-bin.zip?token=gradle-9.0  ', 7],
        ['distributionUrl=gradle-6.9-bin.zip', 6],
        ['distributionUrl gradle-5.6-bin.zip', 5],
        [`distributionUrl=${' '.repeat(60000)}gradle-4.10-bin.zip${' '.repeat(60000)}`, 4],
        ['distributionUrl=gradle-1.0-bin.zip\r\ndistributionUrl=gradle-2.0-bin.zip', 2]
    ])('finds the major version in %s', (properties, expected) => {
        expect(parseMajorVersion(properties)).toBe(expected)
    })

    test.each([
        [''],
        ['distributionBase=GRADLE_USER_HOME'],
        ['#distributionUrl=https://services.gradle.org/distributions/gradle-9.9.3-bin.zip'],
        ['distributionUrl='],
        ['distributionUrl'],
        ['distributionUrlOverride=gradle-9.9.3-bin.zip'],
        ['distributionUrl=https://example.com/distributions/custom-gradle.zip'],
        ['distributionUrl=https://example.com/gradle-9.9.3/custom.zip'],
        ['distributionUrl=https://example.com/distributions/gradle-all.zip'],
        ['distributionUrl=https://example.com/distributions/gradle-9999.1-bin.zip'],
        ['distributionUrl=https://example.com/distributions/gradle-../../all-bin.zip'],
        ['distributionUrl=https://example.com/distributions/gradle--1.0-bin.zip'],
        ['distributionUrl=https://example.com/distributions/custom-gradle-8.14-bin.zip']
    ])('finds no major version in %s', properties => {
        expect(parseMajorVersion(properties)).toBeUndefined()
    })

    test('finds no major version without a properties file', () => {
        const wrapper = createWrapper('project')

        expect(findWrapperMajorVersion(path.join(tmpDir, wrapper.jar.path))).toBeUndefined()
    })

    test('finds no major version when the properties file is a directory', () => {
        const wrapper = createWrapper('project')
        fs.mkdirSync(path.join(tmpDir, 'project', 'gradle', 'wrapper', 'gradle-wrapper.properties'))

        expect(findWrapperMajorVersion(path.join(tmpDir, wrapper.jar.path))).toBeUndefined()
    })

    test('finds the distinct major versions of several wrappers', () => {
        const jars = [
            createWrapper('a', distributionUrl('9.9.3')),
            createWrapper('b'),
            createWrapper('c', distributionUrl('8.14')),
            createWrapper('d', distributionUrl('9.0.0'))
        ].map(wrapper => path.join(tmpDir, wrapper.jar.path))

        expect(wrapperMajorVersions(jars)).toEqual([9, 8])
    })

    test('finds no major versions when there are too many to be worth fetching separately', () => {
        const jars = ['9.9.3', '8.14', '7.6', '6.9'].map(version =>
            path.join(tmpDir, createWrapper(`gradle-${version}`, distributionUrl(version)).jar.path)
        )

        expect(wrapperMajorVersions(jars)).toEqual([])
    })
})
