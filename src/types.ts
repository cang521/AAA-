export type ThemeId = 'light' | 'dark' | 'system' | 'cloud_milk' | 'default';
export type WallpaperSource = 'default' | 'theme' | 'custom';

export type AppId =
  | 'wechat'
  | 'menstrual'
  | 'settings'
  | 'beautification'
  | 'connectivity'
  | 'permissions'
  | 'ai_activity_logs'
  | 'apimonitor'
  | 'memo'
  | 'worldbook'
  | 'gamecenter'
  | 'weather'
  | 'lock'
  | 'offline'
  | 'theater'
  | 'testing';

export interface WorldBookEntry {
  id: string;
  keyword: string;
  content: string;
  enabled?: boolean;  // 是否开启该词条 (默认 true)
  constant?: boolean; // 是否常驻入 Context (无需触发词，默认 false)
  priority?: number;  // 词条优先级 (数字越大越优先，默认 0)
}

export interface WorldBook {
  id: string;
  title: string;
  description: string;
  tags: string[];
  worldSetting: string; // 核心世界观背景、法则设定、时代历史等
  entries: WorldBookEntry[]; // 专有名词与词条设定
  associatedCharacterIds: string[]; // 关联的 AI 角色 ID
  enabled?: boolean;  // 是否开启该本世界书 (默认 true)
  priority?: number; // 世界书优先级/权重 (默认 0)
  createdAt: number;
  updatedAt: number;
}

export interface AppIconConfig {
  id: string;
  name: string;
  appId: AppId;
  pageIndex: number;
  positionIndex: number;
  customImage?: string;
  builtInIcon?: string;
}

export interface WidgetConfig {
  id: string;
  type: 'time' | 'calendar' | 'memo' | 'photo' | 'sticker' | 'menstrual' | 'weather';
  pageIndex: number;
  title?: string;
  photoList?: string[];
  stickerTitle?: string;
  stickerTargetDate?: string;
  stickerIsCountdown?: boolean;
  timeCity?: string;
  timeOffset?: number; // Offset in hours relative to UTC (e.g. 8 for GMT+8)
}

export type AiIdentityMode = 'native_ai' | 'roleplay';
export type AiTimeMode = 'realtime' | 'custom' | 'disabled';
export type CharacterReplyMode = 'split' | 'whole';

export interface CharacterTimeConfig {
  timeMode: AiTimeMode;
  virtualDateTimeMs?: number;
  virtualAnchorRealMs?: number;
  autoFlow?: boolean;
  flowRate?: number;
  paused?: boolean;
}

export interface CharacterReplySettings {
  replyMode: CharacterReplyMode;
}

export interface AiCharacterModelConfig {
  modelName?: string;
  temperature?: number;
  maxTokens?: number;
  systemPromptPrefix?: string;
}

export type MemoryCategory =
  | 'core'
  | 'preference'
  | 'boundary'
  | 'health'
  | 'project'
  | 'relationship'
  | 'experience';

export type MemoryTier = 'core' | 'normal';
export type MemorySource = 'manual' | 'auto';

export interface CharacterMemoryMeta {
  tier: MemoryTier;
  category: MemoryCategory;
  source: MemorySource;
  updatedAt: number;
  importance?: number;
}

export type MemoryExtractAction = 'ignore' | 'add' | 'merge' | 'replace';

export interface MemoryExtractDecision {
  action: MemoryExtractAction;
  targetIndex?: number | null;
  content: string;
  category: MemoryCategory;
  importance: number;
  confidence: number;
  reason?: string;
}

export type MemoryConsolidationGroup = 'keep' | 'merge' | 'update' | 'delete';

export interface MemoryConsolidationItem {
  id: string;
  action: MemoryConsolidationGroup;
  targetIndices: number[];
  beforeTexts: string[];
  afterText?: string;
  category: MemoryCategory;
  tier: MemoryTier;
  reason: string;
  confidence: number;
  hasManualProtected?: boolean;
}

export interface MemoryConsolidationPlan {
  summary?: string;
  items: MemoryConsolidationItem[];
}

export interface AiCharacter {
  id: string;
  name: string;
  avatar: string;
  gender?: string;
  notificationAvatar?: string;
  wxid: string;
  persona: string;
  personality?: string;
  greeting: string;
  memories: string[];
  memoryMetadata?: Record<string, CharacterMemoryMeta>;
  isLocked: boolean;
  tags: string[];
  relationship?: string;
  createdAt?: number;
  isCustom?: boolean;
  identityMode?: AiIdentityMode;
  timeConfig?: CharacterTimeConfig;
  replySettings?: CharacterReplySettings;
  modelConfig?: AiCharacterModelConfig;
  customBackground?: string;
  enableMenstrualCare?: boolean;
  menstrualCare?: {
    enabled?: boolean;
    notificationFrequency?: string;
  };
  unreadAiCount?: number;
  lastViewedTimestamp?: number;
  autoExtractMemoryEnabled?: boolean;
  maxSearchableMessages?: number;
  romanticConfig?: {
    romanticTargetId?: string | null;
    romanticTargetLocked?: boolean;
    allowNaturalRomance?: boolean;
    status?: AiRomanticStatus;
  };
}

export type HistorySourceType = 'live' | 'archived' | 'imported';
export type HistoryImportance = 'P0' | 'P1' | 'P2' | 'P3' | 'P4';

export interface ProactiveMessageMeta {
  episodeId?: string;
  stepId?: string;
  triggerType?: string;
  eventId?: string;
  sourceSystem?: 'proactiveEngine' | 'agent' | 'androidBackgroundWorker';
  priority?: string;
  intent?: string;
  generatedAt?: number;
  bubbleIndex?: number;
  totalBubbles?: number;
  repliedByUser?: boolean;
  fromBackgroundWorker?: boolean;
}

export type ProactiveAction =
  | 'SEND_NEW'
  | 'CONTINUE'
  | 'CHANGE_DIRECTION'
  | 'WAIT'
  | 'END_EPISODE';

export type ProactiveStructuredAction =
  | 'send'
  | 'defer'
  | 'skip'
  | 'review_later'
  | 'cancel'
  | 'close';

export type ProactiveInterventionMode = 'SEND' | 'WAIT' | 'SKIP' | 'CLOSE' | 'REVIEW_LATER';

export type OngoingTopicStatus =
  | 'paused'
  | 'active'
  | 'completed'
  | 'cancelled'
  | 'expired'
  | 'uncertain';

export type OngoingTopicCategoryLabel =
  | '紧急'
  | '重要'
  | '普通'
  | '暂缓'
  | '无需提醒'
  | '已结束';

export interface OngoingTopic {
  topicId: string;
  characterId: string;
  title: string;
  summary: string;
  status: OngoingTopicStatus;
  categoryLabel?: OngoingTopicCategoryLabel;
  semanticKey?: string;
  terminalTombstone?: boolean;
  endedAt?: number;
  sourceType: 'chat' | 'life_event' | 'agreement' | 'followup_item' | 'proactive';
  sourceMessageIds: string[];
  keywords: string[];
  priority: 'high' | 'medium' | 'low';
  createdAt: number;
  updatedAt: number;
  lastMentionedAt: number;
  expiresAt?: number;
  nextReviewAt?: number;
  followUpCount: number;
  unrepliedCount: number;
  suppressedByIgnore?: boolean;
  lastOutcome?: string;
}

export interface ProactiveTopicFeedback {
  topicKey: string;
  characterId: string;
  unrepliedCount: number;
  ignoredCount: number;
  lastPromptedAt?: number;
  lastRepliedAt?: number;
  explicitlyRefused?: boolean;
  completed?: boolean;
}

export type ProactiveEventStatus =
  | 'waiting_for_user'
  | 'scheduled'
  | 'answered'
  | 'completed'
  | 'cancelled';

export type ProactiveEpisodeStatus =
  | 'active'
  | 'waiting_for_user'
  | 'scheduled'
  | 'answered'
  | 'completed'
  | 'cancelled'
  | 'closed';

