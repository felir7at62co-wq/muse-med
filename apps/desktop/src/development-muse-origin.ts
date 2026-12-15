/** Gateway used by the Muse Dev launcher and Desktop Host. */
export const DEVELOPMENT_MUSE_ORIGIN = 'https://dev.muse.aigc-pipeline.cn'

/**
 * Fix a development launch to the development gateway and discard a legacy test override.
 * @param inherited - Environment received by the supported development launcher.
 * @returns A new environment without changing the caller's values.
 */
export function developmentLaunchEnvironment(inherited: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const environment: NodeJS.ProcessEnv = { ...inherited, MUSE_BASE_URL: DEVELOPMENT_MUSE_ORIGIN }
  delete environment.DSH_MUSE_DEV_TEST_ORIGIN
  return environment
}
