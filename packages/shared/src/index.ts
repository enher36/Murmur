import { z } from "zod";
export * from "./media.js";
const name = z.string().min(1),
  id = z.uuid(),
  n = z.int().nonnegative(),
  obj = z.record(name, z.json()),
  score = z.number().min(0).max(1),
  state = z.enum(["queued", "running", "failed", "cancelled", "succeeded"]),
  availability = z.enum(["available", "missing"]);
export const Setup = z.object({ login: name, password: name });
export type Setup = z.infer<typeof Setup>;
export const MediaTicketInput = z.strictObject({
  path: z.string().max(512).regex(/^\/api\/v1\/(?:tracks\/[\w-]{1,128}\/stream(?:\?delivery=proxy)?|works\/[\w-]{1,128}\/cover|discover\/asmrone\/(?:cover\/\d+(?:\?sourceId=[\w-]{1,128})?|stream\?workId=\d+&hash=(?:[\w-]|%2F){1,128}(?:&sourceId=[\w-]{1,128})?))$/),
});
export type MediaTicketInput = z.infer<typeof MediaTicketInput>;
export const MediaTicket = z.strictObject({
  ticket: z.string().regex(/^[\w-]{43}$/),
  expiresAt: z.int().positive(),
});
export type MediaTicket = z.infer<typeof MediaTicket>;
const deviceName = z.string().trim().max(64).optional();
export const Login = z.object({
  ...Setup.shape,
  deviceId: name,
  deviceName,
  mode: z.enum(["cookie", "bearer"]).optional(),
});
export type Login = z.infer<typeof Login>;
export const Role = z.enum(["admin", "user"]);
export type Role = z.infer<typeof Role>;
export const User = z.object({
  id,
  login: name,
  role: Role,
  singleUserMode: z.boolean().optional(),
});
export type User = z.infer<typeof User>;
/** Accounts created after setup use stricter rules than the legacy setup/login inputs. */
export const NewLogin = z.string().trim().min(1).max(64).regex(/^\S+$/);
export const NewPassword = z.string().min(6).max(256);
export const RegistrationMode = z.enum(["closed", "invite", "open"]);
export type RegistrationMode = z.infer<typeof RegistrationMode>;
export const AuthStatus = z.object({
  needsSetup: z.boolean(),
  registrationMode: RegistrationMode,
  singleUserMode: z.boolean(),
});
export type AuthStatus = z.infer<typeof AuthStatus>;
export const AuthSettings = z.object({
  registrationMode: RegistrationMode,
  singleUserMode: z.boolean(),
  envSingleUser: z.boolean(),
});
export type AuthSettings = z.infer<typeof AuthSettings>;
export const AuthSettingsPatch = z.strictObject({
  registrationMode: RegistrationMode.optional(),
  singleUserMode: z.boolean().optional(),
});
export type AuthSettingsPatch = z.infer<typeof AuthSettingsPatch>;
export const AdminUser = z.object({
  id,
  login: name,
  role: Role,
  disabled: z.boolean(),
  updatedAt: n,
  createdAt: n.nullable(),
  activeSessions: n,
});
export type AdminUser = z.infer<typeof AdminUser>;
export const AdminUserInput = z.strictObject({
  login: NewLogin,
  password: NewPassword,
  role: Role.default("user"),
});
export type AdminUserInput = z.input<typeof AdminUserInput>;
export const AdminUserPatch = z.strictObject({
  role: Role.optional(),
  disabled: z.boolean().optional(),
  password: NewPassword.optional(),
});
export type AdminUserPatch = z.infer<typeof AdminUserPatch>;
export const PasswordChange = z.strictObject({ currentPassword: name, newPassword: NewPassword });
export type PasswordChange = z.infer<typeof PasswordChange>;
export const DeviceSession = z.object({
  id,
  deviceId: name,
  deviceName: z.string().nullable(),
  ip: z.string().nullable(),
  createdAt: n.nullable(),
  lastSeenAt: n.nullable(),
  expiresAt: n,
  current: z.boolean(),
});
export type DeviceSession = z.infer<typeof DeviceSession>;
export const DeviceSessions = z.object({ items: DeviceSession.array() });
export type DeviceSessions = z.infer<typeof DeviceSessions>;
export const RevokeResult = z.object({ revoked: n });
export type RevokeResult = z.infer<typeof RevokeResult>;
export const Invite = z.object({
  id,
  codePrefix: name,
  role: Role,
  note: z.string().nullable(),
  maxUses: z.int().positive(),
  usedCount: n,
  expiresAt: n.nullable(),
  revokedAt: n.nullable(),
  createdAt: n,
  active: z.boolean(),
});
export type Invite = z.infer<typeof Invite>;
export const InviteInput = z.strictObject({
  role: Role.default("user"),
  maxUses: z.int().min(1).max(1000).default(1),
  expiresInHours: z.int().min(1).max(24 * 365).optional(),
  note: z.string().trim().max(100).optional(),
});
export type InviteInput = z.input<typeof InviteInput>;
export const InviteCreated = Invite.extend({ code: name });
export type InviteCreated = z.infer<typeof InviteCreated>;
export const Register = z.object({
  login: NewLogin,
  password: NewPassword,
  inviteCode: z.string().trim().max(64).optional(),
  deviceId: name,
  deviceName,
  mode: z.enum(["cookie", "bearer"]).optional(),
});
export type Register = z.infer<typeof Register>;
export const Auth = z.object({
  user: User,
  expiresAt: n,
  token: name.optional(),
  csrfToken: name.optional(),
});
export type Auth = z.infer<typeof Auth>;
export const SourceKind = z.enum(["local", "openlist", "webdav", "onedrive", "asmrone"]);
export type SourceKind = z.infer<typeof SourceKind>;
export const AsmrOneConfig = z.strictObject({
  codes: z.array(z.string().regex(/^RJ\d{6,10}$/i)).optional(),
  query: name.optional(),
  subtitleOnly: z.boolean().optional(),
  maxWorks: z.int().min(1).max(100).optional(),
  baseUrls: z.array(z.url()).nonempty().optional(),
});
export type AsmrOneConfig = z.infer<typeof AsmrOneConfig>;
export const SourceConfig = z
  .object({
    ...AsmrOneConfig.shape,
    titleSearch: z.boolean().optional(),
    autoSubtitles: z.boolean().optional(),
  })
  .catchall(z.json());
