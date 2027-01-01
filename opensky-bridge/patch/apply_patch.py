#!/usr/bin/env python3
"""Apply Mohamed's Opensky bridge patch to a pinned upstream checkout.

Static text edits only. Every anchor must match exactly once or the
build fails loudly instead of shipping a half-patched app.
Spec: opensky-fork-patch/PATCH.md (bridge contract + main.js anchors).
"""
import json
import shutil
import sys
from pathlib import Path

root = Path(sys.argv[1] if len(sys.argv) > 1 else ".")
patch_dir = Path(__file__).resolve().parent
main = root / "app" / "main.js"
src = main.read_text(encoding="utf-8")


def sub(old, new, label):
    global src
    n = src.count(old)
    if n != 1:
        raise SystemExit(f"anchor {label}: expected 1 match, found {n}")
    src = src.replace(old, new, 1)
    print("patched:", label)


# 1. Require + state
sub(
    'const { Wake } = require("./wake");',
    'const { Wake } = require("./wake");\n'
    'const { createBridge } = require("./bridge");\n'
    "let bridge = null;\n"
    "let bridgeOwnsEnd = false; // a bridge task is the running request",
    "require-bridge",
)

# 2. Terminal-end attribution in end(), before ui("end", ...)
sub(
    '  ui("end", {\n    kind,',
    "  if (bridgeOwnsEnd) {\n"
    "    bridgeOwnsEnd = false;\n"
    "    bridge?.notifyEnd(kind, data);\n"
    "  } else {\n"
    "    bridge?.notifyEnd(kind, data, { external: true });\n"
    "  }\n"
    '  ui("end", {\n    kind,',
    "end-attribution",
)

# 2b. Review visibility (guard.approve onVisible; first occurrence is guard's)
sub(
    "        onVisible: (visible) => {\n"
    '          ui("review", visible);\n'
    "          visibility.review(visible);\n"
    "        },",
    "        onVisible: (visible) => {\n"
    '          ui("review", visible);\n'
    "          visibility.review(visible);\n"
    "          bridge?.notifyReview(visible);\n"
    "        },",
    "review-visibility",
)

# 2b2. Browser review visibility (the remaining identical onVisible block)
sub(
    "            onVisible: (visible) => {\n"
    '              ui("review", visible);\n'
    "              visibility.review(visible);\n"
    "            },",
    "            onVisible: (visible) => {\n"
    '              ui("review", visible);\n'
    "              visibility.review(visible);\n"
    "              bridge?.notifyReview(visible);\n"
    "            },",
    "browser-review-visibility",
)

# 2c. Esc stop during a bridge task settles as stopped, never ok note
sub(
    "      if (now - escapeTime < 1000) {\n"
    "        stop();\n"
    "        hideBar();\n"
    "      } else {\n"
    "        stop();",
    "      if (bridgeOwnsEnd) {\n"
    "        bridgeOwnsEnd = false;\n"
    '        bridge?.notifyEnd("stopped", "Stopped.");\n'
    "      }\n"
    "      if (now - escapeTime < 1000) {\n"
    "        stop();\n"
    "        hideBar();\n"
    "      } else {\n"
    "        stop();",
    "esc-stop",
)

# 2d. Bar stop/hide during a bridge task settles as stopped
sub(
    'ipcMain.on("stop", (event, reason) => {',
    'ipcMain.on("stop", (event, reason) => {\n'
    "  if (bridgeOwnsEnd) {\n"
    "    bridgeOwnsEnd = false;\n"
    '    bridge?.notifyEnd("stopped", "Stopped.");\n'
    "  }",
    "bar-stop",
)
sub(
    'ipcMain.on("hide", () => {\n  stop();',
    'ipcMain.on("hide", () => {\n'
    "  if (bridgeOwnsEnd) {\n"
    "    bridgeOwnsEnd = false;\n"
    '    bridge?.notifyEnd("stopped", "Stopped.");\n'
    "  }\n"
    "  stop();",
    "bar-hide",
)

# 5+3. Bar cannot start a second task; bridge dispatch beside command handler
sub(
    'ipcMain.on("command", (event, input, editor) => {\n'
    '  if (!fromBar(event) || typeof input !== "string") return;\n'
    "  if (!input.trim()) return;",
    "function dispatchBridgeTask(input) {\n"
    "  bridgeOwnsEnd = true;\n"
    "  if (settingsCommand(input))\n"
    '    return end("note", tr("Open Settings in the Opensky bar."));\n'
    "  const task = desktopCommand(input);\n"
    '  if (task === "check")\n'
    '    return end("note", tr("That check lives in the Opensky bar."));\n'
    "  if (task) return computerCommand(task);\n"
    "  const command = browserCommand(input);\n"
    "  if (command) {\n"
    '    if (windowOnly.active && command.action !== "close") {\n'
    "      request = undefined;\n"
    '      return end("note", tr(unsupported));\n'
    "    }\n"
    "    return runBrowser(command);\n"
    "  }\n"
    "  rememberRequest(input);\n"
    "  return run(input, request.number);\n"
    "}\n"
    'ipcMain.on("command", (event, input, editor) => {\n'
    '  if (!fromBar(event) || typeof input !== "string") return;\n'
    "  if (bridge?.isTaskActive()) return;\n"
    "  if (!input.trim()) return;",
    "dispatch+command-guard",
)

