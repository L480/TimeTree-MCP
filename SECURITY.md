# Security Policy

## Supported versions

Only the latest published release (image tags `latest` / `X.Y.Z`) is supported
with security fixes. There is no LTS branch.

## Reporting a vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.
Report privately via
[GitHub Security Advisories](https://github.com/L480/TimeTree-MCP/security/advisories/new).

Expect an initial response within a few days.

## Threat model of a deployment

This server holds a TimeTree session for a whole account: anyone who can call
it can read and change every calendar, event and memo that account can reach.

- **`TIMETREE_EMAIL` / `TIMETREE_PASSWORD` live in the container environment.**
  Use a dedicated TimeTree account where possible and keep the values out of
  logs, images and version control. The server never logs them.
- **`HTTP_AUTH_TOKEN` is the only thing protecting the HTTP transport.** At
  least 32 random characters, enforced at startup; mandatory with
  `TRANSPORT=http`. It is compared in constant time and never logged.
- **Run it on a private network behind an MCP portal or reverse proxy, never
  exposed publicly.** Terminate TLS in front of it: the bearer token is sent on
  every request. Set `HTTP_ALLOWED_HOSTS` to the hostname(s) clients use to
  reject DNS-rebinding requests.
- **No persisted state.** Run the container with `--read-only --cap-drop=ALL
  --security-opt no-new-privileges`; it needs no volume. The TimeTree session
  exists only in memory and is lost on restart.
- **`GET /health` is unauthenticated** and returns only `{"status":"ok"}`.
- **Calendar content is untrusted text.** Event titles, memos and comments
  written by other calendar members are read by the connected LLM and can
  carry prompt injection; write tools are visible to everyone in the calendar.
