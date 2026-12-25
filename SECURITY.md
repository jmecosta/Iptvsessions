# Security Policy

## Credentials

Kanalisto is bring-your-own-playlist. User playlist credentials are the most sensitive data in the system.

- **Never commit credentials.** No real usernames, passwords, playlist URLs containing credentials, API keys, keystores, or `.env` files in this repository. `.gitignore` blocks the common cases, but check `git diff` before every commit.
- Sample/test data must use `example.com` URLs and obviously fake values (e.g. `alice` / `secret1`) or `{username}` / `{password}` placeholders.
- By design, ingest strips credentials from stream URLs to `{username}`/`{password}` templates before caching; credentials are injected only at playlist-generation/play time and are never stored in the shared catalogue or logged.
- Production secrets belong in a secret manager (e.g. Azure Key Vault) with envelope encryption — never in code, config files, or plain environment variables in the repo.
- Never ask testers or users to share their playlist credentials in issues, chat, or email.

## Reporting a vulnerability

Report security issues privately to the repository owner (Jorge) — do not open a public issue with exploit details or any real credentials. Include steps to reproduce using fake/sample data only.
