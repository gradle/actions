import * as cheerio from 'cheerio'
import * as core from '@actions/core'
import * as httpm from '@actions/http-client'

import fileWrapperChecksums from './wrapper-checksums.json'
import {contextHeaders, createHttpClient} from '../request-context'

/** Fetches the text at a URL, failing unless it is served with status 200. */
type TextFetcher = (url: string) => Promise<string>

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

export interface FetchedChecksums {
    checksums: WrapperChecksums
    /** The number of checksum downloads that failed, each of which may have provided a valid checksum */
    failedDownloads: number
}

/**
 * Fetches the wrapper checksums published on services.gradle.org for the Gradle versions that are not already known.
 *
 * The list of all versions provides the wrapper checksum of each version, so a single download is required.
 * Fails if that list cannot be fetched: no wrapper can be declared invalid without it.
 *
 * The Gradle versions of the unvalidated wrappers, as declared by their wrapper properties, are sent with each request
 * so that the reason for the download can be seen by services.gradle.org.
 */
export async function fetchUnknownChecksums(
    allowSnapshots: boolean,
    knownChecksums: WrapperChecksums,
    unvalidatedWrapperVersions: string[] = []
): Promise<FetchedChecksums> {
    const httpc = createHttpClient('wrapper-validation', {allowRetries: true, maxRetries: 3})
    const headers = contextHeaders({
        gradle: unvalidatedWrapperVersions.length > 0 ? [...new Set(unvalidatedWrapperVersions)].join(',') : undefined,
        snapshots: allowSnapshots
    })
    const fetchText: TextFetcher = async url => httpGetText(httpc, headers, url)

    const result: FetchedChecksums = {checksums: new WrapperChecksums(), failedDownloads: 0}
    const isUnknown = (version: string): boolean =>
        !knownChecksums.versions.has(version) && !result.checksums.versions.has(version)

    const versionsUrl = 'https://services.gradle.org/versions/all'
    const unknown = (await httpGetJsonArray(fetchText, versionsUrl))
        .filter(isVersionEntry)
        .filter(entry => allowSnapshots || !entry.snapshot)
        .filter(entry => isUnknown(entry.version))
    for (const entry of unknown) {
        result.checksums.add(entry.version, entry.wrapperChecksum)
    }
    core.info(`Fetched the wrapper checksums of ${unknown.length} Gradle versions from ${versionsUrl}`)

    if (allowSnapshots) {
        await fetchDistributionSnapshotChecksums(fetchText, result, isUnknown)
    }
    return result
}

/**
 * Fetches the checksums of the snapshot distributions, most of which are not in the list of all versions.
 * These are only available as one file per distribution.
 */
async function fetchDistributionSnapshotChecksums(
    fetchText: TextFetcher,
    result: FetchedChecksums,
    isUnknown: (version: string) => boolean
): Promise<void> {
    let checksumUrls: [string, string][]
    try {
        checksumUrls = await distributionSnapshotChecksumUrls(fetchText)
    } catch (error) {
        result.failedDownloads++
        core.warning(`Could not list the snapshot distributions of Gradle: ${error}`)
        return
    }
    checksumUrls = checksumUrls.filter(([version]) => isUnknown(version))

    const batchSize = 10
    let fetched = 0
    for (let i = 0; i < checksumUrls.length; i += batchSize) {
        const batch = checksumUrls.slice(i, i + batchSize)
        await Promise.all(
            batch.map(async ([version, url]) => {
                try {
                    const checksum = (await fetchText(url)).trim()
                    if (!/^[0-9a-f]{64}$/.test(checksum)) {
                        throw new Error(`Response from ${url} is not a SHA-256 checksum`)
                    }
                    result.checksums.add(version, checksum)
                    fetched++
                } catch (error) {
                    result.failedDownloads++
                    core.warning(`Could not fetch the wrapper checksum of Gradle ${version}: ${error}`)
                }
            })
        )
        core.info(`Fetched ${fetched} of ${checksumUrls.length} snapshot checksums`)
    }
}

async function httpGetJsonArray(fetchText: TextFetcher, url: string): Promise<unknown[]> {
    const json = JSON.parse(await fetchText(url))
    if (!Array.isArray(json)) {
        throw new Error(`Expected a JSON array from ${url}`)
    }
    return json
}

async function httpGetText(
    httpc: httpm.HttpClient,
    headers: ReturnType<typeof contextHeaders>,
    url: string
): Promise<string> {
    const maxAttempts = 4
    for (let attempt = 1; ; attempt++) {
        let response: httpm.HttpClientResponse
        let body: string
        try {
            response = await httpc.get(url, headers)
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

async function distributionSnapshotChecksumUrls(fetchText: TextFetcher): Promise<[string, string][]> {
    // Load the index page of the distribution snapshot repository into cheerio
    const indexPage = await fetchText('https://services.gradle.org/distributions-snapshots/')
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
