import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {afterEach, beforeEach, describe, expect, it} from '@jest/globals'

import {prepareTestKitDependencyCache} from '../../src/testkit-dependency-cache'

const testTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'testkit-dependency-cache-'))
const gradleUserHome = path.resolve(testTmp, 'gradle-user-home')
const targetDir = path.resolve(testTmp, 'target')
const envVar = 'GRADLE_ACTIONS_TESTKIT_DEPENDENCY_CACHE'

describe('TestKit dependency cache', () => {
    const githubEnv = process.env['GITHUB_ENV']

    beforeEach(() => {
        fs.rmSync(testTmp, {recursive: true, force: true})
        delete process.env[envVar]
        delete process.env['GITHUB_ENV']
    })

    afterEach(() => {
        fs.rmSync(testTmp, {recursive: true, force: true})
        delete process.env[envVar]
        if (githubEnv !== undefined) process.env['GITHUB_ENV'] = githubEnv
    })

    it('copies dependencies without lock files or gc.properties', () => {
        const modules = path.resolve(gradleUserHome, 'caches/modules-2')
        fs.mkdirSync(path.resolve(modules, 'metadata-2.107'), {recursive: true})
        for (const file of ['modules-2.lock', 'gc.properties', 'metadata-2.107/module-metadata.bin']) {
            fs.writeFileSync(path.resolve(modules, file), 'content')
        }

        prepareTestKitDependencyCache(gradleUserHome, targetDir)

        expect(fs.readdirSync(path.resolve(targetDir, 'modules-2'))).toEqual(['metadata-2.107'])
        expect(fs.readdirSync(path.resolve(targetDir, 'modules-2/metadata-2.107'))).toEqual(['module-metadata.bin'])
        expect(process.env[envVar]).toBe(targetDir)
    })

    it('does not fail or share a partial cache when the copy fails', () => {
        fs.mkdirSync(path.resolve(gradleUserHome, 'caches/modules-2/files-2.1'), {recursive: true})
        fs.mkdirSync(targetDir)
        fs.writeFileSync(path.resolve(targetDir, 'modules-2'), 'a file where the directory should be')

        prepareTestKitDependencyCache(gradleUserHome, targetDir)

        expect(fs.existsSync(targetDir)).toBe(false)
        expect(process.env[envVar]).toBeUndefined()
    })

    it('does nothing when no dependencies were restored', () => {
        prepareTestKitDependencyCache(gradleUserHome, targetDir)

        expect(fs.existsSync(targetDir)).toBe(false)
        expect(process.env[envVar]).toBeUndefined()
    })
})