export type SourceConfig = z.infer<typeof SourceConfig>;
// Custom provider names remain valid for dynamically registered adapters.
const providerKind = SourceKind.or(name);
export const SourceInput = z.object({
  name,
  kind: providerKind,
  root: z.string(),
  config: SourceConfig,
  credentials: obj.optional(),
  delivery: z.enum(["auto", "proxy", "redirect"]),
});
export type SourceInput = z.infer<typeof SourceInput>;
export const Source = z.object({
  id,
  name,
  kind: providerKind,
  enabled: z.boolean(),
  mirrorCount: n.optional(),
  rootLabel: z.string().optional(),
  workCount: n.default(0).meta({ readOnly: true }),
  config: SourceConfig.optional(),
  delivery: SourceInput.shape.delivery,
  lastSuccessAt: n.nullable(),
  status: name.optional(),
});
export type Source = z.infer<typeof Source>;
export const Scan = z.object({
  id,
  sourceId: id,
  generation: n,
  state,
  seen: n,
  added: n,
  errors: n,
  errorCode: name.optional(),
});
export type Scan = z.infer<typeof Scan>;
export const Tag = z.object({ id, name });
export type Tag = z.infer<typeof Tag>;
export const Circle = z.object({ id, name });
export type Circle = z.infer<typeof Circle>;
export const VA = z.object({ id, name });
export type VA = z.infer<typeof VA>;
export const Subtitle = z.object({
  id,
  format: z.enum(["lrc", "vtt", "srt"]),
  lang: name.nullable(),
  offsetMs: z.int(),
});
export type Subtitle = z.infer<typeof Subtitle>;
export const Cue = z.object({ startMs: n, endMs: n, text: z.string() });
export type Cue = z.infer<typeof Cue>;
export const Track = z.object({
  id,
  workId: id,
  title: name,
  discNo: n,
  sortNo: n,
  mime: name,
  sizeBytes: n,
  durationMs: n.nullable(),
  state: availability,
  subtitles: Subtitle.array(),
});
export type Track = z.infer<typeof Track>;
export const PlaybackProgress = z.object({
  workId: id,
  trackId: id,
  positionMs: n,
  completed: z.boolean(),
  version: n,
  updatedAt: n,
  deviceId: name,
});
export type PlaybackProgress = z.infer<typeof PlaybackProgress>;
export const ProgressInput = z.object({
  positionMs: n,
  completed: z.boolean(),
  trackVersion: n,
  resumeVersion: n,
});
export type ProgressInput = z.infer<typeof ProgressInput>;
export const WorkResume = z.object({ workId: id, trackId: id, version: n, updatedAt: n });
export type WorkResume = z.infer<typeof WorkResume>;
export const Work = z.object({
  id,
  sourceId: id,
  title: name,
  externalCode: z
    .string()
    .regex(/^(RJ|VJ|BJ)\d{6,10}$/)
    .nullable(),
  summary: z.string().nullable(),
  releaseDate: z.iso.date().nullable(),
  rating: name.nullable(),
  confidence: score,
  state: availability,
  revision: n,
  tags: Tag.array(),
  vas: VA.array(),
  circles: Circle.array(),
  tracks: Track.array().optional(),
  lockedFields: name.array().optional(),
  favorite: z.boolean(),
  resume: WorkResume.nullable(),
});
export type Work = z.infer<typeof Work>;
export const ScrapeJob = z.object({
  id,
  workId: id,
  state: state.or(z.enum(["retry_wait", "needs_review"])),
  attempts: n,
  nextRunAt: n,
  errorCode: name.optional(),
  candidates: obj.array().optional(),
  confidence: score.optional(),
});
export type ScrapeJob = z.infer<typeof ScrapeJob>;
export const Favorite = z.object({ workId: id, createdAt: n });
export type Favorite = z.infer<typeof Favorite>;
export const PlaylistItem = z.object({
  id,
  title: name.optional(),
  workId: id.optional(),
  trackId: id,
  ordinal: n,
  available: z.boolean(),
});
export type PlaylistItem = z.infer<typeof PlaylistItem>;
export const Playlist = z.object({ id, name, revision: n, items: PlaylistItem.array() });
export type Playlist = z.infer<typeof Playlist>;
export const ApiError = z.object({
  code: name,
  message: name,
  requestId: name,
  retryable: z.boolean(),
  details: z.json().optional(),
});
export type ApiError = z.infer<typeof ApiError>;
export const Cursor = z.object({ filterHash: name, sort: name, last: z.json(), id });
export type Cursor = z.infer<typeof Cursor>;
export const PageQuery = z.object({
  cursor: name.optional(),
  limit: z.int().min(1).max(100).default(30),
});
export type PageQuery = z.infer<typeof PageQuery>;
export const ScanInput = z.object({ mode: z.enum(["full", "incremental"]) });
export type ScanInput = z.infer<typeof ScanInput>;
export const ScrapeInput = z.object({
  subtitles: z.boolean().optional(),
  providers: name.array().optional(),
  fields: name.array().optional(),
});
export type ScrapeInput = z.infer<typeof ScrapeInput>;
export const MetadataInput = z.object({
  reviewJobId: id.optional(),
  fields: obj,
  lockedFields: name.array(),
  revision: n,
});
export type MetadataInput = z.infer<typeof MetadataInput>;
export const PlaylistInput = z.object({ name });
export type PlaylistInput = z.infer<typeof PlaylistInput>;
export const OrderInput = z.object({ itemIds: id.array() });
export type OrderInput = z.infer<typeof OrderInput>;
export const ItemInput = z.object({ trackId: id });
export type ItemInput = z.infer<typeof ItemInput>;
export const ProgressResult = z.object({ progress: PlaybackProgress, resume: WorkResume });
export type ProgressResult = z.infer<typeof ProgressResult>;
export const Cues = z.object({ lang: name.nullable(), offsetMs: z.int(), cues: Cue.array() });
export type Cues = z.infer<typeof Cues>;
export const Entry = z.object({ key: name, name, directory: z.boolean() });
export type Entry = z.infer<typeof Entry>;
export const OAuthStart = z.object({ url: z.url() });
export type OAuthStart = z.infer<typeof OAuthStart>;
export const Probe = z.object({
  range: z.boolean(),
  stableIds: z.boolean(),
  directLink: z.boolean(),
  requiresHeaders: z.boolean(),
});
export type Probe = z.infer<typeof Probe>;
export const page = <T extends z.ZodType>(item: T) =>
  z.object({ items: item.array(), nextCursor: name.nullable() });
