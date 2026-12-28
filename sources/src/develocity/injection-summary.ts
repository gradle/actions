import * as core from '@actions/core'

const INJECTION_SUMMARY_STATE = 'DEVELOCITY_INJECTION_SUMMARY'
// Where the Develocity plugin publishes when no server is configured
const DEFAULT_SERVER_URL = 'https://scans.gradle.com'

/** How the action left Develocity injection configured for the builds that follow it. */
export interface InjectionSummary {
    enabled: boolean
    url?: string
    enforceUrl: boolean
    projectId?: string
    pluginVersion?: string
}

/**
 * Save the injection setup for the post-action step, which reports it in the Job Summary.
 *
 * Reads the environment variables rather than the inputs, so this must run after they are exported. This way
 * it includes the action's own defaults, and any variables that the workflow sets directly.
 */
export function saveInjectionSummary(): void {
    const summary: InjectionSummary = {
        enabled: isTrue(process.env['DEVELOCITY_INJECTION_ENABLED']),
        url: process.env['DEVELOCITY_INJECTION_URL'] || undefined,
        enforceUrl: isTrue(process.env['DEVELOCITY_INJECTION_ENFORCE_URL']),
        projectId: process.env['DEVELOCITY_INJECTION_PROJECT_ID'] || undefined,
        pluginVersion: process.env['DEVELOCITY_INJECTION_DEVELOCITY_PLUGIN_VERSION'] || undefined
    }
    core.saveState(INJECTION_SUMMARY_STATE, JSON.stringify(summary))
}

export function loadInjectionSummary(): InjectionSummary | undefined {
    const saved = core.getState(INJECTION_SUMMARY_STATE)
    return saved ? (JSON.parse(saved) as InjectionSummary) : undefined
}

/**
 * Renders a line of Markdown describing the injection setup, or '' when Develocity is not configured.
 * It describes the setup only: whether each build published a Build Scan is shown in the build results table.
 */
export function renderInjectionSummary(summary?: InjectionSummary): string {
    if (!summary) {
        return ''
    }
    const {enabled, url, projectId, pluginVersion} = summary
    if (!enabled) {
        return url
            ? `Develocity injection is not enabled: ${code(url)} is used only for authentication, and the build configures its own Build Scan publishing.`
            : ''
    }

    const enforced = summary.enforceUrl && url !== undefined
    if (!pluginVersion && !enforced) {
        // The init script ignores the URL and project id in this case, so don't report them
        return 'Develocity injection is enabled without a plugin version: the build must apply the Develocity plugin and configure its server.'
    }

    return `Develocity injection enabled: ${[
        `${code(url ?? DEFAULT_SERVER_URL)}${enforced ? ' (enforced)' : ''}`,
        projectId ? `project ${code(projectId)}` : undefined,
        pluginVersion ? `plugin ${code(pluginVersion)}` : 'plugin applied by the build'
    ]
        .filter(part => part !== undefined)
        .join(', ')}`
}

/** Matches how the init script parses its boolean parameters. */
function isTrue(value: string | undefined): boolean {
    return value?.toLowerCase() === 'true'
}

function code(value: string): string {
    return `\`${value.replace(/[`\r\n]/g, '')}\``
}
