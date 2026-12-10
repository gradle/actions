/*
 * Updates the `wrapper-checksums.json` file
 *
 * This is intended to be executed by the GitHub workflow, but can also be run
 * manually.
 */

// @ts-check

const path = require('path')
const fs = require('fs')

/**
 * @typedef {Object} ApiVersionEntry
 * @property {string} version - version name
 * @property {boolean} snapshot - whether this is a snapshot version
 * @property {string} checksum - SHA-256 checksum of the `-bin` distribution
 * @property {string=} wrapperChecksum - SHA-256 checksum of the wrapper jar; not present for some old versions
 */

/**
 * @typedef {Object} FileVersionEntry
 * @property {string} version
 * @property {string=} wrapperChecksum - SHA-256 checksum of the wrapper jar, used to validate wrappers
 * @property {string} distributionChecksum - SHA-256 checksum of the `-bin` distribution, used to verify provisioned Gradle
 */

/**
 * @returns {Promise<void>}
 */
async function main() {
  const response = await fetch('https://services.gradle.org/versions/all', {
    headers: {'User-Agent': 'gradle/actions/update-checksums-workflow'}
  })
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} fetching the list of Gradle versions`)
  }
  /** @type {ApiVersionEntry[]} */
  const versions = await response.json()

  // Note: For simplicity don't sort the entries but keep the order from the API; this also has the
  // advantage that the latest versions come first, so compared to appending versions at the end
  // this will not cause redundant Git diff due to trailing `,` being forbidden by JSON

  /** @type {FileVersionEntry[]} */
  const fileVersions = versions
    // Ignore snapshots; they are changing frequently so no point in including them in checksums file
    .filter(e => !e.snapshot)
    .map(e => {
      if (!/^[0-9a-f]{64}$/.test(e.checksum)) {
        throw new Error(`Gradle ${e.version} has no valid distribution checksum`)
      }
      if (e.wrapperChecksum !== undefined && !/^[0-9a-f]{64}$/.test(e.wrapperChecksum)) {
        throw new Error(`Gradle ${e.version} has an invalid wrapper checksum`)
      }
      return {
        version: e.version,
        wrapperChecksum: e.wrapperChecksum,
        distributionChecksum: e.checksum
      }
    })
  console.info(`Got ${fileVersions.length} relevant Gradle versions`)

  const jsonPath = path.resolve(
    __dirname,
    '..',
    '..',
    'sources',
    'src',
    'wrapper-validation',
    'wrapper-checksums.json'
  )
  console.info(`Writing checksums file to ${jsonPath}`)
  // Write pretty-printed JSON (and add trailing line break)
  fs.writeFileSync(jsonPath, JSON.stringify(fileVersions, null, 2) + '\n')
}

main().catch(e => {
  console.error(e)
  // Manually set error exit code, otherwise error is logged but script exits successfully
  process.exitCode = 1
})
