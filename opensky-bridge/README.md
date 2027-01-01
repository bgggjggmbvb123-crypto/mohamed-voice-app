# Opensky bridge build (Mohamed's fork)

Builds Mohamed's Opensky fork DMG on GitHub Actions: pinned upstream
Opensky (MIT, saadkamal/opensky @ 5a99f75) + `patch/` — a localhost-only
task bridge (127.0.0.1:17654, token file 0600) so his voice assistant is
the voice/brain and Opensky is the hands. Voice, wake and automatic
updates are forced off in this build. The bridge never approves a step;
Opensky's own review panel waits for Mohamed.

Ad-hoc signed (no Apple Developer ID yet): Gatekeeper blocks first open
(right-click → Open once), and Accessibility + Screen Recording grants
must be re-given after every rebuild.
