/**
 * The shot-script dialogue parser for Host callers outside this plugin, served as
 * `@deepseek-ai/dsh-tool-shot-script/voice-script` so importing it does not load the plugin entry.
 */
import { parseShotScript } from './script.ts'
import type { ParsedShot, ShotIssue } from './types.ts'

/** Authored shot fields and syntax issues used by the optional Host voice review. */
export interface ShotScriptVoiceParse {
  readonly shots: readonly Pick<ParsedShot, 'shot' | 'speaker' | 'text' | 'voiceType' | 'directorFormat' | 'visual'>[]
  readonly issues: readonly Pick<ShotIssue, 'code' | 'severity'>[]
}

/** Parse authored dialogue from the exact script bytes supplied by the Host caller. */
export interface ShotScriptVoiceParser {
  /**
   * Read authored speaker and dialogue fields without binding assets or modifying the script.
   * @param text - Decoded source script for one episode.
   * @returns Shots in source order and the parser's syntax and dialogue findings.
   */
  (text: string): ShotScriptVoiceParse
}

/** Seconds a silent shot takes when it declares no `动作复杂度`; the plugin's schema default too. */
export const DEFAULT_ACTION_SHOT_SECONDS = 2

/**
 * Read authored speaker and dialogue fields with the production parser and its default action-shot estimate.
 * @param text - Decoded source script for one episode.
 * @returns Shots in source order and the parser's syntax and dialogue findings.
 */
export const parseShotScriptVoice: ShotScriptVoiceParser = text => parseShotScript(text, { actionShotSeconds: DEFAULT_ACTION_SHOT_SECONDS })
