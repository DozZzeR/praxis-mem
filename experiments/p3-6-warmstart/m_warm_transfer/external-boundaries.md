# External Protocols & Platform Boundaries (`external-boundaries`)

> Health probes, silent fallbacks, third-party daemon/scanner/share-target quirks, payload limits, and OS/OEM input/layout behavior.
>
> **Parity notice:** Deterministically exported from frozen `T_warm_transfer` (`t_warm_transfer.sqlite`, engine `705b3db`, consolidation order `Q -> P -> V -> F`). Contains identical claims, provenance, applicability boundaries, caveats, and status (`candidate`, unverified by live target checks). Cross-project transfer corpus only; target-project knowledge excluded.

## C2:v1 — [heuristic | candidate | agent_hypothesis]

- **Statement:** When exporting structured datasets from Android to external AI/chat apps via ACTION_SEND, design around three transport boundaries: switch from inline Intent text to a FileProvider stream well below Android's ~1 MB Binder cap (e.g., ~250k UTF-8 chars), guard against silent receiver-side file truncation with compact/tabular serialization, bounded record budgets preserving full aggregates, and a trailing end_of_data sentinel, and embed instructions inside a text/plain file (with clipboard fallback) because some receivers reject application/json or drop EXTRA_TEXT when a file stream is attached.
- **Applies if:** `android-share`, `action-send`, `binder-limit`, `llm-export`, `payload-compaction`
- **Excludes (not applicable if):** `direct-api-upload`, `first-party-receiver`
- **Premise:** Target receivers are undocumented third-party Android share targets (such as consumer AI chat apps) accepting inline text or FileProvider attachments.
- **Alternatives:** Use a direct authenticated API upload or structured file format when the receiver contract is documented and guarantees non-truncation and MIME/EXTRA_TEXT preservation.
- **Provenance & Caveats:** Retrospective git ledger Q-E2 (commits bc62e446, 487eda35, 4821a40b, 78312f87). Binder ~1 MB is an OS limit, while ~348k silent file truncation, application/json refusal, and dropping EXTRA_TEXT with attachments were empirically observed against one target (Gemini). Recorded as hypothesis because third-party app quirks vary across clients/versions, compaction ratios (0.54x tabular vs 0.73x short keys) come from commit notes rather than automated benchmarks, and downstream LLM accuracy was not measured.
- **Epistemic Status:** `status=candidate`, `origin=agent_hypothesis`, `family=Q`, `episode_source=retro:Q:ask-ai-external-share-and-payload-limits`, `supporting_roots=0`, `counterexample_roots=0`, `hypothesis_roots=1`, `owner_approved=false`, `verified_check=false`, `lineage_roots=0`
- **Version History:** v1:candidate(created)

## C6:v1 — [practice | candidate | agent_report]

