# Security

Please report a vulnerability privately through GitHub's
[private vulnerability reporting](https://github.com/m2key1/DeepLabel/security/advisories/new),
not as a public issue.

DeepLabel's security rests on a few boundaries worth knowing when you look:

- The backend trusts the identity headers nginx adds and the shared `FRONTEND_SECRET`, so
  its port must only be reachable by the frontend (`BACKEND_BIND`).
- Login is Authentik over OIDC; sessions live in the auth service.
- API tokens act as their owner and never more; a read-only token refuses every write.

## What to include

- The DeepLabel version, shown in your profile, and how it is installed.
- What an attacker can do, and what they need first: an account, a role, network access.
- The steps to reproduce it, without real passwords, tokens or other people's scans.

## What happens next

We aim to answer within 7 days, to say within 14 days whether we can confirm it, and to release a
fix within 90 days. We agree with you when the details become public, and name you in the advisory
if you like.

## Supported versions

Only the latest release gets security fixes.

## Scope

In scope: the frontend, the backend, the auth service, the Python client, the compose files and the
documented setup. This includes reaching datasets or actions beyond one's role, and files or
addresses that make the server do something harmful.

Not in scope: flaws in Authentik or other third-party software themselves, attacks that need
administrator access to the server, and scanner reports without a shown effect. Model servers
belong to [deeplabel-backends](https://github.com/m2key1/deeplabel-backends).
