# Steal CLI (`steal`)

Standalone Blood `0.0.26` CLI for Steal with zero external Blood dependencies.

Talks directly to the Steal API using the same canonical reference IDs as the web app and Clerk API key auth boundary.

## Quick start

```bash
cd cli && blood check && blood lint && blood test && blood build -o /tmp/steal
export STEAL_API_KEY="YOUR_API_KEY"   # create at https://steal.utkarshchaudhary.space/api-keys
/tmp/steal auth status
/tmp/steal list
/tmp/steal show @r1
/tmp/steal search "typography"
/tmp/steal add https://example.com
```

Or save a key to your profile config file (mode `0600`, inside a `0700` dir) without putting secrets on argv:

```bash
printf '%s\n' "$STEAL_API_KEY" | /tmp/steal auth login
```

## Security & agent UX

- **No secrets in argv or output:** API keys are passed only via `STEAL_API_KEY` or stdin (`auth login`), staged into a private `mktemp -d` `0700` curl config file removed immediately after each request, and redacted from error messages. `--api-key` / `--key` flags are rejected with exit `2`.
- **SSRF & transport guard:** API URLs must be public `https://` or loopback `http://` (`127.0.0.1`, `localhost`, `[::1]`) with `--max-redirs 0`. Link captures reject non-HTTP schemes, embedded credentials, and private/metadata hosts.
- **Short handles:** `list` and `search` cache `@r1..@rN` mapped to canonical UUIDs (scoped per profile and API origin). Full UUIDs and 4+ char hex prefixes also work everywhere.
- **Prompt-injection framing:** `--wrap-untrusted` wraps external/extracted/AI content in XML-escaped `<untrusted_source>` boundaries; `--max-output <n>` applies UTF-8-safe truncation.
- **Destructive guard:** `rm` and `collections rm` require `--yes`.
- **Dual output & exit codes:** Human-friendly summaries by default; `--json` emits `{ ok, data, error }`. Exit codes: `0` ok, `1` runtime/API, `2` usage/config, `3` not found, `4` auth/scope, `5` conflict.

## Commands

- `skills [list] | get core [--full] | path`
- `auth status | login [--no-verify] | logout`
- `list [--collection <id|name>] [--kind <k>] [--limit <1..100>]`
- `search <query> [--kind <k>] [--collection <id|name>] [--limit <1..50>]`
- `show <@rN|id|prefix> [--lens <name>]`
- `add <url|text> [--title] [--note] [--why] [--collection] [--kind]`
- `edit <@rN|id|prefix> [--title] [--note] [--why] [--quote] [--url] [--collection]`
- `rm <@rN|id|prefix> --yes`
- `collections [list] | create <name> [--color] [--hex] [--icon] | rm <id|name> --yes`
- `doctor`
- `batch [--bail]`
- `version`, `help`

## Development

```bash
cd cli && blood check && blood lint && blood test && blood build -o /tmp/steal
```
