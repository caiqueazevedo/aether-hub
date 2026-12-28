// Wire types shared by the Worker and the SPA. Timestamps are epoch ms.

export type AgentKind = 'runtime' | 'claude-code';
export type DesiredState = 'online' | 'paused' | 'off';
export type AgentStatus = 'online' | 'working' | 'offline';
export type RunStatus = 'running' | 'done' | 'failed' | 'cancelled';
export type EventType =
  | 'stage'
  | 'tool_call'
  | 'tool_result'
  | 'model_call'
  | 'message'
  | 'log'
  | 'error'
  | 'state';
export type EventLevel = 'debug' | 'info' | 'warn' | 'error';

export interface Run {
  id: string;
  agentId: string;
  externalId: string;
  title: string;
  status: RunStatus;
  startedAt: number;
  endedAt: number | null;
  lastEventAt: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  summary: string;
  cancelRequested: boolean;
}

export interface AgentEvent {
  id: number;
  runId: string;
  agentId: string;
  ts: number;
  type: EventType;
  level: EventLevel;
  message: string;
  payload: unknown;
}

export interface TodayStats {
  runs: number;
  failures: number;
  costUsd: number;
}

/**
 * Where agents are shown. Told apart by icon and name, never by colour: the
 * home screen shows every segment at once, and the identity allows one accent
 * per screen.
 */
export const SEGMENT_ICONS = [
  'folder',
  'gamepad-2',
  'bot',
  'briefcase',
  'code',
  'sparkles',
  'shield',
  'database',
  'rocket',
  'flask-conical',
  'brain',
  'globe',
] as const;

export type SegmentIcon = (typeof SEGMENT_ICONS)[number];

/** An agent's icon in the segment graph: the segment set plus roles a team has. */
export const AGENT_ICONS = [
  ...SEGMENT_ICONS,
  'terminal',
  'wrench',
  'search',
  'server',
  'cloud',
  'layout-template',
  'list-checks',
  'file-text',
  'eye',
  'git-branch',
  'radio',
  'workflow',
] as const;

export type AgentIcon = (typeof AGENT_ICONS)[number];

export interface Segment {
  id: string;
  slug: string;
  name: string;
  description: string;
  icon: SegmentIcon;
}

/** URL slug of the pseudo-segment holding agents without one. */
export const NO_SEGMENT = 'sem-segmento';

export interface AgentSummary {
  id: string;
  slug: string;
  name: string;
  kind: AgentKind;
  project: string;
  /** null = "Sem segmento". */
  segmentId: string | null;
  /** The agent this one answers to; the segment graph hangs it below that one. */
  parentSlug: string | null;
  /** null: the kind's icon (bot, or terminal for Claude Code). */
  icon: AgentIcon | null;
  description: string;
  controllable: boolean;
  desiredState: DesiredState;
  status: AgentStatus;
  paused: boolean;
  lastSeenAt: number | null;
  activeRun: Run | null;
  lastEvent: AgentEvent | null;
  today: TodayStats;
  /** When this summary was computed; pushes can arrive out of order, so older ones are dropped. */
  asOf: number;
}

/**
 * Messages one agent sent another (ingest events with `to`), per direction.
 * Recent ones are what the segment graph shows as "comunicando".
 */
export interface AgentTalk {
  from: string;
  to: string;
  lastAt: number;
  count: number;
}

// --- Backlog ----------------------------------------------------------------

/**
 * `new`: waiting for the team. `refining`: Tasks and Tech-lead are on it.
 * `needs_input`: they asked the owner. `refined`: it became board tasks.
 */
export const REQUEST_STATUSES = ['new', 'refining', 'needs_input', 'refined', 'failed', 'cancelled'] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

export interface BacklogRequest {
  id: string;
  project: string;
  title: string;
  brief: string;
  priority: number;
  status: RequestStatus;
  question: string | null;
  failure: string | null;
  /** What the owner attached for the front-end: links, local paths, uploads (`hub:…`). */
  design: string[];
  /** Widths an HTML design is rendered at, as `1440x900`. */
  designViewports: string[];
  createdAt: number;
  updatedAt: number;
}

