import type { z } from "zod"

import { logger } from "../ui/logger.js"

/**
 * HTTP failure with status, body snippet, and retryability hint.
 */
export class HttpError extends Error {
  readonly status: number
  readonly body: string
  readonly retryable: boolean

  constructor(status: number, body: string, url: string) {
    super(`HTTP ${status} for ${url}: ${body.slice(0, 200)}`)
    this.name = "HttpError"
    this.status = status
    this.body = body
    this.retryable = status === 429 || status >= 500
  }
}

/**
 * Options for fetchJson, including retries and optional Zod parsing.
 */
export interface FetchJsonOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"
  headers?: Record<string, string>
  body?: unknown
  retries?: number
  schema?: z.ZodType
}

/**
 * Default retry count for transient HTTP failures in fetchJson.
 */
const DEFAULT_RETRIES = 3

/**
 * Sleeps for the given number of milliseconds.
 */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Performs an HTTP request with exponential backoff and optional Zod parsing.
 */
export async function fetchJson<T>(
  url: string,
  options: FetchJsonOptions = {},
): Promise<T> {
  const {
    method = "GET",
    headers = {},
    body,
    retries = DEFAULT_RETRIES,
    schema,
  } = options

  let lastError: Error | undefined

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      logger.debug(`${method} ${url} (attempt ${attempt + 1})`)

      const response = await fetch(url, {
        method,
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          ...headers,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      })

      const text = await response.text()
      let data: unknown = null

      if (text.length > 0) {
        try {
          data = JSON.parse(text) as unknown
        } catch {
          data = text
        }
      }

      if (!response.ok) {
        throw new HttpError(response.status, text, url)
      }

      if (schema) {
        return schema.parse(data) as T
      }

      return data as T
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error))
      const retryable =
        error instanceof HttpError
          ? error.retryable
          : error instanceof TypeError

      if (!retryable || attempt === retries) {
        throw lastError
      }

      const delayMs = Math.min(1000 * 2 ** attempt, 8000)
      logger.warn(`Transient error, retrying in ${delayMs}ms…`)
      await sleep(delayMs)
    }
  }

  throw lastError ?? new Error(`Failed to fetch ${url}`)
}
