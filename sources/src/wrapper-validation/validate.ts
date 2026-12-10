import * as find from './find'
import * as checksums from './checksums'
import * as hash from './hash'
import * as fs from 'fs'
import {dirname, resolve} from 'path'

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
            const fetched = await checksums.fetchUnknownChecksums(
                allowSnapshots,
                knownValidChecksums,
                notYetValidatedWrappers.map(wrapperJar => declaredGradleVersion(resolve(gitRepoRoot, wrapperJar.path)))
            )
            result.failedDownloads = fetched.failedDownloads

            for (const wrapperJar of notYetValidatedWrappers) {
                if (!fetched.checksums.checksums.has(wrapperJar.checksum)) {
                    result.invalid.push(wrapperJar)
                } else {
                    result.valid.push(wrapperJar)
                }
            }
        }
    }
    return result
}

/**
 * The Gradle version that the wrapper properties beside a wrapper jar declare in their distribution URL,
 * or 'unknown' when the properties are missing or name no recognizable Gradle distribution.
 */
export function declaredGradleVersion(wrapperJarPath: string): string {
    const propertiesFile = resolve(dirname(wrapperJarPath), 'gradle-wrapper.properties')
    let properties: string
    try {
        properties = fs.readFileSync(propertiesFile, 'utf8')
    } catch {
        return 'unknown'
    }
    const distributionUrl = properties.match(/^\s*distributionUrl\s*[=:]\s*(.*)$/m)?.[1]
    return distributionUrl?.match(/gradle-([0-9][0-9A-Za-z.+_-]*?)-(?:bin|all)\.zip\s*$/)?.[1] ?? 'unknown'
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
