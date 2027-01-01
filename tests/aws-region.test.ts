import { describe, expect, it } from "vitest"

import {
  AWS_US_EAST_1,
  awsRegionForGlobalEdge,
  DEFAULT_AWS_REGION,
  DEFAULT_TURSO_AWS_LOCATION,
  s3OmitsLocationConstraint,
  US_EAST_1_REQUIRED_SERVICES,
} from "../src/config/aws-region.js"
import {
  parseBootstrapConfig,
  S3ServiceConfigSchema,
  SesServiceConfigSchema,
  TursoServiceConfigSchema,
} from "../src/config/schema.js"

describe("AWS region defaults", () => {
  it("defaults new AWS configuration to us-west-2", () => {
    expect(DEFAULT_AWS_REGION).toBe("us-west-2")
    expect(DEFAULT_TURSO_AWS_LOCATION).toBe("aws-us-west-2")
    expect(SesServiceConfigSchema.parse({ domain: "example.com" }).region).toBe("us-west-2")
    expect(S3ServiceConfigSchema.parse({ bucketName: "web-assets" }).region).toBe("us-west-2")
    expect(TursoServiceConfigSchema.parse({
      orgSlug: "acme",
      databaseName: "my-app-db",
    }).location).toBe("aws-us-west-2")
  })

  it("forces us-east-1 for CloudFront-scoped control plane services", () => {
    expect(AWS_US_EAST_1).toBe("us-east-1")
    for (const service of US_EAST_1_REQUIRED_SERVICES) {
      expect(awsRegionForGlobalEdge(service)).toBe("us-east-1")
    }
    expect(s3OmitsLocationConstraint("us-east-1")).toBe(true)
    expect(s3OmitsLocationConstraint("us-west-2")).toBe(false)
  })

  it("keeps an explicit SES region when one is provided", () => {
    const config = parseBootstrapConfig({
      targetDir: ".",
      services: {
        ses: {
          enabled: true,
          domain: "example.com",
        },
      },
    })
    expect(config.services.ses?.region).toBe("us-west-2")
  })
})
