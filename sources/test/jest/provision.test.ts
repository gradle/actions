import * as crypto from 'crypto'
import * as fs from 'fs'
import * as path from 'path'
import nock from 'nock'
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, jest, test} from '@jest/globals'

class ValidationError extends Error {}
class ReserveCacheError extends Error {}
const mockRestoreCache = jest.fn<(paths: string[], key: string) => Promise<string | undefined>>()
const mockSaveCache = jest.fn<(paths: string[], key: string) => Promise<number>>()
jest.unstable_mockModule('@actions/cache', () => ({
    restoreCache: mockRestoreCache,
    saveCache: mockSaveCache,
    isFeatureAvailable: () => true,
    ValidationError,
    ReserveCacheError
}))

const mockDownloadTool = jest.fn<(url: string, dest: string) => Promise<string>>()
jest.unstable_mockModule('@actions/tool-cache', () => ({
    downloadTool: mockDownloadTool,
    extractZip: jest.fn()
}))

const {resolveGradleVersion, downloadAndCacheGradleDistribution} = await import('../../src/execution/provision')
const knownVersions: {version: string; distributionChecksum: string}[] = (
    await import('../../src/wrapper-validation/wrapper-checksums.json')
).default

const SERVICES = 'https://services.gradle.org'
const tmpDir = path.resolve('./test/jest/tmp/provision')

const sha256 = (content: string): string => crypto.createHash('sha256').update(content).digest('hex')
const sha512 = (content: string): string => crypto.createHash('sha512').update(content).digest('hex')

let stdout: jest.SpiedFunction<typeof process.stdout.write>
let savedRunnerTemp: string | undefined

function loggedOutput(): string {
    return stdout.mock.calls.map(call => String(call[0])).join('')
}

beforeAll(() => {
    if (!nock.isActive()) nock.activate()
    nock.disableNetConnect()
})

beforeEach(() => {
    fs.rmSync(tmpDir, {recursive: true, force: true})
    savedRunnerTemp = process.env['RUNNER_TEMP']
    process.env['RUNNER_TEMP'] = tmpDir
    stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true)
})

afterEach(() => {
    stdout.mockRestore()
    if (savedRunnerTemp === undefined) delete process.env['RUNNER_TEMP']
    else process.env['RUNNER_TEMP'] = savedRunnerTemp
    // Every request a test declares must have been made
    expect(nock.pendingMocks()).toEqual([])
    nock.cleanAll()
})

afterAll(() => {
    nock.enableNetConnect()
    nock.restore()
})

describe('resolveGradleVersion', () => {
    test('resolves a known version without any request', async () => {
        const known = knownVersions.find(entry => entry.version === '8.14.3')!

        expect(await resolveGradleVersion('8.14.3')).toEqual({
            version: '8.14.3',
            downloadUrl: `${SERVICES}/distributions/gradle-8.14.3-bin.zip`,
            checksum: known.distributionChecksum
        })
    })

    test('confirms an unknown version by its published checksum', async () => {
        nock(SERVICES).get('/distributions/gradle-99.0-bin.zip.sha256').reply(200, `${'a'.repeat(64)}\n`)

        expect(await resolveGradleVersion('99.0')).toEqual({
            version: '99.0',
            downloadUrl: `${SERVICES}/distributions/gradle-99.0-bin.zip`,
            checksum: 'a'.repeat(64)
        })
    })

    test('resolves a snapshot version from the snapshot distributions', async () => {
        const version = '9.10.0-20261210013827+0000'
        nock(SERVICES)
            .get(`/distributions-snapshots/gradle-${version}-bin.zip.sha256`)
            .reply(200, 'b'.repeat(64))

        expect(await resolveGradleVersion(version)).toEqual({
            version,
            downloadUrl: `${SERVICES}/distributions-snapshots/gradle-${version}-bin.zip`,
            checksum: 'b'.repeat(64)
        })
    })

    test('falls back to the list of all versions when no checksum is published at the expected location', async () => {
        const elsewhere = {version: '99.0', downloadUrl: 'https://example.com/gradle-99.0-bin.zip', checksum: 'c'.repeat(64)}
        nock(SERVICES).get('/distributions/gradle-99.0-bin.zip.sha256').reply(404)
        nock(SERVICES).get('/versions/all').reply(200, [elsewhere])

        expect(await resolveGradleVersion('99.0')).toEqual(elsewhere)
    })

    test('fails for a version that does not exist', async () => {
        nock(SERVICES).get('/distributions/gradle-99.0-bin.zip.sha256').reply(404)
        nock(SERVICES).get('/versions/all').reply(200, [])

        await expect(resolveGradleVersion('99.0')).rejects.toThrow('Gradle version 99.0 does not exist')
    })

    test('fails, rather than report a missing version, when the checksum cannot be fetched', async () => {
        nock(SERVICES).get('/distributions/gradle-99.0-bin.zip.sha256').reply(500)

        await expect(resolveGradleVersion('99.0')).rejects.toThrow(/Could not fetch the checksum .* HTTP 500/)
    })

    test('confirms an unknown version by a published checksum in an unrecognized format', async () => {
        nock(SERVICES).get('/distributions/gradle-99.0-bin.zip.sha256').reply(200, 'checksum-in-a-new-format  gradle-99.0-bin.zip\n')

        expect(await resolveGradleVersion('99.0')).toEqual({
            version: '99.0',
            downloadUrl: `${SERVICES}/distributions/gradle-99.0-bin.zip`,
            checksum: 'checksum-in-a-new-format'
        })
    })

    test('resolves the current version, with its checksum', async () => {
        const current = {version: '99.0', downloadUrl: `${SERVICES}/distributions/gradle-99.0-bin.zip`, checksum: 'd'.repeat(64)}
        nock(SERVICES).get('/versions/current').reply(200, current)

        expect(await resolveGradleVersion('current')).toMatchObject(current)
    })
})

