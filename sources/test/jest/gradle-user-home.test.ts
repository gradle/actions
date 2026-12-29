import * as path from 'path'
import * as fs from 'fs'
import {beforeEach, describe, expect, it} from '@jest/globals'

import {configureInfoLogLevel, restoreDebugGradleProperties} from '../../src/gradle-user-home'

const testTmp = 'test/jest/tmp'
const debugStateKey = 'STATE_GRADLE_DEBUG_PROPERTIES'
fs.rmSync(testTmp, {recursive: true, force: true})

beforeEach(() => {
    delete process.env[debugStateKey]
})

function rememberDebugState(gradleHome: string, existedBefore: boolean): void {
    // The runner exposes saved action state to the post step as STATE_<name>.
    process.env[debugStateKey] = JSON.stringify({
        propertiesFile: path.resolve(gradleHome, 'gradle.properties'),
        existedBefore
    })
}

describe("--info and --stacktrace", () => {
    describe("will be created", () => {
        it("when gradle.properties does not exist", async () => {
            const emptyGradleHome = `${testTmp}/empty-gradle-home`
            fs.mkdirSync(emptyGradleHome, {recursive: true})

            configureInfoLogLevel(emptyGradleHome)

            expect(fs.readFileSync(path.resolve(emptyGradleHome, "gradle.properties"), 'utf-8'))
                .toBe("org.gradle.logging.level=info\norg.gradle.logging.stacktrace=all\n")
        })
    })
    describe("will be added", () => {
        it("and gradle.properties does exists", async () => {
            const existingGradleHome = `${testTmp}/existing-gradle-home`
            fs.mkdirSync(existingGradleHome, {recursive: true})
            fs.writeFileSync(path.resolve(existingGradleHome, "gradle.properties"), "org.gradle.logging.level=debug\n")

            configureInfoLogLevel(existingGradleHome)

            expect(fs.readFileSync(path.resolve(existingGradleHome, "gradle.properties"), 'utf-8'))
                .toBe("org.gradle.logging.level=info\norg.gradle.logging.stacktrace=all\n\norg.gradle.logging.level=debug\n")
        })
    })
})

describe("debug gradle.properties cleanup", () => {
    it("removes a gradle.properties file that debug setup created", () => {
        const gradleHome = `${testTmp}/cleanup-created`
        fs.mkdirSync(gradleHome, {recursive: true})

        configureInfoLogLevel(gradleHome)
        rememberDebugState(gradleHome, false)
        restoreDebugGradleProperties()

        expect(fs.existsSync(path.resolve(gradleHome, "gradle.properties"))).toBe(false)
    })

    it("restores the original content of an existing gradle.properties file", () => {
        const gradleHome = `${testTmp}/cleanup-existing`
        fs.mkdirSync(gradleHome, {recursive: true})
        const propertiesFile = path.resolve(gradleHome, "gradle.properties")
        const original = "org.gradle.logging.level=debug\ncustom.setting=yes\n"
        fs.writeFileSync(propertiesFile, original)

        configureInfoLogLevel(gradleHome)
        rememberDebugState(gradleHome, true)
        restoreDebugGradleProperties()

        expect(fs.readFileSync(propertiesFile, "utf-8")).toBe(original)
    })

    it("keeps properties that a later build step appended", () => {
        const gradleHome = `${testTmp}/cleanup-appended`
        fs.mkdirSync(gradleHome, {recursive: true})
        const propertiesFile = path.resolve(gradleHome, "gradle.properties")
        fs.writeFileSync(propertiesFile, "original=true\n")

        configureInfoLogLevel(gradleHome)
        rememberDebugState(gradleHome, true)
        fs.appendFileSync(propertiesFile, "build-added=true\n")
        restoreDebugGradleProperties()

        expect(fs.readFileSync(propertiesFile, "utf-8")).toBe("original=true\nbuild-added=true\n")
    })

    it("keeps later changes when debug setup created the file", () => {
        const gradleHome = `${testTmp}/cleanup-created-then-edited`
        fs.mkdirSync(gradleHome, {recursive: true})
        const propertiesFile = path.resolve(gradleHome, "gradle.properties")

        configureInfoLogLevel(gradleHome)
        rememberDebugState(gradleHome, false)
        fs.appendFileSync(propertiesFile, "build-added=true\n")
        restoreDebugGradleProperties()

        expect(fs.readFileSync(propertiesFile, "utf-8")).toBe("build-added=true\n")
    })

    it("leaves a rewritten gradle.properties file unchanged", () => {
        const gradleHome = `${testTmp}/cleanup-rewritten`
        fs.mkdirSync(gradleHome, {recursive: true})
        const propertiesFile = path.resolve(gradleHome, "gradle.properties")

        configureInfoLogLevel(gradleHome)
        rememberDebugState(gradleHome, false)
        fs.writeFileSync(propertiesFile, "replaced-by-build=true\n")
        restoreDebugGradleProperties()

        expect(fs.readFileSync(propertiesFile, "utf-8")).toBe("replaced-by-build=true\n")
    })

    it("does not change gradle.properties when debug setup did not run", () => {
        const gradleHome = `${testTmp}/cleanup-no-debug`
        fs.mkdirSync(gradleHome, {recursive: true})
        const propertiesFile = path.resolve(gradleHome, "gradle.properties")
        fs.writeFileSync(propertiesFile, "keep=true\n")

        restoreDebugGradleProperties()

        expect(fs.readFileSync(propertiesFile, "utf-8")).toBe("keep=true\n")
    })

    it("does not write debug properties twice when setup runs again", () => {
        const gradleHome = `${testTmp}/cleanup-repeated`
        fs.mkdirSync(gradleHome, {recursive: true})
        const propertiesFile = path.resolve(gradleHome, "gradle.properties")
        fs.writeFileSync(propertiesFile, "original=true\n")

        configureInfoLogLevel(gradleHome)
        configureInfoLogLevel(gradleHome)
        rememberDebugState(gradleHome, true)
        restoreDebugGradleProperties()

        expect(fs.readFileSync(propertiesFile, "utf-8")).toBe("original=true\n")
    })

    it("leaves a cache-restored gradle.properties file unchanged when the debug prefix is gone", () => {
        const gradleHome = `${testTmp}/cleanup-restored-home`
        fs.mkdirSync(gradleHome, {recursive: true})
        const propertiesFile = path.resolve(gradleHome, "gradle.properties")

        configureInfoLogLevel(gradleHome)
        rememberDebugState(gradleHome, false)
        fs.writeFileSync(propertiesFile, "restored-from-cache=true\n")
        restoreDebugGradleProperties()

        expect(fs.readFileSync(propertiesFile, "utf-8")).toBe("restored-from-cache=true\n")
    })

    it("does not throw when cleanup cannot update gradle.properties", () => {
        const gradleHome = `${testTmp}/cleanup-error`
        fs.mkdirSync(gradleHome, {recursive: true})
        const propertiesFile = path.resolve(gradleHome, "gradle.properties")

        configureInfoLogLevel(gradleHome)
        rememberDebugState(gradleHome, false)
        fs.rmSync(propertiesFile)
        fs.mkdirSync(propertiesFile)

        expect(() => restoreDebugGradleProperties()).not.toThrow()
        expect(fs.statSync(propertiesFile).isDirectory()).toBe(true)
    })
})
