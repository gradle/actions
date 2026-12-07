import {afterEach, beforeEach, describe, expect, it, jest} from '@jest/globals'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const request = jest.fn<(_route: string, _snapshot: unknown) => Promise<{data: {message: string}}>>()
jest.unstable_mockModule('@actions/github', () => ({
    context: {repo: {owner: 'test-owner', repo: 'test-repo'}},
    getOctokit: () => ({request})
}))
const {submitDependencyGraphFile} = await import('../../src/dependency-graph')

function httpError(status: number): Error {
    return Object.assign(new Error('Request failed'), {name: 'HttpError', status})
}

const endpoint = 'POST /repos/{owner}/{repo}/dependency-graph/snapshots'

describe('dependency submission retry', () => {
    let workspace: string
    let snapshot: string
    const saved: Record<string, string | undefined> = {}
    const keys = ['INPUT_GITHUB-TOKEN', 'GITHUB_WORKSPACE'] as const

    beforeEach(() => {
        request.mockReset()
        workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'dependency-snapshot-'))
        snapshot = path.join(workspace, 'snapshot.json')
        fs.writeFileSync(snapshot, JSON.stringify({version: 0}))
        for (const key of keys) {
            saved[key] = process.env[key]
        }
        process.env['INPUT_GITHUB-TOKEN'] = 'local-test-only'
        process.env.GITHUB_WORKSPACE = workspace
    })

    afterEach(() => {
        fs.rmSync(workspace, {recursive: true, force: true})
        for (const key of keys) {
            if (saved[key] === undefined) {
                delete process.env[key]
            } else {
                process.env[key] = saved[key]
            }
        }
    })

    it('retries a temporary server response using the same snapshot', async () => {
        request.mockRejectedValueOnce(httpError(503)).mockResolvedValueOnce({data: {message: 'Created'}})

        await expect(submitDependencyGraphFile(snapshot)).resolves.toBeUndefined()
        expect(request).toHaveBeenCalledTimes(2)
        expect(request).toHaveBeenNthCalledWith(1, endpoint, {version: 0, owner: 'test-owner', repo: 'test-repo'})
        expect(request.mock.calls[1]).toEqual(request.mock.calls[0])
    })

    it('does not retry an authorization failure', async () => {
        request.mockRejectedValue(httpError(403))
        await expect(submitDependencyGraphFile(snapshot)).rejects.toMatchObject({status: 403})
        expect(request).toHaveBeenCalledTimes(1)
    })

    it('stops after two retries when the server remains unavailable', async () => {
        request.mockRejectedValue(httpError(503))
        await expect(submitDependencyGraphFile(snapshot)).rejects.toMatchObject({status: 503})
        expect(request).toHaveBeenCalledTimes(3)
    })
})
