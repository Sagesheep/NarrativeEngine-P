// ─── LLM / AI Configuration ───────────────────────────────────────────────

import type { LocaleCode } from '../i18n/types';

export type ApiFormat = 'openai' | 'ollama' | 'claude' | 'gemini' | 'comfyui' | 'openrouter';

/**
 * Native ComfyUI image-generation settings (scene images, NPC portraits and location
 * illustrations — all routed through the server's ComfyUI provider). Attached to an
 * image-role LLMProvider whose apiFormat is 'comfyui'. When customWorkflowJson is
 * blank the server falls back to a built-in basic txt2img graph. The provider's
 * modelName is the checkpoint name substituted into that built-in graph (%model%).
 */
export type ComfyUiSettings = {
    customWorkflowJson?: string;
    steps?: number;
    cfgScale?: number;
    sampler?: string;
    scheduler?: string;
    denoisingStrength?: number;
};

export type AiTier = 'lite' | 'pro' | 'max';

/** Story-column typography (separate from uiScale). See components/chat/readingPrefs.ts. */
export type ReadingFont = 'serif' | 'sans';
export type ReadingLeading = 'tight' | 'normal' | 'relaxed';
export type ReadingWidth = 'narrow' | 'standard' | 'wide' | 'full';
export type ReadingAlign = 'left' | 'center' | 'right';
/** Story text colours as #rrggbb. An absent key keeps the theme's own colour. */
export type StoryTextColors = {
    text?: string; dialogue?: string; singleQuote?: string; bracket?: string; bold?: string; italic?: string; name?: string;
};

export type ThinkingEffort = 'off' | 'low' | 'medium' | 'high' | 'max';

/** Processing tier on hosts that sell one (NanoGPT, OpenRouter). Unset is the host default. */
export type ServiceTier = 'flex' | 'priority';

/** Preset slots that carry their own thinking level. Image generation has no thinking. */
export type ThinkingSlot = 'story' | 'summarizer' | 'utility' | 'auxiliary' | 'vision' | 'custom1' | 'custom2';

export type EndpointConfig = {
    endpoint: string;
    apiKey: string;
    modelName: string;
    apiFormat?: ApiFormat;
    /** Effective thinking level for a request. On a config returned by the role getters
     *  (`getActive*Endpoint`) this is the preset slot's level; on a stored provider it is
     *  the deprecated provider-wide value (see `LLMProvider.thinkingEffort`). */
    thinkingEffort?: ThinkingEffort;
    /** The endpoint's maximum output tokens per response. Optional — unset means unknown,
     * and the thinking reserve stays conservative (see WORKORDER-thinking-token-floor §3.2).
     * This is an OUTPUT ceiling, not a context window; they are different and much different sizes. */
    maxOutputTokens?: number;
    /** NanoGPT / OpenRouter only: 'flex' is cheaper and slower, 'priority' faster
     *  and dearer. Ignored on other hosts. */
    serviceTier?: ServiceTier;
    /** See `LLMProvider.customBody`. */
    customBody?: string;
};

export type SamplingConfig = {
    temperature?: number;
    top_p?: number;
    top_k?: number;
    min_p?: number;
    frequency_penalty?: number;
    presence_penalty?: number;
    repetition_penalty?: number;
    dry_multiplier?: number;
    dry_base?: number;
    dry_allowed_length?: number;
    max_tokens?: number;
};

/**
 * Reusable LLM provider (two-tier model, ported from mobile). A preset references
 * one of these by id for each role (story / summarizer / image / utility / auxiliary).
 * Structurally a superset of EndpointConfig, so it can be passed to llmCall/testConnection
 * unchanged. The optional legacy `*AI` EndpointConfig fields are kept ONLY for migration;
 * new code reads providers via `*AIProviderId`.
 */
