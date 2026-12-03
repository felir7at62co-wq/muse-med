// Muse: where the phone app learns about new Muse versions and where a person can download one.
// apps/desktop/scripts/publish-muse-android.mjs writes this feed for every release.
import { androidUpdateFeed } from '../../muse-gateway.json'
import { MUSE_ORIGIN } from './session.ts'

/** Muse's Android download feed; a test build may read another one through EXPO_PUBLIC_MUSE_UPDATE_FEED. */
export const UPDATE_FEED_URL = (process.env.EXPO_PUBLIC_MUSE_UPDATE_FEED ?? androidUpdateFeed).trim()

/** The download page's phone section on this build's gateway. */
export const DOWNLOAD_PAGE_URL = `${MUSE_ORIGIN}/console/download#mobile`
