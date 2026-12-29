import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals'

let entitled = true
jest.unstable_mockModule('../../src/caching-entitlement', () => ({
    isEnhancedCachingEntitled: () => entitled
}))
let cacheAvailable = true
jest.unstable_mockModule('@actions/cache', () => ({
    isFeatureAvailable: () => cacheAvailable
}))

const {CacheConfig, CacheProvider} = await import('../../src/configuration')

describe('getCacheProvider', () => {
    const originalEnv = process.env
    let stdout: jest.SpiedFunction<typeof process.stdout.write>

    beforeEach(() => {
        entitled = true
        cacheAvailable = true
        process.env = {...originalEnv, 'INPUT_CACHE-DISABLED': 'false'}
        delete process.env['INPUT_CACHE-PROVIDER']
        delete process.env['STATE_CACHE_PROVIDER']
        stdout = jest.spyOn(process.stdout, 'write').mockImplementation(() => true)
    })

    afterEach(() => {
        stdout.mockRestore()
        process.env = originalEnv
    })

    function logged(): string[] {
        return stdout.mock.calls.map(call => String(call[0]).trim())
    }

    const INFO = 'Enhanced Caching is not available for this job: using Basic Caching.'
    const WARNING = '::warning::Enhanced Caching is not available for this job: using Basic Caching instead.'

    it.each([
        // input, entitled, expected provider, expected output
        [undefined, true, CacheProvider.Enhanced, []],
        ['', true, CacheProvider.Enhanced, []],
        ['enhanced', true, CacheProvider.Enhanced, []],
        [' Enhanced ', true, CacheProvider.Enhanced, []],
        ['basic', true, CacheProvider.Basic, []],
        ['external', true, CacheProvider.External, []],
        [undefined, false, CacheProvider.Basic, [INFO]],
        ['', false, CacheProvider.Basic, [INFO]],
        ['enhanced', false, CacheProvider.Basic, [WARNING]],
        ['basic', false, CacheProvider.Basic, []],
        ['external', false, CacheProvider.External, []]
    ])('resolves %j (entitled: %s) to %s', (input, isEntitled, expected, output) => {
        entitled = isEntitled
        if (input !== undefined) process.env['INPUT_CACHE-PROVIDER'] = input

        expect(new CacheConfig().getCacheProvider()).toBe(expected)
        expect(logged()).toEqual(output)
    })

    it.each([true, false])('rejects an invalid value (entitled: %s)', isEntitled => {
        entitled = isEntitled
        process.env['INPUT_CACHE-PROVIDER'] = 'other'
        expect(() => new CacheConfig().getCacheProvider()).toThrow(
            "The value 'other' is not valid for 'cache-provider'. Valid values are: [basic, enhanced, external]."
        )
    })

    it('reports the fallback once over several reads', () => {
        entitled = false
        process.env['INPUT_CACHE-PROVIDER'] = 'enhanced'
        const config = new CacheConfig()
        config.getCacheProvider()
        config.getCacheProvider()
        expect(logged()).toEqual([WARNING])
    })

    it.each([undefined, 'enhanced'])('does not report the fallback of %j when caching is disabled', input => {
        entitled = false
        if (input !== undefined) process.env['INPUT_CACHE-PROVIDER'] = input
        process.env['INPUT_CACHE-DISABLED'] = 'true'
        expect(new CacheConfig().getCacheProvider()).toBe(CacheProvider.Basic)

        process.env['INPUT_CACHE-DISABLED'] = 'false'
        cacheAvailable = false
        expect(new CacheConfig().getCacheProvider()).toBe(CacheProvider.Basic)
        expect(logged()).toEqual([])
    })

    describe('with a provider saved by the main step', () => {
        it.each([
            ['basic', 'enhanced', true],
            ['enhanced', 'basic', true],
            ['enhanced', 'enhanced', false],
            ['external', undefined, true]
        ])('uses saved %j rather than input %j (entitled: %s)', (saved, input, isEntitled) => {
            entitled = isEntitled
            process.env['STATE_CACHE_PROVIDER'] = saved
            if (input !== undefined) process.env['INPUT_CACHE-PROVIDER'] = input

            expect(new CacheConfig().getCacheProvider()).toBe(saved)
            expect(logged()).toEqual([])
        })

        it.each(['', 'other'])('resolves the input when the saved value is %j', saved => {
            process.env['STATE_CACHE_PROVIDER'] = saved
            process.env['INPUT_CACHE-PROVIDER'] = 'basic'
            expect(new CacheConfig().getCacheProvider()).toBe(CacheProvider.Basic)
        })
    })
})
