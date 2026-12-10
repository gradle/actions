import * as httpm from '@actions/http-client'
import type {OutgoingHttpHeaders} from 'http'
import * as zlib from 'zlib'

import {getActionId} from './configuration'
import packageJson from '../package.json'

/**
 * The version of gradle/actions, as set in package.json at release time and bundled into the distribution.
 */
export const ACTIONS_VERSION: string = packageJson.version

/**
 * The name of the request header carrying details about the environment making a request to services.gradle.org.
 */
export const CONTEXT_HEADER = 'Gradle-Actions-Context'

/** What a request is for: each purpose has a distinct user agent. */
export type RequestPurpose = 'wrapper-validation' | 'gradle-version-lookup' | 'develocity-token'

/**
 * Creates an HTTP client whose user agent names the version of gradle/actions, the action running and what the requests are for.
 * Create the client when it is needed: the action is only known once the action has started.
 */
export function createHttpClient(
    purpose: RequestPurpose,
    options?: ConstructorParameters<typeof httpm.HttpClient>[2]
): httpm.HttpClient {
    return new httpm.HttpClient(userAgent(purpose), undefined, options)
}

/**
 * Gets a URL, asking for the response to be gzip-compressed: services.gradle.org compresses
 * its version listings around 8 times, and its snapshot listing over 30 times.
 * The HTTP client does not decompress responses, so a gzip-encoded body is decompressed here.
 */
export async function getCompressed(
    httpc: httpm.HttpClient,
    url: string,
    headers: OutgoingHttpHeaders = {}
): Promise<{statusCode: number | undefined; body: string}> {
    const response = await httpc.get(url, {...headers, 'accept-encoding': 'gzip'})
    const buffer = await response.readBodyBuffer!()
    const encoding = `${response.message.headers['content-encoding'] ?? ''}`.trim().toLowerCase()
    const body = encoding === 'gzip' ? zlib.gunzipSync(buffer) : buffer
    return {statusCode: response.message.statusCode, body: body.toString('utf8')}
}

/**
 * The user agent, e.g. `gradle/actions/setup-gradle@v6.4.1 (wrapper-validation)`.
 * Before an action has started, the action is unknown: `gradle/actions@v6.4.1 (wrapper-validation)`.
 */
export function userAgent(purpose: RequestPurpose): string {
    return `${getActionId() ?? 'gradle/actions'}@v${ACTIONS_VERSION} (${purpose})`
}

/**
 * The headers to send with a request to services.gradle.org: a single header whose value lists `key=value` pairs
 * separated by `; `, describing the workflow environment followed by the given request-specific details.
 * Nothing in it identifies a repository, an owner or a server: only how the action is referenced and what runs it.
 */
export function contextHeaders(details: Record<string, string | boolean | undefined> = {}): OutgoingHttpHeaders {
    const entries: Record<string, string | boolean | undefined> = {
        ref: refStyle(process.env['GITHUB_ACTION_REF']),
        runner: process.env['RUNNER_ENVIRONMENT'],
        server: serverType(process.env['GITHUB_SERVER_URL']),
        os: process.env['RUNNER_OS'],
        arch: process.env['RUNNER_ARCH'],
        ...details
    }
    const value = Object.entries(entries)
        .map(([key, entryValue]) => `${key}=${sanitize(entryValue)}`)
        .join('; ')
    return {[CONTEXT_HEADER]: value}
}

/**
 * Classifies how a workflow references the action, without revealing the reference itself.
 */
export function refStyle(ref: string | undefined): string {
    if (!ref) {
        return 'none'
    }
    if (/^v\d+$/.test(ref)) {
        return 'major'
    }
    if (/^v\d+\.\d+$/.test(ref)) {
        return 'minor'
    }
    if (/^v\d+\.\d+\.\d+$/.test(ref)) {
        return 'exact'
    }
    if (/^[0-9a-f]{40}$/.test(ref)) {
        return 'sha'
    }
    return 'other'
}

/**
 * Classifies the GitHub server running the workflow, without revealing its hostname.
 */
export function serverType(serverUrl: string | undefined): string {
    if (!serverUrl) {
        return 'unknown'
    }
    let hostname: string
    try {
        hostname = new URL(serverUrl).hostname.toLowerCase()
    } catch {
        return 'unknown'
    }
    if (hostname === 'github.com') {
        return 'github.com'
    }
    if (hostname.endsWith('.ghe.com')) {
        return 'ghe.com'
    }
    return 'ghes'
}

function sanitize(value: string | boolean | undefined): string {
    if (value === undefined || value === '') {
        return 'unknown'
    }
    return `${value}`.toLowerCase().replace(/[^a-z0-9.,+_-]/g, '_')
}
