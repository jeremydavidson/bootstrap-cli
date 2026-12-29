import { z } from "zod"

import type {
  TelnyxServiceConfig,
  ValidationResult,
  WalkthroughData,
} from "../config/schema.js"
import { TelnyxServiceConfigSchema } from "../config/schema.js"
import { writeBoilerplate } from "../engine/ast.js"
import { upsertEnvVars } from "../engine/env.js"
import { fetchJson } from "../engine/http.js"
import { logger } from "../ui/logger.js"
import type { ServiceAdapter } from "./base.js"

/**
 * Regular expression matching E.164 phone numbers.
 */
const E164_RE = /^\+[1-9]\d{7,14}$/
/**
 * Telnyx API v2 base URL.
 */
const TELNYX_API = "https://api.telnyx.com/v2"

/**
 * Zod schema for interactive/runtime config used by the Telnyx SMS adapter.
 */
export const TelnyxAdapterConfigSchema = TelnyxServiceConfigSchema

/**
 * Runtime configuration for the Telnyx SMS adapter.
 */
export type TelnyxAdapterConfig = TelnyxServiceConfig

/**
 * Secrets and resource ids produced by Telnyx SMS provisioning.
 */
export interface TelnyxSecrets {
  apiKey: string
  phoneNumber: string
  phoneNumberId: string
  messagingProfileId: string
}

/**
 * Zod schema for telnyx messaging profile.
 */
const TelnyxMessagingProfileSchema = z.object({
  data: z.object({
    id: z.string(),
    name: z.string().optional(),
  }),
}).passthrough()

/**
 * Zod schema for telnyx messaging profiles.
 */
const TelnyxMessagingProfilesSchema = z.object({
  data: z.array(z.object({
    id: z.string(),
    name: z.string().optional(),
  }).passthrough()).default([]),
}).passthrough()

/**
 * Zod schema for telnyx available number.
 */
const TelnyxAvailableNumberSchema = z.object({
  phone_number: z.string(),
}).passthrough()

/**
 * Zod schema for telnyx available numbers.
 */
const TelnyxAvailableNumbersSchema = z.object({
  data: z.array(TelnyxAvailableNumberSchema).default([]),
}).passthrough()

/**
 * Zod schema for telnyx phone number.
 */
const TelnyxPhoneNumberSchema = z.object({
  id: z.string(),
  phone_number: z.string(),
  messaging_profile_id: z.union([z.string(), z.null()]).optional(),
}).passthrough()

/**
 * Zod schema for telnyx phone numbers.
 */
const TelnyxPhoneNumbersSchema = z.object({
  data: z.array(TelnyxPhoneNumberSchema).default([]),
}).passthrough()

/**
 * Zod schema for telnyx number order.
 */
const TelnyxNumberOrderSchema = z.object({
  data: z.object({
    id: z.string(),
    phone_numbers: z.array(z.object({
      phone_number: z.string(),
      id: z.string().optional(),
      status: z.string().optional(),
    }).passthrough()).optional(),
  }).passthrough(),
}).passthrough()

/**
 * Zod schema for telnyx message.
 */
const TelnyxMessageSchema = z.object({
  data: z.object({
    id: z.string(),
  }).passthrough(),
}).passthrough()

/**
 * Builds auth headers for vendor API requests.
 */
function authHeaders(apiKey: string): Record<string, string> {
  return {
    Authorization: `Bearer ${apiKey}`,
  }
}

/**
 * Resolves messaging profile.
 */
async function resolveMessagingProfile(
  apiKey: string,
  config: TelnyxAdapterConfig,
): Promise<string> {
  if (config.messagingProfileId) {
    return config.messagingProfileId
  }

  const listed = await fetchJson<z.infer<typeof TelnyxMessagingProfilesSchema>>(
    `${TELNYX_API}/messaging_profiles?filter[name]=${encodeURIComponent(config.messagingProfileName)}`,
    {
      headers: authHeaders(apiKey),
      schema: TelnyxMessagingProfilesSchema,
    },
  )
  const existing = listed.data.find((item) => item.name === config.messagingProfileName)
  if (existing) {
    return existing.id
  }

  const created = await fetchJson<z.infer<typeof TelnyxMessagingProfileSchema>>(
    `${TELNYX_API}/messaging_profiles`,
    {
      method: "POST",
      headers: authHeaders(apiKey),
      body: {
        name: config.messagingProfileName,
        enabled: true,
        webhook_url: "",
        webhook_api_version: "2",
      },
      schema: TelnyxMessagingProfileSchema,
    },
  )
  return created.data.id
}

/**
 * Resolves existing phone number.
 */
