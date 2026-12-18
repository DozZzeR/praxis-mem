# External Protocols & Platform Boundaries (`external-boundaries`)

> Health probes, silent fallbacks, third-party daemon/scanner/share-target quirks, payload limits, and OS/OEM input/layout behavior.
>
> **Parity notice:** Deterministically exported from frozen `T_warm_v2` (`t_warm_v2.sqlite`, engine `7572813`, consolidation order `Q -> P -> V -> F`). Contains identical atomic claims, provenance, applicability boundaries, caveats, and status (`candidate`, unverified by live target checks). Cross-project transfer corpus only; target-project knowledge excluded.

## C3:v1 — [heuristic | candidate | agent_hypothesis]

- **Statement:** External AI/chat tools may silently truncate large structured exports without error. Cap detail rows within a conservative character budget while keeping full-dataset aggregates, compact the wire format (e.g., positional rows plus a column header; pretty-print only for local preview), and end with an explicit end_of_data sentinel.
- **Applies if:** _(unrestricted; see premise)_
- **Excludes (not applicable if):** _(none)_
- **Premise:** when exporting structured multi-record datasets to external AI or chat tools with undocumented or bounded payload limits
- **Alternatives:** Use compact keyed JSON with short field names if downstream LLM comprehension degrades on positional arrays, or chunk exports into multiple explicit attachments.
- **Provenance & Caveats:** Observed empirically in dev.keslorod.quickexpense (bc62e446, 487eda35, 4821a40b) after Gemini silently truncated a 1.4M-char pretty JSON export around ~348k chars; led to a 200k-char cap, positional tabular rows (reported 0.54x size in commit notes), 366-day item detail cap, and end_of_data=true. Hypothesis because truncation thresholds are client-specific and downstream LLM accuracy on tabular vs keyed JSON was not benchmarked.
- **Epistemic Status:** `status=candidate`, `origin=agent_hypothesis`, `family=Q`, `episode_source=retro:Q:ask-ai-external-share-and-payload-limits`, `supporting_roots=0`, `counterexample_roots=0`, `hypothesis_roots=1`, `owner_approved=false`, `verified_check=false`, `lineage_roots=0`
- **Version History:** v1:candidate(created)

## C4:v1 — [heuristic | candidate | agent_hypothesis]

- **Statement:** Android ACTION_SEND inline text hits the ~1 MB Binder transaction limit (cap well below ~250k chars for encoding overhead) and must switch to a FileProvider attachment. Because some receivers (e.g., Gemini) reject application/json and drop EXTRA_TEXT when a file is attached, share as text/plain, embed the prompt in the file, and copy it to the clipboard as fallback.
- **Applies if:** `android`
- **Excludes (not applicable if):** _(none)_
- **Premise:** when sharing large text payloads and prompts to external apps via Android ACTION_SEND intents
- **Provenance & Caveats:** Observed in dev.keslorod.quickexpense (bc62e446, 78312f87; AiStatistics.kt and AskAiScreen.kt): MAX_INLINE=250_000 guards Android's ~1 MB Binder limit, while text/plain MIME, in-file prompt embedding, and clipboard copy worked around Gemini rejecting application/json and dropping EXTRA_TEXT with EXTRA_STREAM. Hypothesis because MIME/EXTRA_TEXT quirks are undocumented single-client behaviors that vary across target apps and versions.
- **Epistemic Status:** `status=candidate`, `origin=agent_hypothesis`, `family=Q`, `episode_source=retro:Q:ask-ai-external-share-and-payload-limits`, `supporting_roots=0`, `counterexample_roots=0`, `hypothesis_roots=1`, `owner_approved=false`, `verified_check=false`, `lineage_roots=0`
- **Version History:** v1:candidate(created)

## C9:v1 — [practice | candidate | agent_report]

- **Statement:** Reconstructing TextFieldValue (e.g., applying .uppercase() with a fresh TextRange) on every onValueChange discards TextFieldValue.composition, restarting IME composition and dropping/lagging characters when suggestions are active. Preserve the incoming TextFieldValue when text is unchanged, disable autocorrect for codes, and use VisualTransformation for display casing.
- **Applies if:** `jetpack-compose`
- **Excludes (not applicable if):** _(none)_
- **Premise:** when normalizing or uppercasing short-code text inputs backed by TextFieldValue
- **Provenance & Caveats:** Observed in dev.keslorod.quickexpense (f43bdd5d -> fixed in c3e13b6b after a HyperOS Android 16 tester report): SettingsScreen's currency TextValueSheet rebuilt TextFieldValue on every keystroke; fixed by preserving incoming TextFieldValue when transform(v.text) == v.text, setting autoCorrectEnabled=false, and adding UpperCaseTransformation with OffsetMapping.Identity. Caveat: no automated UI repro test was added.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=Q`, `episode_source=retro:Q:hyperos-ime-composition-and-double-inset`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C10:v1 — [heuristic | candidate | agent_hypothesis]

