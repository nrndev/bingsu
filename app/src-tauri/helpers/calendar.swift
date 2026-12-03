// bingsu-calendar: reads (never writes) the Mac's calendars with EventKit and prints JSON (P8.1).
// Yogurt's fallback for bridging Objective-C from Rust: a tiny command-line helper.
//   bingsu-calendar status              -> {"status": "authorized" | "denied" | "notDetermined" | "restricted"}
//   bingsu-calendar request             -> asks for access once, then prints status
//   bingsu-calendar calendars           -> [{"id", "title", "color"}]
//   bingsu-calendar events FROM TO [ids] -> events between two UNIX times (seconds), optional comma-separated calendar ids
import EventKit
import Foundation

let store = EKEventStore()

func statusName() -> String {
    switch EKEventStore.authorizationStatus(for: .event) {
    case .fullAccess, .authorized: return "authorized"
    case .denied: return "denied"
    case .restricted: return "restricted"
    case .writeOnly: return "denied"
    case .notDetermined: return "notDetermined"
    @unknown default: return "notDetermined"
    }
}

func printJSON(_ value: Any) {
    let data = try! JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write("\n".data(using: .utf8)!)
}

func hex(_ color: CGColor?) -> String {
    guard let c = color?.converted(to: CGColorSpace(name: CGColorSpace.sRGB)!, intent: .defaultIntent, options: nil),
          let comps = c.components, comps.count >= 3 else { return "#888888" }
    return String(format: "#%02X%02X%02X", Int(comps[0] * 255), Int(comps[1] * 255), Int(comps[2] * 255))
}

let args = CommandLine.arguments
let command = args.count > 1 ? args[1] : "status"

switch command {
case "request":
    let done = DispatchSemaphore(value: 0)
    if #available(macOS 14.0, *) {
        store.requestFullAccessToEvents { _, _ in done.signal() }
    } else {
        store.requestAccess(to: .event) { _, _ in done.signal() }
    }
    _ = done.wait(timeout: .now() + 120)
    printJSON(["status": statusName()])
case "calendars":
    guard statusName() == "authorized" else { printJSON(["error": statusName()]); exit(0) }
    store.refreshSourcesIfNecessary()
    printJSON(store.calendars(for: .event).map { ["id": $0.calendarIdentifier, "title": $0.title, "color": hex($0.cgColor)] })
case "events":
    guard statusName() == "authorized" else { printJSON(["error": statusName()]); exit(0) }
    guard args.count >= 4, let from = Double(args[2]), let to = Double(args[3]) else { printJSON(["error": "usage"]); exit(2) }
    let wanted = args.count > 4 ? Set(args[4].split(separator: ",").map(String.init)) : nil
    let calendars = store.calendars(for: .event).filter { wanted == nil || wanted!.contains($0.calendarIdentifier) }
    let predicate = store.predicateForEvents(withStart: Date(timeIntervalSince1970: from), end: Date(timeIntervalSince1970: to), calendars: calendars)
    let events: [[String: Any]] = store.events(matching: predicate).compactMap { e in
        // Leave out all-day events, cancelled events, and events you've declined.
        if e.isAllDay || e.status == .canceled { return nil }
        let me = e.attendees?.first(where: { $0.isCurrentUser })
        if me?.participantStatus == .declined { return nil }
        let people: [[String: String]] = (e.attendees ?? []).filter { !$0.isCurrentUser }.map { p in
            let email = p.url.absoluteString.replacingOccurrences(of: "mailto:", with: "")
            return ["name": p.name ?? email, "email": email]
        }
        return [
            "id": (e.calendarItemExternalIdentifier ?? e.eventIdentifier ?? UUID().uuidString) + "@" + String(Int(e.startDate.timeIntervalSince1970)),
            "title": e.title ?? "Untitled",
            "start": Int(e.startDate.timeIntervalSince1970 * 1000),
            "end": Int(e.endDate.timeIntervalSince1970 * 1000),
            "calendar": e.calendar?.title ?? "",
            "color": hex(e.calendar?.cgColor),
            "attendees": people,
        ]
    }
    printJSON(events)
default:
    printJSON(["status": statusName()])
}
