import * as crypto from 'crypto'
import * as fs from 'fs'

export async function sha256File(path: string): Promise<string> {
    return hashFile(path, 'sha256')
}

/** The hex digest of a file, using one of the hash algorithms supported by Node, e.g. 'sha256' or 'sha512'. */
export async function hashFile(path: string, algorithm: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash(algorithm)
        const stream = fs.createReadStream(path)
        stream.on('data', data => hash.update(data))
        stream.on('end', () => {
            stream.destroy()
            resolve(hash.digest('hex'))
        })
        stream.on('error', error => {
            stream.destroy()
            reject(error)
        })
    })
}
