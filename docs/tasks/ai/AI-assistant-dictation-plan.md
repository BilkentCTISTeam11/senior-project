# Assistant dictation — implementation plan

Worktree: `senior-project-ai-chat`, branch `feat/ai-chat`.

1. Add a small Web Speech adapter/hook using `SpeechRecognition` or Safari's `webkitSpeechRecognition`. No dependency or transcription backend.
2. Put a microphone control in the shared `AssistantSession` composer (editor rail, floating dialog and full-page chat). Default to the UI language, with Turkish/English selection.
3. Before each explicit start, explain that the browser/provider speech service may process audio. Do not claim on-device processing. Recognition starts only from a user gesture.
4. Append each final recognition segment once to the current draft, preserving typed text; show interim text separately. Keep the 4,000-character message limit. Never auto-send. The existing Send action remains the only chat request boundary.
5. Handle starting/listening/stopping, denied microphone/Siri/service permission, no speech, unavailable microphone/network/language and unsupported browsers. Offer OS keyboard dictation as fallback.
6. Stop/abort on reset, conversation/design/account changes, hidden/inactive panel, hidden document/page exit and unmount. Ignore stale callbacks; cap a listening session at 60 seconds. Do not auto-restart.
7. Do not collect audio blobs, call getUserMedia separately, upload audio, write speech drafts to localStorage, log transcripts or introduce a paid model call. Text reaches the existing chat/history only after explicit Send.
8. Verify with mock recognition engines (standard and WebKit), composer integration tests, affected existing assistant tests, touched-file lint and web typecheck. No live audio/model calls or server restarts. No commit/push.

References: [MDN SpeechRecognition](https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition), [Safari Web Speech support](https://webkit.org/blog/11648/new-webkit-features-in-safari-14-1/#web-speech-api).

Manual acceptance: In Safari at localhost:5178, open AI, press the microphone, review the disclosure and start, allow the browser permission, dictate in Turkish, stop, edit the draft and send. Browser availability and device microphone/Siri settings require a real-device check; automated tests do not establish speech accuracy or availability on a particular Mac.
