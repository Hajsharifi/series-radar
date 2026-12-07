# Contributing

1. Open an issue or a draft PR before a large change.
2. Work on a branch; `master` is release-only.
3. Run the full gate before pushing:

```bash
cd web && npm ci && npm test && npm run lint && npm run typecheck && npm run build
cd ../server && python3 -m pip install -r requirements.txt && python3 -m pytest tests -q
cd ../android-native && ./gradlew assembleDebug
```

4. Keep the local-first promise: no accounts, no analytics, no push tokens,
   no server-side user data. User data stays on the device unless the user
   explicitly exports it.
5. Persian-first copy: RTL-safe, Persian digits, lucide icons, no emoji.
6. One behaviour per commit; include the test that pins it.
