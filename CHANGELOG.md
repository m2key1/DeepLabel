# Changelog

What changed in each release of DeepLabel, newest first. Versions follow
[semantic versioning](https://semver.org): the major number rises for a change that needs
action from whoever runs or calls DeepLabel, the minor for new features, the patch for fixes.
Every release is also a [GitHub release](https://github.com/m2key1/DeepLabel/releases), which
the version in the app's footer opens.

## [Unreleased]

## [0.3.0] - 2027-01-01

### Added

- Settings offers one colour for all lines under Fill, where overlapping lines show as darker
  places, instead of two colours in turn.
- The owner of a published LLM connection sees who read how many pages with it each month, and can
  set a monthly page limit (#252).
- A dataset's pages can be searched by name or number (#255).
- `F` in the page and map editors shows only the shape being drawn or selected: tap or hold (#257).
- Shapes close to the one being drawn or reshaped fade to an outline; a setting switches it off
  (#258).
- A class key boxes a single selected line, as it does several (#261).
- Lines can be outlined as noodles, at an even height along their centre, and bent lines are
  straightened before OCR reads them: a line shape setting per dataset and workspace, on the Try
  page, in the recognition API and for training line models. New datasets start on Noodles (#259).
- Auto-fit boxes, a switch saved with each page, keeps layout boxes exactly around their lines (#265).
- The dataset page shows the CER and WER over its checked lines, and its page table a sortable CER
  column (#264).

### Changed

- The LLM connections page starts with the connections, tests them when they are saved, offers the
  image size as a choice, and says when a key is sent unencrypted and who pays for reading (#251).
- The dataset table stays a table in a narrow window, with compact rows, instead of switching to
  cards; a phone still starts with cards and can show rows (#254).
- The selection box in the page editor takes lines it touches; boxes still have to be inside (#260).
- The transcript page's keys are listed in Settings and can be changed there, and two entity classes
  of a dataset can no longer have the same key (#262).
- One key can no longer run two commands: your own key wins over a new default, and keys with a fixed
  use, such as the digits, cannot be bound.

### Security

- Disabling an account deletes the LLM keys it had saved, and connections it had published with one
  are no longer offered. Accounts that are already disabled lose theirs with the upgrade.
- An LLM key can only be saved for an `https://` address or a server in the own network.
- An `LLM_SECRET_KEY` under 32 characters no longer accepts new keys; `python -m app.change_llm_secret`
  moves the saved ones to a new secret.

### Fixed

- Redo works after Undo on pages where the layout model numbered the boxes out of reading order (#267).
- An Editor can undo drawing a box around existing lines (#266).
- The page's CER and WER no longer count imported text as OCR without errors (#264).
- A click in the page editor picks the line whose outline the pointer is inside, not the neighbour of
  a sloping or curved one; where lines overlap, the one it is deeper in (#263).
- **Re-apply LLM agreement** can now mark lines reviewed that language models had already agreed on
  before that setting was switched on, and the agreement settings can be changed there (#246).
- Uploads over 8 MB work again; since 0.2.0 they failed with a 500 (#250).
- Layout and line models can be trained again when any dataset has test pages; since 0.2.0 every
  dataset then counted as having nothing to train on (#268).
- A dataset's name no longer disappears from the table when its labels need the room; the labels
  shorten to icons first (#253).
- In the page editor, a click on an empty spot with the select tool clears the selection (#256).

## [0.2.1] - 2026-12-29

### Fixed

- Line detection no longer stores a line twice: detecting a box again replaces the Unassigned
  lines inside it, and a line found in two overlapping boxes, or twice by the model, is kept
  once (#242).
- Layout detection no longer stores a region twice: of two text boxes over the same region the
  more confident one stays (#243).
- A model backend that answers late while it loads a model no longer fails the dataset; it is asked
  again for up to five minutes (#244).
- An import from a IIIF manifest waits and asks again when the archive limits requests, instead of
  marking every further page unreadable (#245).

## [0.2.0] - 2026-12-29

### Added

- **Tag all** in Entities suggests a tag's class wherever the dataset has the same text, and
  **Next unconfirmed** goes from page to page with tags that wait for someone.
- Entities opens a page by its number, and a reload or a shared link returns to it.
- **Store the run in** in the training form: a cluster run keeps its data in a project folder or in
  the home folder, with the free space shown, and is refused before the upload if it does not
  fit (#231).
- On a double-keyed page each keyer can tick the lines they are done with. The tick has its own
  colour, only that keyer sees it and it is no check; handing in with lines unticked asks first (#232).
- **Finger** switch in the page and the map editor for a tablet without a pen: one finger draws and
  selects, two fingers move and zoom (#229).
- The editors' touch buttons carry an icon beside their name, three to a row (#229).
- **Merge** and **Cut** buttons beside Multi on a touch screen, in the page and the map editor, so
  neither needs a keyboard (#228).
- On a phone the line's picture stays above the keyboard while its text is typed, and the special
  characters used last come first.
- **Try again** on a failed dataset and **Continue** on a cancelled one, beside Run and as a
  group action: the dataset is queued again as it stands and finishes what is still waiting,
  discarding nothing (#188).
- iPad & Apple Pencil editing: both the page and tile editors now separate stylus (`pen`) and
  touch (`touch`) input so fingers always pan and pinch-zoom while the stylus draws, selects,
  reshapes and erases with active palm rejection, stylus eraser-end support, coalesced freehand
  sampling, touch-friendly character keyboard taps, and on-screen rail controls for Multi-select,
  Free reshape, Snap angle, Erase checked, Add/Remove corner and Finish shape (#84).
- Entities mode: a dataset **Entities** tab showing running text beside the scan for tagging
  people, places, organizations, roles, dates and terms across single or multiple lines via
  click or keyboard shortcut, with per-dataset classes seeded from a built-in TEI/BIO template,
  automatic offset realignment (and review flagging) on line edits, LLM page pre-tagging with
  confirm/correct workflow, and TEI XML, JSON and BIO/CoNLL exports (#38).
- Assigning pages: a Manager hands a dataset's pages or ranges to its people, the page table shows
  and filters whose each page is, and Next in the page viewer goes to your next page (#137).
- Handing in and signing off: an assignee hands their page in, and an Editor or a Manager signs off
  a page whose lines are all checked or sends it back with a note. An unchecked line takes a
  sign-off back, and an OCR run can train only on signed-off pages (#36).
- Double-keying: with a dataset's switch on, two people type each page without seeing each other's
  text, the lines they typed alike are checked, and an Editor or a Manager who did not type the
  page settles the rest from both versions (#37).
- An admin's invitation, and the approval of a sign-up, put the person into workspaces at once (#134).
- Transfer ownership of a dataset, or of a workspace with the datasets its owner made in it (#79).
- Nested folders sort a workspace's datasets, in the list and the rail, without changing who sees them (#133).
- Rights for single pages of mixed material, a rights filter in the dataset list and Search, rights
  read from METS, Dublin Core and TEI imports, and training on material in copyright only once
  its owner confirms it is permitted (#42).
- IIIF manifests and collections in Presentation API 4, which the IIIF cookbook already publishes,
  are read like version 3 (#153).
- A second factor at sign-in: an authenticator app and recovery codes, set up on DeepLabel's
  own sign-in page, asked at every sign-in where a deployment requires it, and reset by an
  admin for a lost phone (#135). `python -m app.second_factor_setup` requires it on Authentik.
- Rights for a dataset's scans and a licence for its transcriptions, from a closed list, with
  every change logged. A new dataset asks for the licence, a IIIF import fills the rights, and
  every export carries them (#42, first part).
- Page types: a dataset's pages can be cover, blank, table or image, each type with the steps
  a run takes on it; covers and blanks are not read, and a page line detection found nothing on
  is offered as blank. Datasets and pages carry free metadata, written in Info, exported into
  TEI and PAGE XML, and taken from a IIIF manifest (#40).
- A deployment can name who runs it, with a link and a logo, small in the footer and on the sign-in
  page (`OPERATOR_NAME`, `OPERATOR_URL`, `OPERATOR_LOGO`). The top bar shows a small drawn
  scene behind the name around Christmas, New Year, Easter and Halloween.
- An archived model can be deleted from its page, with its run and checkpoint, by whoever
  trained it or an admin (#152).
- A finished layout run is scored beside its base model on its held-out pages, per class
  and page by page, on the run's page; older runs get it from a button (#150).
- Search every dataset you can open at once, from Search in the top bar (#41).
- A dataset's History tab lists its runs, opens what each changed, and reverts one (#39).
- Your default prompt is an always-open, self-saving editor with your reference images placed
  in the text, sent to the model in that order (#35, first part).
- A IIIF import takes the archive's own transcriptions - an ALTO, PAGE or hOCR file, or text
  annotations - onto their pages (#63).
- The New job wizard shows a PDF as its pages, so single pages or ranges of it can be left out before upload (#46).
- The page editor shows which box, or gathered set of boxes, a colleague has selected (#80).
- A recognition API: pages or line images in, lines and text out, nothing stored (#93). Big
  requests can be queued and fetched later (#96), lines can carry their confidence bands (#97),
  layout regions can be found first (#98), and a request's pages can be kept as a dataset (#99).
  Each account's reading is counted, with an optional monthly cap (#94); a token can be limited to
  chosen models (#110), and an admin allows it person by person (#113).
- A Try page to read your own scans with any model (#95): the text beside the scan and as tall as
  it, following the hovered line (#119), what a scan is waiting on (#108), TIFF scans (#118), a
  choice of reading order (#120), and new scans shown at once (#121).
- Shared notes on datasets and pages.
- Test data: pages marked as test pages stay out of training, a training can be scored on several
  test sets, and each is shown on its own.
- Per-dataset limits on its use for training, scoring, external LLMs and export by others.
- PAGE XML, ALTO, hOCR and TEI import and export with the full layout (#61), the scans in every
  archive export, and a zip of scans taken as pages.
- Text datasets from a IIIF manifest, with their lines exported as Web Annotations.
- A step-by-step New job wizard with page picking and convention flags; a dataset's settings
  change in the same steps.
- A catalog of convention flags with descriptions and examples (#56, #57); an OCR training can
  teach a model new flags.
- Augmentation pipelines for layout and line models, previewed on checked pages; the catalog is
  re-read when a backend is updated (#50).
- Layout element shapes per dataset: aligned boxes, rotated boxes or polygons (#64).
- An Automatic OCR decoding that reads each model the way that suits it (#101), including a
  token decoder's own reading (#102, #103).
- An offer to re-run steps whose model has been replaced, and models marked as another's new
  version.
- A queue drawn as a timeline with estimated start times (#55).
- Sign-in, sign-up with an admin's approval, and passwords on DeepLabel's own pages (#67), with a
  live strength meter (#76); a username works as well as an email (#75).
- A footer with the version and links to the documentation, the source and the issues.
- Every page fits phones and tablets (#87, #104).
- `MAX_PDF_PAGES` refuses a PDF with more pages than that, 5000 unless set.
- A keyboard map of the shortcuts (#31) and a character keyboard that finds characters by name (#33).
- A transcription check: a model reads a dataset's checked lines to find wrong ground truth, and a
  flagged line is fixed from its row (#126).
- Line models are evaluated against checked outlines: found, missed, merged, split and extra lines,
  with both sets of outlines drawn over the scan (#130).
- A run past its best can be stopped at once, keeping its best epoch as the model, where its
  model backend can do so (DeepOCR) (#125).
- Two or more selected lines or boxes are outlined alike and framed together: drag inside the
  frame to move them all, its handles to scale them (Shift keeps the proportions), and its
  turn handle to turn lines, and boxes where the layout allows turned shapes. One undo step
  takes it back (#209).

### Changed

- DeepLabel is now licensed under the GNU AGPL v3 instead of Apache 2.0: whoever runs a changed
  version for others offers them its source. The Python client stays under Apache 2.0, and so do
  the releases before this one.
- The footer and the sign-in page link to the source of the running version; `SOURCE_URL` names
  another repository for a changed one.
- The browser tab shows DeepLabel's own icon: a line of handwriting in a selection box.
- The phone version is compact: one row of controls with the rest in menus, cards for datasets,
  one line per row in the page viewer, page buttons at the bottom, special characters above the
  keyboard, and no drawing tools (#219, #220).
- The dataset list appears within seconds of a start on a large database, not after a minute.
- Accounts are only **Admin** or **Member** now, and what a Member may do is set per workspace and
  per dataset (#131, #176). A **Viewer** reads. An **Editor** also corrects and checks lines, signs
  pages off, adds pages, changes the dataset's settings, runs models and language models, exports,
  and trains where an admin has allowed it. A **Manager** also manages the people, assigns pages,
  moves and deletes, and may discard checked lines on a re-run. Deleting a workspace, handing one
  or a dataset over, and loosening restrictive rights or data use stay with the owner or an admin.
- **Upgrading needs steps by hand**, all under Upgrading in docs/DEPLOYMENT.md. Everyone
  but the owner is an Editor on what is shared with them until `app.carry_roles` has run: it keeps
  former Viewers as Viewers and makes 0.1.0's Members Managers there, as they were (#216). An LLM
  connection to a private address is refused until `LLM_ALLOWED_HOSTS` names its host (#178).
- Every dataset sits in a workspace, open to its members, or in its creator's private Sandbox, from
  where it can still be shared with single people (#131). A person's role in a workspace holds for
  its datasets, and a dataset can make an exception for them. New job asks which workspace a
  dataset is made in, and a + on each workspace starts one there. Nobody sees a workspace they do
  not belong to: a dataset given to them on its own is listed under Shared with you. Only an empty
  workspace is deleted, and admins' visits to a dataset are no longer recorded.
- A Members dialog replaces Share (#132): it lists a workspace's or a dataset's people with their
  roles, adds someone by typing their name and saves each change at once. Its owner and Managers
  can also invite someone new there by email, with a link that works once within 7 days, unless an
  admin has taken **Invite people** from them.
- A new Member trains on the local GPU only once an admin allows it; existing accounts keep the
  training they had.
- Cluster training: each person now trains under their own cluster login using a generated
  personal ed25519 SSH key and cluster username under Settings -> Cluster (SLURM), unlocks
  their own second-factor session, and picks the project account from their own `sacctmgr`
  associations. Both the username and the project account are required; there is no shared
  default. Runs store their submitter's cluster login; if the owner's session drops while
  a job is running, it stays active showing "waiting for <owner> to reconnect" with an unlock
  banner and catches up automatically on reconnect. Only the owner can cancel a cluster run.
  Also hardened SLURM polling against empty `sacct` output, transient active states, per-job
  timeouts, cancel/delete races, and zombie SSH processes (#10).
- LLM prompts: retired per-model prompts from the active hierarchy (existing ones stay visible
  read-only to copy or clear), added inline image placement and drag-and-drop chips to dataset
  prompts, added reference image captions and reordering, added a Dataset's prompt / Your prompt
  switch in the transcribe dialog (remembered per dataset), and recorded the exact prompt text,
  source and version on each reading (#35).
- The editors' on-screen stand-ins for keys and right-clicks (Multi, Free, Snap, Erase checked,
  the corner toggles) show only on a touch screen, and Multi no longer changes a drag: Snap
  alone stands for Shift there, snapping turns and keeping a scaled frame's proportions (#212).
- The owner's word that training on restricted material is permitted lapses when the dataset is
  transferred, and is asked again for a restricting statement it did not cover (#168).
- A step switched on after some pages went through without it is offered on just those pages,
  and a page layout passed by no longer counts as layout done (#138).
- A dataset's pages are ingested beside the GPU queue, two datasets at a time, and the dataset
  shows as Ingesting until it joins the queue (#140).
- The Corpus tab is folded into the dataset's menus: documents under More, cutting again in
  Run, reading against the documents in the language-model dialog, a No document match filter,
  and each page's stretch in the page viewer; old Corpus links open the dataset (#49).
- The page table shows which pages are marked lines complete, the ones line detection trains
  on, in a Lines column with its own filters; the text filters are now called Text checked and
  Text unchecked (#78).
- The training form and pre-flight say the validation share is drawn as whole pages (#127).
- Layout training repeats a small training set so each epoch holds 200 pages, stops early on
  its smoothed score, defaults to 100 epochs instead of 1000 and keeps only its best weights; a
  cluster run brings back only its model and leaves no folder behind, and the pre-flight warns
  about classes with too few boxes (#146).
- A model and the run that made it are one page, opening on what it learned from and how the
  training went (#123); a run shows the epochs it was left to train for (#115).
- Every evaluated model is one row of one table, a column per test set and one score per cell (#124).
- A model family draws its versions as one line and names them in full (#53, #91).
- A finished OCR run is scored in Automatic decoding only (#122).
- A run from a trained model stops early by default, after 10 validations without a better score,
  and the training form warns when a long run has no early stopping (#125).
- Line crops are cut plainly, without painting out what lies outside the outline (#129).
- Models that fit on the card stay loaded together instead of being swapped for every page (#128).
- Line corrections are saved unchecked; checking is a step of its own.
- The page editor: labels on every box in edit mode (#77), lines that stay in the box they lie in
  (#71), a class pressed over gathered shapes draws a tight box (#74), Ctrl draws over a selected
  shape (#70), and edits show at once and are saved in the background, each one revision-checked
  (#72, #81, #82).
- Scans scroll sideways with Shift and the wheel (#68), and the held wheel button pans (#69).
- The transcript loads a page at a time, searches on the server and fills the window (#47, #48).
- The dataset page, the viewer bar, the dataset list, the runs table and the people table are
  regrouped around what is used most.
- Large uploads are sent in parts.
- Log out ends the Authentik session as well (#66).
- New API tokens last a year by default (#34); "Opening a page" settings are now "Default
  visibility" (#32).
- A model family's graph keeps its main line to the family's own versions, in the accent
  colour, and puts every fine-tune on a branch, even the default (#202).
- A model family's graph lists its rows by version, then by date, so a version's fine-tunes sit
  just above it whenever they were trained (#207).
- Taking a reading offered under a line also checks the line, in the same save; a keyer still
  takes only the text (#204).
- Merging two or more lines makes the merged line the outline around them all (their convex
  hull) instead of a four-corner box, so a curved or offset line keeps a tight shape (#208).

### Fixed

- A new account that signs in twice at the same moment no longer gets an error in one of the two (#241).
- Entities: tapping a class tags the selected text in Safari on a touch screen too (#239), and Tag all
  asks in a dialog of the app, which an iPhone does not suppress (#240).
- An entity tag stays on its text when a line gets a new reading or is split, merged or replaced,
  and asks for a review where that is not certain (#235). TEI and BIO exports hold confirmed tags
  only, nest a tag inside another, and are valid whatever a file is called (#236). Pre-tagging finds
  a word each time it stands on a line (#237), and quick paging no longer shows another page's
  text (#238).
- A reviewer who has a double-keyed page open is offered both versions of a line as soon as the
  second keyer hands in, without a reload (#234).
- Taking the OCR model's own reading from a line's list offers the typed correction back, as taking
  any other reading does (#225).
- Double-keying from empty lines no longer checks a line neither keyer typed as an empty one: it
  keeps the text it was read with and waits for the reviewer (#37).
- An open page shows at once that it was handed in, sent back or signed off, with the note (#223).
- A long notice of who has a page open is cut short, or gives way to the people's avatars,
  instead of squeezing the page viewer's buttons over each other (#224).
- Line detection no longer replaces a line a person drew, reshaped or checked: re-detection
  after a box is edited, a page's **Line detection** run and a dataset re-run from line
  detection keep those lines and only add what they find elsewhere. The page Run menu and the
  Re-run dialog offer **Replace drawn and checked lines too** for the old behaviour (#186).
- A re-run, page run, re-read or line re-detection is refused with the model backend's error
  when a backend it needs does not answer, instead of emptying the pages and failing in the
  runner (#187).
- The group re-run preview counts what the run asked for: an OCR re-run no longer counts the
  checked lines it leaves alone among those it reads and clears, a layout re-run lists the
  checked lines it replaces as discarded rather than "left alone", and each row is worded for
  its action (#189).
- Retrying a failed training checks the caller's role on its datasets again, as starting one
  does, so someone removed from a dataset can no longer train on it through a retry (#191).
- Rerun is offered only to someone granted hardware to train on, and the training form says
  so and keeps Next disabled for someone without (#196).
- On a narrow screen a long workspace name is cut short, whole on hover, instead of running
  over its dataset and member counts and squeezing its actions onto two lines (#194).
- The header's "others online" pill keeps to one line beside a long breadcrumb (#197).
- An admin's **Send to review** on an evaluation flags the lines instead of failing with a
  server error (#198).
- The training form keeps to the base model you picked when the settings of the one before it
  come in late, instead of showing that model's backend and defaults (#201).
- A drag in the page editor that leaves the scan to the left, over the rail, still selects
  or draws on the scan instead of jumping to somewhere else on the page (#206).
- The loupe shows a merged or reshaped line's new crop, and a box its new crop, instead of the
  old one a crop request still under way could leave in the cache (#205).
- The loupe's 1:1 button sits in one row with the turn buttons instead of half under them on a
  touch screen (#214).
- The loupe's notes, such as "upscaled 2.3x", have a nearly solid background, so they stay
  readable over the scan in dark mode (#215).
- The iPad version is even throughout: every control is 36 px instead of a mix of sizes, icons sit
  in the middle of their buttons, text stands level with them in Safari, the dataset list fits the
  screen, and the footer speaks of the pen and of taps rather than of keys (#226).
- Drawing with an Apple Pencil: a rotated box takes two strokes, a side and then its height, shown
  before the pen is lifted; a stroke beside a drawn shape starts a new one instead of bending it;
  the line being drawn stands out on light paper; **Cancel shape** drops it (#227).
- Small and narrow shapes on a page show in Safari while they are drawn, and drawing keeps
  up with a fast pencil (#227).
- On a tablet the editors' rail is wider, so class names show in full beside its larger buttons.
  On any touch screen its class lists scroll with it instead of in boxes a row or two tall, and
  the list of regions is always about six rows tall (#213).
- Undo after raising a dataset's layout shape keeps each box's outline, and undo after turning
  a page keeps the box on the turned scan, instead of bringing back how it was first detected
  (#210, #211).
- Fixed frontend async races, resource leaks and UI state bugs: workspace settings now send
  derived phase and line-mode values instead of unchecked/disabled options, local file previews
  manage Object URLs safely across StrictMode remounts, Try recognition and profile picture
  uploads cancel pending work and revoke Object URLs on unmount, OpenSeadragon panes ignore late
  callbacks after detach, the dataset page resets cleanly on navigation without tearing down SSE
  on threshold changes or leaving stale timers/optimistic toggles, the page viewer reverts failed
  element checks, polls job status without full page lists, and warns before losing unsaved line
  drafts, the model page resets and guards async loads without duplicate mount fetches, the
  transcript splitter cleans up pointer listeners on cancel/unmount, `uploadForm` handles
  non-JSON 2xx responses and 401 redirects, presence avoids leave-beacon races on share toggle,
  and background tabs pause polling across the nav bar, admin and queue pages (#185).
- Hardened authentication links, double-keying isolation and data-use policy checks: password
  links are claimed atomically, re-check active/owned status at redemption, and revoke existing
  sessions even when OIDC subject differs from username; 2FA throttling preserves the pending
  sign-in; deactivated local accounts no longer receive dead sessions; double-keying hides
  check/author metadata, blind line SSE events, review-queue entries, and reference text while
  refusing batch page runs and trimming extra assignees when switched off; LLM retries and
  training retries enforce external-LLM and test data-use policies, non-admin URL edits clear
  `self_hosted`, search verifies workspace membership for `group_id`, bulk previews enforce
  manager checks for re-OCR/re-detect, `X-Frontend-Secret` uses constant-time comparison, and
  read-only API tokens cannot delete async recognition jobs (#184).
- Optimized SQLite hot paths and indexing for large production databases: added partial and
  foreign-key indexes for `lines.corrected_by`, `pages.rights`, `rights_log`, `llm_references`,
  `llm_read_jobs` and `page_assignees`, dropped redundant `idx_revisions_author`, skipped FTS5
  table rebuilds when only triggers are missing, closed connections on migration failure, moved
  profile counting off `_profiles_lock`, cached queue ETA history, rewrote `page_revisions` as
  `UNION ALL` and `page_rows` with grouped CTEs, batched revisions in corpus search, consolidated
  `recount_pages` and `page_provenance`, cleaned up orphaned double-keying rows on access removal,
  and eliminated N+1 queries in page results, candidate capture and evaluation listings (#183).
- Hardened OCR cropping, format imports/exports, pre-flight, PDFs and routes: OCR now crops lines
  from the full page scan instead of clipping at element boxes and marks zero-line pages done,
  licenced TEI exports round-trip classes and checks, zip uploads enforce the extract limit on
  actual inflated bytes and clean up partial files on error, exports disambiguate duplicate scan
  names and stream map masksets via temp files, holdout layout pre-flight includes validation
  datasets and respects manual accumulation, `tunables` rejects NaN/Inf, corpus scores normalize
  Unicode to NFC, poppler calls time out and tolerate malformed rows, and duplicate merge IDs,
  non-text model usage, missing queue rows, failed `.part` downloads, deleted evaluations and
  failed tile swaps are handled cleanly (#182).
- Fine-tuning a token-decoder OCR model (or a fine-tune of one) now resolves its default epoch
  count from the backend's `default_epochs_by_decoder` across the training form, pre-flight,
  run page and queue estimate instead of showing the 60-epoch fallback (#177).
- Turning to another page or tile now clears all page-scoped editor state (gathered merges, armed
  readings, conflicts, cuts, picks and drafts), stale async completions from an earlier page or
  tile can no longer overwrite the current one or its undo history, and live drags and eraser
  strokes render via a transient overlay over the edit queue instead of mutating base state (#181).
- Blob deduplication now replaces dataset scans atomically under a cross-process lock so link
  failures or concurrent purges can never delete a scan, retrying failed LLM readings preserves
  the dataset's other selected models, and retried local trainings start from a clean output
  directory without letting cleanup RPC errors overwrite finished or cancelled runs (#180).
- Prevented SQLite write-lock stalls, SQL variable-limit crashes on large datasets, SSE event-loop
  blocking, and background worker thread deaths: `ocr_phase` no longer holds an uncommitted write
  across remote inference, dynamic `IN (...)` lookups use `json_each`, SSE routes poll SQLite off
  the asyncio event loop with safe `Last-Event-ID` parsing, bulk/consensus/batch-text writes commit
  in bounded chunks while `revert` and `rerun` keep planning and disk deletes outside their locks,
  `pages` gains `content_hash` indexes with a `NOT EXISTS` test-page filter, the list progress
  backstop runs every 5 minutes off the global lock, and worker loops recover from transient lock
  errors without leaking LLM thread pools (#179).
- IIIF thumbnails accept only safe raster image types (JPEG, PNG, WebP, GIF) with sandbox headers,
  IIIF downloads enforce the pixel ceiling and tolerate string widths and bad Content-Length
  headers, and outbound IIIF and LLM requests pin validated public IPs (internal LLM hosts need
  `LLM_ALLOWED_HOSTS`), disallow redirects and query/fragment/credential tricks on LLM base URLs,
  and stop echoing raw non-JSON upstream error bodies (#178).
- Wrong codes at the second factor count until the whole sign-in succeeds, so signing in with the
  password again no longer starts the count afresh (#155).
- Reading a checked line again takes its check off, and a sign-off of its page with it (#156).
- A page someone keys blind is left out of their Search and transcript until it is signed off (#157).
- A keyer cannot delete their page's language-model readings (#158).
- Reverting a re-run from Layout marks its pages layout complete again (#159).
- A workspace's owner stays among its members; the Members dialog shows them as its owner (#160).
- Next and Previous in the page viewer keep to every page you key, as its second keyer too (#162).
- Remembering which pages layout passed by leaves alone the pages it ran on before it was
  switched off (#163).
- An archived model is not deleted while a dataset waits to be read with it, or an evaluation of
  it waits to run (#165).
- Only a dataset you may move can be dragged in the dataset list (#167).
- Exact search finds corrected lines with accents and lines with runs of spaces; imported archives
  are read within a size limit; a queued or retried run is checked for its rights and its
  signed-off material as it starts; and smaller fixes to reverting runs, transfers, page
  assignment, folder names, page types, metadata saves and the ingest queue (#169).
- A IIIF canvas keeps only the text annotations addressed to it, where one annotation page
  serves several canvases of a manifest (#166).
- A DeepLabel export carries a dataset's and each page's free metadata and its page types,
  and importing it brings them back; before, they were left behind on the way across (#164).
- Deleting a training run no longer fails when its model had read pages or was named as
  replaced by a newer one (#152).
- A running layout or line run's page shows its best on its own headline (box mAP50, F1)
  instead of "best cer", and the epoch it keeps by the metric its trainer keeps it by (#151).
- The page editor's Run menu opens in full again, no longer cut off by the editor bar (#144).
- A training chart with a single reported point draws it as a dot instead of looking empty (#143).
- The training pre-flight counts a small layout set's steps at the 200 pages an epoch trains (#148).
- A layout model trained on classes of its own reads with those names, not the Schematismus
  ones (#147).
- A training's log no longer shows the trainer's terminal colour codes (#145).
- The admin page and the top bar count the same people as online: anyone with DeepLabel open,
  in view or in a background tab, viewers too (#139).
- A skipped layout is no longer called found, and a page names the step it failed in (#43).
- Checked lines stay checked through an ALTO export and import (#59).
- The app finds the backend and the sign-in service again after their containers are recreated (#51).
- A late answer can no longer set off a second reload of the dataset page (#65).
- A save on its way when a page is left still reaches the server (#92).
- The run page's Data tab no longer scrolls the whole window (#117); a zoomed training chart has a
  Reset zoom button (#116).
- The editors keep their place in a narrow window (#109), and a hint cut short there shows in full
  on hover (#111).
- In a window narrower than 1024 px the editors' header takes two rows, so the note and the Test
  page switch are no longer cut off (#217).
- A taken dataset name is refused on the first step of New job.
- Unlocking the cluster works again after the backend restarts: the connection left over from
  before the restart no longer blocks the new one (#172).
- Invite and reset links are made out to DeepLabel's public address, not to whichever address
  the admin is on, which the person invited may not reach (#171).

### Security

- Signing up with the email of someone Authentik no longer knows, but DeepLabel still does, is
  refused. It used to come in as that person, with their role.
- The backend and Authentik publish their ports on this machine only, unless `BACKEND_BIND` and
  `AUTHENTIK_BIND` say otherwise, and the backend refuses the secret earlier templates printed.
- Every answer carries a content security policy and may not be framed; the routes that need no
  session take small bodies only; password links stay out of the access logs.
- Exporting a dataset's entities needs the Editor role and the owner's leave, like every other export.
- Someone keying a page blind no longer reads its text through its entities, and tags nothing on it.
- Access to live updates is checked again every five minutes.
- Pillow, certifi and the frontend's packages are past their published vulnerabilities.

## [0.1.0] - 2026-10-23

The first public release.

[Unreleased]: https://github.com/m2key1/DeepLabel/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/m2key1/DeepLabel/releases/tag/v0.3.0
[0.2.1]: https://github.com/m2key1/DeepLabel/releases/tag/v0.2.1
[0.2.0]: https://github.com/m2key1/DeepLabel/releases/tag/v0.2.0
[0.1.0]: https://github.com/m2key1/DeepLabel/releases/tag/v0.1.0