async function resolveExistingPhoneNumber(
  apiKey: string,
  phoneNumber: string,
  messagingProfileId: string,
): Promise<z.infer<typeof TelnyxPhoneNumberSchema>> {
  const listed = await fetchJson<z.infer<typeof TelnyxPhoneNumbersSchema>>(
    `${TELNYX_API}/phone_numbers?filter[phone_number]=${encodeURIComponent(phoneNumber)}`,
    {
      headers: authHeaders(apiKey),
      schema: TelnyxPhoneNumbersSchema,
    },
  )
  const match = listed.data.find((item) => item.phone_number === phoneNumber)
  if (!match) {
    throw new Error(`Telnyx phone number ${phoneNumber} was not found on this account`)
  }

  if (match.messaging_profile_id !== messagingProfileId) {
    const updated = await fetchJson<{ data: z.infer<typeof TelnyxPhoneNumberSchema> }>(
      `${TELNYX_API}/phone_numbers/${match.id}`,
      {
        method: "PATCH",
        headers: authHeaders(apiKey),
        body: {
          messaging_profile_id: messagingProfileId,
        },
      },
    )
    return {
      ...match,
      ...updated.data,
      messaging_profile_id: messagingProfileId,
    }
  }

  return match
}

/**
 * Purchase phone number.
 */
async function purchasePhoneNumber(
  apiKey: string,
  config: TelnyxAdapterConfig,
  messagingProfileId: string,
): Promise<z.infer<typeof TelnyxPhoneNumberSchema>> {
  const country = config.countryCode.toUpperCase()
  const searchParams = new URLSearchParams({
    "filter[country_code]": country,
    "filter[features][]": "sms",
    "filter[limit]": "1",
  })
  if (config.areaCode) {
    searchParams.set("filter[national_destination_code]", config.areaCode)
  }

  const available = await fetchJson<z.infer<typeof TelnyxAvailableNumbersSchema>>(
    `${TELNYX_API}/available_phone_numbers?${searchParams.toString()}`,
    {
      headers: authHeaders(apiKey),
      schema: TelnyxAvailableNumbersSchema,
    },
  )
  const candidate = available.data[0]
  if (!candidate) {
    throw new Error(
      config.areaCode
        ? `No Telnyx numbers available in ${country} area code ${config.areaCode}`
        : `No Telnyx numbers available in ${country}`,
    )
  }

  logger.info(`Ordering Telnyx number ${candidate.phone_number}…`)
  const order = await fetchJson<z.infer<typeof TelnyxNumberOrderSchema>>(
    `${TELNYX_API}/number_orders`,
    {
      method: "POST",
      headers: authHeaders(apiKey),
      body: {
        phone_numbers: [{ phone_number: candidate.phone_number }],
        messaging_profile_id: messagingProfileId,
      },
      schema: TelnyxNumberOrderSchema,
    },
  )

  const ordered = order.data.phone_numbers?.[0]
  const phoneNumber = ordered?.phone_number ?? candidate.phone_number

  const listed = await fetchJson<z.infer<typeof TelnyxPhoneNumbersSchema>>(
    `${TELNYX_API}/phone_numbers?filter[phone_number]=${encodeURIComponent(phoneNumber)}`,
    {
      headers: authHeaders(apiKey),
      schema: TelnyxPhoneNumbersSchema,
    },
  )
  const owned = listed.data.find((item) => item.phone_number === phoneNumber)
  if (owned) {
    return owned
  }

  return {
    id: ordered?.id ?? order.data.id,
    phone_number: phoneNumber,
    messaging_profile_id: messagingProfileId,
  }
}

/**
 * Adapter implementation for Telnyx SMS.
 */
