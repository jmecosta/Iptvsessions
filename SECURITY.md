# Security Policy

## Credentials

Kanalisto is bring-your-own-playlist. User playlist credentials are the most sensitive data in the system.

- **Never commit credentials.** No real usernames, passwords, playlist URLs containing credentials, API keys, keystores, or `.env` files in this repository. `.gitignore` blocks the common cases, but check `git diff` before every commit.
- Sample/test data must use `example.com` URLs and obviously fake values (e.g. `alice` / `secret1`) or `{username}` / `{password}` placeholders.
- By design, zero catalogue metadata reaches the backend: catalogues/preferences/commands are device-local or end-to-end ciphertext relay; credentials are injected only on the TV at play time and never stored/logged server-side. Trending is blinded epoch tokens, threshold >=5.
- Production secrets belong in a secret manager (e.g. Azure Key Vault) with envelope encryption — never in code, config files, or plain environment variables in the repo.
- Never ask testers or users to share their playlist credentials in issues, chat, or email.

## Reporting a vulnerability

Report security issues privately to the repository owner (Jorge) — do not open a public issue with exploit details or any real credentials. Include steps to reproduce using fake/sample data only.