export const DiscoverSources = z.object({
  hasConfigured: z.boolean(),
  items: z.array(z.object({ id, name, subtitleOnly: z.boolean(), mirrorCount: n })),
});
export type DiscoverSources = z.infer<typeof DiscoverSources>;
export const DiscoverQuery = z.strictObject({
  q: z.string().trim().max(512).optional(),
  page: z.coerce.number().int().positive().optional(),
  pageSize: z.coerce.number().int().min(1).max(40).optional(),
  order: z
    .enum([
      "release",
      "dl_count",
      "rate_average_2dp",
      "create_date",
      "review_count",
      "price",
      "random",
    ])
    .optional(),
  sort: z.enum(["desc", "asc"]).optional(),
  subtitle: z.enum(["0", "1"]).optional(),
});
export type DiscoverQuery = z.infer<typeof DiscoverQuery>;
export const DiscoverMedia = z.strictObject({
  workId: z.string().regex(/^\d+$/),
  hash: z.string().regex(/^[\w/-]{1,128}$/),
});
export const DiscoverWork = z.object({
  code: name,
  id: n,
  title: name,
  circle: name.nullable(),
  vas: name.array(),
  tags: name.array(),
  releaseDate: z.string().nullable(),
  rating: name.nullable(),
  duration: z.number().nullable(),
  hasSubtitle: z.boolean(),
  coverPath: name,
});
export type DiscoverWork = z.infer<typeof DiscoverWork>;
export const DiscoverNode = z.object({
  hash: z.string().nullable(),
  type: z.enum(["folder", "audio", "text", "image", "other"]),
  title: z.string(),
  duration: z.number().nullable(),
  size: n.nullable(),
  streamPath: name.nullable(),
  subtitlePath: name.nullable(),
  get children(): z.ZodArray<typeof DiscoverNode> {
    return z.array(DiscoverNode);
  },
});
export type DiscoverNode = z.infer<typeof DiscoverNode>;
export const DiscoverDetail = DiscoverWork.extend({
  summary: z.string().nullable(),
  tracks: DiscoverNode.array(),
});
export type DiscoverDetail = z.infer<typeof DiscoverDetail>;
export const DiscoverPage = z.object({
  items: DiscoverWork.array(),
  page: n,
  pageSize: n,
  total: n.nullable(),
});
export type DiscoverPage = z.infer<typeof DiscoverPage>;

