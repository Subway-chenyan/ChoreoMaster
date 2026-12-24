# Android choreography editor

Deliver Windows choreography editing and project interchange in the existing mobile shell, excluding MCP. The user delegated UX choices. Keep the bundled, offline, touch-first workflow and the separate read-only rehearsal viewer.

## Acceptance
- Edit performers, props, platforms, model assets, groups, visibility, height, rotation, personal and formation notes. Include batch operations, templates, clipboard and shape presets.
- Edit timings, keyframes, transitions and music markers. Keep the playhead and editing target coherent. Support precise seeking, repeated rehearsal and checking spacing.
- Expose stage background, LED, grid, direction, label and 3D controls. Support portable ZIP, choreography JSON and 2D/3D video sharing.
- Provide project duplication, search, recovery and safe reset. Preserve locks, undo and local autosave across orientation changes. No Electron IPC or MCP on Android.
- Verify with mobile core, touch UI and desktop regressions, typecheck, production and Android builds. Explicitly identify device-specific limits.

## Approach
Extend mobile drawers and reuse shared domain functions and renderers. A scaled desktop shell requires mouse gestures and desktop storage. Separate data models would endanger round trips. See [inventory](research/inventory.md).
