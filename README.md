<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
  <img src="docs/images/logo-light.svg" alt="DeepLabel by DeepEx" width="300">
</picture>

### Turn scanned documents into checked text - and into models that read yours better

[Try it](#try-it) · [Features](docs/FEATURES.md) · [Deployment](docs/DEPLOYMENT.md) · [API](docs/API.md) · [Changelog](CHANGELOG.md) · [deepex.at](https://deepex.at)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/page-dark.webp">
  <img src="docs/images/page-light.webp" alt="A handwritten recipe page in DeepLabel: the scan with its lines beside the text, and the current line magnified above" width="100%">
</picture>

<br><br>

</div>

DeepLabel finds the layout and the lines on a page, reads them, and lets people correct the
result together. What they have checked trains the next model.

It is made for historical documents and everything else that standard text recognition struggles
with: handwriting, old print, unusual layouts, and collections with a look of their own. It runs
on your own servers, so your documents can stay with you.

<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/workflow-dark.svg">
  <img src="docs/images/workflow-light.svg" alt="Import, read, correct, train; the new model reads the next pages better" width="800">
</picture>

</div>

## What it does

<table>
  <tr>
    <td width="50%" valign="top"><b>Reads print and handwriting</b><br>Layout, lines and text, with your own models or a language model you connect.</td>
    <td width="50%" valign="top"><b>Makes correcting quick</b><br>Scan and text side by side, with keyboard shortcuts, special characters and undo.</td>
  </tr>
  <tr>
    <td width="50%" valign="top"><b>Trains models</b><br>On the lines you have checked, compared on test pages. Uses your own GPU; training on a Slurm cluster is experimental.</td>
    <td width="50%" valign="top"><b>Lets teams work together</b><br>Workspaces, roles, assigned pages and sign-off. In double keying, two people type a page and the versions are compared.</td>
  </tr>
  <tr>
    <td width="50%" valign="top"><b>Tags people, places and dates</b><br>In the text itself, for TEI or for training.</td>
    <td width="50%" valign="top"><b>Searches everything</b><br>All the datasets you can open, also when the spelling differs.</td>
  </tr>
  <tr>
    <td width="50%" valign="top"><b>Keeps track</b><br>Rights and sources per dataset, and a history of every run with a way back.</td>
    <td width="50%" valign="top"><b>Fits in with other tools</b><br>PAGE XML, ALTO, hOCR, TEI and IIIF, for Transkribus, eScriptorium and others.<br><a href="docs/FORMATS.md">All formats</a></td>
  </tr>
  <tr>
    <td width="50%" valign="top"><b>Works on tablets and phones</b><br>Including the Apple Pencil on an iPad.</td>
    <td width="50%" valign="top"><b>Annotates maps</b><br>Areas painted or outlined by hand, to train map segmentation.</td>
  </tr>
</table>

More in [all features](docs/FEATURES.md).

## See it work

**What the models found.** Layout, lines, reading order and confidence, each a click away. Confidence
colors every letter: yellow is sure, violet is where to look first.

<img src="docs/images/demo-views.avif" alt="On a printed page, the buttons Layout, Lines, Order and Confidence show what the models found, one after the other" width="100%"><br><br>

<table>
  <tr>
    <td width="74%" valign="top">
      <b>Correcting.</b> The model read "Wilk" where the page says "Milk". Fix it, press Shift + Enter, and the next line is up.<br><br>
      <img src="docs/images/demo-correct.avif" alt="Wilk is corrected to Milk, then line after line is checked with Shift + Enter" width="100%">
    </td>
    <td width="26%" valign="top">
      <b>On the phone.</b> The line from the scan stays above the keys.<br><br>
      <img src="docs/images/demo-phone.avif" alt="A line is tapped and corrected on a phone" width="100%">
    </td>
  </tr>
</table>

**Tagging.** Select a place, press its key, and let **Tag all** suggest it wherever else it stands.

<img src="docs/images/demo-tag.avif" alt="Glasgow, Edinburg and Loch Ketturin are tagged as places, and Tag all finds the next Loch Ketturin" width="100%"><br><br>

**With a pen.** On a tablet, trace around a line the model missed. Fingers move and zoom the page.

<img src="docs/images/demo-pen.avif" alt="A pen traces around an ornate handwritten title, which becomes a new line" width="100%">

<sub>Text and confidences as the public DeepOCR v4.1 model read them; some boxes and outlines were
corrected by hand. Pages: <a href="https://wellcomecollection.org/works/t72bxwck">Medicinal-Schematismus</a>,
1896 (scan brightened), recipe book of the
<a href="https://wellcomecollection.org/works/szsmewjm">Coley family</a>, mid-18th century, and
<a href="https://wellcomecollection.org/works/np3js5sg">Varrentrapp's travel diary</a>, 1839;
Wellcome Collection, Public Domain Mark.</sub>

> [!NOTE]
> The ready-made [DeepOCR](https://github.com/m2key1/DeepOCR) models are strongest on historical
> European print and handwriting. For other material, train them on your own pages.

## Try it

Try DeepLabel on your own computer. You only need Docker: no graphics card, no account.

**The text recognition is only simulated here:** every page gets the same sample text, whatever it
says. Everything else, such as correcting, tagging and exporting, works as in the real app. To read
your own pages, see [Use it for real](#use-it-for-real).

```bash
git clone https://github.com/m2key1/DeepLabel.git
git clone https://github.com/m2key1/deeplabel-backends.git
cd DeepLabel
docker compose -f compose.e2e.yml up -d --build   # http://localhost:8090
docker compose -f compose.e2e.yml down -v         # stop, delete data
```

`DEEPLABEL_BACKENDS_ROOT` in `.env` points elsewhere if the backends clone is not next to this one.

## Use it for real

**Run it yourself.** Reading and training need a GPU; the rest runs on any server. See
[Deployment](docs/DEPLOYMENT.md) and [Login setup](AUTHENTIK.md).

**Need a hand?** DeepEx, the makers of DeepLabel, can host it for you, support your own
installation, or train models on your documents. [Contact us](https://deepex.at/en/contact/).

## For developers

| Service | What it is |
|---|---|
| frontend | React and TypeScript, served by nginx, which also proxies the API |
| auth | FastAPI: login through Authentik (OIDC), sessions, roles |
| backend | FastAPI and SQLite, with the job queue |
| model backends | one server per model type, from [deeplabel-backends](https://github.com/m2key1/deeplabel-backends) |

The services talk only over HTTP and can run on separate machines. A model of your own connects
through the [model backend contract](docs/MODEL-BACKENDS.md).

Everything the interface does is open to scripts through the [API](docs/API.md), with a Python
client and the `deeplabel` command line tool in `client/`.

To contribute or run the tests, see [CONTRIBUTING.md](CONTRIBUTING.md). Bugs and ideas go into the
[GitHub issues](https://github.com/m2key1/DeepLabel/issues).

## License

DeepLabel is free and open source under the [GNU AGPL v3](LICENSE).

Does the AGPL not fit your project? [Talk to DeepEx](https://deepex.at/en/contact/) about other terms.
