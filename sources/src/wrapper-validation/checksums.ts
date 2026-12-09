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
    wrapperChecksumUrl: string
    snapshot?: boolean
}

function isVersionEntry(entry: unknown): entry is VersionEntry {
    const candidate = entry as Partial<VersionEntry> | null
    return (
        typeof candidate === 'object' &&
        candidate !== null &&
        typeof candidate.version === 'string' &&
        typeof candidate.wrapperChecksumUrl === 'string'
    )
}

/**
 * The wrapper checksums published on services.gradle.org for the Gradle versions that are not already known.
 *
 * Checksums accumulate over successive fetches, and the checksum of a version is fetched at most once.
 */
export class RemoteChecksums {
    private readonly allowSnapshots: boolean
    private readonly knownChecksums: WrapperChecksums

    /** The checksums fetched so far */
    readonly fetched = new WrapperChecksums()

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
            const checksumUrls = await this.unknownChecksumUrls(`${VERSIONS_URL}/${majorVersion}`)
            await this.fetchChecksums(checksumUrls)
        } catch (error) {
            core.info(`Could not fetch the versions of Gradle ${majorVersion}.x, will consider all versions: ${error}`)
        }
    }

    /**
     * Fetches the checksums of all versions, including snapshot distributions when snapshots are allowed.
     */
    async fetchAll(): Promise<void> {
        const checksumUrls = await this.unknownChecksumUrls(`${VERSIONS_URL}/all`)
        if (this.allowSnapshots) {
            await addDistributionSnapshotChecksumUrls(checksumUrls)
        }
        await this.fetchChecksums(checksumUrls)
    }

    private async unknownChecksumUrls(versionsUrl: string): Promise<[string, string][]> {
        const versions = await httpGetJsonArray(versionsUrl)
        return versions
            .filter(isVersionEntry)
            .filter(entry => this.allowSnapshots || !entry.snapshot)
            .filter(
                entry => !this.knownChecksums.versions.has(entry.version) && !this.fetched.versions.has(entry.version)
            )
            .map(entry => [entry.version, entry.wrapperChecksumUrl])
    }

    private async fetchChecksums(checksumUrls: [string, string][]): Promise<void> {
        const batchSize = 10
        for (let i = 0; i < checksumUrls.length; i += batchSize) {
            const batch = checksumUrls.slice(i, i + batchSize)
            await Promise.all(
                batch.map(async ([version, url]) => {
                    const checksum = await httpGetText(url)
                    this.fetched.add(version, checksum)
                })
            )
            core.info(`Fetched ${i + batch.length} of ${checksumUrls.length} checksums`)
        }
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
    let attempts = 0
    while (attempts < maxAttempts) {
        try {
            const response = await httpc.get(url)
            return await response.readBody()
        } catch (error) {
            attempts++
            if (attempts === maxAttempts) {
                return new Promise((_resolve, reject) => reject(error))
            }
        }
    }
    return new Promise((_resolve, reject) => reject(new Error('Illegal state')))
}

async function addDistributionSnapshotChecksumUrls(checksumUrls: [string, string][]): Promise<void> {
    // Load the index page of the distribution snapshot repository into cheerio
    const indexPage = await httpGetText('https://services.gradle.org/distributions-snapshots/')
    const $ = cheerio.load(indexPage)

    // // Find all links ending with '-wrapper.jar.sha256'
    const wrapperChecksumLinks = $('a[href$="-wrapper.jar.sha256"]')
    wrapperChecksumLinks.each((_index, element) => {
        const url = $(element).attr('href')!

        // Extract the version from the url
        const version = url.match(/\/distributions-snapshots\/gradle-(.*?)-wrapper\.jar\.sha256/)?.[1]
        if (version) {
            checksumUrls.push([version, `https://services.gradle.org${url}`])
        }
    })
}
