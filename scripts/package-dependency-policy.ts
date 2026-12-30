/** Explicit exceptions and Host packages for the published dependency policy. */

/** Packages treated as Client/Host packages without declaring `dsh.client`. */
const CLIENT_FACE_INCLUDE: readonly string[] = []

/** Packages exempted from automatic Client/Host treatment despite declaring `dsh.client`. */
const CLIENT_FACE_EXCLUDE: readonly string[] = [
  '@deepseek-ai/dsh-api-session-controller',
  '@deepseek-ai/dsh-api-workspace-controller',
]

/** Host-only packages whose peer relays are deliberately flattened. */
const HOST_DEPENDENCY_PACKAGES: readonly string[] = [
  '@deepseek-ai/dsh-llm',
  '@deepseek-ai/dsh-session',
]

/** Required Cordis services whose Host imports are type-only. */
const REQUIRED_SERVICE_PEERS = {
  '@deepseek-ai/dsh-api-terminal-controller': ['@deepseek-ai/dsh-subprocess'],
  '@deepseek-ai/dsh-tool-jubian': [
    '@deepseek-ai/dsh-agent', '@deepseek-ai/dsh-muse-account', '@deepseek-ai/dsh-session',
    '@deepseek-ai/dsh-session-projection', '@deepseek-ai/dsh-system-prompt', '@deepseek-ai/dsh-user-questions',
    '@deepseek-ai/dsh-working-directory',
  ],
} as const satisfies Readonly<Record<string, readonly string[]>>

/** Development-only package relationships not represented by source imports. */
const CONFIGURATION_ONLY_DEV_DEPENDENCIES = {
  '@deepseek-ai/dsh-client-locale': ['@deepseek-ai/dsh-api-remotes'],
  '@deepseek-ai/dsh-client-ui-conversation': [
    '@deepseek-ai/dsh-api-remotes',
    '@deepseek-ai/dsh-client-ui-workspace',
  ],
  '@deepseek-ai/dsh-client-ui-model-selection': ['@deepseek-ai/dsh-client-ui-input-trigger'],
  '@deepseek-ai/dsh-client-ui-sidebar': ['@deepseek-ai/dsh-client-ui-workspace'],
  '@deepseek-ai/dsh-client-ui-subagent': ['@deepseek-ai/dsh-client-ui-input-trigger'],
  '@deepseek-ai/dsh-client-ui-theme': ['@deepseek-ai/dsh-api-remotes'],
  '@deepseek-ai/dsh-client-ui-tool': ['@deepseek-ai/dsh-api-remotes'],
} as const satisfies Readonly<Record<string, readonly string[]>>

/** Workspace packages whose complete runtime surface is safe across duplicate installations. */
const DUPLICATE_SAFE_PACKAGES: readonly string[] = [
  '@deepseek-ai/dsh-brand',
  '@deepseek-ai/dsh-lazy-require',
  '@deepseek-ai/dsh-typert-protocol',
  '@deepseek-ai/dsh-util-code-language',
  '@deepseek-ai/dsh-util-crypto',
  '@deepseek-ai/dsh-util-values',
]

/**
 * Runtime exports whose values remain valid when npm installs another package copy.
 * New entries are forbidden by default. Automated agents must not add an
 * exception; every addition requires explicit human review and a dedicated,
 * prominent heading in the pull request description.
 */
const SAFE_HOST_DEPENDENCY_EXPORTS = {
  '@deepseek-ai/dsh-atomic-write': ['withFileLock', 'writeFileAtomic'],
  '@deepseek-ai/dsh-computer-use/brand': ['ComputerUseProviderName'],
  '@deepseek-ai/dsh-credentials': ['credentialKey'],
  '@deepseek-ai/dsh-deque': ['Deque'],
  // Builds a dispatcher from the resolved proxy policy; the caller owns and closes it.
  '@deepseek-ai/dsh-http-proxy': ['createRouteDispatcher'],
  // The Liveshare wire codec and identity helpers are stateless functions over caller-owned values.
  '@deepseek-ai/dsh-experimental-liveshare-protocol': [
    'LIVESHARE_CAPABILITIES', 'LIVESHARE_PROTOCOL_VERSION', 'parseRelayFrame', 'parseShareAccessState',
    'parseTunnelWorkerCommand', 'parseTunnelWorkerEvent', 'rawText', 'sendFrame', 'unsupportedFrameRefusal',
    'viewerRequestFields', 'identityFromKey', 'identityKeyOf',
  ],
  // The shipped profile templates are plain data; a consumer reads their bundle names only.
  '@deepseek-ai/dsh-official-bundles': ['PROFILE_TEMPLATES'],
  '@deepseek-ai/dsh-llm': ['callConfigEquals'],
  '@deepseek-ai/dsh-session': ['SessionId'],
  '@deepseek-ai/dsh-session-format': ['sessionFormatLogFilename'],
  '@deepseek-ai/dsh-storage-domain': ['defineDomain'],
  '@deepseek-ai/dsh-timeout': ['MAX_TIMER_DELAY_MS'],
  // Both operate only on the caller's subprocess service and handle; the module memoizes only the binary path.
  '@deepseek-ai/dsh-util-ripgrep': ['readRipgrepLines', 'spawnRipgrep'],
  '@deepseek-ai/schemastery': ['default'],
} as const satisfies HostDependencyExports

