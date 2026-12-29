import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals'

import type {CacheConfig as CacheConfigType} from '../../src/configuration'

let entitled = true
jest.unstable_mockModule('../../src/caching-entitlement', () => ({
    isEnhancedCachingEntitled: () => entitled
}))

// Records which provider is used for each cache operation, without caching anything
const cacheOperations: string[] = []
jest.unstable_mockModule('../../src/cache-service-loader', () => ({
    getCacheService: async (config: CacheConfigType) => ({
        restore: async () => {
            cacheOperations.push(`restore: ${config.getCacheProvider()}`)
        },
        save: async () => {
            cacheOperations.push(`save: ${config.getCacheProvider()}`)
            return {status: 'enabled', entries: []}
        }
    }),
    getProviderNote: () => undefined
}))
jest.unstable_mockModule('@actions/exec', () => ({
    exec: async () => 0,
    getExecOutput: async () => ({stderr: 'user.home = /home/user'})
}))
jest.unstable_mockModule('../../src/gradle-user-home', () => ({initializeGradleUserHome: () => undefined}))
jest.unstable_mockModule('../../src/develocity/short-lived-token', () => ({setupToken: async () => undefined}))
jest.unstable_mockModule('../../src/verification/wrapper-validator', () => ({validateWrappers: async () => undefined}))
jest.unstable_mockModule('../../src/job-summary', () => ({generateJobSummary: async () => undefined}))

const {setup, complete} = await import('../../src/setup-gradle')
const {CacheConfig, DevelocityConfig, SummaryConfig, WrapperValidationConfig} = await import('../../src/configuration')

describe('the cache provider', () => {
    const originalEnv = process.env
    let dir: string

    beforeEach(() => {
        cacheOperations.length = 0
        entitled = true
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'setup-gradle-'))
        // A minimal environment, so that nothing from the surrounding build or CI job is picked up
        process.env = {
            PATH: originalEnv['PATH'],
            RUNNER_TEMP: dir,
            GITHUB_WORKSPACE: dir,
            GITHUB_STATE: path.join(dir, 'state'),
            GITHUB_ENV: path.join(dir, 'env'),
            GRADLE_USER_HOME: path.join(dir, 'gradle-user-home'),
            ACTIONS_CACHE_URL: 'https://cache.invalid/',
            'INPUT_CACHE-DISABLED': 'false',
            'INPUT_CACHE-READ-ONLY': 'false',
            'INPUT_CACHE-WRITE-ONLY': 'false',
            'INPUT_CACHE-OVERWRITE-EXISTING': 'false',
            'INPUT_GRADLE-HOME-CACHE-STRICT-MATCH': 'false',
            'INPUT_CACHE-CLEANUP': 'never',
            'INPUT_BUILD-SCAN-PUBLISH': 'false'
        }
        fs.writeFileSync(process.env['GITHUB_STATE']!, '')
        fs.writeFileSync(process.env['GITHUB_ENV']!, '')
    })

    afterEach(() => {
        process.env = originalEnv
        fs.rmSync(dir, {recursive: true})
    })

    const runMainStep = async (): Promise<boolean> =>
        setup(new CacheConfig(), new DevelocityConfig(), new WrapperValidationConfig())

    /** Runs the post-action step, with the saved state in STATE_ variables as the runner provides it. */
    async function runPostStep(): Promise<boolean> {
        const saved = fs.readFileSync(process.env['GITHUB_STATE']!, 'utf8')
        for (const [, name, , value] of saved.matchAll(/^(.+?)<<(.+?)\r?\n([\s\S]*?)\r?\n\2\r?$/gm)) {
            process.env[`STATE_${name}`] = value
        }
        return complete(new CacheConfig(), new DevelocityConfig(), new SummaryConfig())
    }

    it.each([
        [true, 'enhanced'],
        [false, 'basic']
    ])('is the same for restore and save when entitlement changes from %s', async (initiallyEntitled, provider) => {
        entitled = initiallyEntitled
        expect(await runMainStep()).toBe(true)

        entitled = !initiallyEntitled
        expect(await runPostStep()).toBe(true)

        expect(cacheOperations).toEqual([`restore: ${provider}`, `save: ${provider}`])
    })

    it('is resolved by the post-action step when the main step failed to resolve it', async () => {
        process.env['INPUT_CACHE-PROVIDER'] = 'invalid'
        await expect(runMainStep()).rejects.toThrow("The value 'invalid' is not valid for 'cache-provider'")
        await expect(runPostStep()).rejects.toThrow("The value 'invalid' is not valid for 'cache-provider'")
        expect(cacheOperations).toEqual([])
    })
})
