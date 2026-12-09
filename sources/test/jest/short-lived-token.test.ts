import nock from "nock";
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, jest} from '@jest/globals'

import {DevelocityConfig} from "../../src/configuration";
import {DevelocityAccessCredentials, getToken, resolveTokenForServer, setupToken} from "../../src/develocity/short-lived-token";

// Every request must be answered by nock: a request that reaches the network is a test bug.
beforeAll(() => {
    nock.disableNetConnect()
})

afterAll(() => {
    nock.cleanAll()
    nock.enableNetConnect()
})

describe('access key format warnings', () => {
    // `core.warning` is an ESM export and cannot be spied on, so capture the workflow command it
    // writes to stdout instead.
    let stdout: jest.SpiedFunction<typeof process.stdout.write>

    const warnings = (): string[] =>
        stdout.mock.calls
            .map(call => String(call[0]))
            .filter(line => line.startsWith('::warning::'))
            .map(line => line.substring('::warning::'.length).trim())

    beforeEach(() => {
        stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true)
    })

    afterEach(() => {
        stdout.mockRestore()
    })

    it.each([
        ['no separator', 'host1', "no '=' separator in the value"],
        ['a trailing separator', 'host1=key1;', "no '=' separator in entry 2 of 2"],
        ['a leading separator', ';host1=key1', "no '=' separator in entry 1 of 2"],
        ['an empty hostname', '=key1', 'empty server name in the value'],
        ['an empty key', 'host1=', 'empty key in the value'],
        ['whitespace in the hostname', 'ho st1=key1', 'whitespace in the server name in the value'],
        ['whitespace in the key', 'host1=ke y1', 'whitespace in the key in the value'],
        ['whitespace around a separator', 'host1=key1; host2=key2', 'whitespace in the server name in entry 2 of 2'],
    ])('warns about %s', (_description, rawKey, expectedReason) => {
        expect(DevelocityAccessCredentials.parse(rawKey)).toBeNull()

        expect(warnings()).toEqual([
            `Ignoring badly formed Develocity access key: ${expectedReason}. The expected format is 'server=key[;server=key]*'.`
        ])
    })

    it('never includes any part of the access key value in the warning', () => {
        expect(DevelocityAccessCredentials.parse('my-host=my sec ret')).toBeNull()

        const message = warnings()[0]
        expect(message).not.toContain('my-host')
        expect(message).not.toContain('sec')
    })

    it('does not warn for a valid access key', () => {
        expect(DevelocityAccessCredentials.parse('host1=key1;host2=key2')).not.toBeNull()

        expect(warnings()).toEqual([])
    })

    it('does not warn for an empty access key', () => {
        expect(DevelocityAccessCredentials.parse('  ')).toBeNull()

        expect(warnings()).toEqual([])
    })
})