export interface ProactiveFollowUpStep {
  stepId: string;
  delayMinutes?: number;
  delayAfterPreviousMinutes?: number;
  scheduledAt?: number;
  messages: string[];
  status: 'pending' | 'sent' | 'cancelled' | 'failed';
  executedAt?: number;
  messageIds?: string[];
  workTag?: string;
  cancelReason?: string;
  failureReason?: string;
}

export interface ProactiveTopicUpdateItem {
  topicId?: string;
  title: string;
  label?: OngoingTopicCategoryLabel;
  action?: 'update' | 'end' | 'complete' | 'cancel' | 'pause' | 'no_remind';
  reason?: string;
}

export interface ProactiveStructuredApiResponse {
  action: ProactiveStructuredAction;
  messages: string[];
  pauseProactiveMinutes: number;
  followUpPlan: ProactiveFollowUpStep[];
  followUpAt: string | number | null;
  followUpReason?: string;
  eventStatus: ProactiveEventStatus;
  intent: string;
  topic?: string;
  topicUpdates?: ProactiveTopicUpdateItem[];
  inferredUserState?: string;
  decisionSummary?: string;
  suggestedNextAction?: string;
  thinkingProcess?: string;
}

export interface ProactiveRejectedAttempt {
  id: string;
  timestamp: number;
  triggerType: string;
  candidateText: string;
  candidateIntent?: string;
  proposedAction?: ProactiveAction;
  rejectReason: string;
  suggestedNextAction?: string;
  source: 'model_plan' | 'local_review' | 'gate' | 'semantic_check';
}

export interface ProactiveEpisode {
  episodeId: string;
  characterId: string;
  status: ProactiveEpisodeStatus;
  startedAt: number;
  updatedAt: number;
  closedAt?: number;
  triggerSource: string;
  eventId?: string;
  currentIntent: string;
  currentTopic: string;
  inferredUserState?: string;
  baseMessageIds: string[];
  proactiveMessageIds: string[];
  rejectedAttempts: ProactiveRejectedAttempt[];
  attemptCount: number;
  sentCount: number;
  nextCheckAt?: number;
  followUpAt?: number | null;
  followUpPlan?: ProactiveFollowUpStep[];
  executedStepIds?: string[];
  executedMessageIds?: string[];
  pauseProactiveMinutes?: number;
  lastAction?: ProactiveAction;
  lastDecisionSummary?: string;
  suggestedNextAction?: string;
  answeredAt?: number;
  answeredByMessageId?: string;
  cancelReason?: string;
  // Structured WAIT metadata (next re-evaluation only, never permanent block)
  waitReason?: string;
  waitCreatedAt?: number;
  waitExpiresAt?: number;
  waitEventId?: string;
  // End reason for diagnostics
  endReason?: string;
}

export interface ProactiveStructuredContextMessage {
  id: string;
  sender: 'user' | 'ai';
  text: string;
  timestamp: number;
  isProactive: boolean;
  proactiveMeta?: ProactiveMessageMeta;
  turnId?: string;
  turnBubbleIndex?: number;
  turnTotalBubbles?: number;
  sourceType?: HistorySourceType;
  contextRole?: 'base_history' | 'current_episode_proactive' | 'prior_proactive';
}

export interface ProactivePlanDecision {
  action: ProactiveAction;
  structuredAction?: ProactiveStructuredAction;
  intent: string;
  topic?: string;
  inferredUserState?: string;
  candidateText: string;
  messages?: string[];
  pauseProactiveMinutes?: number;
  followUpPlan?: ProactiveFollowUpStep[];
  followUpAt?: number | null;
  followUpReason?: string;
  eventStatus?: ProactiveEventStatus;
  topicUpdates?: ProactiveTopicUpdateItem[];
  decisionSummary: string;
  suggestedNextAction?: string;
  nextCheckAt?: number;
  thinkingProcess?: string;
}

export interface ChatMessage {
  id: string;
  characterId: string;
  sender: 'user' | 'ai';
  text: string;
  messageType?: 'text' | 'image' | 'generated_image' | 'forward_bundle';
  imageUrl?: string;
  imageAnalysis?: string;
  imageAnalysisStatus?: 'pending' | 'success' | 'failed' | 'none';
  // Structured user image recognition fields
  imageDescription?: string;
  detectedText?: string;
  imageObjects?: string[];
  imageScene?: string;
  recognitionStatus?: 'pending' | 'success' | 'failed';
  recognitionError?: string;
  recognitionProvider?: string;
  recognitionModel?: string;
  // Structured AI image generation fields
  generationPrompt?: string;
  revisedPrompt?: string;
  aspectRatio?: string;
  negativePrompt?: string;
  generationStatus?: 'pending' | 'success' | 'failed';
  generationError?: string;
  generationRequestId?: string;
  provider?: string;
  model?: string;
  timestamp: number;
  sentAt?: number;
  generatedAt?: number;
  virtualSentAt?: number;
  thinkingProcess?: string;
  innerThought?: string;
  reasoningSummary?: string;
  reasoningAvailable?: boolean;
  reasoningSource?: ReasoningSource;
  reasoningStatus?: 'available' | 'empty' | 'failed';
  quoteMessageId?: string;
  isRefreshed?: boolean;
  turnId?: string;
  turnBubbleIndex?: number;
  turnTotalBubbles?: number;
  isProactive?: boolean;
  proactiveMeta?: ProactiveMessageMeta;
  isSystemEvent?: boolean;
  type?: 'text' | 'image' | 'generated_image' | 'offline_share_card' | 'offline_session_event' | 'forward_bundle';
  forwardBundle?: ForwardBundlePayload;
  offlineCardData?: {
    sessionId: string;
    sceneName: string;
    characterName: string;
    characterAvatar?: string;
    dateStr: string;
    summaryText?: string;
  };
  offlineEventData?: {
    eventId: string;
    sessionId: string;
    characterId: string;
    characterName: string;
    title: string;
    sceneName: string;
    location?: string;
    summary: string;
    startedAt: number;
    endedAt: number;
    durationMinutes: number;
    timezone?: string;
    clickable: boolean;
  };
  sourceType?: HistorySourceType;
  importance?: HistoryImportance;
}

export interface AiTurnMeta {
  turnId: string;
  innerThought?: string;
  reasoningSummary?: string;
}

export interface ForwardBundleItem {
  id: string;
  senderId: string;
  senderName: string;
  senderAvatar?: string;
  timestamp: number;
  messageType:
    | 'text'
    | 'image'
    | 'generated_image'
    | 'relay'
    | 'poll'
    | 'random_draw'
    | 'forward_bundle'
    | 'offline_share_card'
    | 'offline_session_event'
    | 'system';
  text: string;
  imageUrl?: string;
  imageDescription?: string;
  detectedText?: string;
  cardSummary?: string;
  structuredData?: Record<string, unknown>;
  quoteSummary?: {
    senderName: string;
    text: string;
  };
  sourceType: 'private' | 'group';
  sourceName: string;
}

export interface ForwardBundlePayload {
  version: 1;
  bundleId: string;
  sourceType: 'private' | 'group';
  sourceId: string;
  sourceName: string;
  title: string;
  createdAt: number;
  items: ForwardBundleItem[];
}

export type GroupMemberType = 'human' | 'ai' | 'npc';
export type GroupMemberRole = 'owner' | 'admin' | 'member';

export interface GroupMember {
  id: string; // Unique member ID within system/group
  name: string; // Display name
  avatar: string; // Avatar URL
  memberType: GroupMemberType; // 'human' | 'ai' | 'npc'
  role: GroupMemberRole; // 'owner' | 'admin' | 'member'
  joinedAt: number;
  wxid?: string;
  characterId?: string; // Links to underlying AiCharacter if AI/NPC
  customPersona?: string; // Group-specific persona override
  customPersonality?: string; // Group-specific personality override
  customModelName?: string; // Group-specific model override
  memories?: string[]; // Independent memories
  isMuted?: boolean;
}

export type GroupMessageType = 'text' | 'image' | 'relay' | 'poll' | 'random_draw' | 'forward_bundle' | 'system';

export interface GroupRelayEntry {
  id: string;
  memberId: string;
  memberName: string;
  memberAvatar?: string;
  content: string;
  timestamp: number;
}

