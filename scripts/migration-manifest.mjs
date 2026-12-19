import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const directory = join(process.cwd(), 'supabase', 'migrations')
const manifestPath = join(process.cwd(), 'scripts', 'migration-checksums.json')

export function migrationChecksums() {
  const result = {}
  for (const name of readdirSync(directory).sort()) {
    if (!name.endsWith('.sql')) continue
    if (!/^\d{3,14}_.+\.sql$/.test(name)) throw new Error('Invalid migration filename: ' + name)
    const version = name.split('_')[0]
    if (result[version]) throw new Error('Duplicate migration version: ' + version)
    const contents = readFileSync(join(directory, name), 'utf8').replace(/\r\n/g, '\n')
    result[version] = { name, sha256: createHash('sha256').update(contents).digest('hex') }
  }
  if (!Object.keys(result).length) throw new Error('No migrations found')
  return result
}

export function checkMigrationManifest() {
  const actual = migrationChecksums()
  const recorded = JSON.parse(readFileSync(manifestPath, 'utf8'))
  if (JSON.stringify(actual) !== JSON.stringify(recorded)) {
    throw new Error('Migration manifest differs. Restore applied migrations or register new migrations with db:manifest:update')
  }
  return actual
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--update')) {
    const actual = migrationChecksums()
    const old = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : {}
    for (const [version, entry] of Object.entries(old)) {
      if (JSON.stringify(actual[version]) !== JSON.stringify(entry)) {
        throw new Error('Existing migration changed or was removed: ' + version)
      }
    }
    writeFileSync(manifestPath, JSON.stringify(actual, null, 2) + '\n')
    console.log('Migration manifest updated')
  } else {
    checkMigrationManifest()
    console.log('Migration manifest verified')
  }
}
