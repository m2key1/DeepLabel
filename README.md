<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
  <img src="docs/images/logo-light.svg" alt="DeepLabel" width="300">
</picture>

### Turn scanned documents into checked text - and into models that read yours better

[Try it](#try-it) · [Features](docs/FEATURES.md) · [Deployment](docs/DEPLOYMENT.md) · [API](docs/API.md) · [Changelog](CHANGELOG.md) · [deepex.at](https://deepex.at)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/page-dark.webp">
  <img src="docs/images/page-light.webp" alt="A page in DeepLabel: the scan with its lines beside the text, and the current line magnified above" width="100%">
</picture>

<br>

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

<table>
  <tr>
    <td width="74%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/entities-dark.webp">
  <img src="docs/images/entities-light.webp" alt="People, places and dates tagged in the text beside the scan" width="100%">
</picture>
    </td>
    <td width="26%" valign="top">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/phone-dark.webp">
  <img src="docs/images/phone-light.webp" alt="Correcting a line on a phone, with the line from the scan above the special characters" width="100%">
</picture>
    </td>
  </tr>
  <tr>
    <td align="center">Tagging people, places and dates</td>
    <td align="center">Correcting on a phone</td>
  </tr>
</table>

<sub>The page in these pictures is made up.</sub>

> [!NOTE]
> The ready-made [DeepOCR](https://github.com/m2key1/DeepOCR) models are strongest on historical
> European print and handwriting. For other material, train them on your own pages.

## Try it

You need Docker, but no graphics card. This demo uses stand-in models that return fixed text,
and needs no login.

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

**Or have it run for you.** DeepEx, the makers of DeepLabel, offer hosting, maintenance, training,
and models for your own documents: [deepex.at](https://deepex.at).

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

Apache 2.0, see [LICENSE](LICENSE).
