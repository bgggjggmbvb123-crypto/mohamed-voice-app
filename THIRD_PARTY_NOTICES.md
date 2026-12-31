# Third-Party Notices

## Opensky (design inspiration)

The semantic touch layer in v2.6.0 — accessibility-tree element
targeting with per-snapshot tokens, verify-before/after around each
action, sensitivity classification with confirmation at the send
moment, cursor borrow-and-return, chunked Unicode typing, and a stop
that actually cuts in-flight work — was inspired by the design of
**Opensky** by **Saad Kamal and Opensky contributors**, distributed
under the **MIT License**.

No Opensky code was copied into this project. The design was
reimplemented from scratch in this app's own stack: Lua inside
Hammerspoon (whose stable signed identity holds the macOS
Accessibility / Screen Recording grants) plus this app's JavaScript
bridge and screen agent. In particular, Opensky's koffi FFI approach
was deliberately not adopted: this app is ad-hoc signed, so native
dependencies inside it would lose their TCC grants on every build.

## Hammerspoon (external runtime, not bundled)

Screen control runs through Hammerspoon, a separate signed/notarized
macOS application that Mohamed installs himself. Hammerspoon is not
bundled with or redistributed by this project; this app only installs
a small Lua bridge module into `~/.hammerspoon` and talks to it over
localhost with a per-install token.
