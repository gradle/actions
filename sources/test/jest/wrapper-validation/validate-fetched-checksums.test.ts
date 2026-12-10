import * as crypto from 'crypto'
import * as fs from 'fs'
import * as path from 'path'
import nock from 'nock'
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test} from '@jest/globals'

import * as validate from '../../../src/wrapper-validation/validate'
import {WrapperChecksums} from '../../../src/wrapper-validation/checksums'

const SERVICES = 'https://services.gradle.org'
const tmpDir = path.resolve('./test/jest/tmp/wrapper-validation-fetched-checksums')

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

/**
 * Creates a project with a (fake) wrapper jar.
 */
function createWrapper(project: string, content = `wrapper jar of ${project}`): validate.WrapperJar {
    const wrapperDir = path.join(tmpDir, project, 'gradle', 'wrapper')
    fs.mkdirSync(wrapperDir, {recursive: true})
    fs.writeFileSync(path.join(wrapperDir, 'gradle-wrapper.jar'), content)
    return new validate.WrapperJar(
        path.join(project, 'gradle', 'wrapper', 'gradle-wrapper.jar'),
        crypto.createHash('sha256').update(content).digest('hex')
    )
}

interface Version {
    version: string
    checksum: string
    snapshot?: boolean
}

/**
 * Mocks the list of all versions, which provides the checksum of each version.
 */
