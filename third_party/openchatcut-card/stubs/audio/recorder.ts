// Stand-in for upstream src/audio/recorder: the edit card does not use this feature. Muse code, covered by the licence of this directory.
export const useRecorder = (..._args: unknown[]): { recording: boolean; error: string | null; toggle: () => void } => ({ recording: false, error: null, toggle: () => undefined })
