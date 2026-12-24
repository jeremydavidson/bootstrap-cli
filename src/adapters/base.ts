import type { ServiceCategory, ValidationResult, WalkthroughData } from "../config/schema.js"

/**
 * Optional context for interactive prompts that need the master token early.
 */
export interface PromptOptionsContext {
  masterToken?: string
}

/**
 * Shared contract every third-party integration adapter must implement.
 */
export interface ServiceAdapter<TConfig, TSecrets> {
  readonly id: string
  readonly name: string
  readonly category: ServiceCategory
  readonly packages: string[]

  /**
   * Whether interactive and non-interactive runs require a master API token.
   * Credentialless integrations can opt out.
   */
  readonly requiresMasterToken?: boolean

  /**
   * When true, the CLI asks for the master token before promptOptions so the
   * adapter can verify existing vendor resources during interactive setup.
   */
  readonly promptTokenBeforeOptions?: boolean

  /**
   * Prompt for service-specific parameters during interactive mode.
   */
  promptOptions(context?: PromptOptionsContext): Promise<TConfig>

  /**
   * Optional custom master-token prompt after promptOptions (for multi-field auth).
   * When omitted, the CLI asks for a single password-style token.
   */
  promptMasterToken?(config: TConfig): Promise<string>

  /**
   * Provision resources via vendor REST API.
   */
  provision(config: TConfig, masterToken: string): Promise<TSecrets>

  /**
   * Install dependencies, create config files, update AST/providers, write .env.
   */
  injectCode(targetDir: string, secrets: TSecrets, config: TConfig): Promise<void>

  /**
   * Send synthetic events and verify receipt via vendor API.
   */
  validate(secrets: TSecrets, config: TConfig): Promise<ValidationResult>

  /**
   * Fetch live resource status/metrics for the post-implementation walkthrough.
   */
  getWalkthroughData(secrets: TSecrets, config: TConfig): Promise<WalkthroughData>
}

/**
 * Type-erased ServiceAdapter used by the registry and runner.
 */
export type AnyServiceAdapter = ServiceAdapter<unknown, unknown>