export type LLMProvider = {
    id: string;
    label: string;
    endpoint: string;
    apiKey: string;
    /** For apiFormat 'comfyui' this is the checkpoint name fed into the built-in txt2img graph. */
    modelName: string;
    streamingEnabled?: boolean;
    apiFormat?: ApiFormat;
    /** @deprecated Thinking is set per preset slot (`AIPreset.slotThinking`). Kept so stored
     *  values survive and seed the story slot on migration; it is still the last fallback
     *  when a slot has no level of its own. The role getters overwrite it on the copy they return. */
    thinkingEffort?: ThinkingEffort;
    /** The endpoint's maximum output tokens per response. Optional — unset means unknown,
     * and the thinking reserve stays conservative (see WORKORDER-thinking-token-floor §3.2).
     * This is an OUTPUT ceiling, not a context window; they are different and much different sizes. */
    maxOutputTokens?: number;
    /** Image providers only: the most prompt characters this model accepts. Unset falls
     *  back to DEFAULT_PORTRAIT_PROMPT_CHARS (services/npc/portraitPrompt.ts). */
    maxImagePromptChars?: number;
    /** NanoGPT / OpenRouter only: 'flex' is cheaper and slower, 'priority' faster
     *  and dearer. Ignored on other hosts. */
    serviceTier?: ServiceTier;
    /** JSON object text merged into every chat request body, last (like SillyTavern's
     *  additional parameters). A `null` value removes that field. Kept as text so a
     *  half-typed draft survives; text that does not parse to an object is ignored. */
    customBody?: string;
    /** Present only when apiFormat === 'comfyui'. Native ComfyUI image-generation config. */
    comfyUi?: ComfyUiSettings;
};

export type InjectionTrigger = 'reply' | 'swipe' | 'continue';
/** Which generation a card is sent to. `story` = the story AI (chat placement by
 *  role/depth/mode). The others are helper prompts: the card's text is added in a
 *  fixed slot ahead of that prompt's output format (services/turn/promptAddenda.ts). */
export type InjectionTarget = 'story' | 'director' | 'recommender';
export type PromptInjection = {
    /** Absent = `story`, so every card saved before targets existed keeps its behaviour. */
    target?: InjectionTarget;
    id: string;
    name: string;
    enabled: boolean;
    role: 'system' | 'user' | 'assistant';
    content: string;
    depth: number;
    /** Array order breaks ties at the same depth. */
    triggers: InjectionTrigger[];
    mode: 'message' | 'prefill' | 'reasoning';
};

/** Prompt Modification: a campaign's own text for one built-in prompt
 *  (services/prompts/promptRegistry.ts). `baseHash` fingerprints the built-in
 *  text it was written against, so the editor can say when that text changed. */
export type PromptOverride = {
    text: string;
    baseHash: string;
    updatedAt?: number;
};

export type AIPreset = {
    /** Legacy preset injections: retained only for explicit copying into a campaign. */
    promptInjections?: PromptInjection[];
    id: string;
    name: string;
    // Two-tier (new) — references into settings.providers
    storyAIProviderId: string;
    summarizerAIProviderId?: string;
    utilityAIProviderId?: string;
    auxiliaryAIProviderId?: string;
    imageAIProviderId?: string;
    /** Vision AI — reads an attached image and writes it back as text (visual profile
     *  + appearance prose). Optional: unset means the "Read Image" action is unavailable.
     *  Must point at a multimodal model; see services/vision/describeImage.ts. */
    visionAIProviderId?: string;
    /** Two spare slots the player can point any step at (see `stepRoutes`). */
    customAI1ProviderId?: string;
    customAI2ProviderId?: string;
    /** Optional display names for the custom slots, e.g. "Seal AI". */
    customAI1Name?: string;
    customAI2Name?: string;
    /** Per-step model routing: tracking label -> slot. A step with no entry keeps
     *  the slot its code picks; a route to an empty slot falls back the same way.
     *  See services/llm/stepRouting.ts. */
    stepRoutes?: Partial<Record<string, 'story' | 'summarizer' | 'utility' | 'auxiliary' | 'custom1' | 'custom2'>>;
    /** Thinking level per slot. Unset for a slot means the provider's legacy level.
     *  A per-call `thinkingEffort` (e.g. `'off'` on short JSON calls) still wins. */
    slotThinking?: Partial<Record<ThinkingSlot, ThinkingEffort>>;
    sampling?: SamplingConfig;
    // Legacy inline endpoint configs — kept ONLY for one-time migration; ignored after migration runs.
    storyAI?: EndpointConfig;
    imageAI?: EndpointConfig;
    summarizerAI?: EndpointConfig;
    utilityAI?: EndpointConfig;
    auxiliaryAI?: EndpointConfig;
};

export type ProviderConfig = {
    id: string;
    label: string;
    endpoint: string;
    apiKey: string;
    modelName: string;
};

