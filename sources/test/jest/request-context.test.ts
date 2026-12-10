import {afterEach, beforeEach, describe, expect, test} from '@jest/globals'

import {ACTIONS_VERSION, CONTEXT_HEADER, contextHeaders, refStyle, serverType, userAgent} from '../../src/request-context'

const ENV_VARS = ['GRADLE_ACTION_ID', 'GITHUB_ACTION_REF', 'RUNNER_ENVIRONMENT', 'GITHUB_SERVER_URL', 'RUNNER_OS', 'RUNNER_ARCH']
const savedEnv: Record<string, string | undefined> = {}

beforeEach(() => {
    for (const key of ENV_VARS) {
        savedEnv[key] = process.env[key]
        delete process.env[key]
    }
})

afterEach(() => {
    for (const key of ENV_VARS) {
        if (savedEnv[key] === undefined) delete process.env[key]
        else process.env[key] = savedEnv[key]
    }
})

describe('userAgent', () => {
    test('names the version, the action and the purpose', () => {
        process.env['GRADLE_ACTION_ID'] = 'gradle/actions/dependency-submission'
        expect(userAgent('gradle-version-lookup')).toBe(
            `gradle/actions/dependency-submission@v${ACTIONS_VERSION} (gradle-version-lookup)`
        )
    })

    test('names an unknown action when no action has started', () => {
        expect(userAgent('develocity-token')).toBe(`gradle/actions@v${ACTIONS_VERSION} (develocity-token)`)
    })

    test('uses the version from package.json', () => {
        expect(ACTIONS_VERSION).toMatch(/^\d+\.\d+\.\d+/)
    })
})

describe('contextHeaders', () => {
    test('describes the environment and the request', () => {
        process.env['GITHUB_ACTION_REF'] = 'v6.4.1'
        process.env['RUNNER_ENVIRONMENT'] = 'self-hosted'
        process.env['GITHUB_SERVER_URL'] = 'https://github.example.com'
        process.env['RUNNER_OS'] = 'macOS'
        process.env['RUNNER_ARCH'] = 'ARM64'
        expect(contextHeaders({requested: 'exact', snapshots: true})).toEqual({
            [CONTEXT_HEADER]: 'ref=exact; runner=self-hosted; server=ghes; os=macos; arch=arm64; requested=exact; snapshots=true'
        })
    })

    test('reports missing values as unknown', () => {
        expect(contextHeaders({gradle: undefined})).toEqual({
            [CONTEXT_HEADER]: 'ref=none; runner=unknown; server=unknown; os=unknown; arch=unknown; gradle=unknown'
        })
    })

    test('keeps values from breaking the header format', () => {
        expect(contextHeaders({gradle: '9.9.3; injected=1 2'})[CONTEXT_HEADER]).toMatch(/; gradle=9\.9\.3__injected_1_2$/)
    })
})

describe('refStyle', () => {
    test.each([
        [undefined, 'none'],
        ['', 'none'],
        ['v6', 'major'],
        ['v6.4', 'minor'],
        ['v6.4.1', 'exact'],
        ['ac638b010cf58a27ee6c972d7336334ccaf61c96', 'sha'],
        ['main', 'other'],
        ['v6.4.1-beta', 'other']
    ])('classifies %s as %s', (ref, expected) => {
        expect(refStyle(ref)).toBe(expected)
    })
})

describe('serverType', () => {
    test.each([
        [undefined, 'unknown'],
        ['not a url', 'unknown'],
        ['https://github.com', 'github.com'],
        ['https://octo.ghe.com', 'ghe.com'],
        ['https://github.example.com', 'ghes']
    ])('classifies %s as %s', (url, expected) => {
        expect(serverType(url)).toBe(expected)
    })
})
