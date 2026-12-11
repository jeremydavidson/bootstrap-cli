import { z } from "zod"

import type {
  TwilioServiceConfig,
  ValidationResult,
  WalkthroughData,
} from "../config/schema.js"
import { TwilioServiceConfigSchema } from "../config/schema.js"
import { writeBoilerplate } from "../engine/ast.js"
import { upsertEnvVars } from "../engine/env.js"
import { fetchJson, HttpError } from "../engine/http.js"
import { logger } from "../ui/logger.js"
import type { ServiceAdapter } from "./base.js"

/**
 * Regular expression matching E.164 phone numbers.
 */
const E164_RE = /^\+[1-9]\d{7,14}$/
/**
 * Regular expression matching Twilio Account SIDs.
 */
const ACCOUNT_SID_RE = /^AC[0-9a-fA-F]{32}$/

/**
 * Zod schema for interactive/runtime config used by the Twilio SMS adapter.
 */
export const TwilioAdapterConfigSchema = TwilioServiceConfigSchema

/**
 * Runtime configuration for the Twilio SMS adapter.
 */
export type TwilioAdapterConfig = TwilioServiceConfig

/**
 * Secrets and resource ids produced by Twilio SMS provisioning.
 */
export interface TwilioSecrets {
  accountSid: string
  authToken: string
  phoneNumber: string
  phoneNumberSid: string
  apiKeySid?: string
  apiKeySecret?: string
}

/**
 * Zod schema for twilio account.
 */
const TwilioAccountSchema = z.object({
  sid: z.string(),
  friendly_name: z.string().optional(),
  status: z.string().optional(),
}).passthrough()

/**
 * Zod schema for twilio available number.
 */
const TwilioAvailableNumberSchema = z.object({
  phone_number: z.string(),
  friendly_name: z.string().optional(),
}).passthrough()

/**
 * Zod schema for twilio available numbers.
 */
const TwilioAvailableNumbersSchema = z.object({
  available_phone_numbers: z.array(TwilioAvailableNumberSchema).default([]),
}).passthrough()

/**
 * Zod schema for twilio incoming number.
 */
const TwilioIncomingNumberSchema = z.object({
  sid: z.string(),
  phone_number: z.string(),
  friendly_name: z.string().optional(),
}).passthrough()

/**
 * Zod schema for twilio incoming numbers.
 */
const TwilioIncomingNumbersSchema = z.object({
  incoming_phone_numbers: z.array(TwilioIncomingNumberSchema).default([]),
}).passthrough()

/**
 * Zod schema for twilio api key.
 */
const TwilioApiKeySchema = z.object({
  sid: z.string(),
  secret: z.string(),
  friendly_name: z.string().optional(),
}).passthrough()

/**
 * Zod schema for twilio message.
 */
const TwilioMessageSchema = z.object({
  sid: z.string(),
  status: z.string().optional(),
}).passthrough()

/**
 * Builds a Basic auth header for the Twilio REST API.
 */
export function twilioBasicAuth(accountSid: string, authToken: string): string {
  return `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString("base64")}`
}

/**
 * Performs a Twilio form-urlencoded request (2010-04-01 API expects this content type).
 */
