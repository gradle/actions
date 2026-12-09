import * as find from './find'
import * as checksums from './checksums'
import * as hash from './hash'
import {wrapperMajorVersions} from './wrapper-properties'
import {resolve} from 'path'

export async function findInvalidWrapperJars(
    gitRepoRoot: string,
    allowSnapshots: boolean,
    allowedChecksums: string[],
    previouslyValidatedChecksums: string[] = [],
    knownValidChecksums: checksums.WrapperChecksums = checksums.KNOWN_CHECKSUMS
): Promise<ValidationResult> {
    const wrapperJars = await find.findWrapperJars(gitRepoRoot)
    const result = new ValidationResult([], [])
    if (wrapperJars.length > 0) {
        const notYetValidatedWrappers = []
        for (const wrapperJar of wrapperJars) {
            const sha = await hash.sha256File(resolve(gitRepoRoot, wrapperJar))
            if (
                allowedChecksums.includes(sha) ||
                previouslyValidatedChecksums.includes(sha) ||
                knownValidChecksums.checksums.has(sha)
            ) {
                result.valid.push(new WrapperJar(wrapperJar, sha))
            } else {
                notYetValidatedWrappers.push(new WrapperJar(wrapperJar, sha))
            }
        }

        // Otherwise fall back to fetching checksums from Gradle API and compare against them
        if (notYetValidatedWrappers.length > 0) {
            result.fetchedChecksums = true
            const remoteChecksums = new checksums.RemoteChecksums(allowSnapshots, knownValidChecksums)
            const unmatched = (): WrapperJar[] =>
                notYetValidatedWrappers.filter(wrapperJar => !remoteChecksums.has(wrapperJar.checksum))

            // Start with the versions of the major version each wrapper is configured for, a much smaller download.
            const wrapperJarPaths = notYetValidatedWrappers.map(wrapperJar => resolve(gitRepoRoot, wrapperJar.path))
            for (const majorVersion of wrapperMajorVersions(wrapperJarPaths)) {
                if (unmatched().length > 0) {
                    await remoteChecksums.fetchMajor(majorVersion)
                }
            }

            // The configured version says nothing certain about the wrapper jar, which is frequently older:
            // a wrapper can only be declared invalid after considering all versions.
            if (unmatched().length > 0) {
                await remoteChecksums.fetchAll()
            }

            const invalid = unmatched()
            result.valid.push(...notYetValidatedWrappers.filter(wrapperJar => !invalid.includes(wrapperJar)))
            result.invalid.push(...invalid)
            result.failedDownloads = remoteChecksums.failures
        }
    }
    return result
}

export class ValidationResult {
    valid: WrapperJar[]
    invalid: WrapperJar[]
    fetchedChecksums = false
    /** The number of checksum downloads that failed: when not zero, an invalid wrapper may in fact be valid */
    failedDownloads = 0

    constructor(valid: WrapperJar[], invalid: WrapperJar[]) {
        this.valid = valid
        this.invalid = invalid
    }

    isValid(): boolean {
        return this.invalid.length === 0
    }

    toDisplayString(): string {
        let displayString = ''
        if (this.invalid.length > 0) {
            displayString += `✗ Found unknown Gradle Wrapper JAR files:\n${ValidationResult.toDisplayList(
                this.invalid
            )}`
            if (this.failedDownloads > 0) {
                displayString += `\n  These may be valid: ${this.failedDownloads} download(s) of official checksums failed, see the warnings above.`
            }
        }
        if (this.valid.length > 0) {
            if (displayString.length > 0) displayString += '\n'
            displayString += `✓ Found known Gradle Wrapper JAR files:\n${ValidationResult.toDisplayList(this.valid)}`
        }
        return displayString
    }

    private static toDisplayList(wrapperJars: WrapperJar[]): string {
        return `  ${wrapperJars.map(wj => wj.toDisplayString()).join(`\n  `)}`
    }
}

export class WrapperJar {
    path: string
    checksum: string

    constructor(path: string, checksum: string) {
        this.path = path
        this.checksum = checksum
    }

    toDisplayString(): string {
        return `${this.checksum} ${this.path}`
    }
}
