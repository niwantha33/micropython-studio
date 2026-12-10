# UI-01 / UI-02 — Studio feature hub and quick-access toolbar

## Native interface
Open the MicroPython Studio activity-bar icon. Quick Actions provides 16 labelled shortcuts and a native view-title toolbar for Files, Run, Debug, Stop and Search (VS Code may move icons into overflow at narrow widths). The Feature Menu has seven collapsible headings with icons and command counts. Search Studio Features (including the existing MPS version status item) opens a native searchable Quick Pick with grouped descriptions. Context-bound actions navigate to the relevant local Explorer, Device Files or MCU Runtime view and explain where to invoke the action; they do not invoke argument-taking destructive handlers with missing context.

The catalog covers all 61 manifest-contributed commands exactly once. It does not claim coverage of every internal command or webview button. Existing operation handlers, command palette and original onboarding entries remain available. Studio Settings opens the extension's settings; Documentation opens the packaged README.

## Compact toolbar
Default compact status bar retains the Studio search launcher, selected device/transport, Shell, run target, Run, Stop and Start Debug. Flash, source check, adapter, memory, dashboard, WebREPL and simulator are available in the feature hub. Set micropython-ide.quickToolbarMode to full to restore the seven secondary legacy shortcuts. Existing sync/syntax indicators are unchanged. No changes to device status semantics (UI-03), execution authorization, firmware safety or file protocols in this UI phase.

VS Code does not expose an extension-owned arbitrary application main-menu bar. Native view titles, tree views and Quick Pick are used instead of injecting custom workbench DOM. Theme icons and text labels adapt to VS Code themes. No custom CSS/webview dependency.

## Integration note
PR #111 and #112 were merged into their stack branches, but main at 1b9c4dbe80a9da3ad1649e253a98cfafbe5a4c38 still contained 51 contributed commands. This branch starts at the verified #112 merge commit 85e54940eb24b53cd7cf270c025958dc8ebb5607, whose tree contains 57 commands. The PR targets main and intentionally includes FM-05 through FM-08 as prerequisites, not only the UI changes. Review the cumulative diff and CI before merging.

## Qualification
Run npm run qualify. New unit tests cover catalog membership, contextual routing, quick action references and toolbar mode defaults. Manually verify in desktop VS Code: empty workspace onboarding, configured project, activity bar/quick actions, all group expansion/search, context-bound routes, dark/light/high-contrast themes, narrow view overflow, keyboard and screen-reader navigation, compact/full changes and reload, existing Run/Stop/Debug and device workflows. Hardware qualification remains separate. No merge requested.
