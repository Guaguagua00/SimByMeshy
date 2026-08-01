# Security Policy

Please report vulnerabilities privately to the repository maintainers rather than opening a public issue. Do not include production API keys, signed asset URLs, or sensitive generated content in reports.

Provider credentials are server-only. Generated files must be size-limited and validated before geometry workers process them.

This repository is a trusted-local-environment research demo. It has no user authentication, rate limiting, tenant isolation, provider-spend limits, or hardened worker sandbox. Do not bind it to a public interface or deploy it for untrusted users without adding those controls. Live jobs invoke third-party APIs and may incur charges.