/** Runtime exports that require every consumer to resolve the provider's shared peer instance. */
const PEER_REQUIRED_HOST_EXPORTS = {
  // Checkpoint repair uses the Host's rename and Windows retry behavior under the same writer lock.
  '@deepseek-ai/dsh-atomic-write': ['renameAtomicTemp'],
  '@deepseek-ai/cosmokit': ['isVolatile'],
  '@deepseek-ai/dsh-credentials': ['credentialRef'],
  '@deepseek-ai/dsh-jubian': [
    'JUBIAN_TOKEN_REF', 'SPENDING_METHODS', 'JubianError', 'JubianLedger', 'actualCharge', 'centsOf', 'checkBudget',
    'configuredJubianClient', 'workspacePipelineToken',
    'describePayload', 'readProjectBudget', 'updateProjectBudget',
  ],
  // Endpoint readers and builders share JubianError with their callers; option data stays on the same peer.
  '@deepseek-ai/dsh-jubian-api': [
    'AUTOMATIC_ERASE_MODEL', 'FAILED_STATUSES', 'GENERATION_FAILURE_CODES',
    'MANUSCRIPT_PRODUCER_TYPES', 'MANUSCRIPT_SCRIPT_FORMATS', 'MANUSCRIPT_TAG_CATEGORIES',
    'MEDIA_ALLOWED_ORIGINS', 'MEDIA_LIMITS', 'MODEL_TASK_TYPES', 'SUCCESS_STATUSES', 'VIDEO_TASK_TYPES',
    'alignedReferenceSize', 'assertImageReferenceConsistency', 'audioMarkerName', 'buildBindableManuscriptsRequest', 'buildDocumentObjectKey',
    'buildImageRequest', 'buildManuscriptDetailRequest', 'buildManuscriptFileRequest', 'buildManuscriptProjectCheckRequest',
    'buildManuscriptStartProduceRequest', 'buildManuscriptTagOptionsRequest', 'buildManuscriptUploadRequest', 'buildNativeVideoPreview',
    'buildProjectCreateRequest', 'buildProjectShareBatchRequest', 'buildProjectShareDepartmentsRequest', 'buildProjectSharePageRequest',
    'buildProjectShareUsersRequest', 'buildReferenceObjectKey',
    'buildSubjectSelection', 'buildSubtitleEraseRequest', 'buildVideoUpscaleRequest', 'childrenOf',
    'classifyExistingNativeMatches', 'classifyNewNativeCandidates', 'downloadMedia', 'encodeVoiceSlot', 'extractAppScriptUrl',
    'extractTosUploadConfig', 'findFolder', 'findFolderById', 'imageCandidates', 'isAudioMaterial', 'isExplicitUnusedSubject', 'isRelatedTaskCandidate',
    'markerLabel', 'matchesNativeEpisode', 'nativeEpisodeScope', 'nativeResultUrls', 'needsUpscale', 'normalizedPrompt',
    'promptMarkerOccurrences', 'promptMarkers', 'readAssetList', 'readAssetListEntries', 'readAssetPage',
    'readBindableManuscripts', 'readCreatedProjectId', 'readEpisodes', 'readFolderTree', 'readGeneratedImage', 'readImageDisplayPrice',
    'readImageGeneration', 'readManuscriptDetail', 'readManuscriptFile', 'readManuscriptProjectCheck', 'readManuscriptTagOptions',
    'readMaterialList', 'readModels', 'readProjectDetail', 'readProjectShareDepartments', 'readProjectSharePage', 'readProjectShareUsers',
    'readReferenceAudio', 'readReferenceImage', 'readScript', 'readVideoFailure', 'substituteHttpSubjects',
    'readScriptList', 'readStoryboard', 'readStoryboardPage', 'readSubtaskPage', 'readSubtitleTaskId',
    'readTaskList', 'readTaskPage', 'readUpscaleTaskId', 'readVoiceSlot', 'referenceAudioUrls', 'referenceMaterialItem',
    'requestedImageStyle', 'resolveImageModel', 'resolveMaterialChannelIds', 'resolvePostProcessModel',
    'resolveProjectImageStyle', 'resolveVideoModel', 'responseRecords', 'seedanceVideoVersion', 'signTosObjectPut',
    'stableJson', 'stableSha256', 'storyboardMaterials', 'subjectIdentitySignature', 'submissionSemantics',
    'taskIdOf', 'taskSemanticFields', 'taskStatusOf',
    'terminalOutcome', 'trustedSubjectId', 'validateAudioMaterial', 'validateImageRequestInput', 'validateNativeVideoPreview',
    'verifySubjectSelection', 'videoDurationRange', 'wireText', 'withGenerationDisabled',
    'MEDIAKIT_UPSCALE_MODEL', 'SUBTITLE_ERASE_MODELS',
  ],
  // The error base is re-exported from dsh-error; both paths must share its constructor.
  '@deepseek-ai/dsh-llm': ['HarnessError', 'MessageId', 'createUserMessage', 'freezeMessage'],
  // Profile settings must match the installed Node provider's configuration schema.
  '@deepseek-ai/dsh-ptc-runtime-node/configuration': ['resolvePersistentExecution'],
  // CUA checks UserQuestionError and preserves AttachmentError from image admission.
  '@deepseek-ai/dsh-attachment': ['admitEncodedImages'],
  '@deepseek-ai/dsh-user-questions': ['UserQuestionError'],
  // The tool registry and every subclass rely on `instanceof` against one HarnessError class.
  '@deepseek-ai/dsh-error': ['HarnessError'],
  // `instanceof` checks need the translator's own class instance.
  '@deepseek-ai/dsh-experimental-translator': ['TranslationError'],
  // Stateless; a safe classification would turn the forge panel's forge and worktree peers into dependencies.
  '@deepseek-ai/dsh-experimental-forge': ['changeRequestKey'],
  '@deepseek-ai/dsh-experimental-worktree': ['generatedWorktreeName', 'CREATED_RECORD', 'createdWorktreeSchema'],
  // The forge panel matches ctx.fs failures with `instanceof FsError`.
  '@deepseek-ai/dsh-fs': ['FsError'],
  '@deepseek-ai/dsh-scope': ['carrierKeyOf', 'createScope', 'scopeOf', 'scopeTarget'],
  // appendPluginRecord writes through the Session class's private log; pluginRecordOf is stateless.
  '@deepseek-ai/dsh-session': ['SESSION_FORMAT_VERSION', 'appendPluginRecord', 'pluginRecordOf'],
  '@deepseek-ai/dsh-session-persistence': ['SessionPersistenceNotFoundError'],
  // Recovery recognizes the subprocess provider's missing-executable class with instanceof.
  '@deepseek-ai/dsh-subprocess': ['SubprocessExecutableNotFoundError'],
  '@deepseek-ai/dsh-tools': ['defineTool', 'ToolArgsError', 'ToolContextUnavailableError'],
  '@deepseek-ai/dsh-tools/pipeline': ['TOOL_BODY_META_KEY'],
  // Listens on the caller's ctx for the Agent's inbox events, which only the Agent's own dsh-tools peer emits to.
  '@deepseek-ai/dsh-tools/user-message-release': ['releaseOnUserMessage'],
  // Readers recognize a deadline's TimeoutReason only by `instanceof` against their own copy.
  '@deepseek-ai/dsh-timeout': ['deadline'],
} as const satisfies HostDependencyExports

