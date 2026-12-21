import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { batchSize, cancelTimer, type Queue, type Timer } from "./queue.ts";

function interval(ms: number) {
    if (ms % 86_400_000 === 0) return ms / 86_400_000 + "d";
    if (ms % 3_600_000 === 0) return ms / 3_600_000 + "h";
    if (ms % 60_000 === 0) return ms / 60_000 + "m";
    return ms / 1000 + "s";
}

function remaining(ms: number) {
    if (ms <= 0) return "due";
    if (ms < 60_000) return "in " + interval(Math.ceil(ms / 1000) * 1000);
    const minutes = Math.ceil(ms / 60_000);
    if (minutes < 60 || minutes % 60 === 0) return "in " + interval(minutes * 60_000);
    return `in ${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

export function footer({ timers, events }: Queue, sending: Set<string>) {
    const parts = [];
    const first = timers[0];
    if (first) {
        const label = first.label.length > 18 ? first.label.slice(0, 17) + "…" : first.label;
        const name = timers.length > 1 ? `${timers.length} · next` : label;
        const repeat = first.interval ? " ↻" + interval(first.interval) : "";
        const when = sending.has(first.path) ? "delivering" : remaining(first.next - Date.now());
        parts.push(`${name} ${when}${repeat}`);
    }
    const waiting = events.filter(e => !sending.has(e.path)).length;
    if (waiting) parts.push(`${waiting}${events.length > batchSize ? "+" : ""} pending`);
    if (waiting < events.length && !sending.has(first?.path)) parts.push("delivering");
    return parts.length ? "⏰ " + parts.join(" · ") : undefined;
}

function timerRow(timer: Timer, sending: Set<string>) {
    const when = sending.has(timer.path) ? "delivering" :
        timer.next <= Date.now() ? "due" : new Date(timer.next).toLocaleString();
    return `${timer.label} · ${when} · ${timer.interval ? "every " + interval(timer.interval) : "once"}`;
}

export async function manage(ui: ExtensionContext["ui"], { timers, events }: Queue, sending: Set<string>, signal: AbortSignal) {
    const rows = [
        ...timers.map(timer => timerRow(timer, sending)),
        ...events.map(event => `${sending.has(event.path) ? "Delivering" : "Pending"} · ${event.text}`),
    ].map((row, i) => `${i + 1}. ${row}`);
    if (!rows.length) return ui.notify("Wake · No timers or pending events", "info");

    const choice = await ui.select("Wake · Select a timer to manage or an event to inspect", rows, { signal });
    if (!choice || signal.aborted) return;
    const index = rows.indexOf(choice);
    const timer = timers[index];
    if (!timer) return ui.notify(events[index - timers.length].text, "info");
    if (sending.has(timer.path) && !timer.interval) return ui.notify("Already delivering · " + timer.text, "info");

    const action = timer.interval ? "Cancel future reminders" : "Cancel reminder";
    const details = `${timerRow(timer, sending)}\nJob ${timer.id}`;
    if (!await ui.confirm(action + "?", details, { signal }) || signal.aborted) return;
    try {
        const cleaned = await cancelTimer(timer);
        if (signal.aborted) return;
        if (cleaned) ui.notify(`Cancelled · ${timer.label}`, "info");
        else ui.notify(`Cancelled · ${timer.label} (could not remove delivery timestamp)`, "warning");
    } catch (error: any) {
        if (signal.aborted) return;
        ui.notify(error.code === "ENOENT" ? "Timer no longer exists" : `Could not cancel timer: ${error.message}`, "warning");
    }
}