function mockAllVersions(versions: Version[]): nock.Scope {
    return nock(SERVICES)
        .get('/versions/all')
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

describe('fetching checksums from the list of all versions', () => {
    test('accepts a wrapper jar listed with all versions', async () => {
        const wrapper = createWrapper('project')
        const all = mockAllVersions([OTHER_9, {version: '8.14', checksum: wrapper.checksum}])

        const result = await validateWrappers()

        expect(result.valid).toEqual([wrapper])
        expect(result.invalid).toEqual([])
        expect(result.fetchedChecksums).toBe(true)
        expect(loggedOutput()).toContain(`Fetched the wrapper checksums of 2 Gradle versions from ${SERVICES}/versions/all`)
        expect(all.isDone()).toBe(true)
    })

    test('reports a wrapper jar that is not listed as invalid', async () => {
        const valid = createWrapper('a-valid')
        const invalid = createWrapper('b-invalid')
        const all = mockAllVersions([OTHER_9, OTHER_8, {version: '8.14', checksum: valid.checksum}])

        const result = await validateWrappers()

        expect(result.valid).toEqual([valid])
        expect(result.invalid).toEqual([invalid])
        expect(result.toDisplayString()).not.toContain('may be valid')
        expect(all.isDone()).toBe(true)
    })

    test('ignores a version listed without a wrapper checksum', async () => {
        const wrapper = createWrapper('project')
        const all = nock(SERVICES).get('/versions/all').reply(200, [{version: '3.5'}, 'not a version', null])

        const result = await validateWrappers()

        expect(result.invalid).toEqual([wrapper])
        expect(result.toDisplayString()).not.toContain('may be valid')
        expect(all.isDone()).toBe(true)
    })

    test.each([
        ['is not found', 404, 'Not found'],
        ['is blocked by a proxy', 403, '<html><body>Blocked by proxy</body></html>'],
        ['is an HTML page', 200, '<html><body>Please log in</body></html>'],
        ['is not a list of versions', 200, '{"version": "9.9.3"}']
    ])('fails instead of reporting a wrapper jar as invalid when the response %s', async (_description, status, body) => {
        createWrapper('project')
        const all = nock(SERVICES).get('/versions/all').reply(status, body)

        await expect(validateWrappers()).rejects.toThrow()
        expect(all.isDone()).toBe(true)
    })

    describe('for snapshots', () => {
        const SNAPSHOT = '9.10.0-20261209025237+0000'
        const checksumFile = `/distributions-snapshots/gradle-${SNAPSHOT}-wrapper.jar.sha256`
        const snapshotIndex = `<html><body><a href="${checksumFile}">checksum</a></body></html>`

        test('accepts a snapshot listed with all versions when snapshots are allowed', async () => {
            const wrapper = createWrapper('project')
            const all = mockAllVersions([OTHER_9, {version: SNAPSHOT, checksum: wrapper.checksum, snapshot: true}])
            const snapshots = nock(SERVICES).get('/distributions-snapshots/').reply(200, snapshotIndex)

            const result = await validateWrappers(true)

            expect(result.valid).toEqual([wrapper])
            expect(all.isDone()).toBe(true)
            expect(snapshots.isDone()).toBe(true)
        })

        test('rejects a snapshot when snapshots are not allowed', async () => {
            const wrapper = createWrapper('project')
            const all = mockAllVersions([OTHER_9, OTHER_8, {version: SNAPSHOT, checksum: wrapper.checksum, snapshot: true}])

            const result = await validateWrappers(false)

            expect(result.invalid).toEqual([wrapper])
            expect(all.isDone()).toBe(true)
        })

        test('accepts a snapshot that is only listed in the snapshot distributions', async () => {
            const wrapper = createWrapper('project')
            const all = mockAllVersions([OTHER_9, OTHER_8])
            const snapshots = nock(SERVICES)
                .get('/distributions-snapshots/')
                .reply(200, snapshotIndex)
                .get(checksumFile)
                .reply(200, wrapper.checksum)

            const result = await validateWrappers(true)

            expect(result.valid).toEqual([wrapper])
            expect(all.isDone()).toBe(true)
            expect(snapshots.isDone()).toBe(true)
        })

        test('does not fetch the checksum file of a snapshot listed with all versions', async () => {
            const wrapper = createWrapper('project')
            const all = mockAllVersions([{version: SNAPSHOT, checksum: '5'.repeat(64), snapshot: true}])
            const snapshots = nock(SERVICES).get('/distributions-snapshots/').reply(200, snapshotIndex)

            const result = await validateWrappers(true)

            expect(result.invalid).toEqual([wrapper])
            expect(result.toDisplayString()).not.toContain('may be valid')
            expect(all.isDone()).toBe(true)
            expect(snapshots.isDone()).toBe(true)
        })

        test('still validates against all versions when the snapshot distributions cannot be listed', async () => {
            expectFetchFailures()
            const valid = createWrapper('a-valid')
            const snapshot = createWrapper('b-snapshot')
            const all = mockAllVersions([OTHER_9, {version: '8.14', checksum: valid.checksum}])
            const snapshots = nock(SERVICES).get('/distributions-snapshots/').reply(403, 'Forbidden')

            const result = await validateWrappers(true)

            expect(result.valid).toEqual([valid])
            expect(result.invalid).toEqual([snapshot])
            expect(result.toDisplayString()).toContain('These may be valid: 1 download(s)')
            expect(loggedOutput()).toContain('::warning::Could not list the snapshot distributions of Gradle')
            expect(all.isDone()).toBe(true)
            expect(snapshots.isDone()).toBe(true)
        })

        describe('when the checksum of a snapshot distribution cannot be fetched', () => {
            function mockSnapshotDistribution(): nock.Interceptor {
                mockAllVersions([OTHER_8])
                return nock(SERVICES).get('/distributions-snapshots/').reply(200, snapshotIndex).get(checksumFile)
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
                expect(result.invalid).toEqual([wrapper])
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

                expect(result.invalid).toEqual([wrapper])
                expect(result.failedDownloads).toBe(1)
                expect(loggedOutput()).toContain(`::warning::Could not fetch the wrapper checksum of Gradle ${SNAPSHOT}`)
                expect(snapshots.isDone()).toBe(true)
            })

            test('accepts a checksum file ending with a line break', async () => {
                const wrapper = createWrapper('project')
                const snapshots = mockSnapshotDistribution().reply(200, `${wrapper.checksum}\n`)

                const result = await validateWrappers(true)

                expect(result.valid).toEqual([wrapper])
                expect(snapshots.isDone()).toBe(true)
            })
        })
    })
})

