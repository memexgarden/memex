# Captures

Recorded answers of outside services, for the test backends and the tests. Each
JSON file names its source and the time of the recording.

`wikipedia-crumpet.json` and `wikipedia-crumpet.html.gz` are one complete answer
of Simple English Wikipedia for the article
[Crumpet](https://simple.wikipedia.org/w/index.php?title=Crumpet&oldid=10393896),
revision 10393896. The page is unchanged and compressed with `gzip -9n`. Its
authors are in the
[page history](https://simple.wikipedia.org/w/index.php?title=Crumpet&action=history),
and its text has the license
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/). The JSON file
has the response headers. `[REDACTED]` replaces the cookie values, the IP
address and the IDs of the computer that recorded it.

## Public web pages

From the repository root, run

```sh
node testing/e2e/scripts/record-page.mjs https://en.wikipedia.org/wiki/Kefir
```

Pass more URLs on the same line. The recorder skips existing files, waits two
seconds between requests, follows redirects as separate recordings and stops
on HTTP errors, including 429. To refresh a page, remove its pair of files
first. For another site set `PAGE_LICENSE` to the applicable licence URL.
The recorder keeps only content, modification, redirect and
`access-control-allow-origin` headers. It stores the response body in gzip
format. In pages and scripts outside Wikipedia, `clean-page.mjs` removes the
values of `apiKey`, the `<script src>` tags of other sites and their `@import`
rules in `<style>`. Style files stay unchanged. Look for other keys yourself
before you commit. Public information about people stays. Each Wikipedia source
links to the revision.
Use the page history there for author attribution under
[CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).

The namespace, web routes and extension Chrome share the URL index in
`page-recordings.ts`. Adding a recording opts its host into replay. Fragments
share a response. A site's scripts are
left out unless the page needs them, so ads and page counters stay out. The
recordings of react.dev, Bootstrap and the PDF.js viewer have scripts. Queries must match except for Wikipedia article campaign tags (`utm_*`). Bump the seed catalog version when a
seeded page changes so existing namespaces cannot reuse an old save.

Chrome needs OpenSSL. Its resolver sends the requests for each recorded host to
a loopback HTTPS server for every tab and extension worker. Only that browser
trusts the temporary key. The web suite intercepts those requests with routes.
The extension articles also have the original Vector and site stylesheets
from MediaWiki ResourceLoader. The HTML sets the image dimensions.
The Wikipedia site icon is recorded, because chat citations show it. So is one
thumbnail and one PDF, which the tests of the proxies read. The author and licence of the thumbnail are on
its [file page](https://commons.wikimedia.org/wiki/File:Sourdough_Bread_Loaf.jpg).
MDN articles have their styles and, for the HTTP overview, their pictures. Each
MDN article is under [CC BY-SA 2.5](https://creativecommons.org/licenses/by-sa/2.5/)
by its contributors. The LLaMA paper (arXiv 2302.13971) is under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) and serves each PDF
test that opens an arXiv address. Many arXiv papers do not allow copies, so check the licence on the
abstract page before you record another one.
Missing images, icon probes, scripts and styles fail locally. Missing documents
give the URL and the recording command.