describe('short lived tokens', () => {
    it('parse valid access key should return an object', async () => {
        let develocityAccessCredentials = DevelocityAccessCredentials.parse('some-host.local=key1;host2=key2');

        expect(develocityAccessCredentials).toStrictEqual(DevelocityAccessCredentials.of([
            {hostname: 'some-host.local', key: 'key1'},
            {hostname: 'host2', key: 'key2'}])
        )
    })

    it('parse wrong access key should return null', async () => {
        let develocityAccessCredentials = DevelocityAccessCredentials.parse('random;foo');

        expect(develocityAccessCredentials).toBeNull()
    })

    it('parse access key with an OIDC token value should return an object', async () => {
        const oidcToken = 'eyJhbGciOiJSUzI1NiJ9.eyJzdWIiOiJyZXBvOmZvby9iYXI_-x=.c2lnbmF0dXJl=='
        let develocityAccessCredentials = DevelocityAccessCredentials.parse(`some-host.local=${oidcToken}`);

        expect(develocityAccessCredentials).toStrictEqual(DevelocityAccessCredentials.of([
            {hostname: 'some-host.local', key: oidcToken}])
        )
    })

    it('parse access key splits each entry on the first separator only', async () => {
        let develocityAccessCredentials = DevelocityAccessCredentials.parse('host1=a=b==;host2=c=d');

        expect(develocityAccessCredentials).toStrictEqual(DevelocityAccessCredentials.of([
            {hostname: 'host1', key: 'a=b=='},
            {hostname: 'host2', key: 'c=d'}])
        )
    })

    it('parse access key tolerates surrounding whitespace', async () => {
        let develocityAccessCredentials = DevelocityAccessCredentials.parse(' host1=key1\n');

        expect(develocityAccessCredentials).toStrictEqual(DevelocityAccessCredentials.of([
            {hostname: 'host1', key: 'key1'}])
        )
    })

    it.each([
        ['no separator', 'host1'],
        ['a trailing separator', 'host1=key1;'],
        ['a leading separator', ';host1=key1'],
        ['an empty hostname', '=key1'],
        ['an empty key', 'host1='],
        ['whitespace in the hostname', 'ho st1=key1'],
        ['whitespace in the key', 'host1=ke y1'],
        ['whitespace around a separator', 'host1=key1; host2=key2'],
        ['one invalid entry', 'host1=key1;random'],
    ])('parse access key with %s should return null', async (_description, rawKey) => {
        expect(DevelocityAccessCredentials.parse(rawKey)).toBeNull()
    })

    it('access key with an OIDC token value as raw string', async () => {
        const rawKey = 'host1=eyJhbGciOiJSUzI1NiJ9.payload.signature==;host2=key2'
        let develocityAccessCredentials = DevelocityAccessCredentials.parse(rawKey);

        expect(develocityAccessCredentials?.raw()).toBe(rawKey)
    })

    it('parse empty access key should return null', async () => {
        let develocityAccessCredentials = DevelocityAccessCredentials.parse('');

        expect(develocityAccessCredentials).toBeNull()
    })

    it('access key as raw string', async () => {
        let develocityAccessCredentials = DevelocityAccessCredentials.parse('host1=key1;host2=key2');

        expect(develocityAccessCredentials?.raw()).toBe('host1=key1;host2=key2')
    })

    it('get short lived token returns null when access key is empty', async () => {
        expect.assertions(1)
        await expect(getToken('', false, ''))
            .resolves
            .toBeNull()
    })

    it('get short lived token succeeds when single key is set', async () => {
        nock('https://dev')
            .post('/api/auth/token')
            .reply(200, 'token')
        expect.assertions(1)
        await expect(getToken('dev=key1', false, ''))
            .resolves
            .toEqual({"keys": [{"hostname": "dev", "key": "token"}]})
    })

    it('get short lived token succeeds when multiple keys are set', async () => {
        nock('https://dev')
            .post('/api/auth/token')
            .reply(200, 'token1')
        nock('https://prod')
            .post('/api/auth/token')
            .reply(200, 'token2')
        expect.assertions(1)
        await expect(getToken('dev=key1;prod=key2', false, ''))
            .resolves
            .toEqual({"keys": [{"hostname": "dev", "key": "token1"}, {"hostname": "prod", "key": "token2"}]})
    })

    it('get short lived token succeeds when multiple keys are set and one is failing', async () => {
        nock('https://dev')
            .post('/api/auth/token')
            .reply(200, 'token1')
        nock('https://bogus')
            .post('/api/auth/token')
            .times(3)
            .reply(500, 'Internal Error')
        nock('https://prod')
            .post('/api/auth/token')
            .reply(200, 'token2')
        expect.assertions(1)
        await expect(getToken('dev=key1;bogus=key0;prod=key2', false, ''))
            .resolves
            .toEqual({"keys": [{"hostname": "dev", "key": "token1"}, {"hostname": "prod", "key": "token2"}]})
    })

    it('get short lived token is null when multiple keys are set and all are failing', async () => {
        nock('https://dev')
            .post('/api/auth/token')
            .times(3)
            .reply(500, 'Internal Error')
        nock('https://bogus')
            .post('/api/auth/token')
            .times(3)
            .reply(500, 'Internal Error')
        expect.assertions(1)
        await expect(getToken('dev=key1;bogus=key0', false, ''))
            .resolves
            .toBeNull()
    })

    it('get short lived token with custom expiry', async () => {
        nock('https://dev')
            .post('/api/auth/token?expiresInHours=4')
            .reply(200, 'token')
        expect.assertions(1)
        await expect(getToken('dev=key1', false, '4'))
            .resolves
            .toEqual({"keys": [{"hostname": "dev", "key": "token"}]})
    })
})