describe('downloadAndCacheGradleDistribution', () => {
    const DISTRIBUTION = 'the Gradle distribution'
    const versionInfo = {
        version: '99.0',
        downloadUrl: `${SERVICES}/distributions/gradle-99.0-bin.zip`,
        checksum: sha256(DISTRIBUTION)
    }

    function downloadsContent(content: string): void {
        mockDownloadTool.mockImplementation(async (_url, dest) => {
            fs.mkdirSync(path.dirname(dest), {recursive: true})
            fs.writeFileSync(dest, content)
            return dest
        })
    }

    function restoresContent(content: string): void {
        mockRestoreCache.mockImplementation(async ([dest], key) => {
            fs.mkdirSync(path.dirname(dest), {recursive: true})
            fs.writeFileSync(dest, content)
            return key
        })
    }

    beforeEach(() => {
        mockRestoreCache.mockReset().mockResolvedValue(undefined)
        mockSaveCache.mockReset().mockResolvedValue(1)
        mockDownloadTool.mockReset()
    })

    test('downloads, verifies and caches a distribution', async () => {
        downloadsContent(DISTRIBUTION)

        const downloadPath = await downloadAndCacheGradleDistribution(versionInfo)

        expect(fs.readFileSync(downloadPath, 'utf8')).toBe(DISTRIBUTION)
        expect(mockSaveCache).toHaveBeenCalledWith([downloadPath], 'gradle-99.0')
    })

    test('uses a verified distribution restored from the cache', async () => {
        restoresContent(DISTRIBUTION)

        const downloadPath = await downloadAndCacheGradleDistribution(versionInfo)

        expect(fs.readFileSync(downloadPath, 'utf8')).toBe(DISTRIBUTION)
        expect(mockDownloadTool).not.toHaveBeenCalled()
    })

    test('downloads instead of using a distribution from the cache that does not match its checksum', async () => {
        restoresContent('a tampered Gradle distribution')
        downloadsContent(DISTRIBUTION)

        const downloadPath = await downloadAndCacheGradleDistribution(versionInfo)

        expect(fs.readFileSync(downloadPath, 'utf8')).toBe(DISTRIBUTION)
        expect(loggedOutput()).toMatch(/::warning::Ignoring Gradle distribution gradle-99.0 restored from cache/)
    })

    test('fails when the downloaded distribution does not match its checksum', async () => {
        downloadsContent('a tampered Gradle distribution')

        await expect(downloadAndCacheGradleDistribution(versionInfo)).rejects.toThrow(
            /does not match the expected .*: the download may be corrupt or tampered with/
        )
        expect(fs.existsSync(path.join(tmpDir, '.gradle-actions/gradle-installations/downloads/gradle-99.0-bin.zip'))).toBe(
            false
        )
        expect(mockSaveCache).not.toHaveBeenCalled()
    })

    test('verifies a SHA-512 checksum', async () => {
        downloadsContent('a tampered Gradle distribution')

        await expect(downloadAndCacheGradleDistribution({...versionInfo, checksum: sha512(DISTRIBUTION)})).rejects.toThrow(
            /does not match the expected/
        )

        downloadsContent(DISTRIBUTION)
        const downloadPath = await downloadAndCacheGradleDistribution({...versionInfo, checksum: sha512(DISTRIBUTION)})
        expect(fs.readFileSync(downloadPath, 'utf8')).toBe(DISTRIBUTION)
    })

    test('uses a distribution unverified when its checksum is in an unrecognized format', async () => {
        downloadsContent('any content')

        const downloadPath = await downloadAndCacheGradleDistribution({...versionInfo, checksum: 'checksum-in-a-new-format'})

        expect(fs.readFileSync(downloadPath, 'utf8')).toBe('any content')
        expect(loggedOutput()).toMatch(
            /::warning::The Gradle 99.0 distribution will not be verified: its published checksum is in an unrecognized format/
        )
    })

    test('uses a distribution unverified when no checksum is published for it', async () => {
        nock(SERVICES).get('/distributions/gradle-99.0-bin.zip.sha256').reply(404)
        downloadsContent('any content')

        const downloadPath = await downloadAndCacheGradleDistribution({...versionInfo, checksum: undefined})

        expect(fs.readFileSync(downloadPath, 'utf8')).toBe('any content')
        expect(loggedOutput()).toMatch(/::warning::The Gradle 99.0 distribution will not be verified: no checksum is published/)
    })

    test('downloads from the URL listed for the version when the distribution is not at the expected URL', async () => {
        const listedUrl = 'https://example.com/gradle-99.0-bin.zip'
        nock(SERVICES)
            .get('/versions/all')
            .reply(200, [{version: '99.0', downloadUrl: listedUrl, checksum: versionInfo.checksum}])
        mockDownloadTool.mockImplementation(async (url, dest) => {
            if (url !== listedUrl) {
                throw Object.assign(new Error('Unexpected HTTP response: 404'), {httpStatusCode: 404})
            }
            fs.mkdirSync(path.dirname(dest), {recursive: true})
            fs.writeFileSync(dest, DISTRIBUTION)
            return dest
        })

        const downloadPath = await downloadAndCacheGradleDistribution(versionInfo)

        expect(fs.readFileSync(downloadPath, 'utf8')).toBe(DISTRIBUTION)
        expect(mockDownloadTool.mock.calls.map(call => call[0])).toEqual([versionInfo.downloadUrl, listedUrl])
    })

    test('fails when the distribution is not found at the URL listed for the version either', async () => {
        nock(SERVICES).get('/versions/all').reply(200, [{version: '99.0', downloadUrl: versionInfo.downloadUrl}])
        mockDownloadTool.mockRejectedValue(Object.assign(new Error('Unexpected HTTP response: 404'), {httpStatusCode: 404}))

        await expect(downloadAndCacheGradleDistribution(versionInfo)).rejects.toThrow('Unexpected HTTP response: 404')
        expect(mockDownloadTool).toHaveBeenCalledTimes(1)
    })

    test('does not look for another URL when a download fails for another reason', async () => {
        mockDownloadTool.mockRejectedValue(Object.assign(new Error('Unexpected HTTP response: 500'), {httpStatusCode: 500}))

        await expect(downloadAndCacheGradleDistribution(versionInfo)).rejects.toThrow('Unexpected HTTP response: 500')
    })

    test('fetches the checksum when it is not known', async () => {
        nock(SERVICES).get('/distributions/gradle-99.0-bin.zip.sha256').reply(200, versionInfo.checksum)
        downloadsContent(DISTRIBUTION)

        const downloadPath = await downloadAndCacheGradleDistribution({...versionInfo, checksum: undefined})

        expect(fs.readFileSync(downloadPath, 'utf8')).toBe(DISTRIBUTION)
    })
})