export async function fetchTwilioForm<T>(
  url: string,
  accountSid: string,
  authToken: string,
  fields: Record<string, string>,
  schema?: z.ZodType<T>,
): Promise<T> {
  const response = await fetch(url, {
    method: "POST",
    headers: {
      Authorization: twilioBasicAuth(accountSid, authToken),
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: new URLSearchParams(fields).toString(),
  })
  const text = await response.text()
  if (!response.ok) {
    throw new HttpError(response.status, text, url)
  }
  const data = text.length > 0 ? JSON.parse(text) as unknown : null
  if (schema) {
    return schema.parse(data)
  }
  return data as T
}

/**
 * Resolves existing phone number.
 */
async function resolveExistingPhoneNumber(
  accountSid: string,
  authToken: string,
  phoneNumber: string,
): Promise<z.infer<typeof TwilioIncomingNumberSchema>> {
  const encoded = encodeURIComponent(phoneNumber)
  const listed = await fetchJson<z.infer<typeof TwilioIncomingNumbersSchema>>(
    `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/IncomingPhoneNumbers.json?PhoneNumber=${encoded}`,
    {
      headers: {
        Authorization: twilioBasicAuth(accountSid, authToken),
      },
      schema: TwilioIncomingNumbersSchema,
    },
  )
  const match = listed.incoming_phone_numbers.find(
    (item) => item.phone_number === phoneNumber,
  )
  if (!match) {
    throw new Error(
      `Twilio phone number ${phoneNumber} was not found on account ${accountSid}`,
    )
  }
  return match
}

/**
 * Purchase phone number.
 */
async function purchasePhoneNumber(
  config: TwilioAdapterConfig,
  accountSid: string,
  authToken: string,
): Promise<z.infer<typeof TwilioIncomingNumberSchema>> {
  const country = config.countryCode.toUpperCase()
  const searchParams = new URLSearchParams({
    SmsEnabled: "true",
    VoiceEnabled: "true",
  })
  if (config.areaCode) {
    searchParams.set("AreaCode", config.areaCode)
  }

  const available = await fetchJson<z.infer<typeof TwilioAvailableNumbersSchema>>(
    `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/AvailablePhoneNumbers/${country}/Local.json?${searchParams.toString()}`,
    {
      headers: {
        Authorization: twilioBasicAuth(accountSid, authToken),
      },
      schema: TwilioAvailableNumbersSchema,
    },
  )

  const candidate = available.available_phone_numbers[0]
  if (!candidate) {
    throw new Error(
      config.areaCode
        ? `No Twilio local numbers available in ${country} area code ${config.areaCode}`
        : `No Twilio local numbers available in ${country}`,
    )
  }

  logger.info(`Purchasing Twilio number ${candidate.phone_number}…`)
  return fetchTwilioForm(
    `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/IncomingPhoneNumbers.json`,
    accountSid,
    authToken,
    {
      PhoneNumber: candidate.phone_number,
      FriendlyName: config.friendlyName,
    },
    TwilioIncomingNumberSchema,
  )
}

/**
 * Adapter implementation for Twilio SMS.
 */
export class TwilioAdapter
implements ServiceAdapter<TwilioAdapterConfig, TwilioSecrets> {
  readonly id = "twilio"
  readonly name = "Twilio"
  readonly category = "sms" as const
  readonly packages = ["twilio"]

  async promptOptions(): Promise<TwilioAdapterConfig> {
    const { select, text } = await import("@clack/prompts")

    const accountSid = await text({
      message: "Twilio Account SID",
      placeholder: "ACxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
      validate: (v) => {
        if (!v || v.length === 0) {
          return "Required"
        }
        if (!ACCOUNT_SID_RE.test(v)) {
          return "Account SID should look like ACxxxxxxxx"
        }
        return undefined
      },
    })
    if (typeof accountSid !== "string") {
      throw new Error("Cancelled")
    }

    const mode = await select({
      message: "Phone number mode",
      options: [
        { value: "existing", label: "Use an existing Twilio number" },
        { value: "create", label: "Purchase a new local number" },
      ],
      initialValue: "existing",
    })
    if (mode !== "create" && mode !== "existing") {
      throw new Error("Cancelled")
    }

    let phoneNumber: string | undefined
    let areaCode: string | undefined
    let countryCode = "US"

    if (mode === "existing") {
      const phone = await text({
        message: "Existing Twilio phone number (E.164)",
        placeholder: "+15551234567",
        validate: (v) => {
          if (!v || !E164_RE.test(v)) {
            return "Use E.164 format like +15551234567"
          }
          return undefined
        },
      })
      if (typeof phone !== "string") {
        throw new Error("Cancelled")
      }
      phoneNumber = phone
    } else {
      const country = await text({
        message: "ISO country code for number search",
        initialValue: "US",
        validate: (v) => (v && v.length === 2 ? undefined : "Use a 2-letter country code"),
      })
      if (typeof country !== "string") {
        throw new Error("Cancelled")
      }
      countryCode = country.toUpperCase()

      const area = await text({
        message: "Preferred area code (optional)",
        placeholder: "415",
      })
      if (typeof area === "string" && /^\d{3}$/.test(area)) {
        areaCode = area
      }
    }

    const friendlyName = await text({
      message: "Friendly name for purchased resources",
      initialValue: "bootstrap-cli",
    })

    const testPhone = await text({
      message: "Test SMS recipient (optional, E.164)",
      placeholder: "+15557654321",
    })

    return {
      enabled: true,
      mode,
      accountSid,
      phoneNumber,
      areaCode,
      countryCode,
      friendlyName: typeof friendlyName === "string" && friendlyName.length > 0
        ? friendlyName
        : "bootstrap-cli",
      testPhone: typeof testPhone === "string" && E164_RE.test(testPhone)
        ? testPhone
        : undefined,
    }
  }

  async provision(
    config: TwilioAdapterConfig,
    masterToken: string,
  ): Promise<TwilioSecrets> {
    const accountSid = config.accountSid
    const authToken = masterToken
    logger.info(`Provisioning Twilio for account ${accountSid}…`)

    const account = await fetchJson<z.infer<typeof TwilioAccountSchema>>(
      `https://api.twilio.com/2010-04-01/Accounts/${accountSid}.json`,
      {
        headers: {
          Authorization: twilioBasicAuth(accountSid, authToken),
        },
        schema: TwilioAccountSchema,
      },
    )

    if (account.status && account.status !== "active" && account.status !== "trial") {
      throw new Error(`Twilio account status is "${account.status}", expected active or trial`)
    }

    let phone: z.infer<typeof TwilioIncomingNumberSchema>
    if (config.mode === "existing") {
      if (!config.phoneNumber) {
        throw new Error("Twilio existing mode requires phoneNumber")
      }
      phone = await resolveExistingPhoneNumber(accountSid, authToken, config.phoneNumber)
    } else {
      phone = await purchasePhoneNumber(config, accountSid, authToken)
    }

    let apiKeySid: string | undefined
    let apiKeySecret: string | undefined
    try {
      const apiKey = await fetchTwilioForm(
        `https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Keys.json`,
        accountSid,
        authToken,
        { FriendlyName: config.friendlyName },
        TwilioApiKeySchema,
      )
      apiKeySid = apiKey.sid
      apiKeySecret = apiKey.secret
    } catch (error) {
      logger.warn(
        `Twilio API key creation skipped: ${error instanceof Error ? error.message : String(error)}`,
      )
    }

    logger.success(`Twilio ready: ${phone.phone_number}`)

    return {
      accountSid,
      authToken,
      phoneNumber: phone.phone_number,
      phoneNumberSid: phone.sid,
      apiKeySid,
      apiKeySecret,
    }
  }

  async injectCode(
    targetDir: string,
    secrets: TwilioSecrets,
    config: TwilioAdapterConfig,
  ): Promise<void> {
    upsertEnvVars(targetDir, {
      TWILIO_ACCOUNT_SID: secrets.accountSid,
      TWILIO_AUTH_TOKEN: secrets.authToken,
      TWILIO_PHONE_NUMBER: secrets.phoneNumber,
      ...(secrets.apiKeySid ? { TWILIO_API_KEY_SID: secrets.apiKeySid } : {}),
      ...(secrets.apiKeySecret ? { TWILIO_API_KEY_SECRET: secrets.apiKeySecret } : {}),
      ...(config.testPhone ? { TWILIO_TEST_PHONE: config.testPhone } : {}),
    })

    writeBoilerplate(
      targetDir,
      "lib/twilio.ts",
      `import twilio from "twilio"

export const twilioClient = twilio(
  process.env.TWILIO_ACCOUNT_SID,
  process.env.TWILIO_AUTH_TOKEN,
)

export async function sendBootstrapSms(to: string, body?: string): Promise<string> {
  const from = process.env.TWILIO_PHONE_NUMBER
  if (!from) {
    throw new Error("TWILIO_PHONE_NUMBER is not set")
  }
  const message = await twilioClient.messages.create({
    from,
    to,
    body: body ?? "Your Twilio integration is working.",
  })
  return message.sid
}
`,
    )
  }

  async validate(
    secrets: TwilioSecrets,
    config: TwilioAdapterConfig,
  ): Promise<ValidationResult> {
    const to = config.testPhone
    if (!to) {
      try {
        const account = await fetchJson<z.infer<typeof TwilioAccountSchema>>(
          `https://api.twilio.com/2010-04-01/Accounts/${secrets.accountSid}.json`,
          {
            headers: {
              Authorization: twilioBasicAuth(secrets.accountSid, secrets.authToken),
            },
            schema: TwilioAccountSchema,
          },
        )
        return {
          success: true,
          details: `Skipped SMS send (no testPhone); verified account ${account.sid}`,
        }
      } catch (error) {
        return {
          success: false,
          details: error instanceof Error ? error.message : String(error),
        }
      }
    }

    try {
      const message = await fetchTwilioForm(
        `https://api.twilio.com/2010-04-01/Accounts/${secrets.accountSid}/Messages.json`,
        secrets.accountSid,
        secrets.authToken,
        {
          From: secrets.phoneNumber,
          To: to,
          Body: "bootstrap-cli Twilio test",
        },
        TwilioMessageSchema,
      )
      return {
        success: true,
        details: `Queued test SMS ${message.sid} to ${to}`,
      }
    } catch (error) {
      return {
        success: false,
        details: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async getWalkthroughData(
    secrets: TwilioSecrets,
    _config: TwilioAdapterConfig,
  ): Promise<WalkthroughData> {
    const phone = await fetchJson<z.infer<typeof TwilioIncomingNumberSchema>>(
      `https://api.twilio.com/2010-04-01/Accounts/${secrets.accountSid}/IncomingPhoneNumbers/${secrets.phoneNumberSid}.json`,
      {
        headers: {
          Authorization: twilioBasicAuth(secrets.accountSid, secrets.authToken),
        },
        schema: TwilioIncomingNumberSchema,
      },
    )

    return {
      resourceName: phone.phone_number,
      dashboardUrl: "https://console.twilio.com/us1/develop/phone-numbers/manage/incoming",
      liveStatus: {
        phoneNumber: phone.phone_number,
        phoneNumberSid: phone.sid,
        accountSid: secrets.accountSid,
        apiKeySid: secrets.apiKeySid ?? null,
      },
    }
  }
}

/**
 * Registered ServiceAdapter for Twilio SMS.
 */
export const twilioAdapter = new TwilioAdapter()
