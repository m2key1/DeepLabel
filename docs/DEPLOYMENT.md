# Deployment

DeepLabel is three services with their own compose files - the frontend (nginx gateway
and app), the auth service with Authentik, and the backend - plus one model backend per
model type. They talk only over HTTP, so each can run on a different machine. Every
variable is explained in [`.env.frontend.example`](../.env.frontend.example) and
[`.env.backend.example`](../.env.backend.example).

## Stub stack (no GPU, no models)

`compose.e2e.yml` is the stack the end-to-end tests run against. Its model backends are
stubs that return deterministic boxes, lines and text, a stub answers language-model
calls, and login is bypassed with an automatic admin session. It is built from the
`deeplabel-backends` clone beside this one (`DEEPLABEL_BACKENDS_ROOT` says where else).

```bash
docker compose -f compose.e2e.yml up -d --build      # http://localhost:8090
docker compose -f compose.e2e.yml down -v            # stop and remove its data
```

## Development

Run the backend natively and the web layers in Docker. PDF ingest needs poppler
(`sudo apt-get install poppler-utils`).

```bash
cd backend && uv sync && uv run uvicorn app.main:app --host 0.0.0.0 --port 8000
docker compose -f compose.dev.yml up -d --build      # http://localhost:8080, login bypassed
```

## Model backends

