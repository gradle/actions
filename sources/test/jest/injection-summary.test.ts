import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {afterEach, beforeEach, describe, expect, it} from '@jest/globals'

import {
    InjectionSummary,
    loadInjectionSummary,
    renderInjectionSummary,
    saveInjectionSummary
} from '../../src/develocity/injection-summary'

const URL = 'https://develocity.example.com'

function enabled(values: Partial<InjectionSummary> = {}): InjectionSummary {
    return {enabled: true, enforceUrl: false, ...values}
}

describe('renderInjectionSummary', () => {
    it('describes injection with a server and plugin version', () => {
        expect(renderInjectionSummary(enabled({url: URL, pluginVersion: '4.6.2'}))).toBe(
            'Develocity injection enabled: `https://develocity.example.com`, plugin `4.6.2`'
        )
    })
    it('includes the enforced marker and project', () => {
        const summary = enabled({url: URL, enforceUrl: true, projectId: 'my-project', pluginVersion: '4.6.2'})
        expect(renderInjectionSummary(summary)).toBe(
            'Develocity injection enabled: `https://develocity.example.com` (enforced), project `my-project`, plugin `4.6.2`'
        )
    })
    it('reports the plugin as applied by the build when the url is enforced without a version', () => {
        expect(renderInjectionSummary(enabled({url: URL, enforceUrl: true}))).toBe(
            'Develocity injection enabled: `https://develocity.example.com` (enforced), plugin applied by the build'
        )
    })
    it.each([true, false])('reports the default server when there is no url (enforce-url: %s)', enforceUrl => {
        expect(renderInjectionSummary(enabled({enforceUrl, pluginVersion: '4.6.2'}))).toBe(
            'Develocity injection enabled: `https://scans.gradle.com`, plugin `4.6.2`'
        )
    })
    it.each([{}, {url: URL, projectId: 'my-project'}, {enforceUrl: true}])(
        'does not report settings that are ignored without a plugin version: %j',
        values => {
            expect(renderInjectionSummary(enabled(values))).toBe(
                'Develocity injection is enabled without a plugin version: the build must apply the Develocity plugin and configure its server.'
            )
        }
    )
    it('explains how the url is used when injection is not enabled', () => {
        expect(renderInjectionSummary({enabled: false, enforceUrl: false, url: URL})).toBe(
            'Develocity injection is not enabled: `https://develocity.example.com` is used only for authentication, and the build configures its own Build Scan publishing.'
        )
    })
    it('is empty when injection is not enabled and there is no url', () => {
        expect(renderInjectionSummary({enabled: false, enforceUrl: true, pluginVersion: '4.6.2'})).toBe('')
        expect(renderInjectionSummary(undefined)).toBe('')
    })
    it('keeps values inside their code span', () => {
        expect(renderInjectionSummary(enabled({url: URL, projectId: 'a`b\n# c', pluginVersion: '4.6.2'}))).toContain(
            'project `ab# c`,'
        )
    })
})

describe('saving the injection setup', () => {
    const originalEnv = process.env
    let stateFile: string

    beforeEach(() => {
        stateFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'injection-summary-')), 'state')
        fs.writeFileSync(stateFile, '')
        process.env = Object.fromEntries(
            Object.entries(originalEnv).filter(([name]) => !name.includes('DEVELOCITY_INJECTION'))
        )
        process.env['GITHUB_STATE'] = stateFile
    })

    afterEach(() => {
        process.env = originalEnv
        fs.rmSync(path.dirname(stateFile), {recursive: true})
    })

    /** Saves the summary, then loads it as the post-action step does: from a STATE_ variable set by the runner. */
    function saveAndLoad(): InjectionSummary | undefined {
        saveInjectionSummary()
        const [, name, value] = fs.readFileSync(stateFile, 'utf8').match(/^(.*?)<<.*\r?\n(.*)\r?\n/)!
        process.env[`STATE_${name}`] = value
        return loadInjectionSummary()
    }

    it('reads the exported environment variables', () => {
        process.env['DEVELOCITY_INJECTION_ENABLED'] = 'true'
        process.env['DEVELOCITY_INJECTION_URL'] = URL
        process.env['DEVELOCITY_INJECTION_ENFORCE_URL'] = 'true'
        process.env['DEVELOCITY_INJECTION_PROJECT_ID'] = 'my-project'
        process.env['DEVELOCITY_INJECTION_DEVELOCITY_PLUGIN_VERSION'] = '4.6.2'
        expect(saveAndLoad()).toEqual({
            enabled: true,
            url: URL,
            enforceUrl: true,
            projectId: 'my-project',
            pluginVersion: '4.6.2'
        })
    })
    it.each([
        ['TRUE', true],
        ['True', true],
        ['false', false],
        ['yes', false],
        ['', false]
    ])('parses %j as the init script does', (value, expected) => {
        process.env['DEVELOCITY_INJECTION_ENABLED'] = value
        process.env['DEVELOCITY_INJECTION_ENFORCE_URL'] = value
        expect(saveAndLoad()).toEqual({enabled: expected, enforceUrl: expected})
    })
    it('loads nothing when nothing was saved', () => {
        expect(loadInjectionSummary()).toBeUndefined()
    })
})
