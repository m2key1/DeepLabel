# Features

A short guide to what DeepLabel does and how to use it. The [README](../README.md) has the
overview and setup, and [CHANGELOG.md](../CHANGELOG.md) what each release changed. The version
in the footer of every page opens the running release's notes on GitHub. The footer and the sign-in
page link to its source and can name who runs the deployment, and the top bar shows a small scene behind the name around
Christmas, New Year, Easter and Halloween.

## Contents

- [Datasets and workspaces](#datasets-and-workspaces)
- [Creating a dataset](#creating-a-dataset)
- [The dataset page](#the-dataset-page)
- [Test data](#test-data)
- [Data use](#data-use)
- [Layout classes and templates](#layout-classes-and-templates)
- [Processing and re-runs](#processing-and-re-runs)
- [Reading order](#reading-order)
- [Page viewer and editor](#page-viewer-and-editor)
- [Review and correction](#review-and-correction)
- [Transcripts and exports](#transcripts-and-exports)
- [Existing transcriptions](#existing-transcriptions)
- [Corpus cut](#corpus-cut)
- [Language models](#language-models)
- [Models](#models)
- [Training](#training)
- [Evaluation](#evaluation)
- [Maps](#maps)
- [Collaboration](#collaboration)
- [Accounts and permissions](#accounts-and-permissions)
- [Profile and settings](#profile-and-settings)
- [Phones and tablets](#phones-and-tablets)
- [Keyboard shortcuts](#keyboard-shortcuts)
- [API](#api)

## Datasets and workspaces

The start page lists every dataset you can open, as a table or as cards. The list scrolls
under its toolbar and the workspace rail, which stay in place, and ends with the footer.

- Search, sort, filter to your own datasets or to those that need review, and pick which
  columns to show.
- Mark a dataset **Complete** on its page once nothing more needs doing; the list shows it
  and filters by **In progress** or **Complete**.
- Every dataset sits in one workspace or in its creator's private **Sandbox**, which only
  they see, admins aside. The list and the rail show your Sandbox first, then your
  workspaces; nobody sees a workspace they do not belong to, not even its name.
- The **+** beside a workspace (for its Owner or Managers) or your Sandbox, in the rail or on
  its heading in the list, starts a new dataset there. **New job** asks which workspace the
  dataset is made in, and starts on the one the list is showing if you manage it, else on
  your Sandbox.
- Drag a dataset you manage onto a workspace you manage, in the list or the rail, to move it
  there and open it to that workspace's people; **Back to Sandbox** returns a selection to its
  creators' Sandboxes. Moving a dataset into a Sandbox clears its workspace membership while
  keeping anyone shared on it directly.
- A workspace's people are its members, each with a workspace role (**Manager**, **Editor**, or
  **Viewer**). Its Owner or a co-Manager opens **Members…** on its heading, or clicks its
  member count, to see each member's role, add someone by typing their name or email, change
  roles, and remove people; each change is saved at once. Its owner stays a member, marked
  **Owner**, until it is handed to someone else. Co-Managers can rename a workspace and manage
  its members, folders, and datasets; only its Owner or an Admin can delete the workspace or
  transfer its ownership.
- A dataset's **Members…** shares it with people directly (including datasets in your private
  **Sandbox**, without making the Sandbox itself visible), who then find it under **Shared
  with you**, without the workspace's name. Every person gets a dataset role (**Manager**,
  **Editor**, or **Viewer**). For datasets inside a workspace, Owners and co-Managers can also
  override any workspace member's role up or down for that one dataset, or **Reset** them back
  to their workspace role; the override lapses if they leave the workspace.
- **Transfer ownership…**, in a dataset's menu or at the foot of a workspace's **Members…**, hands
  it to another active account: its owner or an admin may, outside a Sandbox.
  The new owner manages the dataset; the previous owner keeps the access they had. A
  workspace's new owner joins it as Owner, the datasets its previous owner made there go
  along unless unticked.
- **Folders** sort a workspace's datasets, nested as deep as needed; a Sandbox has none. They
  only sort: who sees a dataset is the workspace's business, so filing never changes it. A
  workspace's Managers make them with the folder button on its heading or **New folder** in a
  folder's **…** menu, which also renames, moves (within the workspace, or by a drag in the
  rail) and deletes it; deleting one moves what it held up a level. Whoever may move a dataset
  files it: drag it onto a folder in
  the list or the rail, pick the folder under its workspace in the bulk bar's **Move to
  workspace…**, or in the dataset's own move dialog. A dataset moved to another workspace
  leaves its folder.
- In the list, folders are nested sections in each workspace, alphabetical, before its
  datasets at the top level, and fold like a workspace; a search or filter hides the folders
  with nothing matching. In the rail, the arrow beside a workspace unfolds its folders, and
  picking one lists it with everything below it.
- Admins see everyone else's Sandboxes after the workspaces, under their own heading, each
  marked **Private** and named for whose it is.
- Tick several datasets, or use a workspace's menu, to act on all of them at once: re-run,
  re-read, re-detect lines, try again, change processing settings, or move them to a workspace.
  Before anything is queued, the confirmation says how many datasets and lines it covers and
  names any dataset it will skip, with the reason. Its counts are those of the run asked
  for: an OCR re-run counts only the lines it reads again and the corrections it clears,
  checked lines a step replaces are listed as discarded, and a skipped dataset adds nothing
  to what is lost.
- A workspace's settings dialog sets the models, decoding and phases for every dataset in it.
  Each control starts on "leave as it is", so only what you change is written.
- Each dataset's Info panel shows who uploaded it, who it is shared with, page and line
  counts, review progress, the models it uses, who has edited it and its size on disk.
- Admins can view the list as a chosen person sees it.

## Creating a dataset

Choose **New job** and go through five steps: **Source**, **Pages**, **What to run**,
**Models and conventions** and **Review**. A summary beside them fills in as you go and leads
back to any step already reached; going back keeps everything chosen. Steps ahead are reached
with Next, which checks each one on the way. A step with nothing to choose for the
dataset at hand, such as models for a map or a transcribed import, is skipped. A name
another of your datasets already has stops the Source step, with a link to that dataset.

- Upload images, PDFs, a zip of scans, or a transcribed dataset as a zip, or (admins)
  point at a folder on the server. The form lists every file and lets you remove any
  before sending.
- Or paste a **IIIF** manifest address (Presentation API 2, 3 or 4) for a text dataset; a
  collection lists its manifests to choose from. The form shows the manifest's title, page
  count, attribution and rights. The pages are downloaded through the archive's image server
  when the dataset starts, no wider than the deployment allows, and from then on behave like
  uploaded scans. When the archive limits requests, the download pauses and asks again. A page
  whose image still cannot be downloaded is left out with the reason and can be fetched again
  with **Retry** on the dataset page. The dataset keeps its manifest, attribution and rights,
  shows them under its name, and every export carries them. Private and internal addresses are
  never fetched.
- When the archive publishes its own transcriptions, the form says for how many pages and in
  what form, and **Use them** is on. A page's ALTO file linked under seeAlso is taken first
  (else a PAGE XML or hOCR file), and its text annotations otherwise; a few pages are fetched
  while the form is open to check they hold text, and the rest when the dataset starts. A
  transcribed page keeps the archive's lines and outlines, in Unassigned without boxes, and
  skips line detection and reading; the other pages go through every step. The lines arrive
  unchecked unless **They are reviewed** is ticked. A transcription that cannot be had
  leaves its page to the pipeline.
- **Pages** shows the scans as thumbnails; untick any to leave it out, or give a range such
  as `3-22, 35`. A PDF is opened in the browser and shown as its pages, so a cover or a
  stretch of a long volume can be left out; only the pages left in are made into the
  dataset. A PDF the browser cannot open, or PDFs that share a name, are taken whole.
- Choose which phases run: layout detection, line detection and OCR. Layout is off by
  default; lines are then detected on the whole page. With layout on, lines can be detected
  inside each layout box instead.
- Pick the model for each phase, the OCR decoding (Automatic, the default, reads each model
  its own best way: with its own decoder where it has a token decoder, else Reranked - or
  fix one: beam search with a language model, Reranked, the token decoder, or fast greedy),
  and the transcription convention flags
  (for example long s or typographic punctuation). Every flag is offered with what it means;
  one the chosen OCR model ignores stays set on the dataset as a rule for annotators and
  for a later model.
- The **Conventions** page, opened from the Models page or from **What these mean** beside the
  flags, lists every flag with how many models read it and how many datasets ask for it. A
  flag a model declares is added by itself; admins write its label, description and an
  example (one word with the flag and without it, such as Waſſer / Wasser), and can add a
  flag ahead of any model that reads it. The example follows the flag's label wherever it
  can be picked and in the training pre-flight; the known flags start with one.
- An admin can switch off **Offered** for a flag, for one a model declares but does not
  honour yet (abbreviations starts that way). The flag then leaves the New job wizard,
  dataset Settings, the training pre-flight and, for everyone else, the Conventions page,
  and every read and training run sends it as off. A dataset that set it keeps it, so
  offering it again brings the setting back.
- Pick a layout template; it decides the dataset's layout classes.
- Pages are sorted in natural order (`scan_2` before `scan_10`).
- Photos are turned upright from their EXIF data, 16-bit scans are converted to 8-bit and
  transparent backgrounds are laid on white.
- A file identical to one already in the dataset is kept as a *duplicate* and skipped
  everywhere. A file that cannot be read as an image is marked *unreadable* with the
  reason; the rest of the dataset is processed as usual.
- Anyone with **Editor** or **Manager** access on a dataset can add pages to it later from the dataset page.
- A large volume sent with the Python client arrives in parts; the dataset shows as *uploading* until the last part is in. If the upload broke off, resume it from the client, or start it as it is with **Start processing**.

## The dataset page

A dataset opens on a table of its pages with a preview of the selected scan beside it.

- The header has one row per kind: the actions (Review, Run, Export, **⋯**); a line of
  facts (owner, pages, the IIIF manifest it came from, its note); its state as chips
  (pipeline steps, pages checked, test pages, data-use limits, Complete); and the two views
  **Pages** and **Transcript** as tabs, which the transcript shows too.
- The search beside the filter chips finds pages by any part of their name, or by their number,
  across the whole dataset. It works together with the chips and the sorting, and the address
  holds it, so it can be sent to someone.
- Filter chips narrow the table to pages that still need work, are reviewed, have no
  layout, and so on. The arrow keys move the preview through the list.
- Long datasets load a screenful at a time; **Show more** loads the next.
- When a run fails, its pipeline step turns red; click it for the reason.
- The **Run** menu holds everything that runs models on the whole dataset. Work your edits
  left behind, such as lines to read again or boxes whose lines need detecting again, is
  counted on the menu and listed first. Rarer actions (settings, layout classes, language
  model readings, purging deleted pages) are in the **⋯** menu.
- A run started elsewhere (another tab, a colleague, the API) shows up within seconds.
- Anyone who can edit the dataset can delete pages and restore them from the Deleted
  filter.

## Page types

- Every text dataset has its own page types, from a set of five: Text, Cover, Blank, Table and
  Image. A page nobody gave a type is text. **Page types…** in the dataset's More menu renames
  them and says which steps a run takes on each type's pages (find layout, find lines, read
  text); Cover and Blank start with reading off. Reading reads the lines found, so a type
  without line detection does not read either.
- Anyone with **Editor** or **Manager** access on a dataset gives a selection of pages a type with **Set type** in
  the page table. A type that switches a step off passes its pages by from the next run on, as
  the dataset's own switch would, and the dataset does not count them as pages that step missed.
  A re-run of that step leaves them as they are, and running it on one such page alone is
  refused with the reason.
- A page line detection found nothing on is offered as blank: **Found nothing** in the page
  table lists those pages, and **Blank?** on the row gives one the type. Nothing is marked
  blank without that click, and a page somebody gave any type, Text included, is no longer offered.
- Once a page has a type other than Text or is offered as blank, the page table shows a sortable
  **Type** column, and a chip per type lists its pages. In the page viewer, the page's name opens
  its **Info**, which shows the page's type and changes it.

## Metadata

- Datasets and pages carry free fields - a date, a folio, a shelfmark - kept in the order they
  were written. A dataset's are under **Info** in the dataset list, a page's under **Info** in
  the page viewer; anyone who can edit the dataset writes them. A save over fields someone else
  changed since they were opened is refused, and the fields as they are now are shown.
- They are exported: a dataset's into the TEI header as a list in `notesStmt`, a page's into
  its `surface` as a `desc`; in PAGE XML every page carries its dataset's and then its own as
  `MetadataItem`s.
- A dataset made from a IIIF manifest takes the manifest's metadata, and each page its
  canvas's. A label the manifest gives twice becomes one field with both values.

## Rights

- Every dataset carries the rights of its scans: a statement from a closed list (Creative
  Commons and RightsStatements.org, Copyright Not Evaluated first), a credit line, the rights
  holder, the source and a note. Beside them is the licence of the transcriptions and
  annotations made in DeepLabel, from the same list.
- The chip on the dataset's title shows the statement, amber "Rights not evaluated" until
  somebody chooses one. It opens the fields and every change made to them, with who and when;
  anyone who can edit the dataset changes them.
- A new dataset asks for the licence of its transcriptions, with nothing chosen.
- A page can carry rights of its own for mixed material: everything but the licence of the
  transcriptions, which stays the dataset's. The rights chip in the page viewer's bar shows the
  page's own or its dataset's and opens them; Rights… in the page table's bar sets them for the
  selected pages at once, or puts them back to the dataset's. Every change is logged.
- A dataset made from a IIIF manifest takes its rights into the fields (v3 `rights` and
  `requiredStatement`, v2 `license` and `attribution`), and Read the manifest again in its rights
  fills what is still empty. An import zip fills them the same way from its METS (METSRights,
  MODS `accessCondition`), Dublin Core `dc:rights` or TEI `availability/licence`; a DeepLabel
  export brings back its dataset's rights and its pages' own.
- What an import fills is marked "from the import" until somebody changes it; a rights address
  that is not on the list is kept in the note.
- The dataset list's Filter and the Search page keep to material under one statement - each
  statement some dataset's material is under. Search goes by a page's own rights, else its
  dataset's.
- Training on material In Copyright, or under contractual or other legal restrictions, waits for
  its owner: until they confirm in the rights dialog that a research exception or a contract
  permits it, no run trains or validates on that dataset. The confirmation is logged and
  switches nothing. It covers the restricting statements on the material when it was given, and
  only while the person who gave it owns the dataset: a restricting statement not covered yet, on
  the dataset or on a page, or a transfer to someone else, asks the owner again. A run's Data tab
  lists the rights of what it trained on.
- Every export archive carries a `RIGHTS.txt`, naming the pages with rights of their own. The TEI
  header licenses the transcriptions in `publicationStmt` and gives the scans' rights and credit
  line in `sourceDesc`.

## Test data

- A page is test data or not. No training uses a test page, nor any page with the same scan;
  a run leaves those out and says how many ("12 pages left out: same scan as test pages in
  Zollbuecher").
- Anyone with **Editor** or **Manager** access on a dataset marks pages as test data: one page with its **Test**
  cell in the page table or **Test page** in the page viewer, a selection with **Mark as test
  pages**, or the whole dataset with **Test data** in the dataset's title.
- **Test data** shows how much of the dataset is test data. Choosing the whole dataset there
  makes pages added later test data too. Uploads have an **Add as test pages** checkbox,
  preset from it.
- Test pages stay fully editable. The dataset list shows "test set" or "40 of 300 test pages"
  and filters by **Has test data**.

## Data use

What a dataset may be used for is its owner's (or an admin's) call. Four switches, all on unless
switched off, apply to everyone, its creator and admins included:

- **Training:** the dataset may train or validate a model. Switched off, the training form
  does not offer it ("2 datasets you can open are not offered") and a run that was already
  queued stops before it cuts any material.
- **Test set:** the dataset may score models, as a training's test set or in an evaluation.
- **External LLM providers:** its pages may go to LLM connections an admin has not marked
  **Self-hosted** (Settings, on the connection). Switched off, only self-hosted models can
  read it, and a reading queued earlier is not sent.
- **Export by others:** people other than its creator, admins included, may export it. Its
  creator always can. Viewing and editing, reading it in Transcript included, are not affected.

The switches are set on the wizard's Review step and changed later on the same step of the
dataset's **Settings**. There it also lists the models already trained, validated or scored
on the dataset; switching training off leaves them as they are, so an admin has to remove
one that must go. Every model records the datasets it was made from.

Others see a switched-off use as a chip beside the owner's name ("no training"). Admins can
open any dataset and any Sandbox for support, and leave no record of having looked.

## Layout classes and templates

Every dataset has its own layout classes, copied from a template when it is created.

- A class is either **content** (holds text, its lines are read) or a **container** (groups
  the boxes inside it, read top to bottom like a column or left to right like a table).
- **Layout templates** lists all templates. Create one from scratch, copy another, or save a
  dataset's classes with **Save as template**. The built-in Schematismus template cannot be
  changed, only copied.
- Edit a dataset's classes from **Layout classes** in the **⋯** menu on its page: rename,
  recolour, change the type, or remove a class and delete or reassign its boxes. Every
  change can be undone.
- When a layout model predicts labels the dataset does not have, the Processing dialog
  asks which class each label becomes, or whether to leave it out. A layout model trained in
  DeepLabel predicts the classes it was trained on.

## Processing and re-runs

Open **Settings** from a dataset's **⋯** menu, on its page or in the dataset list, to change
how it is processed: the New job steps open filled in as the dataset stands, without the
source and pages. Changes apply to the next run; nothing already recognised is thrown away.

- Rename the dataset on the first step; a name another dataset has is refused there.
- Choose the phases, the line detection, how free layout elements may be, the page
  structure used for reading order, the models, decoding and convention flags, the
  language models that read it, and its data use.
- **Layout element shapes** is a ceiling, set when the dataset is created, in its Settings
  or for a whole group: **Aligned** (straight boxes parallel to the page, the default), **Rotated** (also boxes
  turned to follow a slanted block) or **Polygons** (also free outlines). Lowering it says
  first how many elements go beyond the new level and asks before saving; each becomes the
  tightest allowed shape around it, and the revision history keeps the old shape.
- **Line shape** says how lines are outlined and cut for OCR, set when the dataset is created,
  in its Settings or for a whole workspace. **Noodles** follow the centre of each line at an even
  height, and a line that bends is straightened along its centre before OCR reads it, a
  hand-drawn outline too. **Boxes** are cut from a rectangle, so a bent line takes in parts of
  its neighbours. New datasets start on Noodles; those from before stay on Boxes. A line model
  that cannot draw noodles keeps its own outlines, and their bent lines are straightened all the
  same. Changing it leaves the outlines and text on the pages as they are: new outlines come with
  the next line detection, but the image cut from a bent line changes at once, for OCR, training
  and evaluation.
- When the OCR settings change, Review offers to re-read the unchecked lines at once.
- A map dataset keeps a smaller **Settings**: its name, and its tile size if it cut its own tiles.
- **Re-run** a phase over the dataset (from the **Run** menu on its page), a selection of
  pages, or a single page. The dialog says what will be replaced before it runs.
- Line detection keeps the lines a person drew, reshaped or checked, and adds only what it
  finds elsewhere: on a re-run from line detection, on a page's **Line detection** run, and
  when lines are re-detected after a box is drawn or reshaped. Tick **Replace drawn and
  checked lines too** in the Re-run dialog or the page's **Run** menu to replace them as well;
  discarding checked lines that way takes a Manager. A layout re-run still replaces every box
  and line.
- A line is stored once. Detecting a box again replaces the unchecked Unassigned lines inside it,
  and a line that lies in two overlapping boxes goes to the smaller one.
- When a layout model returns the same region twice, only its more confident box is stored. A box
  inside a larger one stays.
- Before anything is discarded or queued, a run asks each model backend it needs whether it
  answers. When one does not, the run is refused with that backend's error and the pages keep
  what they have.
- A dataset whose run failed shows **Try again** beside **Run**, and one that was cancelled
  **Continue**: it is queued again as it stands, each step finishes the pages, boxes and lines
  still waiting for it, and nothing is discarded. Fix the cause first; the backends of the
  steps with work left are asked first, as for any run. Pages it had not yet taken through
  line detection or reading are left to it rather than listed as steps that did not run.
- A dataset's **History** tab lists its runs, newest first: each time it was queued, what
  started it (a re-run, a page run, a re-read), who did, the steps it went through and how
  many lines and boxes it changed. **Its pages** opens the page table on the pages it
  changed that nobody has touched since, and **Review its lines** walks those lines in
  Review. An Editor can **Revert** a run they started themselves when it does not change
  checked lines, and a Manager can revert any run: every line and box it wrote goes back to how it
  stood before it, and what it made is taken off the pages. Lines you edited since keep your
  edits, a line you checked keeps the reading you checked, and a box still holding a line you
  kept stays. A page the revert leaves empty goes back to be processed again on the next
  run. Page sign-offs a layout re-run took away do not come back. The dialog counts all of this
  before anything changes, and refuses when a colleague has edited what the run changed
  since, or when a later run changed the same lines and has not been reverted itself.
- A step that was off when some pages went through - layout skipped, or lines or OCR switched
  off at the time - is remembered per page. Once it is switched on, anyone who works on the dataset
  sees a banner naming the step and how many pages it has not run on; **Run on those pages…**
  opens the Re-run dialog with only those pages ticked, so the pages it did run on keep what
  they have. A page layout passed by reads **Uploaded**, not Layout found, and is not counted
  in the Layout step.
- When a step of a dataset was run with a model that has since been replaced (by a new
  default, a new version, or a model changed under Settings), its owner is asked on
  opening it. Each step is listed with the old and new model and what running it again
  would do. Re-reading is ticked by default and leaves checked lines alone; layout and
  lines start unticked. **Switch and run** moves the dataset to the ticked models and runs
  them; **Not now** asks again only when an even newer model appears.
- Re-reading never touches lines a person has checked, unless you explicitly ask it to.
- When lines are re-detected, the text of the old lines is kept and matched onto the new
  ones. A correction lands back on its line where the shape barely changed, and is offered
  as a reading where it changed more.
- Vertical lines are read in both directions and the more confident reading is kept.
- Turn a scan that arrived the wrong way up from the page viewer's **Run** menu. Boxes and
  lines turn with it, and turning back restores the original file.
- A new dataset's pages, and pages added to one, are ingested beside the GPU queue rather
  than in it: the dataset shows as **Ingesting**, its Ingest step counts the pages as they
  come in, and it joins the queue once every page is in. Two datasets ingest at a time, so a
  large PDF holds up neither the GPU nor more than one other upload.
- The **Queue** page shows everything running or waiting - datasets, trainings,
  evaluations, async recognition requests - on a timeline per GPU and on the cluster, each item as long as it is
  expected to take, with the time it should start. Estimates come from the item's own
  progress, else from how long the same kind of work took recently: a dataset is measured
  against recent datasets read by the same OCR model (or, without OCR, against others
  without it, and a map dataset against map datasets), and against all recent ones when
  there are none yet; an async recognition request against how long recent ones took per
  file. Their owner, or an admin, can cancel them there. A recognition request names its
  owner to its owner alone. One answered at once shows apart while it waits for the GPU or
  reads, with its pages and how many lines it has read, as it takes the GPU between the
  batches of whatever runs rather than waiting its turn.

## Reading order

DeepLabel puts the lines of each page in reading order and keeps it up to date as you edit.

- Without layout boxes, tell the dataset how its pages are set (one or two leaves, one,
  two or three columns), or leave it on "work it out" to detect columns from the gaps
  between lines. A single page can override the dataset's setting in the viewer.
- With layout boxes, containers follow their own rules: a table is read column by column
  from left to right, a column from top to bottom. A container of your own that reads left
  to right reads what is stacked in it column by column too, each from top to bottom. Of
  two containers one inside the other, the inner one takes what it holds. Everything
  outside containers follows the page structure setting.
- Lines outside every box are read where they stand, between the boxes around them.
- Drawing, moving, splitting, merging or deleting a box updates the order at once.
- A line always sits in the box it lies in: drawing, moving, resizing, reshaping or
  reclassing a box, or moving a line, puts each line into the smallest content box around
  its centre, else Unassigned. Containers hold no lines. Deleting a box keeps its lines;
  one undo puts everything back.
- Each layout template sets how pages are read; a dataset follows the template of its
  layout model.

## Page viewer and editor

The page viewer shows a scan with its layout boxes and lines, and the recognised text
beside it.

- Zoom with Ctrl and the mouse wheel or a trackpad pinch; scroll with the wheel, left and right
  with Shift and the wheel (with the eraser in hand it sizes the brush instead); pan with
  Alt-drag or middle-drag. On touch screens, pinch to zoom and drag to pan. Double-click
  fits the page to the pane width.
- The line under the pointer is magnified above the text, showing exactly the crop the OCR
  model reads.
- The footer names the layout, line and OCR models that produced the page, says what the
  tool in hand does and lists the keys; a hint cut short by a narrow window shows all of it
  on hover. On a phone a Models button there opens the names, once a model has read the page.
- Copy any scan to the clipboard as an image from the corner of the viewer.

Press `e` to edit the page.

- **Select** (`v`): click to pick a box or line, drag to move it. A line is picked only
  inside its outline; where lines overlap, the one the pointer is deeper in comes first, and
  clicking the same spot again steps to the next. Shift-click or Shift-drag
  to select several. The selection box takes every line it touches, and a layout box only when it is fully
  inside; what it will take lights up while you drag. A click on an empty spot clears the
  selection.
- With one line, or several lines or boxes selected, a class's digit (or its button on the
  rail) draws a box of that class tightly around them, in that class's pen shape. With the
  Draw tool a single selected line is left alone and the digit only picks the class. The
  lines go into the box unless a smaller one already holds them, so this is the quickest way to box the lines of
  a page that skipped layout, or to put a Column or Table around boxes.
- **Auto-fit boxes** (on the rail, off on every page until someone turns it on) keeps the boxes
  of the open page exactly around their lines, each in its own shape. A line belongs to the
  smallest box that holds its centre. Turning it on fits every box in one step that Undo
  takes back; while it is on, a box you draw, move or change snaps to its lines, and so does
  a box whose lines change. Columns and tables follow the boxes inside them, and a box with
  nothing inside stays as drawn. To take in a line outside a box, drag the box's edge over
  it. The switch is saved with the page, so everyone who opens it sees the same setting.
- **Draw** (`d`): pick a class on the rail (or press its digit) and drag a box, or click
  two corners. Draw a text line in three clicks: start of the line, its end, then its
  height. Free polygons are drawn a corner per click and closed on the first corner.
  Hold Ctrl (Cmd on a Mac) to draw over the selected shape: its handles hide until the key
  is let go, so a press on them draws instead of resizing.
- Above Aligned, every layout class on the rail carries the pens its dataset allows: an
  upright box, a rotated box (three clicks, like a line) and an outline. Each class
  remembers its pen. A selected element's **Element shape** switch turns it into any
  allowed shape.
- Selected lines: drag a corner to resize, drag the ring to rotate (Shift snaps to 5
  degrees), `,` and `.` turn by one degree. Switch a line to a polygon to follow a curved
  baseline.
- `s` splits along a stroke drawn across a box or line; `m` merges the selection. Lines merge
  into the tightest outline around them all (their convex hull), started at its top left.
- Two or more selected lines or boxes are each outlined, and a dashed frame goes around them
  all. Drag inside the frame to move them together; drag its handles to scale them from the
  opposite side (Shift keeps the proportions). Lines, and boxes in a dataset above Aligned,
  also get a turn handle above the frame that turns them about its middle (Shift snaps to
  5 degrees); upright boxes in an Aligned dataset stay upright. Boxes' lines stay where the
  text is. A click inside the frame without dragging picks what is under it, as before, and
  each move, scale or turn is one undo step.
- **Erase** (Shift+E): sweep away line corners with a brush. Lines you or others have
  checked are skipped unless you hold Shift.
- **Only this shape** (`f`, page and map editor): hides every shape but the one you draw or
  have selected. A tap switches it on until the next tap; holding the key shows it only until
  you let go. Hidden shapes cannot be picked or changed.
- While you draw or reshape, the shapes close by lose their fill and label and keep a faint
  outline. **Dim nearby shapes while drawing** in your settings switches this off.
- Hold Space, Alt or the mouse wheel button for the hand tool; a drawing in progress waits
  and carries on after.
- In edit mode, Layout and Lines in the top bar are the class eyes in the left panel: Lines
  is the Line eye, and Layout hides or shows every layout class at once (lit while any is
  shown). The eye beside each heading (Lines, Content, Containers) does the same for the
  classes under it. Showing them again leaves hidden any class you had hidden by its own eye.
  The eyes stay as you left them, and the view keeps its own setting.
- Fill in the top bar tints every shape shown on the scan, in the view and in edit mode:
  boxes in their class colour, lines in two colours in turn so lines that touch stay
  apart. Under Settings, **Default visibility**, you can choose one colour for all lines
  instead, which shows overlapping lines as darker places. Containers keep only their outline, the selected shape stays clear, and
  Confidence shows its own colours instead. Your browser remembers the setting.
- Labels tags every box with its class name in edit mode too; Confidence is off while
  editing and comes back when you return to viewing. A tag is written in black or white,
  whichever reads better on its class colour, also for a colour you chose.
- Delete a line straight from the text list with its trash can, without entering edit mode.
- Ctrl+Z undoes and Ctrl+Shift+Z redoes any edit, including merges and splits, in or out of
  edit mode.
- Edits never wait for the server, in the page editor and the tile editor: a box, line or
  shape drawn, moved, reclassed, merged, split or deleted, and the Layout complete and Lines
  complete switches, show the moment you make them, and undo does too. They are saved in the
  background in the order you made them, and you can keep working on a shape that is still
  being saved. Deleting a gathered set, a merge, an eraser stroke, Reduce all and Resolve
  overlaps each go to the server as one request. Closing the tab while edits are still being
  saved asks first, and a save already on its way when the page is left - a reload, a closed
  tab - still reaches the server.

## Review and correction

- Move through lines with the arrow keys (or `j`/`k`). Enter edits a line; Enter, Escape
  or clicking away saves it without checking; Shift+Enter saves, checks it and moves to the
  next line, across page breaks.
- **Review** on the dataset page walks the flagged, low-confidence lines of the whole dataset.
- Every reading held for a line - the OCR model's, a language model's, an aligned
  transcription, an earlier correction - is listed under it. Click one to make it the
  line's text and check the line in the same save (a keyer gets only the text). The reading
  it replaces stays in the list, so nothing is lost.
- The readings a line already uses are listed too, marked "in use". Any reading can be
  released back to the page's unmatched readings from there, and a language model's
  reading deleted with its trash can.
- Readings that matched no line are listed on the page; drag one onto the line it belongs
  to.
  Click their heading to fold them down to their count; the choice is remembered.
- The "edited" or "settled" chip on a line is also its revert button: it puts the line back
  to its OCR text and unchecks it.
- Mark a page's layout as complete separately from its lines; the page table filters on
  both. Its **Lines** column marks the pages whose outlines are marked complete, which are
  what line detection trains on, with the filters **Lines complete** and **Lines unchecked**;
  **Text checked** and **Text unchecked** are about the lines' text.
- The page table's **Status** column says how far a page has come: Waiting, Uploaded, Layout
  found, Lines found or Read (Processed for map tiles), or Duplicate or Unreadable. A dataset
  that skips layout never says Layout found. When a run stops with an error, the pages it did
  not get through read Upload failed, Layout failed, Lines failed or Reading failed in red;
  click one for the reason.
- Build your own character keyboard under Settings, from characters grouped by script, from
  presets or by pasting them, or let it fill itself with the characters the dataset uses.
  Your keyboard is shown on top, to be dragged into order; the groups open on a click, and
  the search finds a character by its name, such as "long s", "a macron" or "umlaut". The
  bar sits above the status bar; drag its top handle to move it anywhere, put it back with
  **Dock** or by dragging it to the bottom edge, and drag its corner to resize it. Position
  and size are remembered.
- The page header shows the live CER and WER of the OCR model against the lines people
  have checked. The dataset page shows both over all its checked lines, and its page table
  has a sortable **CER** column (WER on hover) to find the worst pages. Every character
  counts the same, so a full page weighs more than a title page. Text that was imported
  rather than read by OCR does not count.

## Transcripts and exports

- **Entities** tags people, places, organizations, roles, dates and terms in the running
  text beside the scan. Select text across one or more lines and tag it with a click or its
  shortcut key; while text is selected, that key only tags. Classes belong to the dataset (seeded from the built-in TEI template:
  `persName`/PER, `placeName`/LOC, `orgName`/ORG, `roleName`/ROLE, `date`/DATE, `term`/TERM)
  and can be customised per dataset, each with a key of its own. A tag may lie inside another, such as the place in a
  person's name. A tag follows its text however a line changes - typed, read anew, split,
  merged or replaced: it moves along where that is certain, and otherwise asks with **needs
  review** and the text it had. One whose text is nowhere on the page any more stays in the
  list as **text is gone** until someone deletes it. A configured LLM connection can pre-tag
  a page for confirmation.
- **Tag all** on a confirmed tag suggests its class wherever the dataset has the same text as
  whole words, also across a line break, after saying how many places and pages that is. Places
  already tagged are left alone. Suggestions wait to be confirmed; **Undo** or **Delete all like
  this** takes the unconfirmed ones back. **Next unconfirmed** goes to the next page with a tag to
  confirm or review.
- Type a page number to go to that page. The address names the page, so a reload or a shared
  link opens it again.
- Entities export as inline **TEI XML**, **JSON** with offsets, or **BIO / CoNLL** text for
  NER training; exporting takes the Editor role. TEI and BIO hold confirmed tags only, JSON
  holds all of them, marked. TEI nests a tag inside another and names one that crosses
  another in a comment instead; BIO keeps the outer of two.
- **Transcript** reads a dataset as a volume: the scan on one side, its text on the other,
  page by page. Turn pages with the arrows or `j`/`k`. Each page's text is fetched as it is
  reached, so a volume of any size opens at once. Regions of one class that follow each other
  read as one block, labelled once in the margin; lines not reviewed yet are lighter.
- Search fuzzily, exactly, case-sensitively or by regular expression. `n` and `p` step
  through the hits, and a strip along the edge shows which pages hold them. The search runs
  on the server over the whole volume; a pattern that takes longer than two seconds is
  stopped and asked to be more specific.
- `f` opens a distraction-free reading view.
- **Search** in the top bar looks through every line of every dataset you can open at once,
  whatever its data-use limits, with the same fuzzy, exact, case-sensitive and pattern modes.
  Narrow it to a workspace, to one of the datasets it found, or to checked lines. Answers are
  grouped by dataset, the dataset whose lines answer best and most first, each line with its
  crop, page and the words that matched; a click opens the line in the page viewer. The
  address holds the search, so it can be sent to someone. Fuzzy and exact search look a query
  up in a trigram index first, so they need three letters, and a near spelling is found when
  it shares three letters in a row with the query; a pattern is read against every line and
  is stopped after two seconds.
- Export a dataset as PAGE XML, ALTO, hOCR or TEI with its scans, as JSON, Markdown, plain
  text or DeepLabel's own zip, either complete or only what was reviewed. Each standard
  format writes the whole layout as far as it can: tables, columns and other containers
  hold their boxes (PAGE TableRegion and nested regions, ALTO ComposedBlock, hOCR nested
  areas, TEI nested zones), a divider is a separator, and a box without lines is kept as
  one. It also marks which lines were checked, so importing it back into DeepLabel
  restores every box in its class and reading order, with the checked lines checked.
- A dataset imported from IIIF also exports as **Web Annotations** (under IIIF in the
  Export menu): one annotation page per canvas, each line with its text placed on the
  original canvas, so an archive can show the transcription in its own viewer (Mirador,
  Universal Viewer).
- A DeepLabel zip export can be uploaded to another instance and arrives with its classes,
  text, corrections and review state intact, with its page types and its dataset's and each
  page's free metadata.

## Existing transcriptions

Bring the ground truth you already have.

- **Page transcriptions:** upload `scan_7.txt` next to `scan_7.png`. After OCR, each
  transcription line is matched to the best-fitting recognised line. Near-exact matches
  are checked automatically; if you say the transcription lists every line in reading
  order, weaker matches that follow that order are checked too. Text files must be UTF-8
  or UTF-16.
- **PDF text layer:** tick "take the transcription from the text layer" for born-digital
  PDFs. This text fills in corrections but is never checked automatically.
- **Transkribus, eScriptorium and other tools:** upload a PAGE XML, ALTO, hOCR or TEI
  export zipped with its images.
  Pages, regions, line polygons and text are imported as they are, with no recognition run.
  Their tables come in as Table and their separators as Divider; other boxes without
  lines are left out.
- Change the alignment settings under Processing and re-run **Alignment** to match again.
  Lines a person checked or corrected are kept; the aligned text is offered as a reading.

## Corpus cut

For transcriptions that exist as whole documents (a letter, an entry, a chapter) spanning
several pages.

- Upload the document `.txt` files beside the scans. Any `.txt` not named after an image is
  treated as a document. The documents only need to sort in the same order as the pages.
- After OCR, the corpus is cut onto the pages by anchoring recognised lines to corpus
  lines. Each page gets a generous span of the document.
- **Documents…** in the dataset's **⋯** menu lists, adds and removes the documents, and
  **Cut the documents again** in its **Run** menu places the spans anew after the OCR or the
  documents improve. The page table's **No document match** filter lists the pages no line
  of which anchored a stretch, and the page viewer shows a page's stretch above its lines.
- A language model can then read each page against its span (**Transcribe with LLMs…**,
  **Against the documents**), producing a diplomatic transcription of the page as it
  stands. This text is matched to the lines like any transcription, but is never checked
  automatically. Struck-out words are written as `<del>` and additions as `<add>`.

## Language models

Any OpenAI-compatible endpoint (a hosted provider, vLLM, Ollama) can read pages as a second
reader.

- Add a connection in your profile under **LLM connections**. It is tested at once, and again
  with **Test**: whether the address and the key work, and how many models the service offers.
  **Add model** lists them. A key is
  only saved for an `https://` address or a server in your own network; over `http://` it is sent
  unencrypted, and the page says so.
- Connections are private. In a connection's **⋯** menu an admin can publish it to everyone, whose
  reading is then billed to the owner's key, and mark it as **Self-hosted** for datasets that keep
  their pages in the house ([Data use](#data-use)). API keys are stored encrypted and never shown
  again in full.
- On a published connection its owner sees how many pages were read with it this month. Clicking
  the number shows who read how many, this month and last, and sets a **monthly page limit** for
  everyone together. Without one, reading is not limited. Once it is reached, no further page is
  sent until the next month (UTC), and the run says why. A page counts once per model, also when
  its entities are tagged; a page the provider failed to answer does not count.
- Each model has a switch to take it out of use and its own **Settings**: the image size (1600, 3000,
  4000 pixels or any from 256 to 6000 for the longer side), and under Advanced the longest answer, the
  pages at once and extra request fields. Prompts live in two places: your default prompt
  on this page and a dataset's own prompt in the transcribe dialog (any older per-model prompt
  is shown read-only under the model's Settings so it can be copied or cleared).
- **Your default prompt** is on the same page: **Edit** opens it, and it saves itself as you type. It
  says whether it is the standard wording or your own, and **Back to standard** resets it.
  Both personal and dataset prompts let you attach up to four reference images (for example
  a glyph chart), give each a short caption sent beside the image, reorder them, and place
  or drag images directly into the prompt text where they belong. A model receives that
  exact order - text with placed pictures in place, then any remaining pictures, then the
  page. Deleting a picture takes it out of the wording too.
- In the transcribe dialog, switch between **Dataset's prompt** and **Your prompt** for a
  run without overwriting the dataset's wording; the choice is remembered per dataset and
  every reading records the exact prompt text, source and version it ran with.
- Start a reading from the dataset, a page selection, or a single page in the viewer. The
  dialog shows the number of calls before anything is sent. A scan already read by the
  same model and prompt is not sent again.
- Readings are matched to the detected lines and offered on each line.
- The dataset page shows each model's progress. A failed reading shows as a red count on its
  model; click it for the reason and **Retry failed**, which asks again for the failed pages only.
- **Agreement:** when enough readers agree on a line, its text is filled in, and
  optionally checked. Hover the agreement badge to compare every reader's text. The OCR
  model does not vote by default. Agreement never overwrites a person's correction or
  check.
- **Re-apply LLM agreement** (in the dataset page's **⋯** menu) changes the agreement settings
  after the models have read, for example to check the lines they agree on, and applies them
  to the lines already read. It shows first how many lines would change, asks no model, and
  leaves alone what a person checked, unchecked or typed.
- **Remove LLM readings**, in the same menu, deletes a model's readings from a dataset.
  **Remove readings** in the page viewer's **Run** menu does the same for one page.
- A deployment can switch the feature off entirely.

## Models

Every model is served by a model backend, a separate service that runs it. Operators set
backends up as described in [MODEL-BACKENDS.md](MODEL-BACKENDS.md).

- The **Models** page has a tab per task (OCR, layout, lines) and a **Runs** tab. Models are
  grouped into families: a base model and everything fine-tuned from it, drawn as a
  version graph with each version's score. Each row says what the version came from
  ("from" a model it was trained from, "after" the one it is a new version of), and a star
  marks the default.
- Each model has one page, which is also the page of the run that trained it. It opens on
  **Scores** (the model and its base on its run's validation lines and each test set, with
  the change), **Trained on** (each dataset with its pages and training, validation and test
  lines, each linked), **Training** (how long, where, epochs, the epoch kept, lines per
  step, learning rate, augmentation, early stopping) and **How it went**, which lists only
  what happened: a best epoch early followed by worse ones, a memory fallback, restarts,
  pre-flight warnings, likely transcription errors or the failure. Below are the tabs
  **Lines** (the scored lines, worst first), **Errors**, **Training** (curves, every
  setting, the log), **Data** (the pre-flight) and **Details** (lineage, how it reads, every
  evaluation, stored files), with **Evaluate**, **Set default**, **Edit**, **Archive** and
  **Rerun**.
- Every task has a default model. Archived models leave the pickers but stay on record and
  can be unarchived.
- An archived model's page offers **Delete**, to whoever trained it and to admins: it removes
  the model for good, with its run and checkpoint, and datasets set to it fall back to their
  task's default. A model nobody trained (imported) is deleted by admins only; the default is
  never deleted, and one shipped with its backend stays archived, since the backend offers it
  again whenever it starts.
- Mark a model as the **new version of** another under **Edit**, even when it was not
  trained from it. Its page then shows "New version of ..." and "Replaced by ...", and its
  family graph draws the versions alone down the main line, in the accent colour, and every
  fine-tune and run, the default included, on a grey branch off the model it came from. A new
  version of a fine-tune carries on that fine-tune's branch. The rows go by version, then by
  date: each version sits just below the fine-tunes and runs that came from it.
  A new version always sits above the one it replaces, even when it was registered earlier.
- You manage the models your own trainings produced; people with the model-management
  permission manage all of them.

## Training

Start a run with **Train model** on the Models page. Training runs on the model's backend, either on the
local GPU or on a Slurm cluster (marked *highly experimental*).

- Pick the base model, the datasets (by workspace, with search), the validation pages - a
  share of whole pages, at random or from each dataset, so no page trains and validates at
  once - and optionally one or more test sets: the test pages of datasets, scored with the
  base and the new model once the run is trained. Datasets and test sets each have a search, and
  **Select all** takes everything the search shows.
- Train only on lines a person verified, or include lines settled by language-model
  agreement. An OCR run can also train only on signed-off pages; its test set is
  then scored on signed-off pages too.
- Tune epochs, batch size, learning rate, early stopping and every other setting the
  trainer offers; empty fields use the trainer's defaults, which are shown.
- A run from a trained model stops early by default: after 10 validations without a better
  score it ends and keeps its best epoch. A run from scratch trains every epoch unless early
  stopping is switched on, and the form warns when a run of more than 10 epochs has none.
- A layout run's epoch holds at least 200 pages: a smaller training set is repeated, never
  its validation pages, so the time spent on each epoch's start, validation and checkpoint does
  not outweigh the training. It runs at most 100 epochs, validates every epoch and stops early
  as above on its smoothed (EMA) score; it keeps only its best weights, plus the last epoch's
  checkpoint to resume from while it runs.
- A finished cluster run brings back only its model and figures, not the trainer's own
  checkpoints, and its folder on the cluster is removed once the model is registered. A run
  that failed keeps its folder.
- A running run's page heads with its best so far on its trainer's headline (CER, F1 or box
  mAP50) and the epoch it reached it. **Best so far** and **Kept** name the epoch the trainer
  keeps, which is not always the headline's best: a layout run keeps the epoch its smoothed
  (EMA) mAP50-95 was best at.
- A running run whose validation has not improved for 10 epochs says so under **How it
  went**. Where its trainer can (DeepOCR), **Stop and keep epoch N** ends it at once as
  finished, with its best epoch as the model; the same button sits beside **Cancel**, which
  keeps nothing.
- For OCR, optionally fit a language model to the training text. A model that reads with its
  own decoder never consults one, so for such a base the form says it only changes the beam
  and rescored readings. For line models, choose the line shape to train on: polygons
  as drawn, noodles, rotated rectangles or boxes.
- An OCR run trains each line under its dataset's convention flags. It keeps every flag its
  base model knew and can teach it new ones; the pre-flight names what the run teaches, how
  many training lines carry each flag, and warns when a new one has too few to be learned.
- **Next** opens a pre-flight review of exactly the material the run will use: the split,
  crop sizes, characters per line and a character table that flags rare characters,
  lookalikes (such as a Cyrillic a in Latin text), characters only in validation, and
  mixed Unicode forms. For layout it counts each class's boxes per split and marks a class
  with fewer than 20 in train or 10 in valid as having **few boxes**: too few to learn from,
  and each of its boxes moves the score that picks the epoch a run keeps. It warns but never
  blocks.
- A run still training, or one that failed or was cancelled, has the same page without
  scores: what it trains on, its settings, its progress and how it went so far, with the
  **Training** and **Data** tabs; once its model exists, the run's address leads to the
  model. Curves are drawn per metric, with smoothing, log scale, zoom and a shared
  crosshair; a zoomed chart has a **Reset zoom** button, and double-click or Escape does the
  same.
- **Retry** on a failed run submits it again, keeping the material it already cut. It asks
  what starting the run asked: Editor or above on each dataset it trains on, and access to
  those it validates and tests on. A dataset its owner can no longer open is not named in
  the refusal.
- A run left on the default epochs keeps the number its model declared when it started:
  its settings say e.g. "60 (default)", and its page, the run list and the Queue show the
  epoch out of that total.
- **Rerun**, in a run's **⋯** menu, opens a finished run's settings in a new form. A run
  left on the default epochs reruns on the default. Rerun, like **Train model**, needs the
  local GPU or the cluster granted; without either the training form says so and goes no
  further.
- **Augmentations** (under Models) builds augmentation pipelines from the trainer's
  catalogue, with groups and a live preview, on an **OCR**, a **Layout** and a **Lines**
  tab. OCR previews one real line crop (Change lines draws another); Layout previews a page
  with checked layout, its boxes outlined before and after, and Lines a page with checked
  lines, each line outlined, so a step that moves the page shows whether the boxes or lines
  moved with it. An RF-DETR trainer (layout, and the RF-DETR line detector) refuses a group
  below p 1 and a step that would move the page without its boxes or lines. Pipelines are
  private; an admin can make one a task's default.
- Cluster training runs under each person's own login: under **Settings -> Cluster (SLURM)**
  you generate a personal ed25519 SSH key (add its public half to your cluster's SSH-key
  console) and set your cluster username. Each person unlocks their own second-factor session
  and picks the project account the run is charged to from their own `sacctmgr` associations.
  Both are required: without a cluster username and a project account no cluster run starts.
  An admin can assign someone a project account, which is then preselected. **Store the run in**
  picks where the run's pictures and checkpoints are kept: the folder of that project
  (recommended), another project folder you can write to, or your home folder, each with its
  free space. Only you can open the run's folder there, a run that does not fit is refused before
  the upload, and the folder is deleted once the model is fetched. The choice appears when
  `SLURM_PROJECTS_DIR` is set. Cluster images live in a folder every cluster user can read
  (`MODEL_BACKEND_*_CLUSTER_IMAGE` takes the absolute path). If
  your session drops while a cluster job is running, the job keeps running and shows
  **waiting for \<owner\> to reconnect** with an unlock banner for you, catching up as soon
  as you unlock. Only the owner can cancel a cluster run. Admins grant training per person
  and per target (local or cluster).

## Evaluation

- **Evaluations** (under Models) is one table: a row per evaluated OCR model, grouped by
  family with the default model's family first (families of one model share **Other
  models** at the end), and a column for each model's own run's validation lines plus one
  per dataset it was scored on. A cell is the character error
  rate in the decoding Automatic reads with, beside its change against the model it was
  trained from on the same lines (▼ better, ▲ worse). A score over several datasets fills
  each dataset's column from its per-dataset figures. A cell opens its evaluation, a model
  name the model's page. The search narrows the rows to the models it names and the columns
  to where they were scored; the six datasets most models were scored on are shown, and
  **Show all** adds the rest. Archived models stay out unless **Show archived** is ticked.
  Once a line model has been scored, **OCR** and **Lines** switch between the two tables;
  a line model's cell is its F1, higher is better.
- Evaluate any OCR model on any dataset's checked lines with **Evaluate...** on its page; a
  dataset with test pages is scored on those, unless **All pages** is chosen. Training runs
  are evaluated automatically on their validation split and test pages, the new model and its
  base once each, in the decoding Automatic reads them with; any other decoding is a click on
  **Evaluate...** away. The scores a run, a model and the model families show are those.
- Evaluate a line model the same way, on the pages of the chosen datasets marked as having
  their lines checked. It finds their lines the way each dataset reads - in each checked
  region where the page has regions, else on the whole page - and each found line is matched
  to a checked outline when the two overlap by at least half. Every checked line is then
  **found**, **missed**, **merged** (one found line runs over it and another, as across
  table columns), **split** (cut up across several found lines) or **loose** (found, but its
  outline is too far off to count), and a found line over no checked line is **extra**. The
  headline is F1 of the matches, as a lines training run reports it, beside precision,
  recall, how much the matched outlines overlap and how tall they are against the checked
  ones. The evaluation's page lists its pages worst first and draws the chosen page's
  checked outlines in the colour of what they were counted as, with the found lines dashed
  over them. A finished lines run gets its new model and its base scored on its test pages.
- A finished layout run is set beside its base model on the pages it held out: its test
  pages, or failing those its validation pages, as its snapshot froze them. Both models find
  the boxes of every such page, their labels placed under the dataset's classes the way a
  reading places them, and are scored against the checked boxes as the layout trainers score
  themselves: AP per class at IoU 0.50 and over 0.50 to 0.95, a found box matching at most one
  checked box. The run's page shows both scores per class with the change, then the pages
  worst first, each drawn three times - the checked boxes, the base model's and the new
  model's. A run that finished before this existed gets the same from **Compare with ...**.
- A queued or running evaluation can be cancelled by its owner or an admin. It keeps its
  place in the list without scores, and **Retry** runs it again.
- Each evaluation has a page with its CER, WER and line count, and the same **Lines** and
  **Errors** tabs as a model's page.
- **Lines** lists every scored line with its crop, a character-level diff, CER and
  confidence, worst first. **All**, **Likely transcription errors** (read with at least 80%
  confidence yet at least half wrong, which is most often wrong truth) and **Unsure
  readings** (under your review threshold) are one click each, with their counts; sort,
  filter and search the lines, open any in the editor, and **Send to review** flags the
  current lines for review. Whoever may edit can fix a line from its row: **Use reading**
  makes the reading its text and keeps the line checked, **Uncheck** leaves it out of
  training. A line edited since it was read says so instead.
- **Check transcriptions...** in a dataset's **Run** menu reads every checked line with a
  chosen OCR model (the default one first; the dialog warns when the model was trained on
  this dataset) and opens on its likely transcription errors, to find wrong ground truth
  before a training run does. A check is no score of the model: it is not in Evaluations or
  on the model's page, and the dialog lists the dataset's earlier checks.
- **Errors** shows the five commonest mix-ups, the five characters read worst, the error
  rate by line length and the worst pages, each opening the lines behind it. **More
  measures** holds the word error rates, edits, accuracy per character class and every
  confusion, character and context table.

## Maps

Maps are a separate task with a tile editor, in two kinds: *map segmentation* (class
polygons) and *line tracing* (boundary lines, open or closed).

- Upload pre-cut tiles, or full map scans that are cut into square tiles (512 px unless you
  choose another size). Near-blank tiles are skipped.
- A segmentation model can pre-annotate every tile. If the deployment has no map model,
  these options are switched off on the form.
- Each dataset has its own class palette. Rank the classes to decide which wins where
  polygons overlap; **Resolve overlaps** (`x`) clips them accordingly.
- Draw shapes point by point, or trace freehand by holding the button. New points snap to
  existing outlines, so neighbouring shapes share an edge. Bring a shape back to its first
  point to close it; Enter, right-click or double-click finishes it anywhere.
- Select to move whole shapes or groups of points, `m` merges, `s` cuts a line, `g` cuts a
  hole, `p` reduces polygon points, and Shift+E erases points with a brush.
- On line tiles, the **Detect** tool (`t`) traces edges inside an outlined area.
- Re-predicting replaces model annotations but keeps human edits.
- Reviewed tiles export as class-index PNG masks with geometry files for training.

## Collaboration

- **Workspaces and members:** give people a whole workspace or a single dataset, from its
  **Members** dialog.
- **Assigning pages:** a Manager hands a dataset's pages out from **⋯ > Assign pages…**, by
  page number or range (`1-40, 52`) to anyone who can edit the dataset, or from a selection in
  the page table with **Assign to…**. The dialog lists who has which pages and which nobody
  has. Once pages are handed out, the page table gains an **Assigned to** column and the
  filters **Assigned to me**, **Unassigned** and one per person. Everyone's table lists every
  page and whose it is; **Assigned to me** narrows it to theirs. In the page viewer, Next and Previous keep to the pages handed to
  you, whenever you have any. Someone taken out of the workspace, or off the dataset, gives
  their pages back.
- **Handing in and signing off:** in the page viewer, the person a page is assigned to presses
  **Hand in** once it is done, and can take it back until it is reviewed. Any Editor, Manager
  or Admin presses **Sign off** on a normal single-keyed page whose lines are all checked,
  handed in or not; with lines still unchecked the row above the lines says how many, and Sign
  off says so instead. **Send back…** returns a handed-in page to its assignee with a note they
  see on the page, at once if they have it open; every edit and check made on it stays, and they hand it in again; given to
  someone else, the page starts afresh. A line that loses its check afterwards - an edit, a new
  unchecked line, a re-read of a checked line - takes the sign-off back, and the page waits for
  sign-off again. Once any page has been handed in, the page table gains a
  **Review** column and the filters **Handed in**, **Sent back** and **Signed off**.
- **Double-keying:** for ground truth that has to be independent, a Manager ticks **Two people
  key each page** in **Assign pages…** and gives each page two keyers. Each keyer types the text
  alone: the other's typing stays hidden, and so do the readings and the corpus text, and the boxes
  and lines are fixed for them. **Keyers start from empty lines** hides the recognised text too;
  otherwise both start from it, which is faster but lets through a misreading both overlook. A
  keyer can tick the lines they are done with, by the box or with Shift+Enter: the tick has a colour
  of its own, only that keyer sees it, and it neither checks the line nor counts in the comparison.
  **Hand in** asks first while lines are unticked. Once
  both have pressed **Hand in**, the lines they typed alike - spacing and Unicode form aside; case,
  quotes and dashes count - are checked, and every other line waits for an independent reviewer
  (a Manager, an Admin, or a third Editor who did not key that page) with both versions offered
  on it, their differences marked. That reviewer takes one or types the text, checks the line
  and signs the page off; keyers cannot settle or sign off their own double-keyed page, and a
  double-keyed page is not sent back. Until it is signed off, each keyer sees
  only their own version, and their Search and the dataset's transcript leave the page out. A line
  drawn after the first keyer handed the page in waits for the reviewer, and so does, from empty
  lines, one that neither keyer typed, which keeps the text it was read with. While one keyer is in, the page shows **1 of 2 handed in**, a filter of
  its own, so a page whose second keyer never finishes can be found and given to someone else;
  whoever stays keeps their typing.
- **Notes:** a dataset and each of its pages can carry one note everyone with access can read,
  such as how far a volume has been checked. Anyone who can edit adds it with **+ Note** in
  the dataset's title or the page viewer's toolbar; a **Note** tag then marks it there, on the
  dataset list and in the page table (filter **Has note**), and opens it with who last edited
  it and when.
- **Presence:** whoever has DeepLabel open - in view or in a background tab, viewers too - is
  online. The navigation bar counts the others online, the admin page marks everyone online,
  and datasets and pages show who is in them. Opening a page someone else has open shows a
  notice. In the page editor the box or gathered boxes a colleague has selected are outlined
  in their colour on the scan, with their avatar on the box's row in the region list, so a
  clash shows before either of you saves. In Settings you can keep where you are to yourself (you still count as online) or
  stop seeing the others.
- **Live edits:** a colleague's changes appear in your open page without a reload.
- **Edit conflicts:** if someone saved a line, box or region after you loaded it, your save
  is refused and both versions are shown, so you choose what to keep. This holds for every
  edit, deletes, merges, splits and the page's switches included: a refused edit is taken
  back on screen with any edit that depended on it, the rest are still saved, and a message
  names what was refused and who changed it. Reading-order renumbering and model readings
  never count as someone's change.
- **Undo** only takes back your own edit, and is refused if someone else has built on it.

## Accounts and permissions

People sign in on DeepLabel's own page with their email or username and their password. The accounts live
in Authentik, which nobody has to see or visit.

- A wrong password says "Wrong email or password." After five in a row the account has to
  wait a minute, doubling with every further miss up to 15 minutes; one address gets
  twenty before it waits. A forgotten password goes through an admin.
- Wherever a new password is chosen - signing up, a set-password link, Profile → Password -
  a bar under the field shows how strong it is as you type and says plainly what is
  missing ("Too short - at least 8 characters.", "Too easy to guess - add another word.").
  The button works once it is good enough by Authentik's rules.
- Someone who signs in with a password that no longer meets those rules is asked to choose
  a new one before anything else opens; their other browsers are signed out once they have.
  API tokens keep working.
- Where the deployment requires a second factor (AUTHENTIK.md section 7), the first sign-in
  after the password shows a QR code to scan with an authenticator app and asks for the code
  it shows, then shows six recovery codes once, to copy or download. Every sign-in after asks
  for the app's code, or a recovery code, each of which works once. A wrong code counts like a
  wrong password towards the wait, and a sign-in has ten minutes from its password to its
  last code. A new account sets this up before DeepLabel opens; an existing one at its next
  sign-in. API tokens are not asked.
- An admin takes a person's second factor away from their details on the Admin page - a lost
  phone - and their next sign-in sets up a new one. It is in their account's history.
- Where sign-up is switched on, the sign-in page offers **Create an account**. A new
  account can sign in at once but only sees a page saying it waits for an admin; it opens
  DeepLabel by itself once approved. So does anyone signing in for the first time who was
  not invited.
- Accounts have two global roles:
  - **Member:** creates datasets in their own private Sandbox and creates workspaces (becoming
    Owner). What a Member can do on any shared workspace or dataset is set per resource.
  - **Admin:** everything, everywhere, including people, global capabilities, models, and
    instance settings.
- Each workspace and dataset assigns members one of three resource roles:
  - **Viewer:** read-only access to scans, text, entities, transcript, history, and search.
  - **Editor:** also edits text, layout, lines, regions, and entities; marks lines and boxes
    checked; signs off normal single-keyed pages; adds pages; runs and re-runs models (preserving
    checked lines); runs LLM and ground-truth readings; manages reference documents, dataset
    settings, page types, layout classes, and test pages; exports, evaluates, trains (with a
    training grant), and reverts runs they started themselves when no checked lines change.
    On double-keyed pages, keyers cannot settle or sign off their own page - a Manager, Admin,
    or a third Editor who did not key it handles review.
  - **Manager (and Owner):** also invites and manages workspace/dataset members and roles,
    overrides roles per dataset inside a workspace, creates and moves datasets in a workspace,
    manages folders and workspace settings, deletes and restores pages, deletes or moves
    datasets, assigns pages and double-keying, discards checked lines on a re-run, and reverts
    any run. Only the **Owner** or an **Admin** can delete a workspace, transfer ownership of a
    workspace or dataset, or loosen restrictive rights statements and data-use switches.
- On top of the global role, admins grant or revoke per-account capabilities for shared
  resources: **Invite people** (on by default for Members), **Models**, **Train locally**,
  **Train cluster**, and **Recognition API**. Buttons you cannot use are not shown.
- The Admin page shows everyone in one table, grouped by **Admin** and **Member**, with a dot
  per capability. Each role's header row shows its default, and an amber dot marks an exception
  made for one person; click a dot to make or lift one. Click a name for their role, cluster
  account, sessions, what they can reach and edited, and the history of changes to the
  account. API tokens have their own tab.
- **Disable** on an account signs the person out everywhere and deletes their API tokens and saved
  LLM keys. Enabling it again does not bring those back.
- People waiting for approval head the Admin page, and a count beside **Admin** in the top
  bar says someone is waiting. **Approve** lets them in as a Member or Admin, **Reject**
  switches the account off.
- **Inviting people by email:** admins can invite people from the Admin page (picking Member or
  Admin and optional workspaces they join at once). Any Workspace or Dataset Owner/co-Manager
  with the **Invite people** capability can also invite someone brand-new directly inside
  **Members…** by entering their email and picking their role (**Manager**, **Editor**, or
  **Viewer**): the app creates a Member account, adds them to that workspace or dataset, and
  returns a one-time 7-day set-password link to send them (up to 20 active links per member,
  with pending invitations listed and revocable in **Members…**). Inviting an existing account
  never produces a password-reset link. Until the person first signs in, **Members…** lists them
  as invited. Opening the link sets a password on DeepLabel's own page and signs the person in,
  without waiting for approval. **Reset password** in a person's details on Admin gives an
  admin-only link for a forgotten password. Links work once, for 7 days, and a new one cancels
  the last. See [AUTHENTIK.md](../AUTHENTIK.md).
- Admins can see and revoke every API token, and change which models a recognition-only one
  may use.
- The Admin page's **API usage** tab lists what each account read through the recognition
  API this month and last - requests, pages, lines and GPU time - and takes an optional
  monthly cap on lines read per account. Only the counts are kept.

## Profile and settings

- Everyone has a profile at `/people/<username>` with their picture, role, workspaces, a short
  written summary of their work, work statistics (lines corrected and checked, pages signed
  off, trainings, models, best CER), a year of activity and recent datasets.
- Click your avatar on your profile to upload and crop a picture.
- Your settings are tabs on your own profile, grouped as You, Editing, Together and
  Connections: your password, presence, which overlays a page opens with (Default
  visibility), keyboard shortcuts, character keyboard, API tokens and language models. An
  overlay you toggle in the viewer stays that way on the pages you go on to, until you
  leave the viewer. Changing your password
  signs out every other browser you are signed in on. Log out sits at the foot of that list and brings you back
  to the sign-in page.
- The theme (Auto, Light, Dark) is the button in the top bar, on every page.
- Settings are stored with your account and follow you to every device.
- Every page except the two editors and the transcript, which fill the window, ends with a
  footer naming the running version and commit, with links to the documentation, the source
  and a new issue. On the dataset list it comes after the last dataset.

## Phones and tablets

- Every page fits a phone or a tablet: nothing is cut off, and no page scrolls sideways.
- Below tablet width the top bar shows the logo, the queue as a coloured dot and a menu
  button. The menu holds Queue (with what is running and queued), Models, Admin, New job,
  your profile and the theme.
- A phone is a narrow touch screen. A narrow window on a computer gets the menu and the
  fitting below, but keeps the scan beside the text. In the editors, the header takes two
  rows in a window narrower than 1024 px, 1280 px on a tablet, with the buttons under the page's name; what still
  does not fit a row scrolls along it, and the editor itself stays in place.
- Below a tablet's width, on a phone or in a narrow window, the dataset list keeps its
  controls in one row: the button that slides the workspaces in from the left, the search, the
  filters, and a menu with grouping, sorting, rows or cards, and New workspace. A phone starts
  with cards. The rows of a narrow window hold the name, the review progress and the actions;
  Download is on the dataset's own page. A workspace's
  actions are in the menu on its heading, those for selected datasets under Actions.
- On a phone the logo gives way to a link back to the page above.
- Below a tablet's width your profile's sections are picked from one menu on top, with Log
  out beside it, and the section has the whole width.
- A table wider than the screen scrolls sideways inside its own card. On the dataset page
  the checkbox, the scan and the page number stay pinned at its left edge.
- On a phone the transcript and the page viewer show the text alone. Tap a line in the
  transcript, or the scan button beside a line in the page viewer, for its scan: the line
  magnified with the lines above and below it, and Whole page for the full scan with the
  line outlined, to drag and pinch. The page viewer also has Whole page above its lines, and
  shows the scan at once on a page that has none yet.
- On a phone the page viewer corrects text, checks lines and signs pages off: tap a line to
  edit it, with the line's picture and the special characters above the phone's keyboard - swipe
  the picture or the characters to move along them; the characters you used last come first -
  and turn pages at the bottom. Drawing and reshaping need a larger screen, so Edit mode is not
  offered, and a map tile opens to look at and mark reviewed. The table's column picker, the
  entity exports and Download on a dataset's card are left out too.
- On a tablet and a phone every button, tab and switch is at least 36 px, so that more
  of the page fits. Checkboxes are larger on both, and the splitters and the transcript's page
  spine take a tap well beside them. With a mouse the layout is as dense as before.
- On a tablet the dataset list makes room for those larger controls by leaving out columns,
  Pages and Pipeline first and Reviewed last. Fold the workspaces away for more of them.
- On a tablet the editors' rail is wider, so a class's name fits beside its buttons. The class
  lists show every class and scroll with the rail; the list of regions scrolls in its own box,
  about six rows tall, and follows what is selected on the scan.
- On a tablet, tapping a transcript line outlines it on the scan, as hovering does.
- On an iPad with an Apple Pencil (or any stylus), the page and tile editors separate stylus
  and touch input: fingers always pan and pinch-zoom/rotate the scan, while the stylus draws,
  selects, reshapes and erases directly (only panning when the Hand tool is active) with
  palm rejection during active strokes, stylus eraser-end support and high-frequency coalesced
  freehand sampling. On a touch screen, rail toggles stand in for keys and right-clicks:
  **Multi** for Shift when picking shapes or drawing a lasso, **Free** for Ctrl, **Snap** for
  Shift in a drag (turns snap to 5° steps, scaling keeps proportions), **Erase checked**,
  **Add corner** and **Remove corner**. **Merge** joins the shapes picked with Multi, and **Cut**
  cuts the selected one where the stylus draws across it or taps; in the map editor Cut is there
  for traced lines only. Without a stylus, **Finger** lets one finger do all the stylus does while
  two move and zoom; it is off at first and remembered on the device. A device without a touch screen shows none of them.
  **Finish shape** ends an outline on every device, and the character keyboard responds to
  touch and stylus taps.
- With the stylus, a rotated box is drawn in two strokes: along one side, then away from it for
  the height, both shown before the stylus lifts. While the pen tool is in hand on a touch screen
  a drawn shape shows no handles, so a stroke beside it starts a new one; the select tool brings
  them back, and **Free** with them. **Cancel shape** drops what is being drawn.

## Keyboard shortcuts

Every shortcut can be changed under Settings, where a keyboard shows which keys each part
of the app uses, with or without Shift. Click a key to give it a command, or use the list
below it. Some commands (navigation, theme) start unbound.

A key runs one command: giving it to another takes it off the first, and a key you chose
yourself wins over a new default. Parts of the app that are never open together, such as the
page viewer, the map editor and the transcript, can use the same key for different things. Keys with a fixed use (digits,
arrows, Enter, undo and the like) cannot be bound.

| Where | Key | Action |
|---|---|---|
| Page viewer | `e` | Toggle edit mode |
| Page viewer | `j` / `k`, arrow keys | Next / previous line |
| Page viewer | Enter / Shift+Enter | Edit line / save, check and go to next |
| Page viewer | `i` | Step into the line's readings |
| Page viewer | `o` | Re-read the focused line |
| Page viewer | `r` / Shift+R | Rotate line clockwise / counter-clockwise |
| Page viewer | `.` / `,` | Turn selected line by one degree |
| Page viewer | Shift+V | Mark page layout complete |
| Editors | `v` / `d` / Shift+E | Select / draw / erase tool |
| Editors | Space, Alt or the wheel button (held) | Hand tool |
| Editors | `s` / `m` | Split / merge |
| Editors | `h` / `l` | Previous / next page |
| Editors | Ctrl+Z / Ctrl+Shift+Z | Undo / redo |
| Map editor | `t` | Detect edges (line tiles) |
| Map editor | `g` / `p` / `x` | Cut hole / reduce polygons / resolve overlaps |
| Transcript | `j` / `k`, arrow keys | Next / previous page |
| Transcript | `n` / `p` | Next / previous search hit |
| Transcript | `f` / `/` | Reading view / search |

## API

Everything the interface does is available over HTTP. Create a token under your profile's
**API tokens** tab and send it as `Authorization: Bearer <token>`. A token acts as you, can
be made read-only, and expires in a year unless you choose 30 days, 90 days or never. The schema is at `/docs` on a running
deployment, and [API.md](API.md) has examples, including the Python client and the
`deeplabel` command-line tool.

The recognition API reads scans without a dataset: send a batch of pages and get the
lines found on each, in reading order, with their text and outlines in pixels - or send
line images, or a page with its own line outlines, and get only the text. With a layout
model, the regions are found first and the lines inside each, ordered as a dataset
running that model orders them, for pages with marginalia, headers or several columns. PAGE XML, ALTO,
hOCR and plain text can come with the lines, and `characters=true` gives each line the
confidence bands the editor's heat strip is drawn from, so a client can mark where a line is
doubtful. Nothing is stored, unless a request asks to
keep its pages: `keep=<name>` files them, read and unchecked, into your dataset of that
name, made if no dataset has it, so what the API read can be corrected and trained on. A
big batch - up to 1000 pages by default - can be sent `async=true`: it is answered at once
with an id, waits its turn in the queue like a dataset, and its answer waits a day to be
fetched; the command-line tool's `--async` sends and waits for such requests. It
needs the recognize permission, and a token made **Recognition only** reaches it and nothing
else, so it can be given to a service outside without opening anyone's datasets to it. Such a
token can also be limited to chosen layout, line and OCR models - when it is made, or later
with **Change models** on its row, by its owner or an admin: it is then offered those alone,
reads with the deployment's default where the list has it and with its own first model of
that kind where not, and a model off its list is answered as if there were no such model. A
new model reaches it only once ticked; a token left on **All models** reaches every model.

**Try** in the top bar (or **Try this model** on an OCR model's page) does the same in the
browser: drop up to 10 scans, pick the layout (none by default), line and OCR models, the
OCR decoding, the line shape (Noodles at first) and the reading order (the choices a dataset has), and each scan comes back
with its lines outlined and numbered in reading order beside their text - with a layout
model, its regions drawn behind them with their class, and the text grouped under each
region. While a scan is read, a band sweeps over it and a small note says what the read is
doing - finding lines, reading 40 of 155 lines, waiting for the GPU - and for how many
seconds. Scans dropped later are shown at once, from the first of them. Beside the scan, the
text is as tall as the scan and scrolls on its own. Hovering a line marks it on both sides,
and hovering an outline scrolls the text to its line; clicking a line brings its outline
into view, and **Line numbers** hides the numbers on the scan. Lines under your review
threshold are tinted as unsure, the text can be copied and the PAGE XML downloaded, and the
matching `curl` call is shown. A TIFF, which most browsers cannot show, is decoded on the
page to be drawn. Nothing is kept; the reads count towards your usage like any API request.
