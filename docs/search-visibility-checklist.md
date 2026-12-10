# Website search visibility — owner checklist

## After MKT-06 is merged and GitHub Pages is deployed

1. Open [Google Search Console](https://search.google.com/search-console/).
2. Add the URL-prefix property `https://niwantha33.github.io/micropython-studio/`. Verify ownership using a method offered by Google; if using an HTML file or verification meta tag, supply the actual token and place it in the published docs/ directory. Never commit a fabricated token.
3. Submit `https://niwantha33.github.io/micropython-studio/sitemap.xml`. The repository already maintains this sitemap and mirrors its public pages. A robots.txt in a project subdirectory is not the host-root crawler policy; use Search Console to submit the sitemap directly.
4. Use URL Inspection on the homepage, getting-started, board-support, troubleshooting and debugger pages. Check live render, canonical selection and index eligibility; request indexing for updated pages.
5. Check the site's structured data with Google's Rich Results Test. The software schema makes no review or rating claim; rich-result eligibility is not guaranteed.
6. Capture a baseline for clicks, impressions, CTR, search terms and average position over 28 days. Repeat at comparable intervals. Keep Marketplace installs and Google traffic separate; neither proves causation.
7. Prioritise useful board-specific tutorials and authentic screenshots before adding pages. Avoid keyword stuffing, duplicate doorway pages and unsupported claims.

## Target search intents

| Page | Intended searches |
|---|---|
| Home | MicroPython IDE VS Code, Pico IDE, ESP32 MicroPython IDE |
| Getting started | install MicroPython VS Code, run Python on Pico, ESP32 USB REPL |
| Board support | Pico 2 W MicroPython firmware, ESP32-S3 debugger support |
| Troubleshooting | MicroPython COM port not found, WebREPL connection |
| Debugger | MicroPython debugger VS Code, Pico 2 W breakpoints |

## References

- [Add a Search Console property](https://support.google.com/webmasters/answer/34592)
- [Build and submit a sitemap](https://developers.google.com/search/docs/crawling-indexing/sitemaps/build-sitemap)
- [Technical SEO](https://developers.google.com/search/docs/fundamentals/get-started)

Search ranking and index inclusion cannot be guaranteed. Owner verification, deployment inspection and search metrics are not completed by this repository change.