describe('short lived tokens with retry', () => {
    const fastRetry = {retryInterval: 1}

    afterEach(() => {
        nock.cleanAll()
    })

    it('get short lived token fails when cannot connect', async () => {
        const scope = nock('https://localhost')
            .post('/api/auth/token')
            .times(3)
            .replyWithError('connect ECONNREFUSED')
        await expect(getToken('localhost=key0', false, '', fastRetry))
            .resolves
            .toBeNull()
        expect(scope.isDone()).toBe(true)
    })

    it('get short lived token is null when request fails', async () => {
        const scope = nock('https://dev')
            .post('/api/auth/token')
            .times(3)
            .reply(500, 'Internal error')
        await expect(getToken('dev=xyz', false, '', fastRetry))
            .resolves
            .toBeNull()
        expect(scope.isDone()).toBe(true)
    })
})

describe('resolveTokenForServer', () => {
    const credentials = (...pairs: [string, string][]): DevelocityAccessCredentials =>
        DevelocityAccessCredentials.of(pairs.map(([hostname, key]) => ({hostname, key})))

    it('returns the token matching the server host from a full URL', () => {
        const tokens = credentials(['ge.example.com', 'key1'], ['other', 'key2'])
        expect(resolveTokenForServer(tokens, 'https://ge.example.com')).toBe('key1')
    })

    it('matches on hostname, ignoring scheme, port and path', () => {
        const tokens = credentials(['ge.example.com', 'key1'])
        expect(resolveTokenForServer(tokens, 'https://ge.example.com:8443/path')).toBe('key1')
    })

    it('tolerates a bare hostname with no scheme', () => {
        const tokens = credentials(['ge.example.com', 'key1'])
        expect(resolveTokenForServer(tokens, 'ge.example.com')).toBe('key1')
    })

    it('selects the matching token when multiple are present', () => {
        const tokens = credentials(['dev', 'key1'], ['ge.example.com', 'key2'])
        expect(resolveTokenForServer(tokens, 'https://ge.example.com')).toBe('key2')
    })

    it('returns undefined when no token matches the server host', () => {
        const tokens = credentials(['ge.example.com', 'key1'])
        expect(resolveTokenForServer(tokens, 'https://other.example.com')).toBeUndefined()
    })

    it('returns undefined for an empty server URL', () => {
        const tokens = credentials(['ge.example.com', 'key1'])
        expect(resolveTokenForServer(tokens, '')).toBeUndefined()
    })

    it('returns undefined when there are no tokens', () => {
        expect(resolveTokenForServer(credentials(), 'https://ge.example.com')).toBeUndefined()
    })
})

