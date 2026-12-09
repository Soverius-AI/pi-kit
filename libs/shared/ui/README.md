# shared-ui

Renderer code several domains share that is not a store: the diff viewer and its row model, the context menu, the settings
catalog with keybinding and shortcut helpers, the API-key and onboarding helpers, model and thinking labels, the context
thresholds and the Files-panel drag type; and what the desktop and the Cloud client both show that is no design-system primitive: the model
panel (`pk-model-panel`) with the pure picker logic it draws, and the composer frame (`pk-chat-composer-frame`, which holds CopilotKit's
attachment queue and takes its texts as inputs) with `toBase64`. Specs run in the Angular unit-test builder. Tags `scope:shared`, `type:util`; alias `@pi-kit/ui`.
