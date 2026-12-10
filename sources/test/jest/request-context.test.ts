import * as zlib from 'zlib'
import nock from 'nock'
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, test} from '@jest/globals'

import {ACTIONS_VERSION, createHttpClient, getCompressed, userAgent} from '../../src/request-context'

const ENV_VARS = ['GRADLE_ACTION_ID']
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

describe('getCompressed', () => {
    const SERVICES = 'https://services.gradle.org'
    const BODY = JSON.stringify([{version: '9.9.3', wrapperChecksum: 'a'.repeat(64)}])

    beforeAll(() => {
        if (!nock.isActive()) nock.activate()
        nock.disableNetConnect()
    })

    afterEach(() => {
        nock.cleanAll()
    })

    afterAll(() => {
        nock.enableNetConnect()
        nock.restore()
    })

    test('asks for gzip and decompresses a gzip response', async () => {
        const scope = nock(SERVICES, {reqheaders: {'accept-encoding': 'gzip'}})
            .get('/versions/all')
            .reply(200, zlib.gzipSync(BODY), {'Content-Encoding': 'gzip'})

        const response = await getCompressed(createHttpClient('wrapper-validation'), `${SERVICES}/versions/all`)

        expect(response).toEqual({statusCode: 200, body: BODY})
        expect(scope.isDone()).toBe(true)
    })

    test('reads a response the server did not compress', async () => {
        nock(SERVICES).get('/versions/all').reply(200, BODY)

        const response = await getCompressed(createHttpClient('wrapper-validation'), `${SERVICES}/versions/all`)

        expect(response).toEqual({statusCode: 200, body: BODY})
    })

    test('fails on a corrupt gzip response', async () => {
        nock(SERVICES).get('/versions/all').reply(200, 'not gzip', {'Content-Encoding': 'gzip'})

        await expect(
            getCompressed(createHttpClient('wrapper-validation'), `${SERVICES}/versions/all`)
        ).rejects.toThrow()
    })
})