export interface GroupRelayPayload {
  title: string;
  description?: string;
  deadline?: number;
  allowDuplicate: boolean;
  entries: GroupRelayEntry[];
  closed?: boolean;
}

export interface GroupPollOption {
  id: string;
  text: string;
  voterIds: string[];
  voterNames?: Record<string, string>;
}

export interface GroupPollPayload {
  title: string;
  options: GroupPollOption[];
  multiSelect: boolean;
  maxSelections?: number;
  anonymous: boolean;
  deadline?: number;
  allowChange: boolean;
  closed?: boolean;
}

export interface GroupRandomDrawWinner {
  memberId: string;
  memberName: string;
  memberAvatar?: string;
  memberType: GroupMemberType;
  round: number;
}

export interface GroupRandomDrawPayload {
  scope: 'all' | 'ai_only';
  includeUser: boolean;
  count: number;
  allowDuplicate: boolean;
  taskDescription?: string;
  poolMemberIds: string[];
  winners: GroupRandomDrawWinner[];
  drawnAt: number;
}

export type GroupActivityLevel = 'quiet' | 'natural' | 'lively';

export interface GroupChatMessage {
  id: string;
  groupId: string;
  senderId: string;
  senderName: string;
  senderAvatar: string;
  senderType: GroupMemberType;
  text: string;
  timestamp: number;
  messageType?: GroupMessageType;
  imageUrl?: string;
  imageAnalysisText?: string;
  payload?: GroupRelayPayload | GroupPollPayload | GroupRandomDrawPayload | ForwardBundlePayload;
  forwardBundle?: ForwardBundlePayload;
  isRecalled?: boolean;
  mentionedMemberIds?: string[]; // Member IDs or ['@all']
  quoteMessageId?: string;
  quoteMessage?: {
    id: string;
    senderName: string;
    text: string;
  };
  thinkingProcess?: string;
  reasoningAvailable?: boolean;
  reasoningSource?: ReasoningSource;
  reasoningStatus?: 'available' | 'empty' | 'failed';
  roundId?: string;
  eventId?: string;
  bubbleIndex?: number;
}

export interface GroupJoinRequest {
  id: string;
  groupId: string;
  userId: string;
  userName: string;
  userAvatar: string;
  userBio?: string;
  inviteCodeUsed: string;
  status: 'pending' | 'approved' | 'rejected';
  requestedAt: number;
  reviewedAt?: number;
}

export interface GroupChat {
  id: string;
  name: string;
  avatar: string;
  avatarMode?: 'auto' | 'custom';
  customAvatar?: string;
  notice?: string;
  activityLevel?: GroupActivityLevel;
  contextSummary?: string;
  ownerId: string;
  members: GroupMember[];
  messages: GroupChatMessage[];
  createdAt: number;
  updatedAt: number;
  inviteCode: string;
  inviteCodeActive: boolean;
  inviteCodeExpiresAt?: number;
  joinRequests?: GroupJoinRequest[];
  isPinned?: boolean;
}

export interface MomentPost {
  id: string;
  authorId: string;
  authorName: string;
  authorAvatar: string;
  content: string;
  images?: string[];
  timestamp: number;
  likes: { id: string; name: string; avatar: string }[];
  comments: { id: string; authorId: string; authorName: string; authorAvatar: string; text: string; timestamp: number }[];
}

export interface UserProfile {
  avatar: string;
  name: string;
  wxid: string;
  bio: string;
  persona: string;
  preferences: string;
  inviteCode?: string;
  personality?: string;
  interests?: string;
  chatCarePreference?: string;
}

export interface MenstrualRecord {
  startDate: string; // YYYY-MM-DD
  endDate?: string;  // YYYY-MM-DD
}

export interface MenstrualData {
  cycleLength: number; // default 28
  periodDuration: number; // default 5
  records: MenstrualRecord[];
  notes: Record<string, string>; // DateStr -> user daily note
  symptoms?: Record<string, string[]>; // DateStr -> ['痛经/腹痛', '腰酸', '疲惫嗜睡', '情绪烦躁', '手脚冰凉']
  aiAccessEnabled: boolean;
}

export interface Memo {
  id: string;
  title: string;
  content: string;
  updatedAt: number;
  tags?: string[];
}

export type ApiLogCategory =
  | 'text'
  | 'image'
  | 'voice'
  | 'text_generation'
  | 'image_generation'
  | 'speech_generation'
  | 'image_recognition'
  | 'speech_recognition';

export interface ApiLog {
  id: string;
  appName: string;
  timestamp: number;
  provider?: string;
  modelName: string;
  interfaceType: string;
  category?: ApiLogCategory;
  status?: 'success' | 'failed';
  httpStatus?: number;
  requestId?: string;
  durationMs?: number;
  promptTokens?: number | null;
  completionTokens?: number | null;
  totalTokens?: number | null;
  isRealTokens?: boolean;
  estimatedCost?: number | null;
  costDisplay?: string;
  errorType?: string;
  errorMessage?: string;
  purpose: string;
  protocol?: string;
  endpointType?: string;
  errorName?: string;
  causeCode?: string;
  causeErrno?: number;
  causeSyscall?: string;
  headersReceived?: boolean;
  readBodyFailed?: boolean;
  mayHaveBeenCharged?: boolean;
  upstreamRequestSent?: boolean;
  contextRawCount?: number;
  contextSummarizedCount?: number;
  contextEstimatedTokens?: number;
  contextCompressed?: boolean;
  reasoningAvailable?: boolean;
  reasoningSource?: ReasoningSource;
  reasoningCharCount?: number;
  hasInnerThought?: boolean;
  hasReasoningSummary?: boolean;
  hasMemoryOperations?: boolean;
  memoryOperationsCount?: number;
  hasLifeStatePatch?: boolean;
  eventId?: string;
  episodeId?: string;
  messageIds?: string[];
  aiId?: string;
  aiName?: string;
  triggerType?: string;
}

export type ProactivePauseSource = 'USER_MANUAL' | 'USER_EXPLICIT' | 'AI_INFERRED';

export interface ProactivePauseState {
  pausedUntil: number;
  reason: string;
  source?: ProactivePauseSource;
  characterId?: string; // undefined => global pause; set => per-character pause (typically AI_INFERRED)
  sourceMessageId?: string;
  sourceAiId?: string;
  createdAt: number;
  effectiveAt?: number;
  updatedAt?: number;
  expiresAt?: number;
  allowDynamicReeval?: boolean;
  version?: number;
  clearedAt?: number;
  category?: 'work' | 'sleep' | 'meeting' | 'busy' | 'explicit_time' | 'ai_inferred' | 'manual';
}

export type ProactiveDormancyTier =
  | 'manual_dormant'
  | 'never_chatted'
  | 'active'          // <= 24h since lastUserMsgAt
  | 'reduced'         // > 24h and < 3d
  | 'minimal_daily'   // >= 3d and < 7d (max 1 AI eval/day)
  | 'dormant_7d';     // >= 7d since lastUserMsgAt

export interface CharacterDormancyState {
  characterId: string;
  lastUserMsgAt: number;
  manualDormant?: boolean;
  manualDormantUpdatedAt?: number;
  lastDailyEvalDate?: string; // YYYY-MM-DD for minimal_daily 1/day cap
  lastMinimalEvalAt?: number;
  tier?: ProactiveDormancyTier;
  updatedAt: number;
}

export interface ProactiveStageTrace {
  eventId: string;
  triggerSource: string;
  registeredAt?: number;
  wokeAt: number;
  evaluatedCharacterIds: string[];
  selectedCharacterId?: string;
  activePauseSource?: ProactivePauseSource | 'MASTER_DND' | 'NONE';
  activePauseRemainingMs?: number;
  gateResult: 'PASS' | 'BLOCK' | 'SKIP';
  gateReason?: string;
  apiCalled: boolean;
  aiAction?: string;
  generationOk?: boolean;
  nativeSaveOk?: boolean;
  dbSyncAckOk?: boolean;
  notificationSubmitted?: boolean;
  notificationOk?: boolean;
  endReason: string;
  nextEvalAt?: number;
}

