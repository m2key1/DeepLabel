"""Address checks and IP pinning for outbound HTTP calls (IIIF archives and LLM providers).

Validating a hostname once and letting the HTTP client resolve it again leaves a DNS-rebinding
window. Pinning the validated IP at the network backend closes that window while keeping TLS
SNI, certificate verification and the Host header intact.
"""
from collections.abc import Callable
import ipaddress
import socket

import httpcore
import httpx


class BlockedAddress(ValueError):
    """A host that failed DNS lookup or resolved to a private, loopback, link-local or multicast IP."""


class UnknownHost(BlockedAddress):
    """A host whose address could not be looked up."""


def resolve_public(host: str, allowed_hosts: frozenset[str],
                   resolver: Callable | None = None) -> str | None:
    """Validate every address `host` resolves to and return the first public IP to connect to,
    or None when the deployment allowlisted `host` by name."""
    if host.lower() in allowed_hosts:
        return None
    try:
        infos = (resolver or socket.getaddrinfo)(host, None)
    except socket.gaierror:
        raise UnknownHost(f'{host} could not be found') from None
    first: str | None = None
    for info in infos:
        raw = info[4][0].split('%')[0]
        address = ipaddress.ip_address(raw)
        address = getattr(address, 'ipv4_mapped', None) or address
        if not address.is_global or address.is_multicast:
            raise BlockedAddress(f'{host} is a private or internal address, which DeepLabel does not fetch from')
        if first is None:
            first = str(address)
    if first is None:
        raise UnknownHost(f'{host} could not be found')
    return first


def on_the_internet(host: str, allowed_hosts: frozenset[str]) -> bool:
    """Whether `host` is outside the own network: neither allowlisted nor at a private address."""
    try:
        return resolve_public(host, allowed_hosts) is not None
    except UnknownHost:
        raise
    except BlockedAddress:
        return False


class PinnedBackend(httpcore.SyncBackend):
    """Connects TCP sockets directly to the validated IP, preventing DNS rebinding."""

    def __init__(self, allowed_hosts: Callable[[], frozenset[str]],
                 pinned: dict[str, str | None] | None = None,
                 resolver: Callable | None = None):
        self._allowed_hosts = allowed_hosts
        self._pinned: dict[str, str | None] = pinned if pinned is not None else {}
        self._resolver = resolver

    def pin(self, host: str, ip: str | None) -> None:
        self._pinned[host.lower()] = ip

    def connect_tcp(self, host: str, port: int, timeout: float | None = None,
                    local_address: str | None = None, socket_options=None):
        key = host.lower()
        if key in self._pinned:
            target = self._pinned[key] or host
        else:
            ip = resolve_public(host, self._allowed_hosts(), resolver=self._resolver or socket.getaddrinfo)
            target = ip or host
        return super().connect_tcp(target, port, timeout=timeout,
                                   local_address=local_address, socket_options=socket_options)


class PinnedTransport(httpx.HTTPTransport):
    def __init__(self, allowed_hosts: Callable[[], frozenset[str]],
                 pinned: dict[str, str | None] | None = None,
                 resolver: Callable | None = None):
        super().__init__(trust_env=False)
        self.backend = PinnedBackend(allowed_hosts, pinned=pinned, resolver=resolver)
        ssl_context = httpx.create_ssl_context(verify=True, trust_env=False)
        self._pool = httpcore.ConnectionPool(
            ssl_context=ssl_context,
            network_backend=self.backend,
        )


def pinned_client(*, allowed_hosts: Callable[[], frozenset[str]], timeout,
                  headers: dict | None = None, pinned: dict[str, str | None] | None = None,
                  resolver: Callable | None = None) -> httpx.Client:
    return httpx.Client(
        timeout=timeout,
        follow_redirects=False,
        headers=headers,
        transport=PinnedTransport(allowed_hosts=allowed_hosts, pinned=pinned, resolver=resolver),
    )


def pin(client: httpx.Client, host: str, ip: str | None) -> None:
    transport = getattr(client, '_transport', None)
    if isinstance(transport, PinnedTransport):
        transport.backend.pin(host, ip)
