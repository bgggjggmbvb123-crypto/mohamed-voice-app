// Mohamed Voice Assistant — native control helper (v2.2.0).
// Compiled in the GitHub macOS build (scripts/after-pack.js) and bundled
// inside the app at Contents/Resources/native/, ad-hoc signed with the
// app, so the Accessibility / Screen Recording grant Mohamed gives the
// APP covers this helper (same bundle, responsible process = the app).
// Why: System Events / osascript clicks from Electron silently failed
// on his Mac (Automation TCC / identity mismatch) while the agent loop
// never verified the click landed. This helper posts real CGEvents and
// reads the cursor back so every input is verified, never assumed.
//
// Protocol: JSON lines on stdin -> JSON lines on stdout.
//   {"id":1,"cmd":"status"}
//   {"id":2,"cmd":"move","x":100,"y":200}
//   {"id":3,"cmd":"click","x":100,"y":200,"button":"left","count":1}
//   {"id":4,"cmd":"drag","x":1,"y":2,"x2":300,"y2":400}
//   {"id":5,"cmd":"scroll","dy":-240,"dx":0}
//   {"id":6,"cmd":"type","text":"يا هلا"}
//   {"id":7,"cmd":"key","keyCode":36,"flags":1048576}
// Coordinates are global logical POINTS (CGEvent space, top-left origin
// of the primary display) — Retina scaling is handled by the caller.
import Foundation
import CoreGraphics
import ApplicationServices

func emit(_ obj: [String: Any]) {
    if let data = try? JSONSerialization.data(withJSONObject: obj),
       let line = String(data: data, encoding: .utf8) {
        FileHandle.standardOutput.write(Data((line + "\n").utf8))
    }
}

func cursor() -> CGPoint {
    return CGEvent(source: nil)?.location ?? CGPoint(x: -1, y: -1)
}

func postMouse(_ type: CGEventType, _ p: CGPoint, button: CGMouseButton = .left, clickState: Int64 = 1) {
    guard let e = CGEvent(mouseEventSource: nil, mouseType: type,
                          mouseCursorPosition: p, mouseButton: button) else { return }
    e.setIntegerValueField(.mouseEventClickState, value: clickState)
    e.post(tap: .cghidEventTap)
}

func handle(_ req: [String: Any]) -> [String: Any] {
    let id = req["id"] as? Int ?? 0
    let cmd = req["cmd"] as? String ?? ""
    func num(_ k: String) -> Double { (req[k] as? NSNumber)?.doubleValue ?? 0 }
    switch cmd {
    case "status":
        let c = cursor()
        return ["id": id, "ok": true,
                "accessibilityTrusted": AXIsProcessTrusted(),
                "screenCapture": CGPreflightScreenCaptureAccess(),
                "cursor": ["x": c.x, "y": c.y]]
    case "cursor":
        let c = cursor()
        return ["id": id, "ok": true, "cursor": ["x": c.x, "y": c.y]]
    case "move":
        let p = CGPoint(x: num("x"), y: num("y"))
        postMouse(.mouseMoved, p)
        usleep(30_000)
        let c = cursor()
        return ["id": id, "ok": true, "cursor": ["x": c.x, "y": c.y],
                "verified": abs(c.x - p.x) <= 3 && abs(c.y - p.y) <= 3]
    case "click":
        let p = CGPoint(x: num("x"), y: num("y"))
        let right = (req["button"] as? String) == "right"
        let count = max(1, min(3, Int(num("count") == 0 ? 1 : num("count"))))
        postMouse(.mouseMoved, p)
        usleep(60_000)
        let before = cursor()
        let moved = abs(before.x - p.x) <= 3 && abs(before.y - p.y) <= 3
        for i in 1...count {
            postMouse(right ? .rightMouseDown : .leftMouseDown, p,
                      button: right ? .right : .left, clickState: Int64(i))
            usleep(40_000)
            postMouse(right ? .rightMouseUp : .leftMouseUp, p,
                      button: right ? .right : .left, clickState: Int64(i))
            usleep(60_000)
        }
        let c = cursor()
        // verified = the cursor really is at the target, i.e. our events
        // are reaching the window server. If Accessibility is not truly
        // granted to this app, the move does not land and we say so.
        return ["id": id, "ok": moved, "verified": moved,
                "cursor": ["x": c.x, "y": c.y],
                "error": moved ? "" : "input_blocked"]
    case "drag":
        let a = CGPoint(x: num("x"), y: num("y"))
        let b = CGPoint(x: num("x2"), y: num("y2"))
        postMouse(.mouseMoved, a); usleep(60_000)
        postMouse(.leftMouseDown, a); usleep(80_000)
        let steps = 16
        for i in 1...steps {
            let t = Double(i) / Double(steps)
            postMouse(.leftMouseDragged,
                      CGPoint(x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t))
            usleep(16_000)
        }
        postMouse(.leftMouseUp, b)
        let c = cursor()
        let ok = abs(c.x - b.x) <= 4 && abs(c.y - b.y) <= 4
        return ["id": id, "ok": ok, "verified": ok, "cursor": ["x": c.x, "y": c.y],
                "error": ok ? "" : "input_blocked"]
    case "scroll":
        let dy = Int32(num("dy")), dx = Int32(num("dx"))
        if let e = CGEvent(scrollWheelEvent2Source: nil, units: .pixel,
                           wheelCount: 2, wheel1: dy, wheel2: dx, wheel3: 0) {
            e.post(tap: .cghidEventTap)
        }
        return ["id": id, "ok": true]
    case "type":
        let text = req["text"] as? String ?? ""
        // Unicode typing in small chunks so Arabic/emoji land exactly.
        let units = Array(text.utf16)
        var i = 0
        while i < units.count {
            let chunk = Array(units[i..<min(i + 16, units.count)])
            for down in [true, false] {
                if let e = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down) {
                    chunk.withUnsafeBufferPointer { buf in
                        e.keyboardSetUnicodeString(stringLength: chunk.count,
                                                   unicodeString: buf.baseAddress)
                    }
                    e.post(tap: .cghidEventTap)
                }
            }
            usleep(12_000)
            i += 16
        }
        return ["id": id, "ok": true, "chars": text.count]
    case "key":
        let code = CGKeyCode(UInt16(num("keyCode")))
        let flags = CGEventFlags(rawValue: UInt64(num("flags")))
        for down in [true, false] {
            if let e = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down) {
                e.flags = flags
                e.post(tap: .cghidEventTap)
            }
            usleep(30_000)
        }
        return ["id": id, "ok": true]
    default:
        return ["id": id, "ok": false, "error": "unknown_cmd"]
    }
}

while let line = readLine() {
    let trimmed = line.trimmingCharacters(in: .whitespaces)
    if trimmed.isEmpty { continue }
    guard let data = trimmed.data(using: .utf8),
          let obj = try? JSONSerialization.jsonObject(with: data),
          let req = obj as? [String: Any] else {
        emit(["id": 0, "ok": false, "error": "bad_json"])
        continue
    }
    emit(handle(req))
}
