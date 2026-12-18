# Field Notes

A React Native field journal built with Expo, SQLite and a Node.js sync API. The river survey, notes and attached CSV are synthetic. The hard case is an upload that **succeeded on the server but looked like a failure on the phone**.

[57-second simulator demo](docs/walkthrough.mp4) · [Native test](.maestro/walkthrough.yaml) · [Resumed transfer](docs/resumed.png) · [Merged journal](docs/merged.png)

| Offline capture | Lost upload reply | Conflict resolution |
| --- | --- | --- |
| ![Queued note](docs/offline.png) | ![Interrupted upload](docs/interrupted.png) | ![Compare both observations](docs/conflict.png) |

The recording slows down the interrupted upload and merge for review. The blue gear belongs to Expo Go.

## Run in the iOS simulator

Use Node 22.13+ with npm and macOS with Xcode, a bootable iPhone simulator, and Expo Go for SDK 57. Boot a clean simulator for a fresh walkthrough. In the repository run

```sh
npm run demo
```

The command installs dependencies and starts the loopback API on 4314 and Metro on 8081, then opens iOS. Accept the Expo Go prompt and dismiss its first-run developer menu. Ctrl+C stops the servers. SQLite persists in the app sandbox and `.local/field.sqlite` on the API host. Node 22 may emit an experimental SQLite warning. For another isolated run, boot a fresh simulator and use `FIELD_DB=:memory: npm run ios` after setup.

## Two-minute walkthrough

- **0:00** Tap **Online** to block sync in the app. Add a note at Willow Ridge, attach the sample survey CSV, enable **Simulate lost upload reply** and save. The record and retry ID live in the same SQLite row.
- **0:30** Tap **Offline** to reconnect and choose **Sync now**. After part two commits, the API drops the socket. The phone shows one confirmed part. Sync again. The server reports two saved parts, so only the third is sent.
- **1:00** In **Oak Bend**, add a space and “Fresh nests in the reeds.” after the existing sentence. Save, tap **Simulate teammate edit**, then sync. Open **Resolve edits** to compare the two copies.
- **1:30** Look at the [merge preview](docs/conflict.png). Both writers started with the same sentence. Check it appears once, then tap **Use merged copy** and sync. A further competing edit reopens review.

### Try two uploads together

In a fresh offline journal, attach the CSV to **Oak Bend**. Add **Willow Ridge** with its own CSV and enable the lost-reply switch only for Willow Ridge. Reconnect and sync once. [Oak Bend finishes while Willow Ridge waits](docs/partial.png). Close and reopen the app. Tap **Sync now** to finish the remaining file. The server exposes each download only after the complete file passes its hash check.

The [second simulator test](.maestro/partial-sync.yaml) automates both syncs without closing the app. Run `maestro test .maestro/partial-sync.yaml` on a fresh journal and API after dismissing Expo Go prompts.

## Design

```mermaid
flowchart LR
    A[Expo editor] --> B[(Device SQLite)]
    B -->|draft and revision| C[Sync engine]
    C -->|resume from offset| F[Upload endpoint]
    F -->|verify SHA-256| E[(Server SQLite)]
    C -->|idempotent PUT| D[Node API]
    D -->|write and receipt| E
    D -->|409 with team copy| G[Review on device]
    B -->|original and draft| G
    G -->|chosen copy| B
```

[Journal](src/storage.ts) coalesces unsent edits per record. [Sync](src/sync.ts) asks the API for the accepted part count before resuming. [The API](server/api.ts) keeps a receipt for each accepted mutation, returns the original response on retry, and rejects changed content under the same ID. Metadata and attachment transfer are separate. Incomplete attachments cannot be downloaded.

The client sends pending text before transferring files. A failed request marks just that record for retry. Before each send, the journal saves the outbound text, base revision and mutation ID. If the reply is lost, it skips that record on the same pull. On retry it replays the original write, then sends any newer local draft against the acknowledged revision. An intervening teammate edit still requires review. Transfers are sequential, so a slow request can delay later records.

### What a merge preserves

SQLite keeps the last synchronized title and text through repeated offline saves. [The merge rules](src/merge.ts) compare that original with both edits. A title change on one side and a text change on the other can coexist. When both writers add text after a space or newline, the preview shows the team text followed by the device addition. It keeps the shared opening and any identical addition just once.

For independent rewrites or older drafts without a known original, the preview retains both distinct texts in full. A single survey link survives a merge, even when the other device added it. [Competing site names](docs/choice.png), two different surveys or more than 2,000 combined characters require choosing a copy. The preview never commits on its own.

**Trade-offs.** This single-team exercise syncs manually, pulls all notes, stores a small three-part text attachment and retains receipts indefinitely. The switch simulates loss of connectivity at the sync boundary. It leaves Metro and the simulator network intact. Real connection loss also blocks sync or leaves work queued. There is no sign-in, deletion protocol, background worker or encryption layer. It targets a local iOS simulator.

## Verification

On an iPhone 16 Pro simulator running iOS 26.3, the recovered file had 180 data rows and 8,396 bytes. Its SHA-256 matched the note’s file ID. The device and server agreed on the original sentence and both additions at revision 3. Inspect the records with `curl http://127.0.0.1:4314/notes`. The download path is `/uploads/<file-id>/content`.

After setup, `npm run check` type-checks and exercises disk persistence, merge policies, competing writes, retry receipts, chunk validation and restart recovery through actual SQLite and HTTP. `npm run bundle` builds the iOS JavaScript bundle. CI runs both on Linux. The simulator walkthrough is separate. With the default journal open on a fresh simulator and an empty demo database, use `maestro test .maestro/walkthrough.yaml` from the repo root.
