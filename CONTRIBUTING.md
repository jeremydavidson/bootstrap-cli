# Contributing

## Development setup

```bash
yarn install
yarn lint
yarn typecheck
yarn test:coverage
yarn build
yarn docs:api
```

Keep changes focused. Add a test for changed behavior, preserve the adapter
contract, and update the README or Mintlify docs when the user-facing behavior
changes.

Public exports in `src/` should include TSDoc (`/** ... */`). Run `yarn docs:api`
before opening a PR that changes exported APIs. CI regenerates the HTML reference
and, on `main`, publishes it to the `docs` branch for
[GitHub Pages](https://jeremydavidson.github.io/bootstrap-cli/).

Vendor integrations should use mocked HTTP responses in tests. Do not add real
credentials, private domains, or generated coverage output to commits.

## Pull requests

Explain the user problem, the design decision, how it was verified, and any
vendor-specific limitations. The CI workflow must be green before merge.