export interface AppUsageDetail {
  packageName: string;
  appName: string;
  appIcon?: string;
  iconDataUrl?: string;
  totalUsageMinutesToday: number;
  continuousUsageMinutes: number;
  continuousUsageSeconds?: number;
  todayTotalMs?: number;
  continuousMs?: number;
  sessionState?: 'active' | 'paused' | 'idle' | 'unknown';
  pauseRemainingSeconds?: number;
  lastTimeUsed: number;
  isMonitored: boolean;
}

export interface AppUsageListResult {
  hasPermission: boolean;
  apps: AppUsageDetail[];
  isSimulation?: boolean;
  totalScreenTimeMinutes?: number;
  screenTimeAvailable?: boolean;
  dataStatus?: 'ok' | 'incomplete' | 'unavailable' | 'permission_denied';
  activePackageName?: string;
  activeContinuousMs?: number;
  computedAtMs?: number;
}

export interface AppUsageMonitoringConfig {
  enabled: boolean;
  monitoredPackages: string[];
  autoRefreshIntervalSeconds: number;
}

export interface AiDevicePermissions {
  discoverDevices: boolean; // AI发现设备
  viewStatus: boolean; // AI查看设备状态
  connectDevice: boolean; // AI连接设备
  controlDevice: boolean; // AI执行设备操作
  proactiveUse: boolean; // AI主动使用设备
  autoExecute?: boolean; // AI免弹窗自动执行
}

export interface AiPermissions {
  realDevice: {
    notifications: boolean; // 真实系统通知与桌面提醒
    vibration: boolean; // 真实物理振动反馈
    geolocation: boolean; // 真实 GPS 经纬度与定位环境感知
    clipboard: boolean; // 真实系统剪贴板读写
    microphone: boolean; // 真实麦克风与环境音感知
    wakeLock: boolean; // 保持手机屏幕常亮唤醒
    batterySense: boolean; // 真实电量与充电状态感知
  };
  basic: {
    location: boolean;
    floatingWindow: boolean;
    appList: boolean;
    gyroscope: boolean;
  };
  highLevel: {
    virtualAppNav: boolean;
    appLock: boolean;
    forceLockScreen: boolean;
  };
  appAccess: {
    menstrualData: boolean;
    memosData: boolean;
    momentsData: boolean;
    worldBookData: boolean; // 允许基于世界书设定回复
    weatherData: boolean; // 允许读取实时天气数据与预警
    weatherCare: boolean; // 允许 AI 依据突发天气主动关怀问候
  };
  deviceAccess: AiDevicePermissions; // 外部设备与智能硬件管理权限 (默认关闭，需用户主动授权)
}

export type ProviderType =
  | 'google_gemini'
  | 'openai_compatible'
  | 'anthropic_compatible'
  | 'deepseek'
  | 'openrouter'
  | 'groq'
  | 'siliconflow'
  | 'ollama'
  | 'custom';

export interface RemoteModelItem {
  id: string;
  name?: string;
  owned_by?: string;
  created?: number;
  type?: 'text' | 'image' | 'voice' | 'multimodal' | 'embedding';
  capabilityCategory?: 'text_generation' | 'image_generation' | 'speech_generation' | 'image_recognition' | 'speech_recognition';
  supportedCapabilities?: Array<'text_generation' | 'image_generation' | 'speech_generation' | 'image_recognition' | 'speech_recognition'>;
  capabilityHint?: string;
  confidence?: 'known' | 'inferred' | 'unknown';
  description?: string;
  contextWindow?: number;
}

export interface ConnectionTestResult {
  success: boolean;
  latencyMs: number;
  statusCode?: number;
  statusText?: string;
  providerType: string;
  checkedEndpoint: string;
  message: string;
  error?: string;
  errorType?: 'auth_error' | 'network_error' | 'not_found' | 'rate_limit' | 'server_error' | 'timeout' | 'unknown' | 'backend_offline';
  availableModelsCount?: number;
  maskedKey?: string;
}

export interface ModelFetchResult {
  success: boolean;
  models: RemoteModelItem[];
  supported: boolean;
  message: string;
  error?: string;
  statusCode?: number;
  sourceEndpoint?: string;
}

export interface ModelTestResult {
  success: boolean;
  latencyMs: number;
  model: string;
  reply: string;
  promptTokens?: number;
  completionTokens?: number;
  error?: string;
  errorType?: string;
}

export type ReasoningSource =
  | 'reasoning_content'
  | 'reasoning'
  | 'thinking'
  | 'gemini_thought_part'
  | 'think_tag'
  | 'none';

export type ThinkingOutputMode = 'auto' | 'on' | 'off' | 'custom';
export type ReasoningEffortLevel = 'minimal' | 'low' | 'medium' | 'high';

export interface ThinkingOutputSettings {
  mode: ThinkingOutputMode;
  reasoningEffort?: ReasoningEffortLevel;
  thinkingBudget?: number;
  customParamsJson?: string;
  useStreaming?: boolean;
}

export interface ThinkingDiagnosticResult {
  success: boolean;
  connectionOk?: boolean;
  answerOk?: boolean;
  answerReturned?: boolean;
  latencyMs: number;
  httpStatus?: number;
  model: string;
  apiProtocol: string;
  answerPreview?: string;
  reasoningAvailable: boolean;
  reasoningSource: ReasoningSource;
  detectedFields: string[];
  reasoningPreview?: string;
  thinkingPreview?: string;
  reasoningCharCount?: number;
  thinkingCharCount?: number;
  answerCharCount?: number;
  streamingSupported: boolean;
  nonStreamingSupported?: boolean;
  streamingReasoningAvailable: boolean;
  nonStreamingReasoningAvailable?: boolean;
  streamingReasoningSource?: ReasoningSource;
  streamingDetectedFields?: string[];
  streamingThinkingPreview?: string;
  hasThoughtSignatureOnly?: boolean;
  likelyUpstreamStripped: boolean;
  noticeMessage?: string;
  diagnosticMessage?: string;
  sanitizedResponseStructure?: any;
  error?: string;
  errorType?: string;
}

export interface SingleApiConfig {
  provider: string;
  baseUrl: string;
  apiKey: string;
  model: string;
  apiProtocol?: string;
  presetId?: string;
  thinkingConfig?: ThinkingOutputSettings;
  customHeaders?: Record<string, string>;
}

export interface ApiConfig {
  apiSettings?: {
    schemaVersion?: number;
    textGeneration: SingleApiConfig;
    imageGeneration: SingleApiConfig;
    speechGeneration: SingleApiConfig;
    recognition: {
      image: SingleApiConfig;
      speech: SingleApiConfig;
    };
  };
  textApiConfig: SingleApiConfig;
  imageApiConfig: SingleApiConfig;
  voiceApiConfig: SingleApiConfig;
  imageRecognitionApiConfig?: SingleApiConfig;
  speechRecognitionApiConfig?: SingleApiConfig;
  customHeaders?: Record<string, string>;
  textProvider?: string;
  textBaseUrl?: string;
  textApiKey?: string;
  textModel?: string;
  textApiProtocol?: string;
  imageProvider?: string;
  imageBaseUrl?: string;
  imageApiKey?: string;
  imageModel?: string;
  imageApiProtocol?: string;
  voiceProvider?: string;
  voiceBaseUrl?: string;
  voiceApiKey?: string;
  voiceModel?: string;
  voiceApiProtocol?: string;
  imageRecognitionProvider?: string;
  imageRecognitionBaseUrl?: string;
  imageRecognitionApiKey?: string;
  imageRecognitionModel?: string;
  imageRecognitionApiProtocol?: string;
  speechRecognitionProvider?: string;
  speechRecognitionBaseUrl?: string;
  speechRecognitionApiKey?: string;
  speechRecognitionModel?: string;
  speechRecognitionApiProtocol?: string;
}

export interface AiControls {
  backgroundActive: boolean;
  proactivePopups: boolean;
}