Build the images in [deeplabel-backends](https://github.com/m2key1/deeplabel-backends):

```bash
./build.sh deepocr ../DeepOCR        # DeepOCR v3, its weights built into the image
./build.sh kraken_lines              # Kraken line segmentation
```

Set `OCR_BACKEND_IMAGE` and `LINES_BACKEND_IMAGE` to the printed tags, a secret per backend,
and the backend URLs in `.env` (the template lists them), then start them beside the
backend:

```bash
docker compose -f compose.backend.yml -f compose.models.yml up -d
```

A backend that ships its own weights becomes its task's default model the first time
DeepLabel reaches it. To wrap another model, see [MODEL-BACKENDS.md](MODEL-BACKENDS.md).

## Production

The backend and model backends go on a GPU host with the NVIDIA container runtime; the
frontend, auth service and Authentik usually on a small public server. Each machine gets
its own `.env` from the matching template, and both share the same `FRONTEND_SECRET`.

```bash
# GPU host
cp .env.backend.example .env
docker compose -f compose.backend.yml -f compose.models.yml up -d --build

# public server
cp .env.frontend.example .env
docker compose -f compose.frontend.yml up -d --build
docker compose -f compose.authentik.yml up -d
```

`BACKEND_URL` on the public server points at the GPU host. `FRONTEND_SECRET` lets its
holder act as any user, so keep the backend port private: when everything runs on one
machine, leave `BACKEND_BIND` at `127.0.0.1` and set `BACKEND_URL=http://backend:8000`.
Otherwise bind it to a private address both machines share, such as a VPN's.

### Before opening it to the internet

- **HTTPS.** Put a TLS proxy (Caddy, nginx, Traefik) in front of the frontend, let it send
  `X-Forwarded-For` and `X-Forwarded-Proto`, use `https://` in `OIDC_REDIRECT_URI`, and keep
  `SESSION_COOKIE_SECURE=true`. With the proxy on the same host set `FRONTEND_BIND=127.0.0.1`.
- **`TRUSTED_PROXY`** is that proxy's address. Without it every visitor seems to come from the
  proxy, and one person's wrong passwords make everyone wait.
- **Only the proxy's ports are public.** The backend (8000) and Authentik (9000) are not:
  nobody but the frontend and the auth service talks to them.
- **`DEV_AUTH=false`**, and the `AUTHENTIK_BOOTSTRAP_*` values removed after the first start.
- **`INGEST_ROOTS`** set to the folders admins may import from, or a server path reads anything
  the backend can.
- **Room on the disk.** Members upload without a quota, so watch the volume `data/` is on, and
  keep new accounts waiting for an admin, as they do by default.

Login is set up in [AUTHENTIK.md](../AUTHENTIK.md). Training on a Slurm cluster is
configured with the `SLURM_*` variables and one cluster image per model backend
(`MODEL_BACKEND_<NAME>_CLUSTER_IMAGE`).

Map tiling and pre-annotation are optional (`MAPSEG_*`); without them, map datasets are
annotation-only.

### If you change DeepLabel

DeepLabel is under the AGPL v3. If you change its code and let others use your version, also only
over the network, offer them the source of what you run: publish it and set `SOURCE_URL` in the
public server's `.env` to its address. The footer and the sign-in page then link there. Settings,
your own logo and your data are not changes to the code.

### Changing the secret for LLM keys

`LLM_SECRET_KEY` encrypts the API keys people save for language models. It needs at least 32
characters; with a shorter one the saved keys still work, but no new one can be saved. To change it
without anyone entering their key again, put the new secret into `.env`, restart the backend, and
run the command below. It asks for the old secret.

```bash
docker compose -f compose.backend.yml up -d backend
docker compose -f compose.backend.yml exec backend python -m app.change_llm_secret
```

Until it has run, reading with the saved keys fails. Whoever holds both the secret and a copy of
`app.db` can read the keys, so keep `.env` out of the database's backups. If both may have leaked, a
new secret is not enough: the keys themselves have to be replaced at the provider.

## Upgrading

An account that is disabled now loses its saved LLM keys, and accounts disabled before the upgrade
lose theirs too. For this the auth service calls the backend, so the public server's auth container
gets `BACKEND_URL` and `FRONTEND_SECRET` from the `.env` that already holds them.

Back up `app.db` and `auth.db` first; the new version migrates both as it starts.

The backend and Authentik now publish their ports on `127.0.0.1`. If the frontend reaches the
backend from another machine or through `host.docker.internal`, set `BACKEND_BIND` in `.env`; if
`OIDC_ISSUER` names the host's port 9000, set `OIDC_INTERNAL_URL=http://deeplabel-authentik:9000`
or `AUTHENTIK_BIND`.

An account's role used to say what the person may do everywhere: Manager, Reviewer, Annotator or
Viewer, and before that Member or Viewer. Accounts are now Admin or Member, and those rights are
set per workspace and per dataset. Until they are carried over, everyone but the owner is an
Editor on what is shared with them, former Viewers too. So start the auth service and the
backend, run this once, and only then start the frontend. The second command only lists who
gets which role; `--apply` gives it to them. Former Viewers become Viewers, former Managers and
0.1.0's Members become Managers, and Annotators and Reviewers stay Editors:

```bash
docker exec deeplabel-auth python -m app.former_roles > former-roles.json
docker exec -i deeplabel-backend python -m app.carry_roles < former-roles.json
docker exec -i deeplabel-backend python -m app.carry_roles --apply < former-roles.json
```

Cluster training no longer falls back to `SLURM_USER` and `SLURM_ACCOUNT`: before their next
cluster run, everyone saves their own cluster username under Settings -> Cluster (SLURM) and
picks a project account in the training form. The two settings now only serve runs started
before the upgrade.

Runs go to the submitter's home folder on the cluster. Where homes are small, set
`SLURM_PROJECTS_DIR` (and `SLURM_PROJECTS_DIR_ON_NODES`, if the compute nodes have it under another
path) so people can keep a run in a project folder. The cluster images must lie where every
cluster user can read them, not in one person's home.

LLM connections to a private or internal address, such as a vLLM or Ollama server on your own
network, are refused unless `LLM_ALLOWED_HOSTS` in `.env` names their host. Set it before starting
the new version.

Datasets created before the Automatic OCR decoding existed keep the decode they stored, so
those following the default OCR model go on reading the next default with it. After a
backup, move them onto Automatic - the first command only counts, `--apply` moves them;
datasets with a model of their own keep their decode:

```bash
docker compose -f compose.backend.yml exec backend python -m app.auto_decode
docker compose -f compose.backend.yml exec backend python -m app.auto_decode --apply
```
