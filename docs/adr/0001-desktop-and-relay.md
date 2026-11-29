# Local desktop ledger and HTTP relay

**Status** Accepted

**Context** Developers want OpenAI API usage from several clients on their own computers. The prototype uses a macOS-only launcher and private account defaults.

**Decision** Use Electron with OS-backed safeStorage, SQLite via the bundled Node runtime, and a loopback-only authenticated OpenAI HTTP relay. Use electron-builder on native runners to produce DMG, NSIS, and Debian installers. Deploy the static landing page independently.

**Consequences** The app works with clients that can change their API endpoint and token. It records metadata only. Reported costs are read separately using the Admin API key. Linux needs a running supported OS credential store. Public signing requires protected platform credentials.