// ==================== 主动消息系统 (Proactive Messages Engine) ====================
export interface PerAiProactiveConfig {
  enabled: boolean;
  allowedTriggers?: string[]; // e.g. ['inactivity', 'weather', 'period', 'greetings', 'events', 'followup', 'device']
  inactivityHours?: number; // Custom per-AI inactivity threshold
}

export interface CustomProactiveEvent {
  id: string;
  title: string;
  date: string; // YYYY-MM-DD
  type: 'birthday' | 'anniversary' | 'exam' | 'date' | 'task' | 'custom';
  remindBeforeDays: number;
  allowFollowup?: boolean;
}

export interface FollowupTopicItem {
  id: string;
  sourceMsgId?: string;
  title: string;
  targetDateStr: string; // YYYY-MM-DD
  status: 'pending' | 'completed' | 'cancelled';
  hasFollowedUp: boolean;
  createdAt: number;
}

export type LifeEventType =
  | 'future_plan'      // 未来计划，例如“下午去见客户”
  | 'waiting_result'   // 等待结果，例如“等面试结果”
  | 'ongoing_issue'    // 持续中的问题，例如“这几天一直在纠结某件事”
  | 'recent_emotion'   // 近期情绪状态，例如“今天特别累/很烦/很紧张”
  | 'health_status'    // 健康身体，例如“感冒发烧”、“生理期不适”
  | 'temporary_goal'   // 阶段目标，例如“这周末准备复习考证”
  | 'custom';          // 自定义事件

export type LifeEventStatus = 'pending' | 'ongoing' | 'waiting' | 'completed' | 'cancelled';
export type LifeEventSourceType = 'chat_extraction' | 'user_manual' | 'memo_sync' | 'proactive_trigger';

export interface LifeEvent {
  id: string;
  userId?: string;
  type: LifeEventType;
  title: string;
  summary: string;
  status: LifeEventStatus;
  importance: number; // 1 - 5
  sourceMessageIds?: string[];
  createdAt: number;
  updatedAt: number;
  startAt?: number;
  expectedEndAt?: number;
  nextFollowUpAt?: number;
  expiresAt?: number;
  followUpReason?: string;
  latestProgress?: string;
  followUpCount: number;
  lastFollowUpAt?: number;
  resolvedAt?: number;
  resolutionSummary?: string;
  sourceType: LifeEventSourceType;
  allowedCharacterIds?: string[];
  metadata?: Record<string, any>;
}

export interface LifeStatePatch {
  action?: 'none' | 'create' | 'update' | 'resolve';
  id?: string;
  type?: LifeEventType;
  title?: string;
  summary?: string;
  status?: LifeEventStatus;
  importance?: number;
  latestProgress?: string;
  resolutionSummary?: string;
  dueHours?: number;
  mood?: string;
  health?: string;
  plan?: string;
  activity?: string;
}

export interface ProactiveSettings {
  enabled: boolean; // Master toggle
  allowAllCharacters: boolean;
  allowedCharacterIds: string[];
  perAiConfigs: Record<string, PerAiProactiveConfig>;

  // Triggers
  inactivity: {
    enabled: boolean;
    hours: number; // 2, 6, 12, 24, or custom
  };
  weather: {
    enabled: boolean;
    rainSoon: boolean;
    snowSoon: boolean;
    tempDrop: boolean;
    heatWave: boolean;
    severeWeather: boolean;
  };
  menstrual: {
    enabled: boolean; // Independent privacy toggle
    daysBefore: number; // 3, 2, 1, 0
    allowedCharacterIds: string[]; // Explicit AI authorization for health data
  };
  greetings: {
    enabled: boolean;
    morning: boolean; // 06:30 - 09:00
    noon: boolean;    // 11:30 - 13:30
    night: boolean;   // 21:30 - 23:30
  };
  importantEvents: {
    enabled: boolean;
    notifyBeforeDays: number;
    notifyOnDay: boolean;
    allowFollowup: boolean;
    customEvents: CustomProactiveEvent[];
  };
  followupTopics: {
    enabled: boolean;
    items: FollowupTopicItem[];
  };
  deviceEvents: {
    enabled: boolean;
    lowBattery: boolean; // <= 15%
    lateNightUsage: boolean; // 23:30 - 04:00
    appUnopenedDays: boolean; // >= 3 days
  };
  lifeState?: {
    enabled: boolean;
    autoExtractFromChat: boolean;
    allowProactiveFollowup: boolean;
    sensitivity: 'high' | 'medium' | 'low';
  };

  // Anti-Harassment & Rate Limits
  quietHours: {
    enabled: boolean;
    startStr: string; // e.g. "23:30"
    endStr: string;   // e.g. "08:00"
    userCustomized?: boolean;
  };
  dailyCap: number; // default 3
  minCooldownMinutes: number; // default 120 (2h)
  allowHighPriorityBypassQuiet: boolean; // default true

  // System Notification & Android Background Worker
  systemNotificationsEnabled: boolean;
  androidBackgroundEnabled?: boolean; // Android WorkManager hourly local inspection (default true)
  followUpEnabled?: boolean; // Unreplied 15m + 1h follow-up chain (default true)

  // Temporary Pause (DND)
  pausedUntil?: number;
  pauseReason?: string;
  pauseSource?: ProactivePauseSource;
  pauseVersion?: number;

  // App Usage Proactive Engagement
  appUsage?: {
    enabled: boolean;
  };

  // Autonomous Free Chat (no external event strictly required)
  autonomousChat?: {
    enabled: boolean;
  };

  // Settings schema version for idempotent one-time migrations
  schemaVersion?: number;
}

// ==================== 外部设备与智能中心系统 ====================
export type DeviceProtocol = 'wifi' | 'bluetooth' | 'zigbee' | 'matter' | 'ble' | 'cloud';

// 4大核心设备分类体系
export type DeviceCategory =
  | 'smart_home' // 1. 智能家居：空调、灯、扫地机、窗帘、热水壶等
  | 'audio' // 2. 音频设备：蓝牙耳机、蓝牙音箱等
  | 'interactive' // 3. 互动设备：支持标准协议的个人互动设备 (BLE标准振动/节律/强度协议)
  | 'other' // 4. 其他设备：暂时无法分类的兼容设备
  | 'climate' // 兼容子类别
  | 'light'
  | 'earphone'
  | 'cleaner'
  | 'kitchen'
  | 'security'
  | 'curtain'
  | 'power'
  | 'sensor';

export type DeviceConnectionStatus = 'connected' | 'disconnected' | 'connecting' | 'offline';

export type DeviceRiskLevel = 'low' | 'medium' | 'high';

export interface DeviceActionParamOption {
  label: string;
  value: any;
}

export interface DeviceActionParamSchema {
  name: string;
  label: string;
  type: 'boolean' | 'number' | 'string' | 'enum';
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  options?: DeviceActionParamOption[];
  defaultValue?: any;
}

export interface DeviceActionDefinition {
  id: string;
  name: string;
  description: string;
  riskLevel: DeviceRiskLevel;
  paramsSchema?: DeviceActionParamSchema[];
}

export interface SmartDevice {
  id: string;
  name: string;
  category: DeviceCategory; // 4大核心分类：'smart_home' | 'audio' | 'interactive' | 'other'
  subType?: string; // 具体子类型，如 '智能空调', '蓝牙音箱', '标准互动仪', '智能门锁' 等
  protocol: DeviceProtocol;
  room: string;
  status: DeviceConnectionStatus;
  battery?: number; // 0~100 (if battery-powered)
  signalStrength?: number; // 0~100 (%) or RSSI
  ipOrAddress?: string;
  model?: string;
  firmwareVersion?: string;
  lastActiveTime: number;
  capabilities: string[]; // 支持的功能描述清单，如 ['电源开关', '1-5档强度调节', '波浪/脉冲模式', '急停安全保护']
  aiAccessAllowed: boolean; // 用户授权 AI：设备级独立 AI 控制开关 (设备已连接与 AI 控制独立)
  state: Record<string, any>;
  supportedActions: DeviceActionDefinition[];
  isRealHardware?: boolean; // 是否为真实 Web Bluetooth / 真实物理外设
  isSimulation?: boolean; // 是否为模拟测试设备
  bleDeviceId?: string; // 物理蓝牙硬件 ID
}