export type MessageAuthor = 'owner' | 'tasks' | 'tech-lead' | 'system';
export type MessageKind = 'question' | 'answer' | 'note';

export interface RequestMessage {
  id: number;
  requestId: string;
  author: MessageAuthor;
  kind: MessageKind;
  text: string;
  at: number;
}

/** The team orchestrator's own task states. */
/**
 * The board pipeline the owner watches. The first six are columns in order;
 * `blocked` and `split` are states a task can rest in, shown on the card.
 */
export const TASK_STATUSES = ['backlog', 'todo', 'developing', 'testing', 'deploy', 'done', 'blocked', 'split'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export interface BoardTask {
  id: string;
  requestId: string | null;
  project: string;
  title: string;
  brief: string;
  complexity: number | null;
  areas: string[];
  criteria: string[];
  parent: string | null;
  source: string | null;
  priority: number;
  status: TaskStatus;
  branch: string | null;
  pr: string | null;
  costUsd: number;
  blockedReason: string | null;
  /** The part of the request's design this task implements. */
  design: string[];
  designViewports: string[];
  createdAt: number;
  updatedAt: number;
}

// Event metadata is attached only to actual creations and status transitions.
// An old server or a routine patch still sends a valid snapshot without it.
export interface TaskChange {
  id: string;
  action: 'created' | 'moved';
  from: TaskStatus | null;
  actor: { kind: 'agent' | 'human'; id: string };
}

/** A design upload as the owner's form gets it back. */
export interface DesignUpload {
  ref: string;
  label: string;
  files: number;
  bytes: number;
}

export interface RequestDetail {
  request: BacklogRequest;
  messages: RequestMessage[];
  tasks: BoardTask[];
}

/**
 * What the FleetRoom pushes. Dashboards get every kind; the team's socket
 * only `request` and `task`, which is all it acts on.
 */
export type FleetMessage =
  | { kind: 'agent'; agent: AgentSummary }
  /** The agent was removed (archived): views drop it. */
  | { kind: 'agent-removed'; id: string; slug: string }
  | { kind: 'agent-profile'; slug: string }
  | { kind: 'events'; agentSlug: string; run: Run; events: AgentEvent[] }
  | { kind: 'segments'; segments: Segment[] }
  | { kind: 'request'; request: BacklogRequest; message?: RequestMessage }
  | { kind: 'task'; task: BoardTask; change?: TaskChange }
  | { kind: 'services'; agentId: string; services: FleetService[] }
  | { kind: 'talk'; talk: AgentTalk[] }
  | { kind: 'chat'; message: ChatMessage }
  | { kind: 'chat-card'; messageId: number; roomId?: string }
  | { kind: 'chat-plans'; roomId?: string }
  | { kind: 'chat-decisions'; roomId?: string }
  | { kind: 'presence'; online: OnlineClient[] }
  | { kind: 'portfolio'; portfolio: Portfolio }
  | { kind: 'ops'; ops: OpsView }
  | { kind: 'audit'; run: AuditRun };

// --- Chat and connections ---------------------------------------------------

export type ChatAuthorKind = 'human' | 'agent' | 'system';

export interface ChatRoom {
  id: string;
  title: string;
  agents: string[];
  createdAt: number;
}

export const CHAT_PLAN_TASK_STATUSES = ['waiting', 'in_progress', 'done'] as const;
export type ChatPlanTaskStatus = typeof CHAT_PLAN_TASK_STATUSES[number];

export interface ChatPlanTask {
  id: string;
  title: string;
  status: ChatPlanTaskStatus;
  updatedAt: number;
}

export interface ChatAgentPlan {
  id: string;
  roomId?: string;
  title: string;
  agent: { slug: string; name: string };
  tasks: ChatPlanTask[];
  createdAt: number;
  updatedAt: number;
}

export interface ChatDecision {
  id: string;
  roomId?: string;
  question: string;
  options: string[];
  multiple: boolean;
  selection: number[] | null;
  issue: { id: number; title: string } | null;
  askedBy: { slug: string; name: string };
  createdAt: number;
  answeredAt: number | null;
  questionMessageId?: number;
  answerMessageId: number | null;
}

export interface ChatDecisionBlocker {
  issueId: number;
  title: string;
  agentSlug: string;
  pending: number;
}

export interface ChatDecisionPanel {
  questions: ChatDecision[];
  blockers: ChatDecisionBlocker[];
}

export const CHAT_ISSUE_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
export const CHAT_ISSUE_TYPES = ['task', 'bug', 'improvement', 'feature'] as const;
export type ChatIssuePriority = typeof CHAT_ISSUE_PRIORITIES[number];
export type ChatIssueType = typeof CHAT_ISSUE_TYPES[number];

export interface NewChatIssueInput {
  title: string;
  description: string;
  priority: ChatIssuePriority;
  type: ChatIssueType;
  assignee: string | null;
  projectId: string | null;
  dueAt?: number | null;
}

export interface ChatIssueAttachment {
  id: string;
  name: string;
  size: number;
  contentType: string;
  createdAt: number;
}

export interface ChatIssue extends Omit<NewChatIssueInput, 'projectId' | 'dueAt'> {
  id: number;
  roomId?: string;
  status: 'open' | 'in_progress' | 'done' | 'blocked';
  blockingDecisions?: number;
  project: { id: string; name: string } | null;
  author: { kind: 'human' | 'agent'; name: string };
  createdAt: number;
  updatedAt: number;
  dueAt: number | null;
  attachments: ChatIssueAttachment[];
}

export type ChatCardDraft =
  | { kind: 'poll'; title: string; multiple: boolean; options: string[] }
  | { kind: 'checklist'; title: string; items: { text: string; subtasks: string[] }[] };

export type ChatCardState =
  | { kind: 'poll'; counts: number[]; selection: number[] }
  | { kind: 'checklist'; checked: string[] };

export type ChatCardAction =
  | { kind: 'poll'; selection: number[] }
  | { kind: 'checklist'; key: string; checked: boolean };

export interface ChatMessage {
  /** Absent for the shared lobby and older clients. */
  roomId?: string;
  id: number;
  authorKind: ChatAuthorKind;
  /** Email for a person, slug for an agent. */
  author: string;
  authorName: string;
  text: string;
  /** Agent slugs called with @slug. */
  mentions: string[];
  replyTo: number | null;
  /** Images, videos and audio sent with the message. */
  attachments: ChatAttachment[];
  card?: ChatCardDraft;
  at: number;
}

export type ChatMediaKind = 'image' | 'video' | 'audio' | 'file';

/** A file sent in the chat. `key` is its place in storage: read it at /api/chat/files/<key> (or /ingest/chat/files/<key>). */
export interface ChatAttachment {
  key: string;
  name: string;
  type: string;
  size: number;
  kind: ChatMediaKind;
}

/** A socket open on the hub right now: a dashboard tab or an agent's listener. */
export interface OnlineClient {
  kind: 'human' | 'agent';
  id: string;
  name: string;
  connections: number;
  since: number;
}

export interface MemberPresence {
  email: string;
  firstSeenAt: number;
  lastSeenAt: number;
  online: boolean;
}

export interface AgentPresence {
  slug: string;
  name: string;
  kind: AgentKind;
  icon: AgentIcon | null;
  status: AgentStatus;
  lastSeenAt: number | null;
  /** Has a live socket (the chat listener) open now. */
  online: boolean;
}

export interface Presence {
  me: string;
  members: MemberPresence[];
  agents: AgentPresence[];
}

// --- Cockpit ----------------------------------------------------------------

export const TIERS = ['foco', 'manutencao', 'gaveta', 'quarentena', 'arquivo'] as const;
export type Tier = (typeof TIERS)[number];

/** One app of the owner's backlog (G:\ai-workspace\backlog\apps), as the PC last synced it. */
export interface PortfolioApp {
  id: string;
  name: string;
  parent: string | null;
  tier: Tier;
  front: string | null;
  status: string;
  path: string;
  docs: string | null;
  resume: string | null;
  openTasks: number;
  doneTasks: number;
  testsTotal: number;
  testsTested: number;
  nextTask: string | null;
  /** YYYY-MM-DD of the newest commit in the app's path, when it is a git repo. */
  lastCommit: string | null;
  tierAt: string | null;
}

export interface Portfolio {
  apps: PortfolioApp[];
  reportedAt: number | null;
}

/** A node of the night panel's tree (G:\affection\tools\monitor), kept in its own vocabulary. */
export interface OpsNode {
  id: string;
  parent: string | null;
  kind: string;
  name: string;
  activity: string;
  status: string;
  progress: number | null;
  started: number | null;
  elapsed_s: number | null;
  eta_s: number | null;
  note: string;
  queue: string[];
  details: string[];
}

export interface OpsSection {
  value: unknown;
  error: string | null;
  at: number | null;
}

export type OpsAlertKind = 'failed' | 'stuck' | 'gpu-idle' | 'stale';

export interface OpsAlert {
  kind: OpsAlertKind;
  level: 'warn' | 'error';
  nodeId: string | null;
  message: string;
  since: number;
}

export interface OpsEvent {
  id: number;
  source: string;
  at: number;
  level: 'info' | 'warn' | 'error';
  kind: string;
  nodeId: string | null;
  message: string;
}

/** What the cockpit shows for one source: the last snapshot, what needs attention and what happened lately. */
export interface OpsView {
  source: string;
  reportedAt: number | null;
  takenAt: number | null;
  tree: { root: string; nodes: OpsNode[] } | null;
  sections: Record<string, OpsSection>;
  alerts: OpsAlert[];
  events: OpsEvent[];
}

export interface NightSummary {
  source: string;
  since: number;
  finished: string[];
  failed: string[];
  alerts: string[];
  events: number;
  /** The root node's progress now, when the panel reports one. */
  progress: number | null;
}

// --- Services (Plantão) -----------------------------------------------------

export const SERVICE_STATUSES = ['stopped', 'waiting', 'starting', 'running', 'backoff', 'failed', 'external'] as const;
export type ServiceStatus = (typeof SERVICE_STATUSES)[number];

/** A process a supervisor agent keeps up on the owner's PC, as it last reported it. */
export interface FleetService {
  agentId: string;
  agentSlug: string;
  name: string;
  label: string;
  status: ServiceStatus;
  pid: number | null;
  startedAt: number | null;
  restarts: number;
  lastError: string | null;
  /** False: restart only. */
  stoppable: boolean;
  logTail: string[];
  desired: 'on' | 'off';
  desiredAt: number;
  restartRequestedAt: number | null;
  reportedAt: number;
}

// --- Site audits --------------------------------------------------------------

export const AUDIT_CATEGORIES = [
  { id: 'seo', name: 'SEO' },
  { id: 'security', name: 'Segurança' },
  { id: 'performance', name: 'Velocidade' },
  { id: 'accessibility', name: 'Acessibilidade' },
  { id: 'technical', name: 'Técnico' },
  { id: 'privacy', name: 'Privacidade/LGPD' },
  { id: 'mobile', name: 'Mobile' },
  { id: 'responsive', name: 'Responsividade' },
  { id: 'images', name: 'Imagens' },
  { id: 'code', name: 'Código' },
  { id: 'usability', name: 'Usabilidade' },
  { id: 'text', name: 'Texto' },
] as const;
export type AuditCategoryId = (typeof AUDIT_CATEGORIES)[number]['id'];

export const AUDIT_RUN_STATUSES = ['queued', 'running', 'done', 'failed', 'cancelled'] as const;
export type AuditRunStatus = (typeof AUDIT_RUN_STATUSES)[number];

export const RESPONSIVE_PRESETS = ['full', 'quick', 'off'] as const;
export type ResponsivePreset = (typeof RESPONSIVE_PRESETS)[number];

export const ADSENSE_PHASES = [1, 2, 3] as const;
export type AdsensePhase = (typeof ADSENSE_PHASES)[number];

/** The auditor's AdSense readiness evaluation (--adsense). Paths are on the PC that runs the auditor. */
export interface AuditAdsenseOptions {
  phase?: AdsensePhase;
  publisherId?: string;
  searchConsole?: string;
  review?: string;
}

/** What the runner passes to the auditor CLI; anything left out keeps the CLI's default. */
export interface AuditOptions {
  maxPages?: number;
  responsive?: ResponsivePreset;
  categories?: AuditCategoryId[];
  lighthouse?: boolean;
  ai?: boolean;
  externalLinks?: boolean;
  adsense?: AuditAdsenseOptions;
}

export interface AuditCategoryScore {
  id: string;
  name: string;
  score: number | null;
  grade: string;
  weight: number | null;
}

export interface AuditRun {
  id: string;
  siteSlug: string;
  status: AuditRunStatus;
  /** `hub`: queued here and run by the PC; `import`: a report.json sent by hand. */
  origin: 'hub' | 'import';
  requestedBy: string;
  options: AuditOptions;
  cancelRequested: boolean;
  runner: string | null;
  logTail: string[];
  error: string | null;
  score: number | null;
  grade: string | null;
  mode: string | null;
  pages: number | null;
  categories: AuditCategoryScore[];
  createdAt: number;
  startedAt: number | null;
  finishedAt: number | null;
}

export interface AuditSite {
  slug: string;
  name: string;
  url: string;
  startCommand: string | null;
  cwd: string | null;
  options: AuditOptions;
  createdAt: number;
  updatedAt: number;
  lastRun: AuditRun | null;
  /** The newest finished run with a score, for the card's grade. */
  lastScored: AuditRun | null;
}

export interface AuditRunner {
  slug: string;
  name: string;
  seenAt: number;
}

export interface AuditOverview {
  sites: AuditSite[];
  runs: AuditRun[];
  runners: AuditRunner[];
}

export type AuditImpact = 'critical' | 'high' | 'medium' | 'low';
export type AuditEffort = 'low' | 'medium' | 'high';

/** One check of report.json, as the auditor writes it (v0.2 adds `lost`, `weightShare` and `toReach100`). */
export interface AuditCheck {
  id: string;
  title: string;
  weight: number;
  score: number | null;
  impact?: AuditImpact;
  effort?: AuditEffort;
  details?: string;
  recommendation?: string;
  pages?: string[];
  items?: unknown[];
  source?: string;
  lost?: number;
  lostOverall?: number;
  weightShare?: number;
  toReach100?: string;
}

export interface AuditResponsiveData {
  kind: 'responsive';
  checkIds: { id: string; title: string }[];
  classes: Record<string, { name: string; scenarios: number; passed: number; portrait: number; landscape: number }>;
  scenarios: {
    id?: string;
    label: string;
    deviceClass: string;
    viewport: { width: number; height: number };
    dpr?: number;
    pages: { url?: string; error?: string | null; checks?: Record<string, 'pass' | 'fail' | string> }[];
  }[];
  errors?: string[];
}

export interface AuditCategory {
  id: string;
  name: string;
  score: number | null;
  grade?: string;
  weight?: number;
  share?: number;
  checks: AuditCheck[];
  data?: AuditResponsiveData | Record<string, unknown> | null;
}

export interface AuditImprovement {
  category: string;
  categoryName: string;
  id: string;
  title: string;
  impact: AuditImpact;
  effort: AuditEffort;
  details?: string;
  recommendation?: string;
  pages?: string[];
  overallGain: number;
  categoryGain?: number;
  priority?: number;
}

export type AdsenseVetoStatus = 'pass' | 'fail' | 'review' | 'not_measured';
export type AdsenseCriterionStatus = 'measured' | 'partial' | 'not_measured' | 'na';
export type AdsenseAlertLevel = 'danger' | 'warning' | 'info' | 'ok';

export interface AdsenseVerdict {
  score: number | null;
  rawScore: number | null;
  provisional: boolean;
  cap: number | null;
  capped: boolean;
  notMeasured: string[];
  blocked: boolean;
  failedVetoes: string[];
  band: string | null;
  status: string;
  label: string;
  clean: boolean;
}

export interface AdsenseVeto {
  id: string;
  title: string;
  status: AdsenseVetoStatus;
  source?: string;
  details?: string;
  recommendation?: string;
  evidence?: string[];
}

export interface AdsenseCriterion {
  id: string;
  name: string;
  weight: number;
  score: number | null;
  status: AdsenseCriterionStatus;
  lost: number | null;
  checks: AuditCheck[];
}

export interface AdsenseReviewItem {
  id: string;
  kind?: string;
  title: string;
  url?: string;
  details?: string;
  hints?: string[];
  note?: string;
}

export interface AdsenseAlert {
  id: string;
  level: AdsenseAlertLevel;
  title: string;
  details?: string;
  recommendation?: string;
  pages?: string[];
}

/** The `adsense` section of report.json: not a category, it has its own verdict, vetoes and 9 weighted criteria. */
export interface AuditAdsense {
  version?: number;
  phase: number;
  publisherId?: string | null;
  verdict: AdsenseVerdict;
  vetoes: AdsenseVeto[];
  criteria: AdsenseCriterion[];
  review: { pending: AdsenseReviewItem[]; confirmed: AdsenseReviewItem[]; cleared: AdsenseReviewItem[] };
  alerts: AdsenseAlert[];
  inventory?: { urls?: number; htmlPages?: number; sitemaps?: unknown[]; truncated?: boolean };
  thresholds?: { id: string; min: number; label: string }[];
  provisionalCap?: number;
  notes?: string[];
}

export interface AuditReport {
  tool?: { name: string; version: string };
  url: string;
  startedAt?: string;
  finishedAt?: string;
  mode?: string;
  pagesAudited?: { url: string; finalUrl?: string; status?: number; title?: string }[];
  overall: { score: number | null; grade: string };
  weights?: Record<string, number>;
  categories: AuditCategory[];
  improvements?: AuditImprovement[];
  notes?: string[];
  adsense?: AuditAdsense;
}

export interface AuditRunDetail {
  run: AuditRun;
  site: AuditSite;
  report: AuditReport | null;
  /** The site's run finished just before this one, to show what changed. */
  previous: AuditRun | null;
}

// --- Vendas: the site-sales pilot's WhatsApp conversations -------------------

export const SALES_STAGES = [
  'prospected',
  'demo_generated',
  'first_message_sent',
  'demo_clicked',
  'conversation_opened',
  'negotiating',
  'payment_link_sent',
  'paid',
  'collecting_data',
  'in_production',
  'delivered',
] as const;
export type SalesStage = (typeof SALES_STAGES)[number];

export type SalesMessageAuthor = 'lead' | 'bot' | 'owner';

/** One row of the conversation list: the lead, where the funnel stands and the last message. */
export interface SalesConversationSummary {
  id: string;
  leadId: string;
  businessName: string;
  phone: string;
  stage: SalesStage;
  botPaused: boolean;
  /** Why the bot handed the conversation to Caique ("Aguardando você"). */
  handoffReason: string | null;
  lastMessage: { body: string; author: SalesMessageAuthor; at: string } | null;
  /** ISO time of the last message, or of the conversation's start without one. */
  lastActivityAt: string;
  paid: boolean;
}

export interface SalesMessage {
  id: string;
  direction: 'inbound' | 'outbound';
  author: SalesMessageAuthor;
  body: string;
  at: string;
}

export interface SalesSale {
  id: string;
  product: 'landing' | 'multi_page' | 'test';
  listPriceCents: number;
  discountCents: number;
  deliveryStatus: string;
  paidAt: string | null;
}

export interface SalesPayment {
  id: string;
  kind: string;
  status: 'created' | 'paid' | 'settled' | 'canceled' | 'refunded';
  method: 'pix' | 'card';
  installments: number;
  chargedAmountCents: number;
  createdAt: string;
  checkoutUrl: string | null;
}

export interface SalesConversationDetail {
  conversation: {
    id: string;
    waPhone: string;
    botPaused: boolean;
    handoff: { reason: string; at: string } | null;
    lastInboundAt: string | null;
    createdAt: string;
  };
  lead: {
    id: string;
    businessName: string;
    stage: SalesStage;
    neighborhood: string | null;
    code: string;
    demoUrl: string | null;
  };
  /** Oldest first, the last 200. */
  messages: SalesMessage[];
  sales: SalesSale[];
  payments: SalesPayment[];
  /** What the lead told the bot for the site (name, hours, services…). */
  brief: Record<string, string> | null;
  /** WhatsApp only lets a free-form reply out within 24 h of the customer's last message. */
  windowOpen: boolean;
  /** The same conversation in the site-sales admin, where replies are sent. */
  adminUrl: string;
}
