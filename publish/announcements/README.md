# MicroPython Studio Announcement Center

This folder is the public content feed. Studio reads it from the permanent
**announcement-publish** Git branch, independently of the installed extension
version or release tag. Edit this folder on that branch to publish content.
No VSIX rebuild or Marketplace release is needed when only content changes. The public website news page also reads this feed. Its sponsored-post toggle is separate from the Studio setting and is off by default.

## Publishing

1. Edit `manifest.json` on the `announcement-publish` branch.
2. Put JPG/JPEG or PNG images in `images/` (max 512 KiB, 2048 × 2048 and
   4 million pixels). Use only images which you own or have permission to use.
3. Calculate the SHA-256 for each changed image:
   `Get-FileHash .\publish\announcements\images\example.jpg -Algorithm SHA256`
   (PowerShell) or `sha256sum publish/announcements/images/example.jpg` (Linux/macOS).
   Use lowercase hex in the manifest.
4. Run `node scripts/validate-announcements.cjs`, commit and push that branch.
5. Run `node scripts/validate-announcements.cjs --remote` to verify the public feed.
   GitHub raw-content caching can delay the appearance of a change for a few minutes.

A new announcement needs a new unique ID. Automatic announcements appear
at most once per ID per UTC calendar day/profile, one per Studio activation.
Use a new ID for materially new content, not to circumvent the frequency limit.
Messages/board news are selected before sponsored entries. Within each type,
higher priority appears first; manual browsing includes all active eligible items.

## Schema v1

`manifest.json` is an object with `schemaVersion: 1` and an
`announcements` array (maximum 20). Each item has:

| Field | Meaning |
|---|---|
| id | Unique lowercase letters/digits/hyphens, up to 48 characters |
| kind | message, board, or sponsor |
| enabled | Boolean; false disables the entry |
| title | Plain text, up to 90 characters |
| body | Plain text, up to 650 characters; newlines allowed |
| priority | Integer 0–100; default 0 |
| startsAt / endsAt | Optional UTC dates in YYYY-MM-DDTHH:MM:SSZ format; endsAt is mandatory for sponsors |
| image | Optional for messages/sponsors; required for board photos |
| image.file | Path like images/pico2.jpg; no remote URLs or subfolders |
| image.sha256 | Hex SHA-256 of the exact image bytes |
| image.alt | Accessible image description |
| image.credit | Optional attribution caption |
| image.sourceUrl / licenseUrl | Optional HTTPS source and license links |
| link.label / link.url | Optional button label and HTTPS destination; only opens on explicit click |
| sponsorName | Required for sponsored items; renders a visible Sponsored label |

The checked-in sponsor example is intentionally **disabled**. It is an example,
not a commercial agreement or an endorsement. Use the actual sponsor name,
approved creative, appropriate dates and destination only when an agreement exists.
Users must opt in to sponsored announcements in their Studio settings. The
publisher cannot override consent, timing, or the daily limit.

## Content and attribution

- `images/pico2.jpg`: 330px Wikimedia thumbnail of [Raspberry Pi Pico 2
  microcontroller development board 002.jpg](https://commons.wikimedia.org/wiki/File:Raspberry_Pi_Pico_2_microcontroller_development_board_002.jpg)
  by Shoot stufz, [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/).
  Resized thumbnail distributed under the same license; no other modifications.
- `images/studio-example.png`: the existing MicroPython Studio repository icon,
  used as a placeholder in the disabled example; not sponsor artwork.

## Privacy and UI

The automatic fetch contacts only the fixed public Studio GitHub raw-content
location over HTTPS, without telemetry, cookies, authentication, project paths,
device details or user identifiers. GitHub necessarily receives normal network
request information (such as IP address). No third-party images are loaded;
approved images are downloaded from this folder and verified before rendering.
No link is opened automatically. Offline or malformed feeds are quiet on startup.
When Studio is idle, an automatic announcement opens its sidebar and remains visible until dismissed, expired, or disabled. The website loads current entries from the same feed. It shows sponsored posts and their images only when the visitor enables them. The website renders plain text and fixed-origin images, but does not verify image checksums in the browser.
Users can opt out of automatic requests and can still open the center explicitly.