export interface DeviceOperationLog {
  id: string;
  timestamp: number;
  deviceId: string;
  deviceName: string;
  actionId: string;
  actionName: string;
  params?: Record<string, any>;
  source: 'user' | 'ai' | 'automation';
  aiCharacterName?: string;
  success: boolean;
  message: string;
  riskLevel: DeviceRiskLevel;
}

export interface DeviceActionResult {
  success: boolean;
  message: string;
  deviceId: string;
  deviceName: string;
  actionId: string;
  newState?: Record<string, any>;
  requiresConfirmation?: boolean;
  riskLevel?: DeviceRiskLevel;
  confirmationPrompt?: string;
}

export interface BluetoothDevice {
  id: string;
  name: string;
  type: 'watch' | 'headphone' | 'health' | 'other';
  connected: boolean;
  rssi: number;
}

export type GomokuPiece = 'black' | 'white' | null;
export type GomokuDifficulty = 'easy' | 'normal' | 'hard';
export type GomokuGameMode = 'pve' | 'eve'; // 玩家vsAI 或 AI vs AI

export interface GomokuMove {
  r: number;
  c: number;
  color: 'black' | 'white';
  order: number;
}

export interface GomokuRecord {
  id: string;
  timestamp: number;
  mode: GomokuGameMode;
  playerColor: 'black' | 'white';
  opponentId: string;
  opponentName: string;
  opponentAvatar: string;
  ai2Id?: string;
  ai2Name?: string;
  ai2Avatar?: string;
  difficulty: GomokuDifficulty;
  result: 'win' | 'loss' | 'draw' | 'ai1_win' | 'ai2_win';
  totalMoves: number;
  durationSec: number;
}

export interface GomokuStats {
  totalGames: number;
  playerWins: number;
  aiWins: number;
  draws: number;
  winRate: number;
}

export type TicTacToePiece = 'X' | 'O' | null;
export type TicTacToeDifficulty = 'easy' | 'normal' | 'hard';
export type TicTacToeGameMode = 'pve' | 'eve';

export interface TicTacToeMove {
  index: number;
  r: number;
  c: number;
  symbol: 'X' | 'O';
  order: number;
}

export interface TicTacToeRecord {
  id: string;
  timestamp: number;
  mode: TicTacToeGameMode;
  playerSymbol: 'X' | 'O';
  opponentId: string;
  opponentName: string;
  opponentAvatar: string;
  ai2Id?: string;
  ai2Name?: string;
  ai2Avatar?: string;
  difficulty: TicTacToeDifficulty;
  result: 'win' | 'loss' | 'draw' | 'ai1_win' | 'ai2_win';
  totalMoves: number;
  durationSec: number;
}

export interface TicTacToeStats {
  totalGames: number;
  playerWins: number;
  aiWins: number;
  draws: number;
  winRate: number;
}

export type RpsGesture = 'rock' | 'paper' | 'scissors';
export type RpsGameMode = 'pve' | 'eve';
export type RpsResult = 'win' | 'loss' | 'draw' | 'ai1_win' | 'ai2_win';

export interface RpsRecord {
  id: string;
  timestamp: number;
  mode: RpsGameMode;
  playerGesture: RpsGesture;
  aiGesture: RpsGesture;
  opponentId: string;
  opponentName: string;
  opponentAvatar: string;
  ai2Id?: string;
  ai2Name?: string;
  ai2Avatar?: string;
  result: RpsResult;
  question?: string;
  answer?: string;
  questionAsker?: string;
  questionAnswerer?: string;
  streakAfter?: number;
}

export interface RpsStats {
  currentStreak: number;
  maxStreak: number;
  totalGames: number;
  playerWins: number;
  aiWins: number;
  draws: number;
  winRate: number;
}

// ==================== 心有灵犀 (Telepathy / Mind Sync Game) ====================
export type TelepathyGameMode = 'single' | '5_rounds' | '10_rounds' | 'endless';

export interface TelepathyQuestionOption {
  id: string; // e.g. 'A', 'B', 'C', 'D'
  text: string;
  icon?: string;
}

export interface TelepathyQuestion {
  id: string;
  category: 'daily' | 'preference' | 'personality' | 'scenario' | 'relationship';
  categoryLabel: string;
  question: string;
  options: TelepathyQuestionOption[];
}

export interface TelepathyRoundResult {
  roundIndex: number;
  question: TelepathyQuestion;
  playerChoiceId: string;
  playerChoiceText: string;
  aiChoiceId: string;
  aiChoiceText: string;
  isMatch: boolean;
  aiReaction: string; // AI 根据自身人设和判定结果生成的即时反应
}

export interface TelepathyRecord {
  id: string;
  timestamp: number;
  characterId: string;
  characterName: string;
  characterAvatar: string;
  gameMode: TelepathyGameMode;
  totalRounds: number;
  matchCount: number;
  matchRate: number; // 0 ~ 100
  maxStreak: number;
  rounds: TelepathyRoundResult[];
  affinityLevelTitle: string; // e.g. '刚认识' | '有点默契' | '挺有默契' | '非常默契' | '心有灵犀 ❤️'
  generatedMemory?: string; // 记忆联动生成的记忆内容 (若玩家允许)
}

export interface TelepathyCharacterStats {
  characterId: string;
  characterName: string;
  characterAvatar: string;
  totalQuestions: number;
  totalMatches: number;
  matchRate: number;
  currentStreak: number;
  maxStreak: number;
  highestScore: number; // 该角色最高单次默契分/局内最高匹配数
  totalGamesPlayed: number;
  lastPlayedTimestamp?: number;
}

// ----------------------------------------------------
// Weather & AI Weather Perception / Proactive Care Types
// ----------------------------------------------------

export interface WeatherAlert {
  id: string;
  title: string;
  level: 'blue' | 'yellow' | 'orange' | 'red' | 'info';
  levelText: string;
  description: string;
  pubTime: string;
}

export interface WeatherHourlyItem {
  time: string; // e.g. "15:00"
  timestamp: number;
  temp: number; // °C
  feelsLike: number; // °C
  condition: string; // "晴", "多云", "小雨", "雷阵雨", etc.
  conditionCode: number; // WMO Code
  precipProbability: number; // 0 - 100 %
  precipitation: number; // mm
  windSpeed: number; // km/h
}

export interface WeatherDailyItem {
  date: string; // "2026-08-16"
  dayOfWeek: string; // "今天", "周一", "周二", etc.
  tempMin: number;
  tempMax: number;
  condition: string;
  conditionCode: number;
  precipProbability: number;
}

export interface WeatherDataSourceInfo {
  serviceName: string; // 气象预报数据源 (e.g. "Open-Meteo WMO / ECMWF Forecast API")
  geocodingService: string; // 地理逆编码/搜索服务 (e.g. "Open-Meteo & BigDataCloud / Nominatim")
  airQualityService?: string; // 空气质量数据源 (e.g. "Open-Meteo European/Copernicus Atmosphere Service")
  requestTimestamp: number; // API 请求发起时间戳
  responseTimestamp: number; // API 响应接收时间戳
  networkLatencyMs: number; // 网络传输耗时 (ms)
  isFromCache: boolean; // 是否是离线/网络失败回退缓存
  isSimulated?: boolean; // 是否是测试/沙盒模拟数据
  cacheTimestamp?: number; // 缓存生成时间
  timezone: string; // 气象站时区 (e.g. "Asia/Shanghai")
  elevation?: number; // 海拔高度 (米)
  coordinates: {
    latitude: number;
    longitude: number;
  };
}