# 5b. Voice handler guard
sub(
    'ipcMain.handle("voice", async (event, automatic = false, trialId) => {\n'
    "  if (event.sender !== bar?.webContents) return;",
    'ipcMain.handle("voice", async (event, automatic = false, trialId) => {\n'
    "  if (event.sender !== bar?.webContents) return;\n"
    "  if (bridge?.isTaskActive()) return;",
    "voice-guard",
)

# 5c. Retry/carry guard in next handler
sub(
    '  if (act !== "retry" && act !== "carry") return;',
    '  if (act !== "retry" && act !== "carry") return;\n'
    "  if (bridge?.isTaskActive()) return;",
    "next-guard",
)

# 6. change() refuses voice/wake/autoListen/automaticUpdates back on
sub(
    "function change(name, value) {",
    "function change(name, value) {\n"
    '  if (["voice", "wake", "autoListen", "automaticUpdates"].includes(name) && value)\n'
    '    throw Error("Off in this build.");\n'
    '  if (name === "reviewMode" && value === "never")\n'
    '    throw Error("Review stays on in this build.");',
    "change-guard",
)

# 4+6. whenReady: force voice/wake/updates off, no whisper, start bridge
sub(
    "    packagedWhisper();\n",
    "    config = {\n"
    "      ...config,\n"
    "      voice: false,\n"
    "      wake: false,\n"
    "      autoListen: false,\n"
    "      automaticUpdates: false,\n"
    "      reviewMode: \"matters\",\n"
    "    };\n"
    "    try {\n"
    "      bridge = createBridge({\n"
    '      userDataDir: app.getPath("userData"),\n'
    "      dispatch: dispatchBridgeTask,\n"
    "      stopTask: () => stop(),\n"
    "      isBusy: () => busy || voice || working || reviewing() || !!lesson,\n"
    "      isConfigured: () => configured(),\n"
    "      });\n"
    "      bridge.listen().catch((error) => {\n"
    '        console.warn("Bridge not listening:", error.code || error.message);\n'
    "        bridge = null;\n"
    "      });\n"
    "    } catch (error) {\n"
    '      console.warn("Bridge unavailable:", error.code || error.message);\n'
    "      bridge = null;\n"
    "    }\n",
    "whenready-bridge",
)

# 7. No scheduled update checks
sub(
    "    if (!waylandOnly) updates.schedule(config.automaticUpdates);\n",
    "",
    "no-update-schedule",
)

# 4b. cleanup closes bridge
sub(
    "  wake.stop();\n  updates.close();",
    "  wake.stop();\n  bridge?.close();\n  updates.close();",
    "cleanup-bridge",
)

sub(
    'handle("checkUpdates", checkForUpdates);',
    'handle("checkUpdates", () => {}); // updates off in this build',
    "checkupdates-noop",
)
sub(
    '  if (id === "updates") return checkForUpdates();',
    '  if (id === "updates") return; // updates off in this build',
    "tray-updates-noop",
)

main.write_text(src, encoding="utf-8")
shutil.copyfile(patch_dir / "bridge.js", root / "app" / "bridge.js")
print("copied app/bridge.js")

# package.json: ad-hoc mac build, no whisper/llama, no publish, no mic text
pkg_path = root / "package.json"
pkg = json.loads(pkg_path.read_text(encoding="utf-8"))
build = pkg["build"]
build.pop("publish", None)
# Upstream afterPack verifies whisper/llama binaries we deliberately omit.
build.pop("afterPack", None)
mac = build["mac"]
mac.pop("extraResources", None)
mac["identity"] = None
mac["hardenedRuntime"] = False
mac.pop("entitlements", None)
mac.pop("entitlementsInherit", None)
mac.get("extendInfo", {}).pop("NSMicrophoneUsageDescription", None)
if not mac.get("extendInfo"):
    mac.pop("extendInfo", None)
pkg["scripts"]["dist"] = "electron-builder --publish never"
pkg_path.write_text(json.dumps(pkg, indent=2) + "\n", encoding="utf-8")
print("patched package.json")
print("OK")
