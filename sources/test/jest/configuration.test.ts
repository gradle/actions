import {afterEach, beforeEach, describe, expect, it} from '@jest/globals'

import * as inputParams from '../../src/configuration'

describe('input params', () => {
    describe('parses numeric input', () => {
        it('uses default value', () => {
            const val = inputParams.parseNumericInput('param-name', '', 88)
            expect(val).toBe(88)
        })
        it('parses numeric input', () => {
            const val = inputParams.parseNumericInput('param-name', '34', 88)
            expect(val).toBe(34)
        })
        it('fails on non-numeric input', () => {
            const t = () => {
                inputParams.parseNumericInput('param-name', 'xyz', 88)
            };

            expect(t).toThrow(TypeError)
            expect(t).toThrow("The value 'xyz' is not a valid numeric value for 'param-name'.")
        })
    })
})

describe('DevelocityConfig access key', () => {
    const ENV_VARS = ['INPUT_DEVELOCITY-ACCESS-KEY', 'DEVELOCITY_ACCESS_KEY', 'GRADLE_ENTERPRISE_ACCESS_KEY']
    let savedEnv: Record<string, string | undefined>

    beforeEach(() => {
        savedEnv = Object.fromEntries(ENV_VARS.map(name => [name, process.env[name]]))
        ENV_VARS.forEach(name => delete process.env[name])
    })

    afterEach(() => {
        for (const [name, value] of Object.entries(savedEnv)) {
            if (value === undefined) {
                delete process.env[name]
            } else {
                process.env[name] = value
            }
        }
    })

    const config = new inputParams.DevelocityConfig()
    const {Input, DevelocityEnvVar, GradleEnterpriseEnvVar} = inputParams.DevelocityAccessKeySource

    it('is undefined when no access key is configured', () => {
        expect(config.getDevelocityAccessKeyWithSource()).toBeUndefined()
        expect(config.getDevelocityAccessKey()).toBe('')
    })

    it('prefers the input over both env vars', () => {
        process.env['INPUT_DEVELOCITY-ACCESS-KEY'] = 'host=from-input'
        process.env['DEVELOCITY_ACCESS_KEY'] = 'host=from-dv-env'
        process.env['GRADLE_ENTERPRISE_ACCESS_KEY'] = 'host=from-ge-env'

        expect(config.getDevelocityAccessKeyWithSource()).toEqual({source: Input, value: 'host=from-input'})
        expect(config.getDevelocityAccessKey()).toBe('host=from-input')
    })

    it('prefers DEVELOCITY_ACCESS_KEY over GRADLE_ENTERPRISE_ACCESS_KEY', () => {
        process.env['DEVELOCITY_ACCESS_KEY'] = 'host=from-dv-env'
        process.env['GRADLE_ENTERPRISE_ACCESS_KEY'] = 'host=from-ge-env'

        expect(config.getDevelocityAccessKeyWithSource()).toEqual({
            source: DevelocityEnvVar,
            value: 'host=from-dv-env'
        })
    })

    it('falls back to GRADLE_ENTERPRISE_ACCESS_KEY', () => {
        process.env['GRADLE_ENTERPRISE_ACCESS_KEY'] = 'host=from-ge-env'

        expect(config.getDevelocityAccessKeyWithSource()).toEqual({
            source: GradleEnterpriseEnvVar,
            value: 'host=from-ge-env'
        })
    })

    it('skips a blank value and uses the next source', () => {
        process.env['INPUT_DEVELOCITY-ACCESS-KEY'] = ''
        process.env['DEVELOCITY_ACCESS_KEY'] = '  \n'
        process.env['GRADLE_ENTERPRISE_ACCESS_KEY'] = 'host=from-ge-env'

        expect(config.getDevelocityAccessKeyWithSource()).toEqual({
            source: GradleEnterpriseEnvVar,
            value: 'host=from-ge-env'
        })
    })
})
