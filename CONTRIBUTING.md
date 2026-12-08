# Contributing

## Development setup

```bash
yarn install
yarn lint
yarn typecheck
yarn test:coverage
yarn build
```

Keep changes focused. Add a test for changed behavior, preserve the adapter
contract, and update the README or Mintlify docs when the user-facing behavior
changes.

Vendor integrations should use mocked HTTP responses in tests. Do not add real
credentials, private domains, or generated coverage output to commits.

## Pull requests

Explain the user problem, the design decision, how it was verified, and any
vendor-specific limitations. The CI workflow must be green before merge.