export interface WeatherData {
  city: string;
  country?: string;
  latitude: number;
  longitude: number;
  temp: number; // 当前气温 °C
  feelsLike: number; // 体感温度 °C
  tempMin: number; // 今日最低温
  tempMax: number; // 今日最高温
  condition: string; // 天气现象 (晴, 多云, 阴, 小雨, 大雨, 雷阵雨等)
  conditionCode: number; // WMO 编码
  humidity: number; // 相对湿度 %
  windSpeed: number; // 风速 km/h
  windDirection: string; // 风向 (e.g. "东南风 3级")
  precipProbability: number; // 降雨概率 %
  precipitation: number; // 降雨量 mm
  uvIndex: number; // 紫外线指数 (0-11)
  airQuality?: {
    aqi?: number;
    label?: string; // "优", "良", "轻度污染", "暂无数据" etc.
    pm25?: number;
    pm10?: number;
  };
  hourly: WeatherHourlyItem[];
  daily: WeatherDailyItem[];
  alerts: WeatherAlert[];
  updatedAt: number;
  isAutoLocation: boolean;
  isSimulated?: boolean; // 明确标注是否为测试模拟数据
  dataStatus?: 'realtime' | 'cached' | 'simulated' | 'error'; // 明确区分实时 / 缓存 / 测试模拟 / 错误
  rainForecastSummary?: string; // e.g. "未来2小时无雨" 或 "预计17:00开始降雨，概率85%"
  locationStatus?: 'gps_active' | 'manual_city' | 'permission_denied' | 'pending' | 'error';
  locationError?: string;
  dataSourceInfo?: WeatherDataSourceInfo;
}

export interface WeatherConfig {
  locationMode: 'auto' | 'manual';
  selectedCity: string;
  latitude?: number;
  longitude?: number;
  autoRefreshIntervalMinutes: number; // default 15
  lastUpdated?: number;
}

export interface WeatherCareConfig {
  enabled: boolean; // AI天气主动关心总开关
  dndEnabled: boolean; // 免打扰时间开关
  dndStart: string; // e.g. "23:00"
  dndEnd: string; // e.g. "07:00"
  cooldownHours: number; // 同类天气事件冷却间隔 (默认 4 小时)
  enableScheduleAwareness: boolean; // 结合桌面待办/日程感知
  triggers: {
    rainSoon: boolean; // 即将下雨
    highRainChance: boolean; // 高降雨概率 (>60%)
    severeWeather: boolean; // 暴雨/强对流/雷暴恶劣天气
    highTemp: boolean; // 高温天气 (>35°C)
    lowTemp: boolean; // 低温寒潮 (<5°C)
    tempDropOrRise: boolean; // 剧烈升降温 (温差 ≥ 6°C)
    strongWind: boolean; // 大风天气 (≥ 35km/h)
    weatherAlerts: boolean; // 重要气象灾害预警
  };
}

export type WeatherEventType =
  | 'rain_soon'
  | 'high_rain_chance'
  | 'severe_weather'
  | 'high_temp'
  | 'low_temp'
  | 'temp_drop'
  | 'temp_rise'
  | 'strong_wind'
  | 'weather_alert';

export interface WeatherEvent {
  type: WeatherEventType;
  title: string;
  summary: string;
  detail: string;
  severity: 'low' | 'medium' | 'high' | 'urgent';
  timestamp: number;
  relatedSchedule?: string; // 关联的备忘录/待办日程
  weatherSnapshot: {
    temp: number;
    feelsLike: number;
    condition: string;
    precipProbability: number;
    rainStartTime?: string;
    alertTitle?: string;
    city: string;
  };
}

// =========================================================================
// AI 独立本地记忆空间 (Isolated Local Memory Space / Memory Vault)
// =========================================================================
export interface AiMemoryVault {
  characterId: string; // 严格隔离：每个AI拥有唯一绑定的独立空间
  characterName: string;
  createdAt: number;
  updatedAt: number;
  fileCount: number;
  totalSizeBytes: number;
  description?: string;
}

export type MemoryFileType = 'txt' | 'json' | 'jsonl' | 'zip' | 'md' | 'csv' | 'log' | 'other';

export interface AiMemoryFileMeta {
  id: string;
  characterId: string; // 严格隔离归属于该AI
  fileName: string;
  fileType: MemoryFileType;
  fileSizeBytes: number;
  createdAt: number;
  updatedAt: number;
  chunkCount: number;
  lineCount?: number;
  previewSnippet?: string; // 摘要预览，避免在列表中加载庞大原始内容
  zipEntryCount?: number; // 如果是zip压缩包提取项
}

export interface AiMemoryChunk {
  id: string;
  characterId: string;
  fileId: string;
  fileName: string;
  chunkIndex: number;
  text: string;
  tokenEstimated?: number;
}

export interface AiMemoryRecallMatch {
  fileId: string;
  fileName: string;
  chunkIndex: number;
  text: string;
  score: number;
}

export interface AiMemoryRecallResult {
  recalledText: string;
  matchedChunks: AiMemoryRecallMatch[];
  matchedFileNames: string[];
}

// =========================================================================
// AI 社会关系、真实私聊、查看AI手机与群聊互动系统
// =========================================================================

export const USER_ENTITY_ID = 'user_main' as const;

export type AiRelationshipStatus =
  | 'strangers'
  | 'acquaintances'
  | 'friend_request_pending'
  | 'friends'
  | 'close_friends'
  | 'tense'
  | 'unfriended'
  | 'blocked';

export type AiConflictStage =
  | 'none'
  | 'dissatisfied'
  | 'bickering'
  | 'tense'
  | 'cold_war'
  | 'serious_conflict'
  | 'reconciled';

export interface AiDirectionalAttitude {
  familiarity: number; // 0-100 熟悉度
  trust: number; // 0-100 信任度
  affinity: number; // 0-100 好感度（普通/综合亲近）
  romanticAffinity: number; // 0-100 喜欢/心动倾向（不得因普通友好自动转化为爱情）
  tension: number; // 0-100 紧张/冷战/冲突度
  jealousy: number; // 0-100 嫉妒/吃醋值
  lastImpression?: string;
  updatedAt: number;
}

export interface AiRelationshipEdge {
  id: string; // canonical sorted `${minId}__${maxId}`
  entityAId: string; // lexicographically smaller ID
  entityBId: string; // lexicographically larger ID
  status: AiRelationshipStatus;
  previousStatus?: AiRelationshipStatus;
  conflictStage?: AiConflictStage;
  aToB: AiDirectionalAttitude;
  bToA: AiDirectionalAttitude;
  sharedRomanticTargetId?: string | null;
  unfriendedByIds?: string[];
  blockedByIds?: string[];
  canViewMomentsAtoB?: boolean;
  canViewMomentsBtoA?: boolean;
  firstMetAt?: number;
  firstMetSource?: string;
  becameFriendsAt?: number;
  lastInteractionAt: number;
  lastMajorChangeAt?: number;
  lastPrivateChatAt?: number;
  cooldownUntil?: number;
  createdAt: number;
  updatedAt: number;
}

export type AiFriendRequestStatus = 'pending' | 'accepted' | 'rejected' | 'cancelled' | 'expired';

export interface AiFriendRequest {
  id: string;
  fromId: string;
  toId: string;
  pairId: string;
  greeting: string;
  reason: string;
  sourceContext?: string;
  status: AiFriendRequestStatus;
  decisionReason?: string;
  createdAt: number;
  respondedAt?: number;
  expiresAt?: number;
}

export interface AiPrivateThread {
  id: string; // `pthread_${minId}__${maxId}`
  participantIds: [string, string]; // sorted [entityAId, entityBId]
  createdAt: number;
  updatedAt: number;
  lastMessageId?: string;
  lastMessageText?: string;
  lastSenderId?: string;
  lastMessageAt?: number;
  messageCount: number;
  isArchived?: boolean;
}

export interface AiPrivateMessage {
  id: string;
  threadId: string;
  senderId: string;
  receiverId: string;
  text: string;
  timestamp: number;
  triggerEventId?: string;
  isRecalled?: boolean;
  messageType?: 'text' | 'system' | 'confession';
}

export type AiSocialEventType =
  | 'met_in_group'
  | 'shared_interest'
  | 'friend_request_sent'
  | 'friend_request_accepted'
  | 'friend_request_rejected'
  | 'private_chat'
  | 'moments_liked'
  | 'moments_commented'
  | 'moments_posted'
  | 'helped'
  | 'jealousy_sparked'
  | 'bickering'
  | 'cold_war_started'
  | 'conflict_escalated'
  | 'reconciled'
  | 'unfriended'
  | 're_added_friend'
  | 'blocked'
  | 'unblocked'
  | 'confession_sent'
  | 'confession_accepted'
  | 'confession_rejected'
  | 'group_random_event'
  | 'api_failed';