/** Exact import specifier to reviewed runtime exports. */
type HostDependencyExports = Readonly<Record<string, readonly string[]>>

/** Complete configurable input to package dependency classification. */
export interface PackageDependencyPolicy {
  readonly clientFaceInclude: readonly string[]
  readonly clientFaceExclude: readonly string[]
  readonly hostPackages: readonly string[]
  readonly requiredServicePeers?: Readonly<Record<string, readonly string[]>>
  readonly configurationOnlyDevDependencies: Readonly<Record<string, readonly string[]>>
  readonly duplicateSafePackages?: readonly string[]
  readonly safeHostDependencyExports: HostDependencyExports
  readonly peerRequiredHostExports: HostDependencyExports
}

/** Repository dependency policy consumed by verification and benchmarking. */
export const PACKAGE_DEPENDENCY_POLICY: PackageDependencyPolicy = {
  clientFaceInclude: CLIENT_FACE_INCLUDE,
  clientFaceExclude: CLIENT_FACE_EXCLUDE,
  hostPackages: HOST_DEPENDENCY_PACKAGES,
  requiredServicePeers: REQUIRED_SERVICE_PEERS,
  configurationOnlyDevDependencies: CONFIGURATION_ONLY_DEV_DEPENDENCIES,
  duplicateSafePackages: DUPLICATE_SAFE_PACKAGES,
  safeHostDependencyExports: SAFE_HOST_DEPENDENCY_EXPORTS,
  peerRequiredHostExports: PEER_REQUIRED_HOST_EXPORTS,
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Whether a package manifest declares a dynamically loaded Client entry. */
export function hasClientDeclaration(dshField: unknown): boolean {
  return isRecord(dshField) && Object.hasOwn(dshField, 'client')
}
