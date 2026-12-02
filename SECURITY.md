# Security policy

Usage Harbor runs on your computer and reads the logs your AI coding tools keep, so I take security reports seriously. Thank you for helping keep its users safe.

## Supported versions

Only the latest release gets security fixes. A fix ships as a new release, and the app tells you when one is out unless you turned off **Check for updates**.

| Version | Supported |
| --- | --- |
| Latest release | Yes |
| Older releases | No |

## Reporting a vulnerability

Please do not open a public issue, pull request or discussion for a security problem.

Report it privately through GitHub instead. Open the **Security** tab of this repository and choose **Report a vulnerability**. Only you and I can see the report.

If that button is not there, open an issue that only says you have a security report, with no details, and I will set up a private way to share them.

These details help:

- What you found, and what someone could do with it.
- Steps to reproduce, and the version and system you used.
- Whether you plan to share it publicly, and when.

## What to expect

This is a one-person project, so please allow a few days for a first reply. I will confirm what I can reproduce, keep you updated while I work on a fix, and credit you in the release notes if you would like that. Please give me a reasonable amount of time to ship a fix before you disclose it.

## In scope

- Anything that lets Usage Harbor read or send data it should not, such as prompts, keys or login files.
- The optional relay, which listens on 127.0.0.1 only and should never be reachable from another machine or from a web page.
- The app window, which should load only local files under its content policy.
- The release check, the price list download and the one-line installers on the site.

Problems in the AI tools Usage Harbor reads from, or in GitHub, Vercel or your operating system, are best reported to the people who make them.
