import * as core from '@actions/core'

import fs from 'fs'
import path from 'path'

const TESTKIT_DEPENDENCY_CACHE_VAR = 'GRADLE_ACTIONS_TESTKIT_DEPENDENCY_CACHE'

/**
 * Copies the restored dependency cache to a separate directory, for TestKit builds to use as a read-only dependency cache.
 * Gradle requires a copy without lock files: the live cache in Gradle User Home may be modified by the running build.
 * See https://docs.gradle.org/current/userguide/dependency_caching.html#sec:shared-readonly-cache
 */
export function prepareTestKitDependencyCache(gradleUserHome: string, targetDir: string): void {
    const source = path.resolve(gradleUserHome, 'caches', 'modules-2')
    if (!fs.existsSync(source)) {
        core.info(
            'No dependencies were restored to Gradle User Home: TestKit builds will not share a dependency cache.'
        )
        return
    }

    try {
        fs.cpSync(source, path.resolve(targetDir, 'modules-2'), {
            recursive: true,
            filter: file => !file.endsWith('.lock') && path.basename(file) !== 'gc.properties'
        })
    } catch (error) {
        core.warning(`Failed to copy dependencies for use by TestKit builds: ${error}`)
        fs.rmSync(targetDir, {recursive: true, force: true})
        return
    }
    core.exportVariable(TESTKIT_DEPENDENCY_CACHE_VAR, targetDir)
    core.info(`Copied restored dependencies to ${targetDir} for use by TestKit builds.`)
}
