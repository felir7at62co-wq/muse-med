// Prepare one independent personal Bot profile from the cloud release without starting an application.
// Env: RELEASE (release dir), ARCHIVES (plugin archive dir), PROJECT_DIR (/var/lib/muse-person/<handle>/home/profiles/muse).
// prepareDevelopmentProject removes PROJECT_DIR first, so only that exact layout is accepted.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const release = process.env.RELEASE ?? ''
const archives = process.env.ARCHIVES ?? ''
const projectDir = process.env.PROJECT_DIR ?? ''
if (!release.startsWith('/opt/muse/cloud/releases/') || !archives.startsWith('/opt/muse/cloud/plugin-archives/')) {
  throw new Error('person-profile: RELEASE and ARCHIVES must be under /opt/muse/cloud')
}
if (!/^\/var\/lib\/muse-person\/[a-z][a-z0-9-]{1,23}\/home\/profiles\/muse$/.test(projectDir)) {
  throw new Error('person-profile: PROJECT_DIR must be /var/lib/muse-person/<handle>/home/profiles/muse')
}
const version = (JSON.parse(readFileSync(join(release, 'apps/cli/package.json'), 'utf8')) as { version: string }).version
const { prepareDevelopmentProject } = await import(join(release, 'apps/desktop/scripts/development-project.ts'))
const { DESKTOP_HOST_PROTOCOL_VERSION } = await import(join(release, 'apps/desktop/src/host-protocol.ts'))
prepareDevelopmentProject({
  composition: 'cloud-bot',
  repositoryRoot: release,
  communityArtifactsDir: archives,
  projectDir,
  cliDir: join(release, 'apps/cli'),
  hostDir: join(release, 'apps/desktop-host'),
  dependencyDir: join(release, 'node_modules/.pnpm/node_modules'),
  release: { schemaVersion: 1, version, hostProtocolVersion: DESKTOP_HOST_PROTOCOL_VERSION, nodeVersion: '24.21.0', pnpmVersion: '11.28.5' },
  // Only desktop-runtime.json's platform fields depend on the target; the dsh CLI does not read that file.
  target: 'mac-x64',
})
console.log('person profile prepared at', projectDir, 'version', version)
