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
import {sha256File} from '../wrapper-validation/hash'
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
    if (checksum) {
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
 */
async function fetchDistributionChecksum(downloadUrl: string): Promise<string | undefined> {
    const checksumUrl = `${downloadUrl}.sha256`
    const response = await getCompressed(createHttpClient('gradle-version-lookup'), checksumUrl)
    if (response.statusCode === 404) {
        return undefined
    }
    const checksum = response.body.trim()
    if (response.statusCode !== 200 || !/^[0-9a-f]{64}$/.test(checksum)) {
        throw new Error(
            `Could not fetch the checksum of ${downloadUrl}: HTTP ${response.statusCode} for ${checksumUrl}`
        )
    }
    return checksum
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
    const checksum = versionInfo.checksum ?? (await fetchDistributionChecksum(versionInfo.downloadUrl))
    if (!checksum) {
        throw new Error(`No checksum is published for ${versionInfo.downloadUrl}: cannot verify the distribution`)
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
            const actual = await sha256File(downloadPath)
            if (actual === checksum) {
                core.info(`Restored Gradle distribution ${cacheKey} from cache to ${downloadPath}`)
                return downloadPath
            }
            // The cache entry cannot be replaced: every job using it will download the distribution instead
            core.warning(
                `Ignoring Gradle distribution ${cacheKey} restored from cache: its checksum ${actual} does not match the expected ${checksum}`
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
    checksum: string
): Promise<void> {
    await toolCache.downloadTool(versionInfo.downloadUrl, downloadPath)
    const actual = await sha256File(downloadPath)
    if (actual !== checksum) {
        fs.rmSync(downloadPath, {force: true})
        throw new Error(
            `The checksum ${actual} of ${versionInfo.downloadUrl} does not match the expected ${checksum}: the download may be corrupt or tampered with`
        )
    }
    core.info(
        `Downloaded and verified ${versionInfo.downloadUrl} to ${downloadPath} (size ${fs.statSync(downloadPath).size})`
    )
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
    /** The SHA-256 checksum of the distribution, when known. */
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
