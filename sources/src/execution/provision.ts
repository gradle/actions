import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import * as core from '@actions/core'
import * as cache from '@actions/cache'
import * as toolCache from '@actions/tool-cache'

import {determineGradleVersion, findGradleExecutableOnPath} from './gradle'
import * as gradlew from './gradlew'
import {CacheConfig} from '../configuration'
import {createHttpClient, getCompressed} from '../request-context'
import {hashFile} from '../wrapper-validation/hash'
import knownGradleVersions from '../wrapper-validation/wrapper-checksums.json'

const gradleVersionsBaseUrl = 'https://services.gradle.org/versions'

/** The checksums of the distributions of the Gradle versions known when this action was built. */
const KNOWN_DISTRIBUTION_CHECKSUMS = new Map(
    knownGradleVersions.map(entry => [entry.version, entry.distributionChecksum])
)

/**
 * Install any configured version of Gradle, adding the executable to the PATH.
 * @return Installed Gradle executable or undefined if no version configured.
 */
export async function provisionGradle(gradleVersion: string): Promise<string | undefined> {
    if (gradleVersion !== '' && gradleVersion !== 'wrapper') {
        return addToPath(await installGradle(gradleVersion))
    }

    return undefined
}

async function addToPath(executable: string): Promise<string> {
    core.addPath(path.dirname(executable))
    return executable
}

async function installGradle(version: string): Promise<string> {
    const versionInfo = await resolveGradleVersion(version)
    core.setOutput('gradle-version', versionInfo.version)
    return installGradleVersion(versionInfo)
}

export async function resolveGradleVersion(version: string): Promise<GradleVersionInfo> {
    switch (version) {
        case 'current':
            return gradleCurrent()
        case 'rc':
            core.warning(`Specifying gradle-version 'rc' has been deprecated. Use 'release-candidate' instead.`)
            return gradleReleaseCandidate()
        case 'release-candidate':
            return gradleReleaseCandidate()
        case 'nightly':
            return gradleNightly()
        case 'release-nightly':
            return gradleReleaseNightly()
        default:
            return gradleRelease(version)
    }
}

async function gradleCurrent(): Promise<GradleVersionInfo> {
    return await gradleVersionDeclaration(`${gradleVersionsBaseUrl}/current`)
}

async function gradleReleaseCandidate(): Promise<GradleVersionInfo> {
    const versionInfo = await gradleVersionDeclaration(`${gradleVersionsBaseUrl}/release-candidate`)
    if (versionInfo && versionInfo.version && versionInfo.downloadUrl) {
        return versionInfo
    }
    core.info('No current release-candidate found, will fallback to current')
    return gradleCurrent()
}

async function gradleNightly(): Promise<GradleVersionInfo> {
    return await gradleVersionDeclaration(`${gradleVersionsBaseUrl}/nightly`)
}

async function gradleReleaseNightly(): Promise<GradleVersionInfo> {
    return await gradleVersionDeclaration(`${gradleVersionsBaseUrl}/release-nightly`)
}

/**
 * Resolves an exact Gradle version without downloading the list of all versions:
 * every distribution is published at a URL derived from its version.
 * A version unknown when this action was built is confirmed by its published checksum.
 * Only if that is not found is the list of all versions consulted, in case the distribution is published elsewhere.
 */
async function gradleRelease(version: string): Promise<GradleVersionInfo> {
    const downloadUrl = distributionUrl(version)
    const checksum = KNOWN_DISTRIBUTION_CHECKSUMS.get(version) ?? (await fetchDistributionChecksum(downloadUrl))
    if (checksum !== undefined) {
        return {version, downloadUrl, checksum}
    }

    const versionInfo = await findGradleVersionDeclaration(version)
    if (!versionInfo) {
        throw new Error(`Gradle version ${version} does not exist`)
    }
    return versionInfo
}

function distributionUrl(version: string): string {
    // Snapshot versions end with a timestamp, e.g. 9.10.0-20261210013827+0000
    const repository = /-\d{14}\+\d{4}$/.test(version) ? 'distributions-snapshots' : 'distributions'
    return `https://services.gradle.org/${repository}/gradle-${version}-bin.zip`
}

/**
 * Fetches the published checksum of a distribution, or undefined if no checksum is published for it.
 * The checksum is returned as published: it is only checked when the distribution is verified.
 */
