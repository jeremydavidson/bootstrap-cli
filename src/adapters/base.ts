import type { ServiceCategory, ValidationResult, WalkthroughData } from "../config/schema.js"

/**
 * Shared contract every third-party integration adapter must implement.
 */
export interface ServiceAdapter<TConfig, TSecrets> {
  readonly id: string
  readonly name: string
  readonly category: ServiceCategory
  readonly packages: string[]

  /**
   * Prompt for service-specific parameters during interactive mode.
   */
  promptOptions(): Promise<TConfig>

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

export type AnyServiceAdapter = ServiceAdapter<unknown, unknown>