const language = z.string().trim().regex(/^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*$/);
const providerFields = z.strictObject({
  name: z.string().trim().min(1),
  protocol: z.enum(["openai", "anthropic"]),
  baseUrl: z.url({ protocol: /^https?$/ }).refine((s) => {
    const u = new URL(s);
    return !u.username && !u.password && !u.hash && !u.search;
  }),
  model: z.string().trim().min(1),
  targetLang: language,
  systemPrompt: z.string().nullable(),
  temperature: z.number().min(0).max(2),
  batchSize: z.int().min(1).max(100),
  enabled: z.boolean(),
  isDefault: z.boolean(),
});
const apiKey = z.string().trim().regex(/^[!-~]+$/).meta({ writeOnly: true });
export const TranslationProviderInput = providerFields.extend({
  apiKey,
  targetLang: language.default("zh-CN"),
  systemPrompt: providerFields.shape.systemPrompt.default(null),
  temperature: providerFields.shape.temperature.default(0.2),
  batchSize: providerFields.shape.batchSize.default(35),
  enabled: z.boolean().default(true),
  isDefault: z.boolean().default(false),
});
export const TranslationProviderPatch = providerFields.extend({ apiKey }).partial();
export const TranslationProvider = providerFields.extend({ id, updatedAt: n, hasApiKey: z.literal(true) });
export const TranslationProviders = z.object({ items: TranslationProvider.array() });
export const TranslationStatus = z.object({
  configured: z.boolean(),
  defaultProviderId: id.nullable(),
  defaultTargetLang: language,
  providers: TranslationProvider.pick({
    id: true, name: true, protocol: true, model: true, targetLang: true, isDefault: true,
  }).strip().array(),
});
export const TranslationTest = z.object({ ok: z.literal(true), latencyMs: n, sampleOutput: name, model: name });
export const TranslateInput = z.strictObject({
  targetLang: language.optional(),
  providerId: id.optional(),
  force: z.boolean().optional(),
  cacheOnly: z.boolean().optional(),
});
export const DiscoverTranslateInput = TranslateInput.extend({
  sourceId: z.string().optional(),
  workId: z.union([DiscoverMedia.shape.workId, n]),
  hash: DiscoverMedia.shape.hash,
});
export const TranslationResult = z.union([
  z.object({ targetLang: language, cached: z.literal(false), cues: z.null() }),
  z.object({
    targetLang: language, cached: z.boolean(), providerName: name, model: name,
    cues: Cue.extend({ translation: z.string() }).array(),
  }),
]);
export type TranslationProviderInput = z.infer<typeof TranslationProviderInput>;
export type TranslationProviderPatch = z.infer<typeof TranslationProviderPatch>;
export type TranslationProvider = z.infer<typeof TranslationProvider>;
export type TranslationProviders = z.infer<typeof TranslationProviders>;
export type TranslationStatus = z.infer<typeof TranslationStatus>;
export type TranslationTest = z.infer<typeof TranslationTest>;
export type TranslateInput = z.infer<typeof TranslateInput>;
export type DiscoverTranslateInput = z.infer<typeof DiscoverTranslateInput>;
export type TranslationResult = z.infer<typeof TranslationResult>;

