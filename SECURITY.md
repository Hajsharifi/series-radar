# Security policy

## Reporting a vulnerability

Please do **not** open a public issue. Use GitHub's private
[Security Advisories](https://github.com/Hajsharifi/series-radar/security/advisories/new)
form, or email the maintainer listed on the repository profile.

Include the affected version (`version.json`), a minimal reproduction, and the
impact you believe it has. We aim to acknowledge within 72 hours.

## Scope

- The API at `radar.hajsharifi.online:8443` (read-only, no accounts).
- The Android shell and the web bundle it embeds.
- Release artifacts and their signatures.

## Out of scope

- Findings that require a rooted device or a modified system image.
- Best-practice suggestions with no demonstrated impact.