- **Statement:** Some OEM Android builds (observed on HyperOS/Android 16) shrink the window while still reporting full WindowInsets.ime, causing imePadding() on custom bottom overlays to double the offset and push sheets off-screen. Subtract any existing gap to maximumWindowMetrics before applying IME padding—only in full-screen windows, not multi-window/freeform.
- **Applies if:** `android`
- **Excludes (not applicable if):** `multi-window`, `freeform-window`
- **Premise:** when positioning custom full-screen bottom overlays above the soft keyboard using IME insets
- **Alternatives:** Audit Activity windowSoftInputMode and edge-to-edge WindowCompat inset dispatch first, or use standard ModalBottomSheet / platform IME inset animations where supported.
- **Provenance & Caveats:** Observed in dev.keslorod.quickexpense (f43bdd5d -> c3e13b6b) via a HyperOS Android 16 tester report on BottomOverlay.kt. Hypothesis because it is a single-OEM workaround with no automated test, it is undocumented whether windowSoftInputMode/edge-to-edge interacted with the ROM quirk, and the screenHeightPx(view) gapBelow calculation assumes a full-screen bottom-aligned window (API 30+; breaks in multi-window/freeform).
- **Epistemic Status:** `status=candidate`, `origin=agent_hypothesis`, `family=Q`, `episode_source=retro:Q:hyperos-ime-composition-and-double-inset`, `supporting_roots=0`, `counterexample_roots=0`, `hypothesis_roots=1`, `owner_approved=false`, `verified_check=false`, `lineage_roots=0`
- **Version History:** v1:candidate(created)

## C20:v1 — [practice | candidate | agent_report]

- **Statement:** For operational outbound health gates whose probe errors (auth, unsupported command, transport timeout) are indistinguishable from target outages, fail open with loud logging when state is unknown and block only on positively observed down state. Prefer passive subscription on an existing READ-privileged event stream over WRITE-privileged polling.
- **Applies if:** _(unrestricted; see premise)_
- **Excludes (not applicable if):** `security-gate`, `safety-critical`
- **Premise:** when gating non-security outbound operations on an external daemon or downstream health probe whose transport or permission errors can look like target downtime
- **Provenance & Caveats:** Observed in Family V (voice_bot_core: 70341db6 -> 25c978c0 -> e31f4982): fail-closed AMI polling (PJSIPShowRegistrations) lacked WRITE privilege and hit an invalid command on Asterisk 16+, causing 482 'SIP trunks DOWN' logs and 0 calls for a day (while tests only exercised an inlined helper instead of check_sip_registered()). Replaced with fail-open passive Event: Registry subscription over READ privilege. Caveat: missed-outage false-negative rate was not quantified, and visibility depends on the subscriber staying connected.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=V`, `episode_source=retro:V:sip-health-gate-ami-ttl`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C25:v1 — [practice | candidate | agent_report]

- **Statement:** When a pre-built or cached optimization tier silently falls back to live generation on miss, lookup-key or binding drift between producer and consumer can leave hit rate at 0% with zero errors and passing decoupled unit tests. Add a coupled producer-to-consumer contract test asserting the fast tier hits (not fallback) and monitor fallback rates.
- **Applies if:** _(unrestricted; see premise)_
- **Excludes (not applicable if):** _(none)_
- **Premise:** when an optimization or pre-rendered cache tier degrades silently into a live fallback on miss
- **Provenance & Caveats:** Observed in Family V (fotodetstvo-voice-bot c6d29636, GF-92): call_planner stored opening audio under 'opening' while graph_runtime queried 'start_prompt' on the latest contact work item; silent fallback to dynamic_tts left Level 0 pre-built openings at 0% hit rate (19/19 live turns with 3-4s pause) until a user complained. Fixed via explicit key mapping, session_data['work_item_id'] binding, and coupled planner/resolver tests.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=V`, `episode_source=retro:V:prebuilt-opening-key-and-model-digest`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C33:v1 — [practice | candidate | agent_report]

- **Statement:** Never validate security-sensitive external daemon replies with permissive suffix or substring checks (e.g., endsWith('OK'), which falsely treats 'stream: NOT OK' as clean) or truncated magic-byte prefixes (e.g., 2-byte JPEG FF D8). Match exact protocol response tokens and full magic-byte signatures, backed by adversarial negative boundary tests.
- **Applies if:** _(unrestricted; see premise)_
- **Excludes (not applicable if):** _(none)_
- **Premise:** when parsing text-based external daemon replies or validating uploaded file magic bytes at a security boundary
- **Provenance & Caveats:** Observed in Family F (kenyaESG/backend 5a898859, packages/domain/test/files.test.ts and packages/db/test-int/storage.int.test.ts): autonomous mutation pass (make attack block=files) exposed weak validation accepting 2-byte JPEG 'FF D8 00 00' and clamd replies ending with 'OK' such as 'stream: NOT OK\0'.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=F`, `episode_source=retro:F:evidence-scan-clamav-lifecycle`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)