const asrFields = providerFields.pick({
  name: true, baseUrl: true, model: true, enabled: true, isDefault: true,
}).extend({
  language: language.nullable(),
  prompt: z.string().nullable(),
  responseFormat: z.enum(["verbose_json", "vtt", "srt", "json"]),
  maxFileBytes: z.int().min(1048576).max(536870912),
});
const asrKey = z.string().trim().regex(/^[!-~]*$/).meta({ writeOnly: true });
export const AsrProviderInput = asrFields.extend({
  apiKey: asrKey.default(""),
  language: language.nullable().or(z.literal("")).default(null),
  prompt: z.string().nullable().default(null),
  responseFormat: asrFields.shape.responseFormat.default("verbose_json"),
  maxFileBytes: asrFields.shape.maxFileBytes.default(26214400),
  enabled: z.boolean().default(true),
  isDefault: z.boolean().default(false),
});
export const AsrProviderPatch = asrFields.extend({
  apiKey: asrKey, language: asrFields.shape.language.or(z.literal("")),
}).partial();
export const AsrProvider = asrFields.extend({ id, updatedAt: n, hasApiKey: z.boolean() });
export const AsrProviders = z.object({ items: AsrProvider.array() });
export const AsrStatus = z.object({
  configured: z.boolean(), defaultProviderId: id.nullable(),
  providers: AsrProvider.pick({
    id: true, name: true, model: true, language: true, maxFileBytes: true, isDefault: true,
  }).strip().array(),
});
export const AsrTest = z.object({ ok: z.literal(true), latencyMs: n, model: name, cueCount: n });
export const TranscribeInput = z.strictObject({
  providerId: id.optional(), language: language.nullish(), autoTranslate: z.boolean().optional(),
  targetLang: language.optional(), translationProviderId: id.optional(),
});
export const WorkTranscribeInput = TranscribeInput.extend({ force: z.boolean().optional() });
export const DiscoverTranscribeInput = TranscribeInput.extend({
  sourceId: z.string().optional(),
  workId: DiscoverTranslateInput.shape.workId, hash: DiscoverMedia.shape.hash,
});
export const AsrJob = z.object({
  id, workId: id.nullable(), trackId: id.nullable(), ephemeralKey: name.nullable(),
  providerId: id, language: name.nullable(), autoTranslate: z.boolean(),
  targetLang: language.nullable(), translationProviderId: id.nullable(),
  state: state.or(z.literal("translating")), subtitleId: id.nullable(),
  cacheHash: z.string().regex(/^[a-f0-9]{64}$/).nullable(), cueCount: n.nullable(),
  errorCode: name.nullable(), createdAt: n, updatedAt: n, finishedAt: n.nullable(),
});
export const AsrJobsQuery = PageQuery.extend({
  workId: id.optional(), trackId: id.optional(), ephemeralKey: name.optional(),
});
export const AsrJobs = z.object({ items: AsrJob.array(), nextCursor: name.nullable() });
export const WorkTranscribeResult = z.object({ workId: id, jobs: AsrJob.array(), skipped: n });
export type AsrProviderInput = z.infer<typeof AsrProviderInput>;
export type AsrProviderPatch = z.infer<typeof AsrProviderPatch>;
export type AsrProvider = z.infer<typeof AsrProvider>;
export type AsrProviders = z.infer<typeof AsrProviders>;
export type AsrStatus = z.infer<typeof AsrStatus>;
export type AsrTest = z.infer<typeof AsrTest>;
export type TranscribeInput = z.infer<typeof TranscribeInput>;
export type WorkTranscribeInput = z.infer<typeof WorkTranscribeInput>;
export type DiscoverTranscribeInput = z.infer<typeof DiscoverTranscribeInput>;
export type AsrJob = z.infer<typeof AsrJob>;
export type AsrJobsQuery = z.infer<typeof AsrJobsQuery>;
export type AsrJobs = z.infer<typeof AsrJobs>;
export type WorkTranscribeResult = z.infer<typeof WorkTranscribeResult>;

export const ProxyScope = z.enum(["asmrone","dlsite","translation","asr","cloud"]);
const rule = z.string().min(1).max(128);
export const ProxyRouting = z.strictObject({
 asmrone:rule,dlsite:rule,translation:rule,asr:rule,cloud:rule,bypassLocal:z.boolean()
});
export const ProxyRoutingPatch = ProxyRouting.partial();
const proxyFields = z.strictObject({
 name:z.string().trim().min(1).max(100),protocol:z.enum(["http","https","socks5"]),
 host:z.string().trim().min(1).max(253).regex(/^[a-zA-Z0-9.:[\]_-]+$/),
 port:z.int().min(1).max(65535),username:z.string().max(255).nullable().optional(),
 enabled:z.boolean(),isDefault:z.boolean()
});
export const ProxyServerInput = proxyFields.extend({
 password:z.string().min(1).max(1024).optional(), enabled:z.boolean().optional(),isDefault:z.boolean().optional()
});
export const ProxyServerPatch = ProxyServerInput.partial().extend({clearPassword:z.boolean().optional()});
export const ProxyServer = proxyFields.extend({id:z.string(),updatedAt:z.int(),hasAuth:z.boolean()});
export const ProxyServers = z.object({items:z.array(ProxyServer),routing:ProxyRouting,envProxy:z.boolean()});
export const ProxyTestInput = z.strictObject({targetUrl:z.url().optional()});
export const ProxyTest = z.object({ok:z.boolean(),latencyMs:z.int(),status:z.int().optional(),errorCode:z.string().optional()});
export type ProxyScope = z.infer<typeof ProxyScope>;
export type ProxyRouting = z.infer<typeof ProxyRouting>;
export type ProxyRoutingPatch = z.infer<typeof ProxyRoutingPatch>;
export type ProxyServerInput = z.infer<typeof ProxyServerInput>;
export type ProxyServerPatch = z.infer<typeof ProxyServerPatch>;
export type ProxyServer = z.infer<typeof ProxyServer>;
export type ProxyServers = z.infer<typeof ProxyServers>;
export type ProxyTestInput = z.infer<typeof ProxyTestInput>;
export type ProxyTest = z.infer<typeof ProxyTest>;