describe('setupToken', () => {
    const OIDC_REQUEST_URL = 'https://oidc.test/token?api-version=2.0'
    const OIDC_REQUEST_TOKEN = 'oidc-request-token'
    const OIDC_TOKEN = 'eyJhbGciOiJSUzI1NiJ9.eyJhdWQiOiJodHRwczovL2RldiJ9.c2lnbmF0dXJl'
    const ENV_VARS = [
        'INPUT_DEVELOCITY-ACCESS-KEY',
        'INPUT_DEVELOCITY-URL',
        'INPUT_DEVELOCITY-TOKEN-EXPIRY',
        'INPUT_DEVELOCITY-ALLOW-UNTRUSTED-SERVER',
        'DEVELOCITY_ACCESS_KEY',
        'GRADLE_ENTERPRISE_ACCESS_KEY',
        'ACTIONS_ID_TOKEN_REQUEST_URL',
        'ACTIONS_ID_TOKEN_REQUEST_TOKEN',
        'GITHUB_ENV'
    ]
    const options = {retryInterval: 1}
    let savedEnv: Record<string, string | undefined>
    let stdout: jest.SpiedFunction<typeof process.stdout.write>

    const output = (): string[] =>
        stdout.mock.calls
            .map(call => String(call[0]).trim())
            .filter(line => !line.startsWith('::debug::') && !line.startsWith('::add-mask::'))
    const warnings = (): string[] =>
        output()
            .filter(line => line.startsWith('::warning::'))
            .map(line => line.substring('::warning::'.length))
    const sourceLines = (): string[] => output().filter(line => line.startsWith('Authenticating to Develocity'))

    const grantIdTokenWrite = (): void => {
        process.env['ACTIONS_ID_TOKEN_REQUEST_URL'] = OIDC_REQUEST_URL
        process.env['ACTIONS_ID_TOKEN_REQUEST_TOKEN'] = OIDC_REQUEST_TOKEN
    }

    /** Expect a request for an OIDC token with the given audience, and answer it. */
    const oidcEndpoint = (audience: string): nock.Interceptor =>
        nock('https://oidc.test')
            .get('/token')
            .query({'api-version': '2.0', audience})
            .matchHeader('authorization', `Bearer ${OIDC_REQUEST_TOKEN}`)

    const expectNothingExported = (): void => {
        expect(process.env['DEVELOCITY_ACCESS_KEY']).toBeUndefined()
        expect(process.env['GRADLE_ENTERPRISE_ACCESS_KEY']).toBeUndefined()
    }

    beforeEach(() => {
        savedEnv = Object.fromEntries(ENV_VARS.map(name => [name, process.env[name]]))
        ENV_VARS.forEach(name => delete process.env[name])
        stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true)
    })

    afterEach(() => {
        stdout.mockRestore()
        nock.cleanAll()
        for (const [name, value] of Object.entries(savedEnv)) {
            if (value === undefined) {
                delete process.env[name]
            } else {
                process.env[name] = value
            }
        }
    })

    describe('with an access key', () => {
        it.each([
            ['the input', 'INPUT_DEVELOCITY-ACCESS-KEY', "the 'develocity-access-key' input"],
            ['DEVELOCITY_ACCESS_KEY', 'DEVELOCITY_ACCESS_KEY', 'the DEVELOCITY_ACCESS_KEY environment variable'],
            [
                'GRADLE_ENTERPRISE_ACCESS_KEY',
                'GRADLE_ENTERPRISE_ACCESS_KEY',
                'the GRADLE_ENTERPRISE_ACCESS_KEY environment variable'
            ]
        ])('names %s as the source, never the value, and does not mint an OIDC token', async (_description, envVar, expectedSource) => {
            process.env[envVar] = 'dev=secret-access-key'
            process.env['INPUT_DEVELOCITY-URL'] = 'https://dev'
            grantIdTokenWrite()
            const oidc = oidcEndpoint('https://dev').reply(200, {value: OIDC_TOKEN})
            nock('https://dev')
                .post('/api/auth/token')
                .matchHeader('authorization', 'Bearer secret-access-key')
                .reply(200, 'short-lived-token')

            await expect(setupToken(new DevelocityConfig(), options)).resolves.toBe('short-lived-token')

            expect(oidc.isDone()).toBe(false)
            expect(sourceLines()).toEqual([`Authenticating to Develocity with the access key from ${expectedSource}`])
            expect(output().join('\n')).not.toContain('secret-access-key')
            expect(process.env['DEVELOCITY_ACCESS_KEY']).toBe('dev=short-lived-token')
            expect(process.env['GRADLE_ENTERPRISE_ACCESS_KEY']).toBe('dev=short-lived-token')
        })
    })

    describe('without an access key', () => {
        it('does nothing when develocity-url is not set', async () => {
            grantIdTokenWrite()
            const oidc = oidcEndpoint('').reply(200, {value: OIDC_TOKEN})

            await expect(setupToken(new DevelocityConfig(), options)).resolves.toBeUndefined()

            expect(oidc.isDone()).toBe(false)
            expect(output()).toEqual([])
            expectNothingExported()
        })

        it.each([
            ['neither OIDC variable is set', []],
            ['only ACTIONS_ID_TOKEN_REQUEST_URL is set', ['ACTIONS_ID_TOKEN_REQUEST_URL']],
            ['only ACTIONS_ID_TOKEN_REQUEST_TOKEN is set', ['ACTIONS_ID_TOKEN_REQUEST_TOKEN']]
        ])('logs an info line, without a warning, when %s', async (_description, present: string[]) => {
            process.env['INPUT_DEVELOCITY-URL'] = 'https://dev'
            grantIdTokenWrite()
            for (const name of ['ACTIONS_ID_TOKEN_REQUEST_URL', 'ACTIONS_ID_TOKEN_REQUEST_TOKEN']) {
                if (!present.includes(name)) delete process.env[name]
            }

            await expect(setupToken(new DevelocityConfig(), options)).resolves.toBeUndefined()

            expect(output()).toEqual([
                "No Develocity access key, and no 'id-token: write' permission to mint an OIDC token: not authenticating to Develocity."
            ])
            expect(warnings()).toEqual([])
            expectNothingExported()
        })

        it('exchanges an OIDC token minted for develocity-url', async () => {
            process.env['INPUT_DEVELOCITY-URL'] = 'https://develocity.example.com'
            grantIdTokenWrite()
            const oidc = oidcEndpoint('https://develocity.example.com').reply(200, {value: OIDC_TOKEN})
            const exchange = nock('https://develocity.example.com')
                .post('/api/auth/token')
                .matchHeader('authorization', `Bearer ${OIDC_TOKEN}`)
                .reply(200, 'short-lived-token')

            await expect(setupToken(new DevelocityConfig(), options)).resolves.toBe('short-lived-token')

            expect(oidc.isDone()).toBe(true)
            expect(exchange.isDone()).toBe(true)
            expect(process.env['DEVELOCITY_ACCESS_KEY']).toBe('develocity.example.com=short-lived-token')
            expect(process.env['GRADLE_ENTERPRISE_ACCESS_KEY']).toBe('develocity.example.com=short-lived-token')
            expect(sourceLines()).toEqual([
                "Authenticating to Develocity with a GitHub Actions OIDC token (audience 'https://develocity.example.com')"
            ])
            expect(warnings()).toEqual([])
        })

        it('requests the configured token expiry', async () => {
            process.env['INPUT_DEVELOCITY-URL'] = 'https://dev'
            process.env['INPUT_DEVELOCITY-TOKEN-EXPIRY'] = '4'
            grantIdTokenWrite()
            oidcEndpoint('https://dev').reply(200, {value: OIDC_TOKEN})
            const exchange = nock('https://dev')
                .post('/api/auth/token')
                .query({expiresInHours: '4'})
                .reply(200, 'short-lived-token')

            await expect(setupToken(new DevelocityConfig(), options)).resolves.toBe('short-lived-token')

            expect(exchange.isDone()).toBe(true)
        })

        it.each([
            ['a port and a path', 'https://dev.example.com:8443/develocity'],
            ['a trailing slash', 'https://dev.example.com/']
        ])('uses a develocity-url with %s verbatim as the audience, and its bare hostname for the credential', async (_description, develocityUrl) => {
            process.env['INPUT_DEVELOCITY-URL'] = develocityUrl
            grantIdTokenWrite()
            const oidc = oidcEndpoint(develocityUrl).reply(200, {value: OIDC_TOKEN})
            // The exchange goes to https://<hostname>, as it does for an access key
            nock('https://dev.example.com').post('/api/auth/token').reply(200, 'short-lived-token')

            await expect(setupToken(new DevelocityConfig(), options)).resolves.toBe('short-lived-token')

            expect(oidc.isDone()).toBe(true)
            expect(process.env['DEVELOCITY_ACCESS_KEY']).toBe('dev.example.com=short-lived-token')
        })

        it('warns and continues when the OIDC token request fails', async () => {
            process.env['INPUT_DEVELOCITY-URL'] = 'https://dev'
            grantIdTokenWrite()
            oidcEndpoint('https://dev').reply(500, {message: 'Internal error'})

            await expect(setupToken(new DevelocityConfig(), options)).resolves.toBeUndefined()

            expect(warnings()).toHaveLength(1)
            expect(warnings()[0]).toMatch(
                /^Could not authenticate to Develocity with a GitHub Actions OIDC token \(audience 'https:\/\/dev'\): .*500.* Continuing without Develocity authentication\.$/
            )
            expect(warnings()[0]).not.toContain('workload identity')
            expect(sourceLines()).toEqual([])
            expectNothingExported()
        })

        it('warns and continues when the OIDC token request times out', async () => {
            process.env['INPUT_DEVELOCITY-URL'] = 'https://dev'
            grantIdTokenWrite()
            oidcEndpoint('https://dev').delay(500).reply(200, {value: OIDC_TOKEN})

            await expect(setupToken(new DevelocityConfig(), {...options, oidcTimeoutMs: 10})).resolves.toBeUndefined()

            expect(warnings()).toEqual([
                "Could not authenticate to Develocity with a GitHub Actions OIDC token (audience 'https://dev'): Timed out after 10ms requesting a GitHub Actions OIDC token. Continuing without Develocity authentication."
            ])
            expectNothingExported()
        })

        it('warns and continues, without minting, when develocity-url cannot be parsed', async () => {
            process.env['INPUT_DEVELOCITY-URL'] = 'not a url'
            grantIdTokenWrite()
            const oidc = oidcEndpoint('not a url').reply(200, {value: OIDC_TOKEN})

            await expect(setupToken(new DevelocityConfig(), options)).resolves.toBeUndefined()

            expect(oidc.isDone()).toBe(false)
            expect(warnings()).toHaveLength(1)
            expect(warnings()[0]).toMatch(/^Could not authenticate to Develocity with a GitHub Actions OIDC token \(audience 'not a url'\): /)
            expectNothingExported()
        })

        it('warns with the remedy, and never exports the OIDC token, when the exchange is rejected', async () => {
            process.env['INPUT_DEVELOCITY-URL'] = 'https://develocity.example.com'
            grantIdTokenWrite()
            oidcEndpoint('https://develocity.example.com').reply(200, {value: OIDC_TOKEN})
            const exchange = nock('https://develocity.example.com').post('/api/auth/token').times(3).reply(401)

            await expect(setupToken(new DevelocityConfig(), options)).resolves.toBeUndefined()

            expect(exchange.isDone()).toBe(true)
            expect(warnings()).toEqual([
                "Could not authenticate to Develocity with a GitHub Actions OIDC token (audience 'https://develocity.example.com'): " +
                    'Develocity short lived token request failed https://develocity.example.com with status code 401. ' +
                    "The server needs a workload identity entry whose Audience is exactly 'https://develocity.example.com' " +
                    'and whose claim requirements match this repository. Continuing without Develocity authentication.'
            ])
            expect(sourceLines()).toEqual([])
            expectNothingExported()
        })

        it('warns with the remedy when the exchange cannot connect', async () => {
            process.env['INPUT_DEVELOCITY-URL'] = 'https://dev'
            grantIdTokenWrite()
            oidcEndpoint('https://dev').reply(200, {value: OIDC_TOKEN})
            nock('https://dev').post('/api/auth/token').times(3).replyWithError('connect ECONNREFUSED')

            await expect(setupToken(new DevelocityConfig(), options)).resolves.toBeUndefined()

            expect(warnings()).toHaveLength(1)
            expect(warnings()[0]).toContain('connect ECONNREFUSED')
            expectNothingExported()
        })
    })
})
