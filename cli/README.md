# Steal CLI (`steal`)

Standalone Blood `0.0.26` CLI for Steal with zero external Blood dependencies.

Talks directly to the Steal API using the same canonical reference IDs as the web app and Clerk API key auth boundary.

## Quick start

```bash
cd cli && blood check && blood lint && blood test && blood build -o /tmp/steal
export STEAL_API_KEY="YOUR_API_KEY"   # create at https://steal.utkarshchaudhary.space/api-keys
/tmp/steal auth status
/tmp/steal snapshot -c
/tmp/steal get title @r1
/tmp/steal search "typography" -c
/tmp/steal add https://example.com --wait
/tmp/steal diff snapshot
```

Or save a key to your profile config file (mode `0600`, inside a `0700` dir) without putting secrets on argv:

```bash
printf '%s\n' "$STEAL_API_KEY" | /tmp/steal auth login
```

## Security & agent UX

- **Snapshot & diff loop:** `snapshot` caches both `handles.json` and origin-scoped `snapshot.json` (`0600` in `0700` dir). `diff snapshot` reports `+ added`, `- removed`, `~ changed` with deterministic JSON (`hasChanges`, `baselineCount`, `currentCount`, `added`, `removed`, `changed`, `unchangedCount`).
- **Compaction recovery:** `steal handles` (alias `refs`) inspects cached `@r1..@rN -> uuid` mappings with zero network calls; `steal handles clear` resets them. `add` registers the new item's handle automatically.
- **No secrets in argv or output:** API keys are passed only via `STEAL_API_KEY` or stdin (`auth login`), staged into a private `mktemp -d` `0700` curl config file removed immediately after each request, and redacted from error messages. `--api-key` / `--key` flags are rejected with exit `2`.
- **SSRF & transport guard:** API URLs must be public `https://` or loopback `http://` (`127.0.0.1`, `localhost`, `[::1]`) with `--max-redirs 0` and `~/.curlrc` disabled. Link captures reject non-HTTP schemes, embedded credentials, and private/metadata hosts.
- **Prompt-injection & terminal framing:** `--wrap-untrusted` wraps external/extracted/AI content (including `diff` changed values and `get <field>`) in XML-escaped `<untrusted_source>` boundaries; untrusted ASCII control/ANSI escape bytes are stripped in human output; `--max-output <n>` applies UTF-8-safe truncation.
- **Safe mutations:** `--dry-run` previews `add`, `edit`, `rm`, `collections create`, and `collections rm` without mutating. `rm` and `collections rm` require `--yes` and reject extra targets.
- **Dual output & exit codes:** Human output supports `--compact`/`-c`, `--quiet`/`-q`, `--fields <csv>`, and `--color auto|always|never` (honoring `NO_COLOR`). `--json` emits `{ ok, data, error }`. Exit codes: `0` ok, `1` runtime/API/wait-timeout, `2` usage/config, `3` not found, `4` auth/scope, `5` conflict.
- **Typo suggestions:** Unknown commands, subcommands, and flags return "Did you mean?" hints in both stderr and JSON `error.hint`.

## Commands

- `skills [list] | get <core|workflows|schema> [--full] | path`
- `completions bash|zsh|fish`
- `auth status | login [--no-verify] | logout`
- `snapshot [--compact|-c] [--collection <id|name>] [--kind <k>] [--limit <1..100>] [--no-save] [--fields <csv>]`
- `diff [snapshot] [--collection <id|name>] [--kind <k>] [--limit <1..100>] [--no-save]`
- `list [--collection <id|name>] [--kind <k>] [--limit <1..100>] [--compact|-c] [--quiet|-q] [--fields <csv>]`
- `search <query> [--kind <k>] [--collection <id|name>] [--limit <1..50>] [--compact|-c] [--quiet|-q] [--fields <csv>]`
- `show <@rN|id|prefix> [--lens <name>] [--raw]`
- `get <@rN|id|prefix>` | `get <field> <@rN|id|prefix>` | `get lens <name> <@rN|id|prefix>`
- `add <url|text> [--title] [--note] [--why] [--collection] [--kind] [--dry-run] [--wait] [--timeout <1..300>] [--interval <1..10>]`
- `edit <@rN|id|prefix> [--title] [--note] [--why] [--quote] [--url] [--collection] [--dry-run]`
- `rm <@rN|id|prefix> --yes | --dry-run`
- `wait <@rN|id|prefix> [--status <ready|failed|...>] [--timeout <1..300>] [--interval <1..10>]`
- `handles [list] | clear` (alias `refs`)
- `collections [list] | create <name> [--color] [--hex] [--icon] [--dry-run] | rm <id|name> --yes | --dry-run`
- `doctor`
- `batch [--bail]` (rejects nested `batch`, `auth login`, `auth logout`, `wait`/`--wait`, per-line `--api-url`/`--profile`, and `--raw` when parent sets `--wrap-untrusted`)
- `version`, `help`

## Development

```bash
cd cli && blood check && blood lint && blood test && blood build -o /tmp/steal
```