export type AppSettings = {
    presets: AIPreset[];
    activePresetId: string;
    contextLimit: number;
    debugMode?: boolean;
    theme?: 'light' | 'dark' | 'system';
    combatEffects?: 'off' | 'subtle' | 'enhanced';
    locale?: LocaleCode;             // UI chrome language. Defaults to the browser language on first run, then never auto-changes. Independent of narration language (Phase 3).
    showReasoning?: boolean;
    /** @deprecated Unread since 2026-10-05: Deep Archive Search is switched in Block View (`deepScan`). Kept so stored settings load. */
    deepContextSearch?: boolean;
    /** @deprecated No effect since f03e6c7 (per-turn divergence extraction removed); its toggle was removed 2026-10-07. Kept so stored settings load. */
    autoExtractDivergences?: boolean;
    divergenceTokenBudget?: number;
    divergenceScanBudget?: number;
    autoCondenseEnabled?: boolean;
    condenseAggressiveness?: 'tight' | 'smart' | 'deep';
    autoArchiveStaleNPCsTurns?: number;
    rulesBudgetPct?: number;               // fraction of context limit for rules RAG, default 0.10
    autoGenerateRuleKeywords?: boolean;    // default true; false = header+bold extraction only
    storyTimeoutSeconds?: number;          // streaming AI idle deadline, 30-3600 seconds (default 600)
    /**
     * Which model the after-turn background jobs use (scene importance, event extraction,
     * witness capture, NPC name check, chapter seal). 'story' = the Story model (the
     * behaviour before this setting existed); 'cheaper' = Utility or Summarizer first,
     * Story only when neither is set. Undefined = the player has not chosen yet: runs
     * as 'story', and the chat box offers the choice (BackgroundModelPrompt).
     */
    backgroundModel?: 'story' | 'cheaper';
    sealTimeoutSeconds?: number;           // chapter seal call deadline, 60-3600 seconds (default 480)
    /** @deprecated No reader since 6969e90 (utility calls use fixed timeouts, llm/timeouts.ts); its controls were removed 2026-10-07. Kept so stored settings load. */
    utilityTimeoutSeconds?: number;
    verboseUtilityLogging?: boolean;
    /** @deprecated Unread since 2026-10-05: the Archive Planner is switched in Block View (`planner`). Kept so stored settings load. */
    enableArchivePlanner?: boolean;
    retrievalAlgorithm?: 'classic' | 'idf-rrf';
    loreDepth?: 'lean' | 'balanced' | 'deep';  // lore RAG ceiling as a share of contextLimit + relevance-floor leniency; default 'balanced' (services/lore/loreBudget.ts)
    /** Lore page: the Context Recommender reads AI-written index lines (`LoreChunk.aiSummary`) instead of the heuristic summary. Default false. */
    aiLoreIndex?: boolean;
    /** Lore page: when the recommender's lore index is over `aiLoreShortlistTokens`, send only the top 50 keyword matches. Default false. */
    aiLoreShortlist?: boolean;
    /** Token size of the lore index above which the shortlist applies. Default 4000. */
    aiLoreShortlistTokens?: number;
    /** Tokens past scenes may use per turn: any whole number from 500, default 3000, capped at contextLimit when used. See archive-memory/recallBudget.ts. */
    sceneRecallBudget?: number;
    /** Context Allocation screen: custom share of `contextLimit` per prompt part, as a percentage
     *  (0–100). An absent row is Automatic (today's rule). Rules lives in `rulesBudgetPct`.
     *  See services/payload/contextAllocation.ts. */
    contextAllocation?: Partial<Record<'currentScene' | 'npcs' | 'recall' | 'facts' | 'lore' | 'state' | 'olderHistory' | 'reply', number>>;
    archiveRecallDepth?: 'lean' | 'standard' | 'deep';  // archive recall ceiling; default 'standard' (desktop). 'lean' = mobile parity (3/4/5)
    matureMode?: boolean;            // default false; gates mature-tier NPC traits/wants (NPC Agency Phase 2)
    /** WO-C §9.3 (C2) — feature flag for the optional AI adaptation pass on SillyTavern card
     *  import. Default OFF: when unset/false the import UI offers no AI option and makes no model
     *  call. When ON, the Review step requires an explicit Living-world / Direct choice. */
    stImportAdaptation?: boolean;
    /** Project 2 — per-module on/off for prompt contributions (built-ins and mods), keyed by
     *  module id. Global rather than per-campaign by design (see 00_PLAN.md D4): toggling a
     *  module affects every campaign, including saves in progress. An absent key means enabled,
     *  so an empty map is today's behaviour. Structural modules ignore this entirely — a stale
     *  or corrupt entry can never delete the player's own message from the prompt. */
    moduleEnabled?: Record<string, boolean>;
    /** Optional per-module output-token caps, keyed by contribution/module id. */
    moduleTokens?: Record<string, number>;
    /** Phase 6.2 — the user's chosen load order for installed mods, as an
     *  array of mod ids ascending. The server's topological sort uses this
     *  as the primary tiebreak (before `manifest.loadOrder`); the dependency
     *  graph is still a hard constraint, so a mod cannot be ordered before
     *  something it depends on. Absent or empty = manifest default. Mods
     *  not listed fall back to `loadOrder` then `id` among themselves. */
    modLoadOrder?: string[];
    aiTier?: AiTier;                 // 'lite' | 'pro' | 'max' — gates which turn stages run (Phase 4)
    uiScale?: number;                // 0.7–1.3, default 1.0 — global UI zoom (ported from mobile settings)
    /** Story reading area, independent of uiScale (which zooms the whole UI).
     *  Projected as CSS variables on `.story-journal`; see readingPrefs.ts. */
    readingFont?: ReadingFont;       // default 'serif'
    readingSize?: number;            // px, 13–24, default 17
    readingLeading?: ReadingLeading; // line height 1.4 / 1.55 / 1.75, default 'normal'
    readingWidth?: ReadingWidth;     // column measure in em of readingSize, default 'standard'
    readingAlign?: ReadingAlign;     // where the column sits in the story area, default 'center'
    storyTextColors?: StoryTextColors; // per-kind story text colours; absent = theme default
    /** Beta UI: opt-in restyle of the whole app (new palette, type scale and
     *  chrome density). Projected onto <html data-ui="beta"> by applyBetaUi;
     *  every rule lives in src/styles/beta.css behind that attribute, so OFF
     *  is byte-identical to the classic UI. Default false. */
    betaUi?: boolean;
    embeddingModel?: 'standard' | 'high';  // kept for type parity with mobile; mainApp runs a single server-side embedder, so this is informational only
    indexingSpeed?: 'eco' | 'balanced' | 'aggressive';  // governs lore/rules bulk-embed batch size + throttle; default 'balanced'. Higher = faster import but heavier CPU
    indexingSpeedPrompted?: boolean;       // true once the one-time first-run hardware suggestion has been shown
    imageStylePrompt?: string;       // prepended to every image generation prompt
    imageNegativePrompt?: string;    // negative prompt for image models that support it
    showPcTab?: boolean;             // default true; hides/shows Character Profile tab in Context Drawer

    // Kokoro TTS (local text-to-speech for GM narration)
    ttsEnabled?: boolean;            // master toggle; default false
    ttsVoice?: string;               // kokoro voice id, e.g. 'af_heart'; default 'af_heart'

    // LOD history rendering (WO-09). Optional with migrated defaults — old campaigns
    // hydrate undefined and the payload builder falls back to the defaults below.
    lodSummaryChapters?: number;     // how many recent sealed chapters render at summary tier; default 7
    lodImportanceBonus?: number;     // effective-age bonus when a chapter has any importance ≥ 8 scene; default 2

    // WO-11: Dynamic Elevation — when the player references a synopsis-tier memory,
    // its scenes surface verbatim below the cache boundary for that turn only.
    // Optional with migrated default; old campaigns hydrate undefined → 2.
    lodElevateScenes?: number;       // max synopsis-tier scenes to elevate per turn; default 2

    // WO-12: Slotted RAG — synopsis-tier scenes with search hits that did NOT get
    // elevated contribute one-line verbatim snippets, witness-filtered. Optional
    // with migrated default; old campaigns hydrate undefined → 2.
    lodSlottedMaxPerScene?: number;  // max snippet lines per slotted-RAG scene; default 2

    // Two-tier providers (new) — reusable endpoint configs referenced by preset *AIProviderId
    providers: LLMProvider[];

    // Legacy fields kept for migration only
    activeProviderId?: string;
    endpoint?: string;
    apiKey?: string;
    modelName?: string;
    imageApiEndpoint?: string;
    imageApiKey?: string;
    imageApiModel?: string;
};
