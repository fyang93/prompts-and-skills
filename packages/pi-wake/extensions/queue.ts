import { randomUUID } from "node:crypto";
import { readFile, readdir, rename, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";

const validName = (v: unknown) => typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v);
const positive = (v: number) => Number.isSafeInteger(v) && v > 0;

export interface Notice {
    path: string;
    text: string;
    interval?: number;
}

// Keep schedules immutable: publishing a tick must never recreate a cancelled job.
// A separate millisecond timestamp works even on coarse-grained filesystems.
export async function acknowledge(item: Notice, now: number) {
    try {
        if (!item.interval) return await unlink(item.path);
        const ack = item.path + ".ack";
        const tmp = ack + "." + randomUUID();
        try {
            await writeFile(tmp, String(now), { mode: 0o600, flag: "wx" });
            await rename(tmp, ack);
        } finally {
            await unlink(tmp).catch(() => {});
        }
        // Cancellation may have removed both files while the tick was in flight.
        try {
            await stat(item.path);
        } catch (error: any) {
            if (error.code === "ENOENT") await unlink(ack);
            else throw error;
        }
    } catch (error: any) {
        if (error.code !== "ENOENT") throw error;
    }
}

export interface Timer extends Notice {
    id: string;
    label: string;
    next: number;
    interval: number;
}

export async function cancelTimer(timer: Timer) {
    await unlink(timer.path);
    // The schedule is gone even if its delivery timestamp cannot be removed.
    return unlink(timer.path + ".ack").then(() => true, error => error.code === "ENOENT");
}

async function collect<T>(dir: string, read: (path: string) => Promise<T | undefined>, limit = Infinity) {
    const names = await readdir(dir, { withFileTypes: true }).catch(() => []); // Directories created on first use.
    const batch: T[] = [];
    for (const entry of names) {
        if (!entry.isFile() || !/^[a-zA-Z0-9_-]{1,96}\.json$/.test(entry.name)) continue;
        const path = join(dir, entry.name);
        try {
            const item = await read(path);
            if (item) batch.push(item);
        } catch {
            continue; // Invalid data or a job cancelled during the scan.
        }
        if (batch.length === limit) break;
    }
    return batch;
}

async function readTimer(path: string): Promise<Timer | undefined> {
    const { id, label, interval, due } = JSON.parse(await readFile(path, "utf8"));
    if (typeof id !== "string" || !/^[0-9a-f]{16}$/.test(id) || basename(path) !== id + ".json" ||
        !validName(label) || !positive(due) || due > 8_640_000_000_000_000 ||
        !Number.isSafeInteger(interval) || (interval !== 0 && interval < 1000)) return;
    let next = due;
    if (interval) {
        const last = await readFile(path + ".ack", "utf8").then(Number, async error => {
            if (error.code !== "ENOENT") throw error;
            return Math.floor((await stat(path)).mtimeMs); // Pre-sidecar schedules.
        });
        if (last >= due) next += (Math.floor((last - due) / interval) + 1) * interval;
    }
    return { path, id, label, next, interval, text: `timer ${label} (job ${id}) due ${new Date(next).toISOString()}` };
}

async function readEvent(path: string): Promise<Notice | undefined> {
    const { source, kind, count, time, channel, next } = JSON.parse(await readFile(path, "utf8"));
    if (!validName(source) || !validName(kind) || !positive(count) || !positive(time)) return;
    const ref = validName(channel) && positive(next) ? `${channel} #${next} ` : "";
    const when = new Date(time * 1000).toISOString();
    return { path, text: `${source}: ${ref}${when}: ${count} new ${kind}(s)` };
}

export const batchSize = 50;

export interface Queue {
    timers: Timer[];
    events: Notice[];
}

export function sessionQueue(session: string) {
    const root = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "pi-wake");
    const jobs = join(root, "jobs", session);
    const inbox = join(root, "inbox", session);
    let future = new Map<string, Timer>();

    return async function readQueue(inboxLimit = Infinity): Promise<Queue> {
        // Schedules are immutable. Re-list names for cancellations, and always
        // re-read due jobs (including .ack) before admitting them for delivery.
        const now = Date.now();
        const [timers, events] = await Promise.all([
            collect(jobs, async path => {
                const cached = future.get(path);
                return cached && cached.next > now ? cached : readTimer(path);
            }),
            inboxLimit ? collect(inbox, readEvent, inboxLimit) : [],
        ]);
        future = new Map(timers.filter(t => t.next > now).map(t => [t.path, t]));
        timers.sort((a, b) => a.next - b.next || a.id.localeCompare(b.id));
        return { timers, events };
    };
}
