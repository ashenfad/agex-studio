# Chromium execution worker

Use one runner per Hub. Pass `runner.worker` as the world's
`profile.code.worker` and await `runner.close()` during shutdown. This
requires the world's injectable worker factory. The standalone check
below also works against the worker shipped in world 0.10.1.

```sh
pnpm exec playwright install chromium
node --test headless/chromium/check.mjs
```

Set `CHROME` for the check to use a local Chromium executable. The
service can pass that path as `createChromiumRunner({ executablePath })`.
The default uses Playwright's installed Chromium. Chromium must be able
to start its sandbox as an unprivileged user.

Playwright starts one headless browser on demand. Give it no profile,
personal tabs, Studio settings or Hub environment. Each run gets a new
offline context, a tiny trusted page on an intercepted origin and the
installed world module worker. The worker exchanges typed messages with
the kernel. Only the kernel handles workspace and host calls. Keep the
execution browser separate from app tests and authenticated browsing.

This is a feasibility adapter for controlled tests. The worker cannot
load esm.sh or use native network requests. Local world modules still
travel over the kernel protocol. The Hub must authorize every host
operation independently, including calls that could access the network,
and only send public profile values to code. Keep untrusted remote turns
disabled pending resource limits and an isolation review.
