import * as cheerio from 'cheerio'
import * as core from '@actions/core'
import * as httpm from '@actions/http-client'

import fileWrapperChecksums from './wrapper-checksums.json'

const httpc = new httpm.HttpClient('gradle/wrapper-validation-action', undefined, {allowRetries: true, maxRetries: 3})

export class WrapperChecksums {
    checksums = new Map<string, Set<string>>()
    versions = new Set<string>()

    add(version: string, checksum: string): void {
        if (this.checksums.has(checksum)) {
            this.checksums.get(checksum)!.add(version)
        } else {
            this.checksums.set(checksum, new Set([version]))
        }

        this.versions.add(version)
    }
}

function loadKnownChecksums(): WrapperChecksums {
    const checksums = new WrapperChecksums()
    for (const entry of fileWrapperChecksums) {
        checksums.add(entry.version, entry.checksum)
    }
    return checksums
}

/**
 * Known checksums from previously published Wrapper versions.
 *
 * Maps from the checksum to the names of the Gradle versions whose wrapper has this checksum.
 */
export const KNOWN_CHECKSUMS = loadKnownChecksums()

const VERSIONS_URL = 'https://services.gradle.org/versions'

interface VersionEntry {
    version: string
    wrapperChecksum: string
    snapshot?: boolean
}

function isVersionEntry(entry: unknown): entry is VersionEntry {
    const candidate = entry as Partial<VersionEntry> | null
    return (
        typeof candidate === 'object' &&
        candidate !== null &&
        typeof candidate.version === 'string' &&
        typeof candidate.wrapperChecksum === 'string'
    )
}

/**
 * The wrapper checksums published on services.gradle.org for the Gradle versions that are not already known.
 *
 * Checksums accumulate over successive fetches.
 */
export class RemoteChecksums {
    private readonly allowSnapshots: boolean
    private readonly knownChecksums: WrapperChecksums

    /** The checksums fetched so far */
    readonly fetched = new WrapperChecksums()

    /** The number of downloads that failed, each of which may have provided a valid checksum */
    failures = 0

    constructor(allowSnapshots: boolean, knownChecksums: WrapperChecksums) {
        this.allowSnapshots = allowSnapshots
        this.knownChecksums = knownChecksums
    }

    has(checksum: string): boolean {
        return this.fetched.checksums.has(checksum)
    }

    /**
     * Fetches the checksums of the versions of a single major version, a much smaller download than all versions.
     *
     * This is only an optimisation: on failure, nothing is fetched and `fetchAll` remains to be called.
     */
    async fetchMajor(majorVersion: number): Promise<void> {
        if (!Number.isSafeInteger(majorVersion) || majorVersion < 0) {
            return
        }
        try {
            await this.fetchVersions(`${VERSIONS_URL}/${majorVersion}`)
        } catch (error) {
            core.info(`Could not fetch the versions of Gradle ${majorVersion}.x, will consider all versions: ${error}`)
        }
    }

    /**
     * Fetches the checksums of all versions, including snapshot distributions when snapshots are allowed.
     */
    async fetchAll(): Promise<void> {
        await this.fetchVersions(`${VERSIONS_URL}/all`)
        if (this.allowSnapshots) {
            await this.fetchDistributionSnapshots()
        }
    }

    /**
     * Fetches a list of versions, which provides the wrapper checksum of each version.
     */
    private async fetchVersions(versionsUrl: string): Promise<void> {
        const versions = await httpGetJsonArray(versionsUrl)
        const unknown = versions
            .filter(isVersionEntry)
            .filter(entry => this.allowSnapshots || !entry.snapshot)
            .filter(entry => this.isUnknown(entry.version))
        for (const entry of unknown) {
            this.fetched.add(entry.version, entry.wrapperChecksum)
        }
        core.info(`Fetched the wrapper checksums of ${unknown.length} Gradle versions from ${versionsUrl}`)
    }

    /**
     * Fetches the checksums of the snapshot distributions, most of which are not in the list of all versions.
     * These are only available as one file per distribution.
     */
    private async fetchDistributionSnapshots(): Promise<void> {
        let checksumUrls: [string, string][]
        try {
            checksumUrls = await distributionSnapshotChecksumUrls()
        } catch (error) {
            this.failures++
            core.warning(`Could not list the snapshot distributions of Gradle: ${error}`)
            return
        }
        checksumUrls = checksumUrls.filter(([version]) => this.isUnknown(version))

        const batchSize = 10
        let fetched = 0
        for (let i = 0; i < checksumUrls.length; i += batchSize) {
            const batch = checksumUrls.slice(i, i + batchSize)
            await Promise.all(
                batch.map(async ([version, url]) => {
                    try {
                        const checksum = (await httpGetText(url)).trim()
                        if (!/^[0-9a-f]{64}$/.test(checksum)) {
                            throw new Error(`Response from ${url} is not a SHA-256 checksum`)
                        }
                        this.fetched.add(version, checksum)
                        fetched++
                    } catch (error) {
                        this.failures++
                        core.warning(`Could not fetch the wrapper checksum of Gradle ${version}: ${error}`)
                    }
                })
            )
            core.info(`Fetched ${fetched} of ${checksumUrls.length} snapshot checksums`)
        }
    }

    private isUnknown(version: string): boolean {
        return !this.knownChecksums.versions.has(version) && !this.fetched.versions.has(version)
    }
}

async function httpGetJsonArray(url: string): Promise<unknown[]> {
    const json = JSON.parse(await httpGetText(url))
    if (!Array.isArray(json)) {
        throw new Error(`Expected a JSON array from ${url}`)
    }
    return json
}

async function httpGetText(url: string): Promise<string> {
    const maxAttempts = 4
    for (let attempt = 1; ; attempt++) {
        let response: httpm.HttpClientResponse
        let body: string
        try {
            response = await httpc.get(url)
            body = await response.readBody()
        } catch (error) {
            if (attempt === maxAttempts) {
                throw error
            }
            continue
        }
        if (response.message.statusCode !== 200) {
            // The body is an error page, not the requested content. Transient statuses were already retried.
            throw new Error(`HTTP ${response.message.statusCode} for ${url}`)
        }
        return body
    }
}

async function distributionSnapshotChecksumUrls(): Promise<[string, string][]> {
    // Load the index page of the distribution snapshot repository into cheerio
    const indexPage = await httpGetText('https://services.gradle.org/distributions-snapshots/')
    const $ = cheerio.load(indexPage)

    // Find all links ending with '-wrapper.jar.sha256'
    const checksumUrls: [string, string][] = []
    $('a[href$="-wrapper.jar.sha256"]').each((_index, element) => {
        const url = $(element).attr('href')!

        // Extract the version from the url
        const version = url.match(/\/distributions-snapshots\/gradle-(.*?)-wrapper\.jar\.sha256/)?.[1]
        if (version) {
            checksumUrls.push([version, `https://services.gradle.org${url}`])
        }
    })
    return checksumUrls
}
