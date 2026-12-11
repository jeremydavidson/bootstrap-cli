# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security vulnerability. Use GitHub's
private vulnerability reporting for this repository.

Bootstrap CLI handles vendor credentials and can create cloud resources. Before
running it, review the generated configuration and use `--dry-run` to inspect
the planned changes. Never commit `.env`, `.env.local`, `.env.bootstrap`, or a
configuration containing tokens.

The CLI does not send credentials to Jeremy Davidson or this repository. Tokens
are sent only to the vendor API required by the selected adapter.

For the security model and adapter boundaries, see the
[Mintlify security guide](https://bootstrap-cli.mintlify.app/security) and the
[TypeDoc API reference](https://jeremydavidson.github.io/bootstrap-cli/).