const models = {
  ProxyRouting,ProxyRoutingPatch,ProxyServerInput,ProxyServerPatch,ProxyServer,ProxyServers,ProxyTestInput,ProxyTest,
  AsrProviderInput,
  AsrProviderPatch,
  AsrProvider,
  AsrProviders,
  AsrStatus,
  AsrTest,
  TranscribeInput,
  WorkTranscribeInput,
  DiscoverSources,
  DiscoverTranscribeInput,
  AsrJob,
  AsrJobsQuery,
  AsrJobs,
  WorkTranscribeResult,
  TranslationProviderInput,
  TranslationProviderPatch,
  TranslationProvider,
  TranslationProviders,
  TranslationStatus,
  TranslationTest,
  TranslateInput,
  DiscoverTranslateInput,
  TranslationResult,
  SourceKind,
  SourceConfig,
  AsmrOneConfig,
  DiscoverWork,
  DiscoverPage,
  DiscoverNode,
  DiscoverDetail,
  Setup,
  MediaTicketInput,
  MediaTicket,
  Login,
  User,
  Auth,
  Role,
  RegistrationMode,
  AuthSettings,
  AuthSettingsPatch,
  AdminUser,
  AdminUserInput,
  AdminUserPatch,
  PasswordChange,
  DeviceSession,
  DeviceSessions,
  RevokeResult,
  Invite,
  InviteInput,
  InviteCreated,
  Register,
  SourceInput,
  Source,
  Scan,
  Tag,
  Circle,
  VA,
  Subtitle,
  Cue,
  Track,
  PlaybackProgress,
  ProgressInput,
  WorkResume,
  Work,
  ScrapeJob,
  Favorite,
  PlaylistItem,
  Playlist,
  ApiError,
  Cursor,
  PageQuery,
  ScanInput,
  ScrapeInput,
  MetadataInput,
  PlaylistInput,
  OrderInput,
  ItemInput,
  ProgressResult,
  Cues,
  Entry,
  OAuthStart,
  Probe,
};
export function buildOpenApiDocument() {
  const paths: Record<string, Record<string, unknown>> = {};
  const ref = (key: string) => ({ $ref: "#/components/schemas/" + key });
  const json = (schema: unknown) => ({ "application/json": { schema } });
  function route(
    method: string,
    path: string,
    out: string,
    input?: string,
    status = out ? 200 : 204,
  ) {
    const params: unknown[] = Array.from(path.matchAll(/\{(\w+)\}/g), (m) => ({
      name: m[1],
      in: "path",
      required: true,
      schema: path.startsWith("/discover/")
        ? { type: "string", pattern: m[1] === "code" ? "^(?:RJ\\d{6,10}|\\d+)$" : "^\\d+$" }
        : { type: "string", format: "uuid" },
    }));
    const list = out.startsWith("*"),
      media = out === "binary";
    if (list)
      for (const key of [
        "cursor",
        "limit",
        ...(path === "/asr/jobs" ? ["workId", "trackId", "ephemeralKey"] : []),
        ...(path === "/works"
          ? ["q", "sourceId", "tagId", "circleId", "vaId", "favorite", "sort"]
          : path.endsWith("/entries")
            ? ["parent"]
            : []),
      ])
        params.push({
          name: key,
          in: "query",
          schema:
            key === "limit"
              ? { type: "integer", minimum: 1, maximum: 100, default: 30 }
              : ["tagId", "vaId", "circleId"].includes(key)
                ? { type: "array", items: { type: "string" } }
                : { type: key === "favorite" ? "boolean" : "string" },
        });
    for (const key of path === "/oauth/callback"
      ? ["code", "state"]
      : path === "/me/progress"
        ? ["workId"]
        : [])
      params.push({ name: key, in: "query", required: true, schema: { type: "string" } });
    if (path.startsWith("/me/playlists/{") && method !== "get")
      params.push({ name: "If-Match", in: "header", required: true, schema: { type: "string" } });
    if (path.startsWith("/discover/")) {
      if (method !== "post" && path.startsWith("/discover/asmrone/"))
        params.push({ name: "sourceId", in: "query", schema: { type: "string" } });
      const query = path.endsWith("/works")
        ? DiscoverQuery
        : /\/(stream|subtitle)$/.test(path)
          ? DiscoverMedia
          : null;
      if (query)
        for (const [name, schema] of Object.entries(
          z.toJSONSchema(query, { io: "input" }).properties ?? {},
        ))
          params.push({ name, in: "query", required: query === DiscoverMedia, schema });
    } else if (path.endsWith("/stream"))
      params.push({
        name: "delivery",
        in: "query",
        schema: { type: "string", enum: ["proxy", "auto"] },
      });
    if (media)
      for (const key of ["Range", "If-Range"])
        params.push({ name: key, in: "header", schema: { type: "string" } });
    const response = {
      description: "Success",
      ...(out && method !== "head"
        ? {
            content: media
              ? { "application/octet-stream": { schema: { type: "string", format: "binary" } } }
              : json(
                  list
                    ? {
                        type: "object",
                        required: ["items", "nextCursor"],
                        properties: {
                          items: { type: "array", items: ref(out.slice(1)) },
                          nextCursor: { type: ["string", "null"] },
                        },
                      }
                    : ref(out),
                ),
          }
        : {}),
    };
    (paths[path] ??= {})[method] = {
      parameters: params,
      ...(media ? { security: [{ bearer: [] }, { cookie: [] }, { ticket: [] }] } : {}),
      ...(input ? { requestBody: { required: true, content: json(ref(input)) } } : {}),
      ...(["/auth/setup", "/auth/login", "/auth/register", "/health", "/openapi.json", "/auth/status"].includes(path)
        ? { security: [] }
        : {}),
      responses: {
        [status]: response,
        ...(path.endsWith("/stream") && method === "get"
          ? {
              206: response,
              ...(!path.startsWith("/discover/")
                ? { 302: { description: "Temporary download" } }
                : {}),
              416: { description: "Range not satisfiable" },
            }
          : {}),
        ...(path.endsWith("/cover") ? { 304: { description: "Not modified" } } : {}),
        default: { description: "Error", content: json(ref("ApiError")) },
      },
    };
  }
  route("get", "/discover/sources", "DiscoverSources");
  const discover = "/discover/asmrone";
  route("get", discover + "/works", "DiscoverPage");
  route("get", discover + "/works/{code}", "DiscoverDetail");
  route("get", discover + "/subtitle", "Cues");
  const proxies = "/admin/proxies";
  route("get", proxies, "ProxyServers");
  route("post", proxies, "ProxyServer", "ProxyServerInput", 201);
  route("patch", proxies+"/routing", "ProxyRouting", "ProxyRoutingPatch");
  route("patch", proxies+"/{id}", "ProxyServer", "ProxyServerPatch");
  route("delete", proxies+"/{id}", "");
  route("post", proxies+"/{id}/test", "ProxyTest", "ProxyTestInput");
  const asr = "/admin/asr/providers";
  route("get", asr, "AsrProviders");
  route("post", asr, "AsrProvider", "AsrProviderInput", 201);
  route("patch", asr + "/{id}", "AsrProvider", "AsrProviderPatch");
  route("delete", asr + "/{id}", "");
  route("post", asr + "/{id}/test", "AsrTest");
  route("get", "/asr/status", "AsrStatus");
  route("post", "/tracks/{id}/transcribe", "AsrJob", "TranscribeInput", 202);
  route("post", "/works/{id}/transcribe", "WorkTranscribeResult", "WorkTranscribeInput", 202);
  route("post", discover + "/transcribe", "AsrJob", "DiscoverTranscribeInput", 202);
  route("get", "/asr/jobs", "*AsrJob");
  route("get", "/asr/jobs/{id}", "AsrJob");
  route("post", "/asr/jobs/{id}/cancel", "AsrJob");
  route("post", "/asr/jobs/{id}/translate", "TranslationResult", "TranslateInput");
  route("get", "/asr/jobs/{id}/cues", "Cues");
  const providers = "/admin/translation/providers";
  route("get", providers, "TranslationProviders");
  route("post", providers, "TranslationProvider", "TranslationProviderInput", 201);
  route("patch", providers + "/{id}", "TranslationProvider", "TranslationProviderPatch");
  route("delete", providers + "/{id}", "");
  route("post", providers + "/{id}/test", "TranslationTest");
  route("get", "/translation/status", "TranslationStatus");
  route("post", "/subtitles/{id}/translate", "TranslationResult", "TranslateInput");
  route("post", discover + "/subtitle/translate", "TranslationResult", "DiscoverTranslateInput");
  for (const method of ["get", "head"]) {
    route(method, discover + "/cover/{id}", "binary");
    route(method, discover + "/stream", "binary");
  }
  route("get", "/health", "Health");
  route("get", "/openapi.json", "Document");
  route("get", "/auth/status", "AuthStatus");
  route("get", "/scrape-jobs", "*ScrapeJob");
  route("post", "/auth/setup", "User", "Setup", 201);
  route("post", "/auth/login", "Auth", "Login");
  route("post", "/media/ticket", "MediaTicket", "MediaTicketInput");
  route("post", "/auth/logout", "");
  route("get", "/auth/me", "User");
  route("post", "/auth/register", "Auth", "Register", 201);
  route("post", "/auth/password", "", "PasswordChange");
  route("get", "/me/sessions", "DeviceSessions");
  route("delete", "/me/sessions/{id}", "");
  route("post", "/me/sessions/revoke-others", "RevokeResult");
  route("get", "/admin/users", "*AdminUser");
  route("post", "/admin/users", "AdminUser", "AdminUserInput", 201);
  route("patch", "/admin/users/{id}", "AdminUser", "AdminUserPatch");
  route("delete", "/admin/users/{id}", "");
  route("get", "/admin/auth/settings", "AuthSettings");
  route("patch", "/admin/auth/settings", "AuthSettings", "AuthSettingsPatch");
  route("get", "/admin/invites", "*Invite");
  route("post", "/admin/invites", "InviteCreated", "InviteInput", 201);
  route("delete", "/admin/invites/{id}", "");
  route("get", "/work-sources", "*Tag");
  route("get", "/sources", "*Source");
  route("post", "/sources", "Source", "SourceInput", 201);
  route("get", "/sources/{id}", "Source");
  route("patch", "/sources/{id}", "Source", "SourcePatch");
  route("delete", "/sources/{id}", "");
  route("post", "/sources/{id}/probe", "Probe");
  route("get", "/sources/{id}/entries", "*Entry");
  route("post", "/sources/{id}/oauth/start", "OAuthStart");
  route("get", "/oauth/callback", "Source");
  route("post", "/sources/{id}/oauth/revoke", "");
  route("post", "/sources/{id}/scans", "Scan", "ScanInput", 202);
  route("get", "/scans/{id}", "Scan");
  route("post", "/scans/{id}/cancel", "Scan");
  route("post", "/works/{id}/scrape", "ScrapeJob", "ScrapeInput", 202);
  route("get", "/scrape-jobs/{id}", "ScrapeJob");
  route("post", "/scrape-jobs/{id}/cancel", "ScrapeJob");
  route("patch", "/works/{id}/metadata", "Work", "MetadataInput");
  route("get", "/works", "*Work");
  route("get", "/works/{id}", "Work");
  route("get", "/tags", "*Tag");
  route("get", "/vas", "*VA");
  route("get", "/circles", "*Circle");
  route("get", "/tracks/{id}/stream", "binary");
  route("head", "/tracks/{id}/stream", "binary");
  route("get", "/works/{id}/cover", "binary");
  route("head", "/works/{id}/cover", "binary");
  route("get", "/subtitles/{id}/cues", "Cues");
  route("get", "/me/resume", "*WorkResume");
  route("get", "/me/progress", "ProgressList");
  route("put", "/me/progress/{trackId}", "ProgressResult", "ProgressInput");
  route("get", "/me/favorites", "*Favorite");
  route("put", "/me/favorites/{workId}", "");
  route("delete", "/me/favorites/{workId}", "");
  route("get", "/me/playlists", "*Playlist");
  route("post", "/me/playlists", "Playlist", "PlaylistInput", 201);
  route("get", "/me/playlists/{id}", "Playlist");
  route("patch", "/me/playlists/{id}", "Playlist", "PlaylistInput");
  route("delete", "/me/playlists/{id}", "");
  route("post", "/me/playlists/{id}/items", "Playlist", "ItemInput");
  route("delete", "/me/playlists/{id}/items/{itemId}", "Playlist");
  route("put", "/me/playlists/{id}/order", "Playlist", "OrderInput");
  return {
    openapi: "3.1.0",
    info: { title: "Murmur", version: "1.0.0" },
    servers: [{ url: "/api/v1" }],
    paths,
    security: [{ bearer: [] }, { cookie: [] }],
    components: {
      securitySchemes: {
        ticket: { type: "apiKey", in: "query", name: "ticket" },
        bearer: { type: "http", scheme: "bearer" },
        cookie: { type: "apiKey", in: "cookie", name: "session" },
      },
      schemas: Object.fromEntries(
        Object.entries({
          ...models,
          Health: z.object({ ok: z.boolean() }),
          Document: obj,
          AuthStatus,
          SourcePatch: SourceInput.partial().extend({ enabled: z.boolean().optional() }),
          ProgressList: z.object({
            items: PlaybackProgress.array(),
            resume: WorkResume.nullable(),
          }),
        }).map(([k, s]) => [
          k,
          JSON.parse(
            JSON.stringify(z.toJSONSchema(s, { io: "input" }))
              .replaceAll('"$ref":"#"', '"$ref":"#/components/schemas/' + k + '"')
              .replaceAll('"#/$defs/', '"#/components/schemas/' + k + "/$defs/"),
          ),
        ]),
      ),
    },
  };
}
