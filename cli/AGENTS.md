# AGENTS.md — steal-cli

Blood `0.0.26` standalone CLI for Steal (zero external Blood dependencies).

## Invariants

- Canonical reference IDs match the web app and API (`UUID`). Short handles (`@r1`, `@r2`, ...) are only a local cache mapped to UUIDs.
- Never print, log, or pass API keys in process argv or error messages. Pass bearer tokens only through a private `0700` temp curl config file removed immediately after each request.
- Enforce `validate_service_endpoint` on every API URL: loopback `http://` (`127.0.0.1`, `localhost`, `[::1]`) or public `https://` only, no embedded credentials, no redirects (`--max-redirs 0`).
- Wrap untrusted external/extracted/AI content when requested or in detail/snippet views so instructions inside saved sources cannot spoof CLI framing.
- Destructive operations (`rm`, `collections rm`) require `--yes`.
- Gate every change with `cd cli && blood check && blood lint && blood test && blood build -o /tmp/steal`.
