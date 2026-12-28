import * as fs from 'fs'
import * as os from 'os'
import * as path from 'path'
import {afterAll, beforeEach, describe, expect, it, jest} from '@jest/globals'

import {BuildResult} from '../../src/build-results'
import {CacheReport} from '../../src/cache-service'
import {SummaryConfig} from '../../src/configuration'
import {InjectionSummary} from '../../src/develocity/injection-summary'

const createComment = jest.fn<(params: {body: string}) => Promise<void>>()
jest.unstable_mockModule('@actions/github', () => ({
    context: {
        workflow: 'CI',
        job: 'build',
        runId: 1,
        serverUrl: 'https://github.com',
        repo: {owner: 'owner', repo: 'repo'},
        payload: {pull_request: {number: 1}}
    },
    getOctokit: () => ({
        rest: {issues: {createComment}},
        graphql: async () => ({repository: {}})
    })
}))

let errors: string[] = []
jest.unstable_mockModule('../../src/deprecation-collector', () => ({
    getDeprecations: () => [],
    getErrors: () => errors
}))

const {generateJobSummary} = await import('../../src/job-summary')

const build: BuildResult = {
    rootProjectName: 'root',
    rootProjectDir: '/',
    requestedTasks: 'help',
    gradleVersion: '999.0',
    gradleHomeDir: '/opt/gradle',
    buildFailed: false,
    configCacheHit: false,
    buildScanUri: '',
    buildScanFailed: true
}
const cacheReport: CacheReport = {status: 'disabled', entries: []}
const injection: InjectionSummary = {
    enabled: true,
    url: 'https://develocity.example.com',
    enforceUrl: false,
    pluginVersion: '4.6.2'
}
const INJECTION_LINE = 'Develocity injection enabled: `https://develocity.example.com`, plugin `4.6.2`'

describe('generateJobSummary', () => {
    const originalEnv = process.env
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'job-summary-'))
    const summaryFile = path.join(dir, 'summary.md')

    beforeEach(() => {
        errors = []
        fs.writeFileSync(summaryFile, '')
        process.env = {
            ...originalEnv,
            GITHUB_STEP_SUMMARY: summaryFile,
            'INPUT_ADD-JOB-SUMMARY': 'always',
            'INPUT_ADD-JOB-SUMMARY-AS-PR-COMMENT': 'always',
            'INPUT_GITHUB-TOKEN': 'token',
            'INPUT_WORKFLOW-JOB-CONTEXT': 'null'
        }
    })

    afterAll(() => {
        process.env = originalEnv
        fs.rmSync(dir, {recursive: true})
    })

    async function generate(injectionSummary?: InjectionSummary): Promise<string> {
        await generateJobSummary([build], cacheReport, undefined, injectionSummary, new SummaryConfig())
        return fs.readFileSync(summaryFile, 'utf8')
    }

    it('places the injection setup in its own paragraph between the results and the caching report', async () => {
        expect(await generate(injection)).toContain(`</table>\n\n${INJECTION_LINE}\n\n<h4>Gradle State Caching`)
    })
    it('adds nothing when Develocity is not configured', async () => {
        const summary = await generate({enabled: false, enforceUrl: false})
        expect(summary).toContain('</table>\n<h4>Gradle State Caching')
        expect(summary).not.toContain('Develocity injection')
    })
    it('omits the injection setup from the pull request comment', async () => {
        await generate(injection)
        expect(createComment).toHaveBeenCalledTimes(1)
        const {body} = createComment.mock.calls[0][0]
        expect(body).toContain('</table>')
        expect(body).not.toContain('Develocity injection')
    })
    it('omits the injection setup when reporting errors', async () => {
        errors = ['Something was removed']
        const summary = await generate(injection)
        expect(summary).toContain('Something was removed')
        expect(summary).not.toContain('Develocity injection')
    })
})
