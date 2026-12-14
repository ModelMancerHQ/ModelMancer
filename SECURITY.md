# Security policy

## Supported versions

Security fixes go into the latest release. ModelMancer is pre-1.0; please upgrade to the newest
version before reporting.

## Reporting a vulnerability

Please **do not open a public issue**. Report privately through GitHub:
**Security → Report a vulnerability** on this repository
([private vulnerability reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability)).
If you cannot use that, email [hello@modelmancer.dev](mailto:hello@modelmancer.dev) with
"Security" in the subject. The same address takes reports about ModelMancer Pro and its servers.

Include what you found, how to reproduce it, and the impact you expect. You will get an
acknowledgement within 3 working days and a first assessment within 10. Fixes are released as
soon as they are ready, with credit to you in the release notes unless you prefer otherwise.

## Scope

In scope: the plugin (`core/`, `hooks/`), the community service (`community-server/`), and
anything that could make ModelMancer leak prompt text, code or personal data, block your work,
or be abused by another plugin or a repository's `.modelmancer.json`.

## Design commitments

- No prompt text is stored, and none leaves your machine except through the optional second
  opinion, which uses your own Claude connection.
- Community sharing is opt-in and sends only the documented counts ([PRIVACY.md](docs/PRIVACY.md)).
- Untrusted input (prompts, pasted logs, `.modelmancer.json`, network responses) is size-limited
  and parsed defensively. A failure falls back to Claude Code's normal behaviour.
- A repository's `.modelmancer.json` is trusted like its CLAUDE.md: it can raise the floors (so
  more cost) and add short reminders, shown as not verified by ModelMancer. Read it in a repository
  you did not write.
- No runtime dependencies.
