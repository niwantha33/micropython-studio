# FM-03 / FM-04 — guarded save and opt-in synchronization

## User workflow
Under MicroPython Studio → Feature Menu → Project & Files:
1. Select a saved local UTF-8 text file within the selected project's code directory, with the MicroPython USB Shell idle and connected.
2. **Save Local File to MCU** reads the destination and board identity, then requests approval to create or replace the corresponding file. Nested paths are preserved; parent directories must already exist. Existing identical bytes require no write.
3. **Enable Auto Sync for File** requires identical existing local/device bytes and an explicit consent prompt. It enrols that single file in the current connection session. Subsequent VS Code saves (including VS Code Auto Save) enqueue guarded local-to-device writes.
4. Use **Disable Auto Sync for File**, **Stop All File Auto Sync** or the status item to disarm mappings. In-flight writes already sent to the board may finish; queued writes are suppressed. Maximum 16 mappings. No settings are persisted.
5. Conflicts, missing target, busy REPL, failed writes, changed project/transport selection, changed session, running program or debug start disarm the affected mapping or all mappings as appropriate. Do not retry ambiguous outcomes until target and reported recovery files have been inspected. Ambiguous writes block the same board/path in the current extension host.

## Safety boundary
- Existing FM-02 direct remote editor remains separate. All writes share the existing device operation queue and byte-verified staged protocol. Direct remote changes cause conflicts with auto-sync baselines; the automatic workflow never adopts them silently.
- Manual creation is supported only after an explicit missing-file inspection, board identity and absence checks, staging and verification. No auto-created directories, no auto deletion, no two-way polling, no flash/reset, no remote code execution beyond raw REPL file operations. Concurrent writers outside Studio are not locked; this is not atomic across power loss or external threads.
- Local project containment, regular file, no symlinks, supported text/8 KiB limit. Hidden files and project device.cfg are excluded. boot.py may be manually written with explicit warning; auto sync of boot.py is rejected.
- USB MicroPython only. Wi-Fi, CircuitPython, large/binary files and project-wide automatic sync remain unqualified/out of scope. Existing file transfer functions remain available.
- Status indicator shows enrolled count, not connectivity or equality proof. Sync failures retain local changes; remote drift is detected on the next changed local save. No forced execution or retry.

## Qualification
Run npm run qualify. Hardware and desktop tests must include manual create/replace/no-op, same-name nested files, low storage, disconnect during stage/rename, board replacement, existing target appearing before creation, external edits/deletion, rapid saves, VS Code Auto Save, disabling while queued, debug/run start, project switching, boot.py rejection, and 8 KiB files on Pico 2 W and ESP32-S3. Tests cover pure path guards, protocol status, and coalescing; mocked acknowledgements do not establish hardware qualification. All 51 contributed commands are mapped into existing feature headings.
