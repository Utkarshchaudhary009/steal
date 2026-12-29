# AGENTS.md — steal-cli

Blood `0.0.26` standalone CLI for Steal (zero external Blood dependencies).

## Invariants

- Canonical reference IDs match the web app and API (`UUID`). Short handles (`@r1`, `@r2`, ...) and `snapshot.json` baselines are local `0600` caches inside a `0700` dir scoped per profile and API origin.
- Never print, log, or pass API keys in process argv or error messages. Pass bearer tokens only through a private `0700` temp curl config file removed immediately after each request.
- Enforce `validate_service_endpoint` on every API URL: loopback `http://` (`127.0.0.1`, `localhost`, `[::1]`) or public `https://` only, no embedded credentials, no redirects (`--max-redirs 0`).
- Wrap untrusted external/extracted/AI content when `--wrap-untrusted` is passed (including `snapshot`, `diff`, `get`, `show`, `list`, `search`) and strip ASCII control/ANSI escape bytes from untrusted human output so saved sources cannot spoof CLI framing.
- Destructive operations (`rm`, `collections rm`) require `--yes` (unless previewed with `--dry-run`) and accept exactly one target.
- Keep `wait` polling bounded (`--timeout 1..300`, `--interval 1..10`) using Blood `std.time` (no shell `sleep`, no polling inside `batch`).
- Gate every change with `cd cli && blood check && blood lint && blood test && blood build -o /tmp/steal` (0 lint warnings/advice).