export interface AiSocialEvent {
  id: string;
  type: AiSocialEventType;
  actorIds: string[];
  targetId?: string;
  pairId?: string;
  threadId?: string;
  groupId?: string;
  momentId?: string;
  summary: string; // 仅自然语言摘要，严禁暴露思维链或裸分
  isMajor: boolean;
  createdAt: number;
  metadata?: Record<string, any>;
}

export type AiRomanticStatus =
  | 'none'
  | 'crush'
  | 'confession_planned'
  | 'confessed'
  | 'dating'
  | 'rejected'
  | 'heartbroken';

export interface AiRomanticState {
  characterId: string;
  romanticTargetId: string | null; // null | 'user_main' | AiCharacter.id
  romanticTargetLocked: boolean;
  allowNaturalRomance: boolean;
  status: AiRomanticStatus;
  intensity?: number; // 0-100 internal only
  reason?: string;
  updatedAt: number;
}

export interface AiSocialMomentPost extends MomentPost {
  sourceType?: 'ai_social' | 'user';
  relatedEventId?: string;
}

export type AiSocialFrequency = 'low' | 'medium' | 'high';

export interface AiSocialActivitySettings {
  paused: boolean;
  frequency: AiSocialFrequency;
  allowMeet: boolean;
  allowFriendRequests: boolean;
  allowPrivateChat: boolean;
  allowMomentsInteraction: boolean;
  allowGroupRandomEvents: boolean;
  allowConflicts: boolean;
  allowUnfriend: boolean;
  allowNaturalRomance: boolean;
  notifyMajorChanges: boolean;
}

export interface AiSocialMetaRecord {
  key: string;
  value: any;
  updatedAt: number;
}

export type TheaterGender = 'male' | 'female' | 'any';

export interface TheaterRole {
  id: string;
  name: string;
  avatar: string;
  gender: 'male' | 'female' | 'other';
  identity: string;
  secret: string;
  description: string;
}

export interface TheaterPresetRoleConfig {
  name?: string;
  identity: string;
  gender: TheaterGender;
  roleType?: 'user' | 'ai' | 'both';
}

export interface TheaterPreset {
  id: string;
  index: number;
  title: string;
  summary: string;
  userRole: TheaterPresetRoleConfig;
  aiRole: TheaterPresetRoleConfig;
  worldBackground: string;
  initialScene: string;
  initialTime: string;
  initialLocation: string;
  tags: string[];
  isCustom?: boolean;
  category?: string;
  categoryName?: string;
}

export interface TheaterDrawRole {
  name: string;
  description: string;
}

export interface TheaterDrawResult {
  presetId: string;
  index?: number;
  title: string;
  summary?: string;
  background: string;
  worldSetting?: string;
  initialScene?: string;
  initialTime?: string;
  initialLocation?: string;
  tags?: string[];
  category?: string;
  categoryName?: string;
  roleA: TheaterDrawRole;
  roleB: TheaterDrawRole;
  userRoleKey?: 'A' | 'B';
}

export interface TheaterTurnStateDelta {
  locationDelta?: { before: string; after: string };
  timeDelta?: { before: string; after: string };
  chapterDelta?: { before: string; after: string };
  intimacyDelta?: number;
  conquestDelta?: Partial<TheaterConquestStats>;
  plotMemorySummary?: string;
  strategyBefore?: string;
  strategyAfter?: string;
  missionCompletedTriggered?: boolean;
  missionFailedTriggered?: boolean;
}

export interface TheaterTempMemoryItem {
  id: string;
  messageId: string;
  summary: string;
  timestamp: number;
}

export interface TheaterStateSnapshot {
  currentLocation: string;
  currentTime: string;
  chapter: string;
  intimacy: number;
  conquestState?: TheaterConquestState;
  tempMemories?: TheaterTempMemoryItem[];
}

export interface TheaterMessage {
  id: string;
  sender: 'user' | 'ai' | 'system' | 'narrator';
  text: string;
  timestamp: number;
  storyTime?: string;
  storyLocation?: string;
  chapter?: string;
  action?: string;
  thoughts?: string;
  recoveryNotice?: string;
  stateBefore?: TheaterStateSnapshot;
  stateAfter?: TheaterStateSnapshot;
  stateDelta?: TheaterTurnStateDelta;
}

export interface TheaterTask {
  id: string;
  text: string;
  completed: boolean;
}

export interface TheaterItem {
  id: string;
  name: string;
  count: number;
  description: string;
}

export interface TheaterConquestStats {
  strategyProgress: number; // 攻略值 0..100
  favor: number;            // 好感 0..100
  trust: number;            // 信任 0..100
  disgust: number;          // 厌恶值 0..100
  guard: number;            // 戒备 0..100
}

export type TheaterConquestLogSource =
  | 'system_init'
  | 'user_manual'
  | 'plot_change'
  | 'mission_completed'
  | 'mission_failed'
  | 'plot_rollback';

export interface TheaterConquestLogEntry {
  id: string;
  timestamp: number;
  source: TheaterConquestLogSource;
  summary: string;
  reason?: string;
  beforeStats?: TheaterConquestStats;
  afterStats?: TheaterConquestStats;
  messageId?: string;
}

export interface TheaterConquestState {
  enabled: boolean;
  initialStats: TheaterConquestStats;
  stats: TheaterConquestStats;
  preTurnStatsSnapshot?: TheaterConquestStats | null;
  preTurnMissionCompleted?: boolean;
  preTurnMissionCompletedAt?: number;
  preTurnMissionFailed?: boolean;
  preTurnMissionFailedAt?: number;
  currentStrategy?: string;
  missionCompleted: boolean;
  missionCompletedAt?: number;
  missionFailed?: boolean;
  missionFailedAt?: number;
  logs: TheaterConquestLogEntry[];
}

export interface TheaterLayeredMemorySegment {
  id: string;
  startIndex: number;
  endIndex: number;
  realDateRange: string;
  storyTimeRange: string;
  summary: string;
  keyMessageIds: string[];
}

export interface TheaterLayeredMemory {
  version: number;
  updatedAt: number;
  messageCountAtBuild: number;
  segments: TheaterLayeredMemorySegment[];
  keyEvents: string[];
  foreshadowing: string[];
}

export interface TheaterSession {
  id: string;
  characterId: string;
  presetId?: string;
  title: string;
  category?: string;
  worldBackground: string;
  initialScene: string;
  currentTime: string;
  currentLocation: string;
  chapter: string;
  userRole: TheaterRole;
  aiRole: TheaterRole;
  roleA?: TheaterDrawRole;
  roleB?: TheaterDrawRole;
  userRoleKey?: 'A' | 'B';
  resolvedUserRole?: TheaterRole;
  resolvedAiRole?: TheaterRole;
  selectedAiId?: string;
  messages: TheaterMessage[];
  tasks: TheaterTask[];
  inventory: TheaterItem[];
  intimacy: number;
  conquestState?: TheaterConquestState;
  tempMemories?: TheaterTempMemoryItem[];
  initialBaselineSnapshot?: TheaterStateSnapshot;
  memoirSyncedText?: string;
  status: 'playing' | 'paused' | 'ended';
  memoirSummary?: string;
  memoirFailed?: boolean;
  memoirErrorMessage?: string;
  allowAiMemoryAccess?: boolean;
  endedAt?: number;
  endingEventId?: string;
  endingReplySentAt?: number;
  layeredMemory?: TheaterLayeredMemory;
  sourceType?: 'theater';
  realityScope?: 'fictional_story';
  sharedActivity?: boolean;
  lastError?: {
    message: string;
    userMessageId?: string;
    targetRegenId?: string;
    editText?: string;
    anchorId?: string;
    receipt?: import('./lib/theater/theaterReply').TheaterReceipt;
  };
  createdAt: number;
  updatedAt: number;
}






