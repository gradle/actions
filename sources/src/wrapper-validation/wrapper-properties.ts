import * as fs from 'fs'
import * as path from 'path'

const MAX_PROPERTIES_FILE_SIZE = 64 * 1024
const MAX_MAJOR_VERSIONS = 3

/**
 * Determines the Gradle major version used by the wrapper a `gradle-wrapper.jar` belongs to,
 * from the `distributionUrl` of the `gradle-wrapper.properties` file next to it.
 *
 * The properties file is as untrusted as the jar itself, so the result is only ever a hint
 * about which checksums to look at first: nothing but a small non-negative integer leaves this function.
 * The hint is also often wrong for a legitimate wrapper, as the jar is not necessarily regenerated
 * when the `distributionUrl` is updated.
 *
 * @returns the major version, or `undefined` if it cannot be determined
 */
export function findWrapperMajorVersion(wrapperJar: string): number | undefined {
    const propertiesFile = path.resolve(path.dirname(wrapperJar), 'gradle-wrapper.properties')
    try {
        const stat = fs.statSync(propertiesFile)
        if (!stat.isFile() || stat.size > MAX_PROPERTIES_FILE_SIZE) {
            return undefined
        }
        return parseMajorVersion(fs.readFileSync(propertiesFile, 'utf8'))
    } catch {
        return undefined
    }
}

/**
 * Determines the distinct Gradle major versions used by the wrappers the given `gradle-wrapper.jar` files belong to.
 *
 * With many major versions, fetching the versions of each is no cheaper than fetching all versions:
 * none is returned in that case, which also bounds the requests that crafted properties files can cause.
 */
export function wrapperMajorVersions(wrapperJars: string[]): number[] {
    const majorVersions = new Set<number>()
    for (const wrapperJar of wrapperJars) {
        const majorVersion = findWrapperMajorVersion(wrapperJar)
        if (majorVersion !== undefined) {
            majorVersions.add(majorVersion)
        }
    }
    return majorVersions.size > MAX_MAJOR_VERSIONS ? [] : [...majorVersions]
}

export function parseMajorVersion(properties: string): number | undefined {
    const key = 'distributionUrl'
    let distributionUrl: string | undefined
    for (const line of properties.split(/\r?\n|\r/)) {
        const trimmed = line.trim()
        // The key is followed by '=', ':' or whitespace
        if (trimmed.startsWith(key) && /^[=:\s]/.test(trimmed.substring(key.length))) {
            // As with java.util.Properties, the last definition wins
            distributionUrl = trimmed.substring(key.length).replace(/^[=:\s]+/, '')
        }
    }
    if (distributionUrl === undefined) {
        return undefined
    }

    // Only look at the file name, e.g. 'gradle-9.9.3-bin.zip': custom distribution URLs commonly keep it
    const fileName = distributionUrl.replace(/\\/g, '').split(/[?#]/)[0].split('/').pop() ?? ''
    const major = fileName.match(/^gradle-(\d{1,3})\.\d/)?.[1]
    return major === undefined ? undefined : parseInt(major, 10)
}