async function fetchDistributionChecksum(downloadUrl: string): Promise<string | undefined> {
    const checksumUrl = `${downloadUrl}.sha256`
    const response = await getCompressed(createHttpClient('gradle-version-lookup'), checksumUrl)
    if (response.statusCode === 404) {
        return undefined
    }
    if (response.statusCode !== 200) {
        throw new Error(
            `Could not fetch the checksum of ${downloadUrl}: HTTP ${response.statusCode} for ${checksumUrl}`
        )
    }
    return response.body.trim().split(/\s+/)[0]
}

/** The checksum algorithms recognized, by the length of their hex digest. */
const CHECKSUM_ALGORITHMS = new Map([
    [64, 'sha256'],
    [128, 'sha512']
])

interface ExpectedChecksum {
    algorithm: string
    digest: string
}

/**
 * The checksum to verify a distribution against, or undefined if the published checksum is not in a recognized format.
 * Bundled checksums are always recognized; an unrecognized one can only come from a change to the published checksums,
 * which must not fail every build that provisions Gradle.
 */
function expectedChecksum(published: unknown): ExpectedChecksum | undefined {
    if (typeof published !== 'string') {
        return undefined
    }
    const digest = published.trim().toLowerCase()
    const algorithm = /^[0-9a-f]+$/.test(digest) ? CHECKSUM_ALGORITHMS.get(digest.length) : undefined
    return algorithm ? {algorithm, digest} : undefined
}

/** The digest of a file that does not match the expected checksum, or undefined if it matches or cannot be verified. */
async function mismatchedDigest(file: string, expected: ExpectedChecksum | undefined): Promise<string | undefined> {
    if (!expected) {
        return undefined
    }
    const actual = await hashFile(file, expected.algorithm)
    return actual === expected.digest ? undefined : actual
}

async function gradleVersionDeclaration(url: string): Promise<GradleVersionInfo> {
    return await httpGetGradleVersion(url)
}

async function findGradleVersionDeclaration(version: string): Promise<GradleVersionInfo | undefined> {
    const gradleVersions = await httpGetGradleVersions(`${gradleVersionsBaseUrl}/all`)
    return gradleVersions.find((entry: GradleVersionInfo) => {
        return entry.version === version
    })
}

async function installGradleVersion(versionInfo: GradleVersionInfo): Promise<string> {
    return core.group(`Provision Gradle ${versionInfo.version}`, async () => {
        const gradleOnPath = await findGradleExecutableOnPath()
        if (gradleOnPath) {
            const gradleOnPathVersion = await determineGradleVersion(gradleOnPath)
            if (gradleOnPathVersion === versionInfo.version) {
                core.info(`Gradle version ${versionInfo.version} is already available on PATH. Not installing.`)
                return gradleOnPath
            }
        }

        return locateGradleAndDownloadIfRequired(versionInfo)
    })
}

async function locateGradleAndDownloadIfRequired(versionInfo: GradleVersionInfo): Promise<string> {
    const installsDir = path.join(getProvisionDir(), 'installs')
    const installDir = path.join(installsDir, `gradle-${versionInfo.version}`)
    if (fs.existsSync(installDir)) {
        core.info(`Gradle installation already exists at ${installDir}`)
        return executableFrom(installDir)
    }

    const downloadPath = await downloadAndCacheGradleDistribution(versionInfo)
    await toolCache.extractZip(downloadPath, installsDir)
    core.info(`Extracted Gradle ${versionInfo.version} to ${installDir}`)

    const executable = executableFrom(installDir)
    fs.chmodSync(executable, '755')
    core.info(`Provisioned Gradle executable ${executable}`)

    return executable
}