- **Statement:** In Jetpack Compose text inputs that enforce casing or formatting on short codes, do not reconstruct TextFieldValue(transformedText, cursor) on every onValueChange: rebuilding TextFieldValue discards the active IME composition span and can restart composition, dropping or lagging keystrokes when keyboard suggestions are active. Preserve the incoming TextFieldValue unchanged when text is already valid, render display-only casing via VisualTransformation, and disable autocorrect for structured codes.
- **Applies if:** `jetpack-compose`, `android-ime`, `textfieldvalue`, `visual-transformation`, `input-formatting`
- **Excludes (not applicable if):** `plain-string-textfield`, `non-ime-input`
- **Premise:** A Compose TextField manages TextFieldValue state directly and normalizes or uppercases user input while soft keyboards with composition/suggestions may be active.
- **Alternatives:** Normalize casing only on submit/persistence while keeping raw input untouched during editing, or offer one-tap preset chips for common codes.
- **Provenance & Caveats:** Retrospective git ledger Q-E7 (commits f43bdd5d, c3e13b6b). Rebuilding TextFieldValue with uppercase() on every keystroke caused dropped/lagging letters on HyperOS (Android 16) when IME suggestions were active; preserving TextFieldValue when unchanged, disabling autoCorrectEnabled, and using an uppercase VisualTransformation fixed it. Note: no automated UI test reproduces the IME bug; the composition-reset mechanism likely affects other Android IMEs beyond HyperOS.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=Q`, `episode_source=retro:Q:hyperos-ime-composition-and-double-inset`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C7:v1 — [heuristic | candidate | agent_hypothesis]

- **Statement:** In custom Android/Compose bottom overlays, applying full WindowInsets.ime bottom padding (e.g., imePadding()) can double-pad and push the sheet off-screen on OEM ROMs (observed on HyperOS / Android 16) that simultaneously shrink the activity window for the keyboard and still report full IME insets. When targeting full-screen API 30+ layouts, guard by measuring the overlay's actual gap to the screen bottom (via maximumWindowMetrics) and subtracting that gap from max(ime, navigationBars) bottom inset, clamped at 0.
- **Applies if:** `android-ime`, `oem-quirks`, `hyperos`, `compose-insets`, `bottom-overlay`
- **Excludes (not applicable if):** `split-screen`, `freeform-window`, `pre-api-30`
- **Premise:** A custom bottom overlay runs in a full-screen window on API 30+ where OEM window resizing and WindowInsets.ime reporting may overlap.
- **Alternatives:** Use platform-managed ModalBottomSheet/Dialog inset handling or audit Activity windowSoftInputMode and edge-to-edge WindowCompat.setDecorFitsSystemWindows interaction on affected OEM builds.
- **Provenance & Caveats:** Retrospective git ledger Q-E7 (commits f43bdd5d, c3e13b6b). A HyperOS (Android 16) tester reported a custom BottomOverlay with navigationBarsPadding().imePadding() being pushed off the top of the screen; subtracting measured gapBelow fixed it. Recorded as hypothesis because no automated UI test reproduces it, it is unverified whether windowSoftInputMode/edge-to-edge interaction contributed, and maximumWindowMetrics gapBelow assumes a full-screen API 30+ window (unsafe in split-screen/freeform).
- **Epistemic Status:** `status=candidate`, `origin=agent_hypothesis`, `family=Q`, `episode_source=retro:Q:hyperos-ime-composition-and-double-inset`, `supporting_roots=0`, `counterexample_roots=0`, `hypothesis_roots=1`, `owner_approved=false`, `verified_check=false`, `lineage_roots=0`
- **Version History:** v1:candidate(created)

## C14:v1 — [practice | candidate | agent_report]

- **Statement:** For outbound health gates querying external daemons (e.g., Asterisk AMI), avoid fail-closed gating when probe-side transport, permission, or command-name errors cannot be distinguished from real target outages: fail-closed turns probe misconfiguration into 100% self-inflicted downtime. Block outbound work only on positively observed down state (fail-open with loud logging on unknown/unobservable state), and prefer passive subscription on an existing READ-privileged event stream over adding WRITE-privileged polling actions.
- **Applies if:** `health-gate`, `external-daemon`, `fail-open`, `passive-subscription`, `least-privilege`
- **Excludes (not applicable if):** `security-authz-gate`, `safety-critical-interlock`
- **Premise:** An operational pre-flight health gate protects outbound availability (not security/safety invariants) over an external daemon protocol whose probe errors can mimic target unavailability.
- **Alternatives:** Keep fail-closed gating only if false permits cause unacceptable harm and probe health is verified end-to-end against real daemon permissions and wire responses.
- **Provenance & Caveats:** Retrospective git ledger V-E1 (single Family V root in voice_bot_core commits 70341db6, 25c978c0, e31f4982; host wiring commits are derived consumers, not independent confirmations). A fail-closed AMI probe blocked all calls for a day (482 false DOWN logs) due to missing WRITE privilege and an invalid Asterisk 16+ action name, while initial unit tests only exercised synthetic wire helpers. Caveats: fail-open introduces unmeasured false-negative risk if the passive listener process goes down, and e31f4982's sip_state.py body was truncated in diff extract.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=V`, `episode_source=retro:V:sip-health-gate-ami-ttl`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)

## C17:v1 — [practice | candidate | agent_report]

- **Statement:** When a pre-rendered or cached optimization tier degrades silently into a live runtime fallback on lookup misses, contract drift between producer and consumer—such as mismatched lookup key names or omitted rendering dimensions (e.g., model_id) in content-addressed digests—can leave the optimization at a 0% hit rate with zero errors. Share one public key/digest function incorporating all rendering parameters across producer and freshness check, bind lookup to the exact session/work-item ID rather than 'latest for entity', and test end-to-end cache hits rather than isolated mocks.
- **Applies if:** `silent-fallback`, `tiered-cache`, `cache-key-contract`, `content-digest`, `hit-rate-test`
- **Excludes (not applicable if):** `fail-fast-cache-miss`, `single-process-in-memory-cache`
- **Premise:** A pre-computed asset/cache tier silently falls back to live generation on misses across a producer/consumer or core/host boundary.
- **Alternatives:** Store rendered text plus model/version metadata directly alongside the pre-built artifact pointer instead of reconstructing cache digests on the read path, and alert on hit-rate drops.
- **Provenance & Caveats:** Retrospective git ledger V-E3 (single Family V incident across fotodetstvo-voice-bot b98f521a, c6d29636, dc19de63 and voice_bot_core eb1c3f20; coupled halves of one fix, not independent confirmations). Storing under 'opening' while reading 'start_prompt' caused 19/19 live turns to fall back to dynamic TTS (3-4s pause), and omitting model_id left 13 stale v2 tokens addressable after switching models. Caveats: freshness check still reads voice_id from a separate helper than prerender_tts_provider(), the model test mocks the provider instead of running full build->resolve, and blind A/B numbers are commit-text reports.
- **Epistemic Status:** `status=candidate`, `origin=agent_report`, `family=V`, `episode_source=retro:V:prebuilt-opening-key-and-model-digest`, `supporting_roots=1`, `counterexample_roots=0`, `hypothesis_roots=0`, `owner_approved=false`, `verified_check=false`, `lineage_roots=1`
- **Version History:** v1:candidate(created)
