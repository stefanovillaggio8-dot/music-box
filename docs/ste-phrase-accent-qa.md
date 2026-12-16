# Smart Mix: phrase and accent candidate ranking (QA only)

1. Preserve the existing native meters, content/vocal vetoes, harmony and independent pulse certificates.
2. On already eligible cue windows, compare the precomputed pulse accents beat by beat; accept section evidence only on the correct side of the cue (source phrase ends, target phrase starts).
3. Prioritize a different entry/exit/duration over a slightly different speed at the same cues. Keep a capped set of alternatives. Never promote a rejected window or issue a playback certificate.
4. Only when Windows is back and permitted, use exact local Ste files, Gym excluded, compare A/B in the native offline player and preserve all 20 approved plans as-is. The cloud test runs only on numeric evidence and does not render tones or songs.

Research:
- [Beat This!](https://arxiv.org/abs/2407.21658) provides downbeat hypotheses; timing agreement is distinct from observed accent shape. Keep independent PCM checks; no new model at runtime.
- [Librosa/Foote](https://librosa.org/doc/latest/api/generated/librosa.segment.recurrence_novelty.html) provides a structural novelty reference already reflected in native analysis. Reuse its native hashed measurements instead of treating every fourth bar as a phrase.
- [Essentia HPCP](https://essentia.upf.edu/reference/std_HPCP.html) explains local pitch-class measurement; keep native PCM chord checks rather than transposing songs on the basis of a global key.
- [Demucs](https://github.com/facebookresearch/demucs) informs separating vocal evidence from backing. The native vocal veto stays unchanged; no model, weights or stem audio deployed from cloud.
- [Mixxx](https://manual.mixxx.org/2.5/en/chapters/user_interface) uses distinct EQ bands. A future low-band handoff needs measured low-band envelopes/peaks for each candidate and listening evidence, not proxies from onset/chroma; no unverified automatic EQ is enabled here.

Use the existing pinned Ste scope from a local isolated application snapshot. Before any real run, reconcile that scope with the verified live Gym exclusion (including byte-identical aliases) and the frozen approvals. The QA command rejects any input feature outside its Ste scope or with a different recording hash. It requires partial mode and a new report path and does not render or install any plan:

    node tools/build-structural-beat-plans.cjs --ste-phrase-accent-qa --allow-partial --features=<ste-only-evidence> --report=<new-qa-file>
    node --test tests/ste-phrase-accent-qa.test.cjs

This is a candidate on the checked-in native generator, not a reconstruction of the newer, local-only Windows worktree.