export class TelnyxAdapter
implements ServiceAdapter<TelnyxAdapterConfig, TelnyxSecrets> {
  readonly id = "telnyx"
  readonly name = "Telnyx"
  readonly category = "sms" as const
  readonly packages = ["telnyx"]

  async promptOptions(): Promise<TelnyxAdapterConfig> {
    const { select, text } = await import("@clack/prompts")

    const mode = await select({
      message: "Phone number mode",
      options: [
        { value: "existing", label: "Use an existing Telnyx number" },
        { value: "create", label: "Order a new number" },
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
        message: "Existing Telnyx phone number (E.164)",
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

    const messagingProfileName = await text({
      message: "Messaging profile name",
      initialValue: "bootstrap-cli",
    })

    const messagingProfileId = await text({
      message: "Existing messaging profile id (optional)",
      placeholder: "Leave blank to create or reuse by name",
    })

    const testPhone = await text({
      message: "Test SMS recipient (optional, E.164)",
      placeholder: "+15557654321",
    })

    return {
      enabled: true,
      mode,
      phoneNumber,
      areaCode,
      countryCode,
      messagingProfileName:
        typeof messagingProfileName === "string" && messagingProfileName.length > 0
          ? messagingProfileName
          : "bootstrap-cli",
      messagingProfileId:
        typeof messagingProfileId === "string" && messagingProfileId.length > 0
          ? messagingProfileId
          : undefined,
      testPhone: typeof testPhone === "string" && E164_RE.test(testPhone)
        ? testPhone
        : undefined,
    }
  }

  async provision(
    config: TelnyxAdapterConfig,
    masterToken: string,
  ): Promise<TelnyxSecrets> {
    logger.info("Provisioning Telnyx messaging…")

    const messagingProfileId = await resolveMessagingProfile(masterToken, config)

    let phone: z.infer<typeof TelnyxPhoneNumberSchema>
    if (config.mode === "existing") {
      if (!config.phoneNumber) {
        throw new Error("Telnyx existing mode requires phoneNumber")
      }
      phone = await resolveExistingPhoneNumber(
        masterToken,
        config.phoneNumber,
        messagingProfileId,
      )
    } else {
      phone = await purchasePhoneNumber(masterToken, config, messagingProfileId)
    }

    logger.success(`Telnyx ready: ${phone.phone_number}`)

    return {
      apiKey: masterToken,
      phoneNumber: phone.phone_number,
      phoneNumberId: phone.id,
      messagingProfileId,
    }
  }

  async injectCode(
    targetDir: string,
    secrets: TelnyxSecrets,
    config: TelnyxAdapterConfig,
  ): Promise<void> {
    upsertEnvVars(targetDir, {
      TELNYX_API_KEY: secrets.apiKey,
      TELNYX_PHONE_NUMBER: secrets.phoneNumber,
      TELNYX_MESSAGING_PROFILE_ID: secrets.messagingProfileId,
      ...(config.testPhone ? { TELNYX_TEST_PHONE: config.testPhone } : {}),
    })

    writeBoilerplate(
      targetDir,
      "lib/telnyx.ts",
      `import Telnyx from "telnyx"

export const telnyx = new Telnyx({ apiKey: process.env.TELNYX_API_KEY })

export async function sendBootstrapSms(to: string, body?: string): Promise<string> {
  const from = process.env.TELNYX_PHONE_NUMBER
  const messagingProfileId = process.env.TELNYX_MESSAGING_PROFILE_ID
  if (!from) {
    throw new Error("TELNYX_PHONE_NUMBER is not set")
  }
  const response = await telnyx.messages.send({
    from,
    to,
    text: body ?? "Your Telnyx integration is working.",
    ...(messagingProfileId ? { messaging_profile_id: messagingProfileId } : {}),
  })
  return response.data?.id ?? ""
}
`,
    )
  }

  async validate(
    secrets: TelnyxSecrets,
    config: TelnyxAdapterConfig,
  ): Promise<ValidationResult> {
    const to = config.testPhone
    if (!to) {
      try {
        await fetchJson(
          `${TELNYX_API}/messaging_profiles/${secrets.messagingProfileId}`,
          {
            headers: authHeaders(secrets.apiKey),
          },
        )
        return {
          success: true,
          details: `Skipped SMS send (no testPhone); verified messaging profile ${secrets.messagingProfileId}`,
        }
      } catch (error) {
        return {
          success: false,
          details: error instanceof Error ? error.message : String(error),
        }
      }
    }

    try {
      const message = await fetchJson<z.infer<typeof TelnyxMessageSchema>>(
        `${TELNYX_API}/messages`,
        {
          method: "POST",
          headers: authHeaders(secrets.apiKey),
          body: {
            from: secrets.phoneNumber,
            to,
            text: "bootstrap-cli Telnyx test",
            messaging_profile_id: secrets.messagingProfileId,
          },
          schema: TelnyxMessageSchema,
        },
      )
      return {
        success: true,
        details: `Queued test SMS ${message.data.id} to ${to}`,
      }
    } catch (error) {
      return {
        success: false,
        details: error instanceof Error ? error.message : String(error),
      }
    }
  }

  async getWalkthroughData(
    secrets: TelnyxSecrets,
    _config: TelnyxAdapterConfig,
  ): Promise<WalkthroughData> {
    const phone = await fetchJson<{ data: z.infer<typeof TelnyxPhoneNumberSchema> }>(
      `${TELNYX_API}/phone_numbers/${secrets.phoneNumberId}`,
      {
        headers: authHeaders(secrets.apiKey),
      },
    )

    return {
      resourceName: phone.data.phone_number ?? secrets.phoneNumber,
      dashboardUrl: "https://portal.telnyx.com/#/app/numbers/my-numbers",
      liveStatus: {
        phoneNumber: phone.data.phone_number ?? secrets.phoneNumber,
        phoneNumberId: secrets.phoneNumberId,
        messagingProfileId: secrets.messagingProfileId,
      },
    }
  }
}

/**
 * Registered ServiceAdapter for Telnyx SMS.
 */
export const telnyxAdapter = new TelnyxAdapter()