export async function downloadAndCacheGradleDistribution(versionInfo: GradleVersionInfo): Promise<string> {
    const downloadPath = path.join(getProvisionDir(), `downloads/gradle-${versionInfo.version}-bin.zip`)
    const published = versionInfo.checksum ?? (await fetchDistributionChecksum(versionInfo.downloadUrl))
    const checksum = expectedChecksum(published)
    if (!checksum) {
        core.warning(
            `The Gradle ${versionInfo.version} distribution will not be verified: ${published === undefined ? 'no checksum is published for it' : 'its published checksum is in an unrecognized format'}`
        )
    }

    // TODO: Convert this to a class and inject config
    const cacheConfig = new CacheConfig()
    if (cacheConfig.isCacheDisabled()) {
        await downloadGradleDistribution(versionInfo, downloadPath, checksum)
        return downloadPath
    }

    const cacheKey = `gradle-${versionInfo.version}`
    try {
        const restoreKey = await cache.restoreCache([downloadPath], cacheKey)
        if (restoreKey) {
            const mismatch = await mismatchedDigest(downloadPath, checksum)
            if (mismatch === undefined) {
                core.info(`Restored Gradle distribution ${cacheKey} from cache to ${downloadPath}`)
                return downloadPath
            }
            // The cache entry cannot be replaced: every job using it will download the distribution instead
            core.warning(
                `Ignoring Gradle distribution ${cacheKey} restored from cache: its checksum ${mismatch} does not match the expected ${checksum?.digest}`
            )
            fs.rmSync(downloadPath, {force: true})
        }
    } catch (error) {
        handleCacheFailure(error, `Restore Gradle distribution ${versionInfo.version} failed`)
    }

    core.info(`Gradle distribution ${versionInfo.version} not found in cache. Will download.`)
    await downloadGradleDistribution(versionInfo, downloadPath, checksum)

    if (!cacheConfig.isCacheReadOnly()) {
        try {
            await cache.saveCache([downloadPath], cacheKey)
        } catch (error) {
            handleCacheFailure(error, `Save Gradle distribution ${versionInfo.version} failed`)
        }
    }
    return downloadPath
}

function getProvisionDir(): string {
    const tmpDir = process.env['RUNNER_TEMP'] ?? os.tmpdir()
    return path.join(tmpDir, `.gradle-actions/gradle-installations`)
}

async function downloadGradleDistribution(
    versionInfo: GradleVersionInfo,
    downloadPath: string,
    checksum: ExpectedChecksum | undefined
): Promise<void> {
    const downloadUrl = await downloadDistribution(versionInfo, downloadPath)
    const mismatch = await mismatchedDigest(downloadPath, checksum)
    if (mismatch !== undefined) {
        fs.rmSync(downloadPath, {force: true})
        throw new Error(
            `The checksum ${mismatch} of ${downloadUrl} does not match the expected ${checksum?.digest}: the download may be corrupt or tampered with`
        )
    }
    core.info(
        `Downloaded ${checksum ? 'and verified ' : ''}${downloadUrl} to ${downloadPath} (size ${fs.statSync(downloadPath).size})`
    )
}

/**
 * Downloads a distribution, returning the URL it was downloaded from.
 * If it is not found at the expected URL, it is downloaded from the URL listed for its version, should that differ.
 */
async function downloadDistribution(versionInfo: GradleVersionInfo, downloadPath: string): Promise<string> {
    try {
        await toolCache.downloadTool(versionInfo.downloadUrl, downloadPath)
        return versionInfo.downloadUrl
    } catch (error) {
        if ((error as {httpStatusCode?: number}).httpStatusCode !== 404) {
            throw error
        }
        const listed = await findGradleVersionDeclaration(versionInfo.version)
        if (!listed?.downloadUrl || listed.downloadUrl === versionInfo.downloadUrl) {
            throw error
        }
        core.info(`${versionInfo.downloadUrl} was not found: downloading ${listed.downloadUrl} instead`)
        await toolCache.downloadTool(listed.downloadUrl, downloadPath)
        return listed.downloadUrl
    }
}

function executableFrom(installDir: string): string {
    return path.join(installDir, 'bin', `${gradlew.installScriptFilename()}`)
}

async function httpGetGradleVersion(url: string): Promise<GradleVersionInfo> {
    return JSON.parse(await httpGetString(url))
}

async function httpGetGradleVersions(url: string): Promise<GradleVersionInfo[]> {
    return JSON.parse(await httpGetString(url))
}

async function httpGetString(url: string): Promise<string> {
    const response = await getCompressed(createHttpClient('gradle-version-lookup'), url)
    return response.body
}

export interface GradleVersionInfo {
    version: string
    downloadUrl: string
    /** The checksum of the distribution as published, when known: a SHA-256 hex digest for all versions so far. */
    checksum?: string
}

function handleCacheFailure(error: unknown, message: string): void {
    if (error instanceof cache.ValidationError) {
        // Fail on cache validation errors
        throw error
    }
    if (error instanceof cache.ReserveCacheError) {
        // Reserve cache errors are expected if the artifact has been previously cached
        core.info(`${message}: ${error}`)
    } else {
        // Warn on all other errors
        core.warning(`${message}: ${error}`)
        if (error instanceof Error && error.stack) {
            core.info(error.stack)
        }
    }
}
