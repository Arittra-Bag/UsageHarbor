# Contributing to Usage Harbor

Thank you for taking the time. Usage Harbor is a one-person project, so every bug report, idea and fix helps a lot. Replies can take a few days.

By taking part, you agree to follow the [code of conduct](CODE_OF_CONDUCT.md).

## Reporting a bug or a missing tool

Open an [issue](https://github.com/Arittra-Bag/UsageHarbor/issues). These details help the most:

- What you expected, and what happened instead.
- Your system, such as macOS on Apple Silicon or Windows on x64, and the Usage Harbor version shown in **Sources and settings**.
- For a missing tool, where it keeps its logs or database.

Please do not attach real logs. They can hold your prompts, file paths or keys.

For a security problem, please follow [SECURITY.md](SECURITY.md) instead of opening an issue.

## Making a change

1. Fork the repository and branch from `staging`. Pull requests go to `staging`, and `main` holds what has been released.
2. Install and start the app with Node 22.18 or later in the 22.x series, or Node 24 or later:

   ```sh
   npm ci
   npm start
   ```

3. Run the tests before you open a pull request:

   ```sh
   npm test
   npm run lint
   npm audit --audit-level=high
   ```

   CI runs these too. `npm run coverage` runs the tests and prints how much of `desktop/` and `cli/` they reach. The window script `desktop/app.js` is not in that report, because the tests load it another way. Do not read the number as covering the window code.

   If you changed the window, also run the desktop walk described in [Build and test](README.md#build-and-test).
4. Keep each pull request small and focused on one thing, and say how you tested it.

## Promises every change keeps

Usage Harbor makes a few promises to the people who use it, so every change has to keep them.

- It never reads a login file, a key file or the OS keychain.
- It never stores prompts, answers or tool output.
- It has no telemetry and no account. A new network request needs a setting that turns it off and a line in [docs/privacy.md](docs/privacy.md).
- It never calls a model or spends tokens.
- Tests use temporary folders and never touch your real `~/.claude`, `~/.codex` or other tool folders.
- It stays free to build and run, so please avoid paid services and paid code signing.

## Style

Follow the code around your change. Commit messages start with a short prefix such as `fix:`, `feat:`, `docs:` or `test:`. Docs and app text use plain, short sentences.

## License

By contributing, you agree that your work is licensed under the [MIT License](LICENSE).
