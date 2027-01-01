import { describe, expect, it } from "vitest"

import { listAdapters } from "../src/adapters/index.js"
import { ServiceIdSchema } from "../src/config/schema.js"
import {
  buildServiceSelectOptions,
  SERVICE_SELECT_GROUPS,
  serviceSelectGroup,
} from "../src/ui/service-select.js"

describe("service select grouping", () => {
  it("places every registered adapter in exactly one sorted group", () => {
    const adapters = listAdapters()
    const grouped = buildServiceSelectOptions(adapters)
    const values = SERVICE_SELECT_GROUPS.flatMap((group) => grouped[group].map((option) => option.value))

    expect(Object.keys(grouped)).toEqual([...SERVICE_SELECT_GROUPS])
    expect(values.sort()).toEqual([...ServiceIdSchema.options].sort())
    expect(new Set(values).size).toBe(adapters.length)
  })

  it("sorts services alphabetically inside each category", () => {
    const grouped = buildServiceSelectOptions(listAdapters())

    for (const group of SERVICE_SELECT_GROUPS) {
      const labels = grouped[group].map((option) => option.label)
      expect(labels).toEqual([...labels].sort((left, right) => left.localeCompare(right)))
      expect(labels.length).toBeGreaterThan(0)
    }
  })

  it("maps storage and cache services into data and messaging vendors together", () => {
    expect(serviceSelectGroup("s3")).toBe("Data and storage")
    expect(serviceSelectGroup("r2")).toBe("Data and storage")
    expect(serviceSelectGroup("upstash")).toBe("Data and storage")
    expect(serviceSelectGroup("twilio")).toBe("Messaging")
    expect(serviceSelectGroup("ses")).toBe("Messaging")
    expect(buildServiceSelectOptions(listAdapters()).Messaging.find((option) => option.value === "brevo"))
      .toEqual({ value: "brevo", label: "Brevo", hint: "unlimited domains" })
  })
})
