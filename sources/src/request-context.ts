import * as httpm from '@actions/http-client'
import * as zlib from 'zlib'

import {getActionId} from './configuration'
import packageJson from '../package.json'

/**
 * The version of gradle/actions, as set in package.json at release time and bundled into the distribution.
 */
export const ACTIONS_VERSION: string = packageJson.version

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
    url: string
): Promise<{statusCode: number | undefined; body: string}> {
    const response = await httpc.get(url, {'accept-encoding': 'gzip'})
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
    const actionId = getActionId() ?? 'gradle/actions'
    return `${actionId}@v${ACTIONS_VERSION} (${purpose})`
}
