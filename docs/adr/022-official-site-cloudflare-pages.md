# ADR-022: Official website on Cloudflare Pages (GitHub Pages rejected)

## Status
proposed

## Context

DeskSpawn needs a public official site: product landing, download and Store links, documentation
entry point, privacy policy. Today the only web surface is the browser demo published at
`deskspawn.pages.dev` (Cloudflare Pages), which doubles as the marketing page in the README badges.

Two hosts were considered for the official site, and only one should be kept so that DNS, analytics
and deploy automation are not split across two platforms.

- **GitHub Pages** — project sites are free for public repositories and support a custom domain.
  Its published limits are: 1 GB published site, a *soft* 100 GB/month bandwidth cap, a soft limit of
  10 builds per hour (not applied when building through a custom Actions workflow), and no
  server-side redirect or response-header control. Most importantly, the GitHub Pages usage policy
  states the service "is not intended for or allowed to be used as a free web-hosting service to run
  your online business, e-commerce site, or any other website that is primarily directed at ...
  providing commercial software or as a service (SaaS)". DeskSpawn is distributed commercially
  through the Microsoft Store and has a paid tier (see ADR-017), so its official product site falls
  inside the excluded category.
- **Cloudflare Pages** — static asset requests are free and unlimited on both free and paid plans,
  500 builds per month on the free plan, up to 100 custom domains per project, per-branch preview
  deployments, and `_redirects` / `_headers` files for server-side 301s and response headers. The
  account and DNS zone already exist for `pages.dev`.

## Decision

1. **Host the official site on Cloudflare Pages.** One platform for DNS, TLS, CDN, redirects and
   deploy automation.
2. **Do not use GitHub Pages**, including for documentation. The usage policy excludes sites
   primarily directed at commercial software distribution, and the missing server-side redirect
   support would make later URL or domain changes unrecoverable.
3. **The GitHub repository's "Website" field points at the official Cloudflare-hosted domain**, so the
   open-source entry point (README, repository sidebar) still routes to the product site.
4. **Retire the browser demo; `apps/web` becomes the marketing site only.** The demo route (`/app`,
   `?page=app`), the shared app shell it renders, the WebContainer preview path and the browser
   storage path are removed from the web build. The site keeps only the landing page, the theme and
   language controls, and the static assets.
5. **`deskspawn.pages.dev` keeps serving from the same Cloudflare Pages project**, connected to this
   repository through Pages Git integration with the monorepo root directory set to `apps/web`.
   Every former demo entry point (`/app`, `?page=app`) becomes a 301 to `/` through `_redirects`.
6. Deploy configuration moves into the repository (`wrangler.toml` for the project name and asset
   directory, `_redirects`, `_headers`) so the build is reproducible without dashboard-only settings.
7. The official domain is registered and managed in the same Cloudflare account; until it is chosen,
   the Pages project URL remains the canonical link.

## Alternatives Considered

- **GitHub Pages (project site under the `github.io` namespace)** — rejected on the usage-policy
  ground above and because it cannot issue server-side redirects or custom headers. Acceptable for a
  hobby project's docs, not for a commercially distributed product's official site.
- **Keep both (Pages for docs, Cloudflare for marketing)** — rejected: two deploy pipelines, two
  certificate/domain setups and split analytics for a one-maintainer project.
- **Vercel / Netlify / self-hosted static hosting** — rejected: no capability the project needs
  beyond Cloudflare Pages, and both add an account and a vendor without removing the existing one.

## Consequences

- No bandwidth ceiling on static traffic and no site-size limit comparable to the 1 GB GitHub Pages
  cap, so release notes and screenshots can grow freely.
- Domain or URL changes stay recoverable because `_redirects` gives real 301s; with GitHub Pages they
  would have been one-way.
- Pull-request preview deployments become available for site changes, which keeps marketing and docs
  reviewable in the browser.
- Cloudflare becomes a critical dependency for public-facing content: the account, DNS zone and Pages
  project must stay under the maintainer's control and be documented in the release runbook.
- The site source now needs a home inside the repository (or an explicit external project) plus a
  deploy configuration; an unversioned dashboard-uploaded site would drift from the pinned version.
- Documentation that would previously have been a free GitHub Pages site must live on the same
  Cloudflare site (or in the repository's rendered markdown), and the repository README must link to
  it instead of assuming a `github.io` URL.
- Retiring the demo removes the only browser-side execution path, so the web-only code in
  `packages/shared` (OPFS/WebContainer/file-sync branches) becomes unreachable from any build. It is
  not deleted by this decision: shared UI already imports those modules on desktop, so unwinding them
  is a separate refactor with its own ADR — this decision only stops shipping them to the web.
- The `_headers` policy can drop the WebContainer and cross-origin-isolation requirements
  (COOP/COEP, `wasm-unsafe-eval`, stackblitz/staticblitz origins), which reduces the attack surface of
  the public site to a plain static page.
- User-facing copy that advertised the browser demo (README badge, docs, Store listing text) must be
  updated in the same change, otherwise the site is linked from places that promise a feature it no
  longer has.

## References

- Microsoft Store distribution: ADR-017
- Current web surface: `apps/web/`, published at `deskspawn.pages.dev`
- GitHub Pages usage limits: https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits
- Cloudflare Pages limits and pricing: https://developers.cloudflare.com/pages/platform/limits/ ,
  https://developers.cloudflare.com/pages/functions/pricing/