describe('identifying the request', () => {
    const env: Record<string, string | undefined> = {
        // Set on GitHub-hosted runners: @actions/http-client then appends it to the user agent
        ACTIONS_ORCHESTRATION_ID: undefined,
        GRADLE_ACTION_ID: 'gradle/actions/setup-gradle',
        GITHUB_ACTION_REF: 'v6',
        RUNNER_ENVIRONMENT: 'github-hosted',
        GITHUB_SERVER_URL: 'https://github.com',
        RUNNER_OS: 'Linux',
        RUNNER_ARCH: 'X64'
    }
    const savedEnv: Record<string, string | undefined> = {}

    beforeEach(() => {
        for (const [key, value] of Object.entries(env)) {
            savedEnv[key] = process.env[key]
            if (value === undefined) delete process.env[key]
            else process.env[key] = value
        }
    })

    afterEach(() => {
        for (const [key, value] of Object.entries(savedEnv)) {
            if (value === undefined) delete process.env[key]
            else process.env[key] = value
        }
    })

    function writeWrapperProperties(project: string, distributionUrl: string): void {
        fs.writeFileSync(
            path.join(tmpDir, project, 'gradle', 'wrapper', 'gradle-wrapper.properties'),
            `distributionBase=GRADLE_USER_HOME\ndistributionUrl=${distributionUrl}\nzipStorePath=wrapper/dists\n`
        )
    }

    test('names the purpose and the Gradle versions of the wrappers that need validating', async () => {
        const wrapper = createWrapper('project')
        writeWrapperProperties('project', 'https\\://services.gradle.org/distributions/gradle-9.9.3-bin.zip')
        const unrecognized = createWrapper('other')
        writeWrapperProperties('other', 'https\\://mirror.example.com/gradle/custom-distribution.zip')

        const scope = nock(SERVICES, {
            reqheaders: {
                'user-agent': /^gradle\/actions\/setup-gradle@v\d+\.\d+\.\d+\S* \(wrapper-validation\)$/,
                'accept-encoding': 'gzip',
                'gradle-actions-context':
                    'ref=major; runner=github-hosted; server=github.com; os=linux; arch=x64; gradle=unknown,9.9.3; snapshots=false'
            }
        })
            .get('/versions/all')
            .reply(200, [
                {version: '9.9.3', snapshot: false, wrapperChecksum: wrapper.checksum},
                {version: '9.9.2', snapshot: false, wrapperChecksum: unrecognized.checksum}
            ])

        const result = await validateWrappers()

        expect(result.isValid()).toBe(true)
        expect(scope.isDone()).toBe(true)
    })
})

describe('declaredGradleVersion', () => {
    function wrapperJarWithProperties(properties: string | undefined): string {
        const wrapperDir = path.join(tmpDir, 'declared', 'gradle', 'wrapper')
        fs.mkdirSync(wrapperDir, {recursive: true})
        if (properties !== undefined) {
            fs.writeFileSync(path.join(wrapperDir, 'gradle-wrapper.properties'), properties)
        }
        return path.join(wrapperDir, 'gradle-wrapper.jar')
    }

    test.each([
        ['distributionUrl=https\\://services.gradle.org/distributions/gradle-9.9.3-bin.zip', '9.9.3'],
        ['distributionUrl=https\\://services.gradle.org/distributions/gradle-8.14-all.zip\n', '8.14'],
        ['distributionUrl = https\\://services.gradle.org/distributions/gradle-9.0.0-rc-1-bin.zip', '9.0.0-rc-1'],
        [
            'distributionUrl=https\\://services.gradle.org/distributions-snapshots/gradle-9.10-20261201000000+0000-bin.zip',
            '9.10-20261201000000+0000'
        ],
        ['distributionUrl=https\\://mirror.example.com/gradle.zip', 'unknown'],
        ['distributionBase=GRADLE_USER_HOME', 'unknown']
    ])('reads %s as %s', (properties, expected) => {
        expect(validate.declaredGradleVersion(wrapperJarWithProperties(properties))).toBe(expected)
    })

    test('is unknown without wrapper properties', () => {
        expect(validate.declaredGradleVersion(wrapperJarWithProperties(undefined))).toBe('unknown')
    })
})
